/**
 * Entry.Treasury Express Router (`apps/treasury/app.js`).
 *
 * Mounts at `/treasury` inside Entry.ERP with its own isolated SQLite database
 * (`data/apps/treasury/<slug>.db`). Exposes value-dated three-tier balances,
 * authoritative daily cleared offset balance feeds (for `Entry.Loan`), virtual
 * sinking-fund buckets, dual-control SoD payments, cash forecasting, outbox
 * dispatch to `Entry.Books`, and `control-reconciliation 1.1`.
 */

import path from 'node:path';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { fileURLToPath } from 'node:url';
import { openTreasuryDatabase } from './db.js';
import { createTreasuryService, TreasuryError } from './service.js';
import { dispatchTreasuryOutbox } from './outbox-dispatcher.js';
import { payablesPaymentHandoffSignatureKey } from '../../packages/shared-outbox/payables-handoff-contract.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createTreasuryApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
  getLedgerId,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getTreasuryContext(req) {
    const slug = String(req?._forcedSlug || resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'treasury', `${slug}.db`);
      const treasuryDb = openTreasuryDatabase(dbPath);
      const service = createTreasuryService(treasuryDb);
      entry = { treasuryDb, service, dbPath };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function getTreasuryActor(req) {
    const user = req?.user || {};
    if (user.isIntegration && Number.isSafeInteger(Number(user.integrationId)) && Number(user.integrationId) > 0) {
      return 'integration:' + Number(user.integrationId);
    }
    if (user.isServiceToken && Number.isSafeInteger(Number(user.tokenId)) && Number(user.tokenId) > 0) {
      return 'token:' + Number(user.tokenId);
    }
    if (user.id !== undefined && user.id !== null && String(user.id).trim()) {
      return 'user:' + String(user.id).trim().slice(0, 100);
    }
    return '';
  }

  function getTreasuryEventContext(req) {
    // Receivables uses X-Entity-Id as the active entity context for its
    // AR_CASH_RECEIVED event. Mirror that context so Books can validate the
    // exact source event; never accept entityId from the request body.
    const entityId = String(req?.headers?.['x-entity-id'] || 'default').trim().slice(0, 80) || 'default';
    // getLedgerId resolves the request's selected ledger against the
    // authenticated user's ledger grants. Never trust a raw body ledgerId
    // or silently fall back to ledger 1 for accounting events.
    let ledgerId;
    try {
      ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
    } catch (err) {
      throw new TreasuryError(
        err?.message || 'The requested ledger is not available to this user.',
        Number.isInteger(err?.status) ? err.status : 403,
        err?.code || 'TREASURY_LEDGER_CONTEXT_FORBIDDEN',
        err?.details || null
      );
    }
    if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new TreasuryError(
        'An authorized ledger context is required for Treasury accounting events.',
        403,
        'TREASURY_LEDGER_CONTEXT_REQUIRED'
      );
    }
    return { entityId, ledgerId };
  }

  function handleError(res, req, err) {
    if (err instanceof TreasuryError) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        details: err.details || null,
        requestId: req.requestId || null,
      });
    }
    return res.status(500).json({
      error: err?.message || 'Internal treasury error',
      requestId: req.requestId || null,
    });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('treasury', 'Entry.Treasury')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Entry.Treasury',
      moduleKey: 'entry.treasury',
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Machine-to-machine Payables hand-off. This is an operational inbox,
  // not the Books ledger-event endpoint and not evidence of bank execution.
  router.post('/api/v1/payables/payment-handoffs', (req, res) => {
    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    const entityId = String(req.headers['x-entity-id'] || '').trim();
    const ledgerId = Number(req.headers['x-ledger-id']);
    const envelope = req.body ?? {};
    if (!idempotencyKey || envelope.idempotencyKey !== idempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must match the Payables hand-off envelope.', code: 'PAYMENT_HANDOFF_INVALID' });
    }
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      return res.status(400).json({ error: 'X-Entity-Id and a positive X-Ledger-Id are required.', code: 'PAYMENT_HANDOFF_SCOPE_MISMATCH' });
    }
    if (!verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
      moduleKey: 'entry.books.ap',
      moduleGuid: String(req.headers['x-module-guid'] || ''),
      idempotencyKey: payablesPaymentHandoffSignatureKey(envelope, { entityId, ledgerId }),
    })) {
      return res.status(403).json({ error: 'A valid first-party Entry.Payables signature is required.', code: 'UNTRUSTED_EVENT_PRODUCER' });
    }
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.acceptPayablesPaymentHandoff({
        ...envelope,
        entityId,
        ledgerId,
      });
      return res.status(result.replayed ? 200 : 201).json({
        treasuryHandoffId: result.handoffId,
        idempotencyKey: result.idempotencyKey,
        status: result.status,
        replayed: result.replayed,
      });
    } catch (err) {
      return res.status(Number(err?.status || 500)).json({
        error: err?.message || 'Unable to accept Payables payment hand-off.',
        code: err?.code || 'PAYMENT_HANDOFF_FAILED',
        requestId: req.requestId || null,
      });
    }
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.get('/api/v1/accounts', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const accounts = ctx.service.listAccounts({
        bookId: req.query.bookId || null,
        accountType: req.query.accountType || null,
      });
      res.json({ accounts });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/accounts', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const openingBalanceCents = Number(req.body?.openingBalanceCents || 0);
      if (!Number.isSafeInteger(openingBalanceCents) || openingBalanceCents !== 0) {
        throw new TreasuryError(
          'Opening balances cannot be asserted through account creation. Use the controlled, statement-backed opening-balance workflow.',
          422,
          'TREASURY_OPENING_BALANCE_WORKFLOW_REQUIRED'
        );
      }
      const account = ctx.service.createAccount({
        bookId: req.system?.slug || resolveSystemSlug?.(req) || 'default',
        name: req.body?.name,
        accountNumberMasked: req.body?.accountNumberMasked,
        profileType: req.body?.profileType,
        accountType: req.body?.accountType,
        currency: req.body?.currency,
        glAccountId: req.body?.glAccountId,
        overdraftLimitCents: req.body?.overdraftLimitCents,
        openingBalanceCents: 0,
        openingDate: req.body?.openingDate,
      });
      res.status(201).json({ account });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/transactions', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.recordTransaction({
        accountId: req.body?.accountId,
        txnType: req.body?.txnType,
        amountCents: req.body?.amountCents,
        postedDate: req.body?.postedDate,
        valueDate: req.body?.valueDate,
        clearingStatus: req.body?.clearingStatus || 'PENDING',
        externalRef: req.body?.externalRef,
        counterpartyName: req.body?.counterpartyName,
        description: req.body?.description,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/import-csv', express.json({ limit: '7mb' }), authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.importStatementCsv({
        accountId: req.body?.accountId,
        fileName: req.body?.fileName,
        csvText: req.body?.csvText,
        importedBy: getTreasuryActor(req),
      });
      res.status(201).json({ import: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/statements/imports', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      res.json({ imports: ctx.service.listStatementImports({
        accountId: req.query.accountId || null,
        limit: req.query.limit || 50,
      }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/statements/imports/:id/lines', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      res.json({ lines: ctx.service.listStatementLines({
        importId: req.params.id,
        accountId: req.query.accountId || null,
      }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/payables/payment-handoffs/:id/eligible-statement-lines', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const lines = ctx.service.listPayablesSettlementStatementLines({
        handoffId: req.params.id,
        ...eventContext,
      });
      res.json({ lines });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payables/payment-handoffs/:id/propose-statement-match', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const match = ctx.service.proposePayablesStatementMatch({
        handoffId: req.params.id,
        statementLineId: req.body?.statementLineId,
        matchedBy: getTreasuryActor(req),
        ...eventContext,
      });
      res.status(match.idempotentReplay ? 200 : 201).json({ match });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payables/statement-matches/:id/approve', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const result = ctx.service.approvePayablesStatementMatch({
        matchId: req.params.id,
        approvedBy: getTreasuryActor(req),
        ...eventContext,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/lines/:id/match', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const result = ctx.service.matchStatementLine({
        statementLineId: req.params.id,
        transactionId: req.body?.transactionId,
        matchedBy: getTreasuryActor(req),
        ...eventContext,
      });
      res.status(200).json({ match: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/lines/:id/create-transaction', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const result = ctx.service.createTransactionFromStatementLine({
        statementLineId: req.params.id,
        createdBy: getTreasuryActor(req),
        ...eventContext,
      });
      res.status(201).json({ transaction: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliations', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      res.json({ reconciliations: ctx.service.listReconciliations({
        accountId: req.query.accountId || null,
        status: req.query.status || null,
        limit: req.query.limit || 50,
      }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliations/:id', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      res.json({ reconciliation: ctx.service.getReconciliation({ reconciliationId: req.params.id }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/lines/:id/unmatch', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.unmatchStatementLine({
        statementLineId: req.params.id,
        unmatchedBy: getTreasuryActor(req),
        reason: req.body?.reason,
      });
      res.status(200).json({ decision: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/lines/:id/exclude', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.excludeStatementLine({
        statementLineId: req.params.id,
        excludedBy: getTreasuryActor(req),
        reason: req.body?.reason,
      });
      res.status(200).json({ decision: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/reconciliations/:id/complete', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const result = ctx.service.completeReconciliation({
        reconciliationId: req.params.id,
        completedBy: getTreasuryActor(req),
      });
      res.status(200).json({ reconciliation: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/statements/lines/:id/settle-ar-receipt', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const result = ctx.service.settleReceivablesReceipt({
        statementLineId: req.params.id,
        sourceArReceiptEventId: req.body?.sourceArReceiptEventId,
        ...eventContext,
        settlementRequestedBy: getTreasuryActor(req),
      });
      res.status(result.idempotentReplay ? 200 : 202).json({ settlement: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/accounts/:id/daily-balances', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const feed = ctx.service.getDailyClearedBalanceFeed(req.params.id, {
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
      });
      res.json(feed);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/buckets', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const bucket = ctx.service.createVirtualBucket(req.body ?? {});
      res.status(201).json({ bucket });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/payables/payment-handoffs', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const handoffs = ctx.service.listPayablesPaymentHandoffs({
        ...eventContext,
        status: req.query.status || null,
        limit: req.query.limit || 50,
      });
      res.json({ handoffs });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payables/payment-handoffs/:id/prepare-payment', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const payment = ctx.service.preparePayablesPaymentFromHandoff({
        handoffId: req.params.id,
        ...eventContext,
        sourceAccountId: req.body?.sourceAccountId,
        beneficiaryName: req.body?.beneficiaryName,
        beneficiaryRef: req.body?.beneficiaryRef,
        rail: req.body?.rail,
        requestedValueDate: req.body?.requestedValueDate,
        initiatedBy: getTreasuryActor(req),
      });
      res.status(payment.idempotentReplay ? 200 : 201).json(payment);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      // Strip client-supplied actor and governance fields (Issue #71)
      const {
        initiatedBy: _ignoredInit,
        approvedBy: _ignoredAppr,
        governanceMode: _ignoredGov,
        selfAttested: _ignoredSelf,
        ...safeBody
      } = req.body ?? {};
      const erpGov = req.ctx?.erpStore?.getEntityContext?.()?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
      const serverGovernanceMode = erpGov === 'SINGLE_OWNER' ? 'PERSONAL_BOOK' : 'MULTI_USER_SOD';
      const payment = ctx.service.initiatePayment({
        ...safeBody,
        initiatedBy: req.user?.username || 'operator',
        governanceMode: serverGovernanceMode,
      });
      res.status(201).json({ payment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments/:id/approve', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const payment = ctx.service.approvePayment({
        paymentId: req.params.id,
        approverId: req.user?.username || 'approver',
        actorIdentity: getTreasuryActor(req),
        ...eventContext,
      });
      res.json({ payment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments/:id/record-manual-execution', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const result = ctx.service.recordPayablesManualExecution({
        paymentId: req.params.id,
        recordedBy: getTreasuryActor(req),
        externalReference: req.body?.externalReference,
        executionDate: req.body?.executionDate,
        ...eventContext,
      });
      res.status(result.idempotentReplay ? 200 : 201).json({ execution: result });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/forecast', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const forecast = ctx.service.computeCashForecast(req.body ?? {});
      res.json({ forecast });
    } catch (err) {
      handleError(res, req, err);
    }
  });


  router.get('/api/v1/outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Treasury outbox recovery.', code: 'TREASURY_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      }
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const db = getTreasuryContext(req).treasuryDb;
      const rows = db.prepare(`
        SELECT * FROM treasury_events_outbox
        WHERE ledger_id = ? AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT ?
      `).all(ledgerId, status, status, limit);
      const events = mapOutboxRecoveryRows(rows);
      res.json({ events });
    } catch (err) {
      handleError(res, req, err);
    }
  });
  router.post('/api/v1/outbox/dispatch', authMw, async (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;

      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        throw new TreasuryError('An authorized ledger context is required for Treasury accounting events.', 403, 'TREASURY_LEDGER_CONTEXT_REQUIRED');
      }
      const out = await dispatchTreasuryOutbox(ctx.treasuryDb, {
        erpBooksBaseUrl: baseUrl,
        ledgerId,
        authHeaders,
        moduleGuid: req.headers['x-module-guid'] || req.body?.moduleGuid || null,
        limit: req.body?.limit || 25,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const moduleGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
      res.json(ctx.service.getControlBalances({ asOfDate, moduleGuid }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.getTreasuryContextForSlug = (slug) => getTreasuryContext({ _forcedSlug: slug });
  router.getControlBalancesForSlug = (slug, { asOfDate, moduleGuid = null } = {}) => {
    const ctx = getTreasuryContext({ _forcedSlug: slug });
    return ctx.service.getControlBalances({ asOfDate, moduleGuid });
  };

  router.closeAll = () => {
    for (const { treasuryDb } of dbCache.values()) {
      try {
        treasuryDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
