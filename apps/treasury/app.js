/**
 * Entry.Treasury Express Router (`apps/treasury/app.js`).
 *
 * Mounts at `/treasury` inside Entry.ERP with its own isolated SQLite database
 * (`data/apps/treasury/<slug>.db`). Exposes value-dated three-tier balances,
 * authoritative daily cleared offset balance feeds (for `Entry.Loan`), virtual
 * sinking-fund buckets, dual-control SoD payments, cash forecasting, outbox
 * dispatch to `Entry.Books`, and `control-reconciliation 1.1`.
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { fileURLToPath } from 'node:url';
import { openTreasuryDatabase } from './db.js';
import { createTreasuryService, TreasuryError } from './service.js';
import { dispatchTreasuryOutbox } from './outbox-dispatcher.js';
import { dispatchTreasuryRemittanceOutbox } from './remittance-outbox-dispatcher.js';
import {
  assertTrustedServiceUrl,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createTreasuryApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
  requireSubrole = null, requireCapabilityNode = null,
  getLedgerId,
  resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }),
  requestTracing = null,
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
    const entityId = String(req?.headers?.['x-entity-id'] || req?.system?.erpGuid || 'default').trim().slice(0, 80) || 'default';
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

  function resolveTrustedLeasingBaseUrl(req) {
    const localPort = req?.socket?.localPort || req?.connection?.localPort || null;
    const configured = String(process.env.ENTRY_LEASING_BASE_URL || '').trim();
    const allowedOrigins = [];
    if (localPort) {
      allowedOrigins.push(`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`);
    }
    const trusted = configured
      ? assertTrustedServiceUrl(configured, { allowLoopback: true })
      : (localPort ? assertTrustedServiceUrl(`http://127.0.0.1:${localPort}`, { allowLoopback: true }) : null);
    if (trusted) allowedOrigins.push(trusted);
    const clientSupplied = String(req?.body?.leasingBaseUrl || '').trim();
    if (clientSupplied) {
      return assertTrustedServiceUrl(clientSupplied, { allowedOrigins, allowLoopback: false });
    }
    if (trusted) return trusted;
    throw new UntrustedServiceUrlError('Unable to determine trusted Entry.Lease base URL.');
  }

  function resolveTreasuryModuleGuid(req) {
    try {
      return String(resolveModuleGuid(req, 'treasury') || '');
    } catch (err) {
      throw new TreasuryError(
        err?.message || 'The Treasury module registration is unavailable.',
        Number.isInteger(err?.status) ? err.status : 403,
        err?.code || 'PRODUCER_MODULE_IDENTITY_UNAVAILABLE'
      );
    }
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
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('treasury:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Treasury outbox release authorisation is unavailable.',
        code: 'TREASURY_OUTBOX_GUARD_UNAVAILABLE',
      });
  const remittanceReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('treasury:remittance:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Treasury remittance release authorisation is unavailable.',
        code: 'TREASURY_REMITTANCE_GUARD_UNAVAILABLE',
      });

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

  const moduleAuditMw = createModuleMutationAuditMiddleware({
    moduleKey: 'entry.treasury',
    getDb: (req) => getTreasuryContext(req).treasuryDb,
  });

  // Signed Payables-to-Treasury hand-off receiver (#1111). This internal module
  // boundary requires producer HMAC verification, not foreign Treasury app access
  // for the initiating Payables operator (ADR-0036).
  router.post('/api/v1/payables-handoffs', authMw, moduleAuditMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const envelope = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const moduleKey = String(req.headers['x-entry-module-key'] || '').trim().toLowerCase();
      const moduleGuid = String(req.headers['x-module-guid'] || '').trim();
      const idempotencyKey = String(req.headers['x-idempotency-key'] || '').trim();
      if (moduleKey !== 'entry.books.ap' || !idempotencyKey) {
        return res.status(403).json({
          error: 'Valid signed Entry.Payables producer identity is required.',
          code: 'UNTRUSTED_PAYABLES_PRODUCER',
        });
      }
      const verified = verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
        moduleKey,
        moduleGuid,
        idempotencyKey,
      });
      if (!verified) {
        return res.status(403).json({
          error: 'Valid signed Entry.Payables producer identity is required.',
          code: 'UNTRUSTED_PAYABLES_PRODUCER',
        });
      }
      let expectedGuid = '';
      try {
        expectedGuid = String(resolveModuleGuid(req, 'payables') || '').trim();
      } catch (err) {
        throw new TreasuryError(
          err?.message || 'The Payables module registration is unavailable.',
          Number.isInteger(err?.status) ? err.status : 403,
          err?.code || 'UNTRUSTED_PAYABLES_PRODUCER'
        );
      }
      if (moduleGuid.toLowerCase() !== expectedGuid.toLowerCase()) {
        return res.status(403).json({
          error: 'The signed Payables module identity does not match the trusted registration.',
          code: 'UNTRUSTED_PAYABLES_PRODUCER',
        });
      }
      if (String(envelope.idempotencyKey || '') !== idempotencyKey) {
        throw new TreasuryError(
          'Payables hand-off idempotency key does not match the signed request header.',
          400,
          'PAYABLES_HANDOFF_IDEMPOTENCY_MISMATCH'
        );
      }
      if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
        throw new TreasuryError('Payables hand-off delivery envelope is missing the payload object.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }
      if (!String(envelope.handoffEventId || '').trim() || !String(envelope.payloadSha256 || '').trim()) {
        throw new TreasuryError('Payables hand-off delivery envelope is missing handoffEventId or payloadSha256.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }
      const payload = envelope.payload;
      const entityId = String(payload.entityId || 'default').trim() || 'default';
      const ledgerId = Number(payload.ledgerId);
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        throw new TreasuryError('Payables hand-off payload must include a positive integer ledgerId.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }
      const sourceAccount = ctx.service.resolvePayablesHandoffSourceAccount({
        entityId,
        currency: payload.currency,
      });
      const result = ctx.service.acceptPayablesHandoff({
        entityId,
        ledgerId,
        payablesModuleGuid: moduleGuid,
        payablesProducerVerified: true,
        sourceAccountId: sourceAccount.id,
        handoff: envelope,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.use('/api/v1', authMw, appAccessMw, moduleAuditMw);
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.treasury', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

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
      const eventContext = getTreasuryEventContext(req);
      const result = ctx.service.importStatementCsv({
        accountId: req.body?.accountId,
        fileName: req.body?.fileName,
        csvText: req.body?.csvText,
        importedBy: getTreasuryActor(req),
        ...eventContext,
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
      const rawEnvelope = req.headers['x-entry-security-envelope'];
      if (rawEnvelope) {
        const decision = evaluateCrossModuleAuthority({
          envelopeHeader: rawEnvelope,
          legacyModuleAuthHeader: '',
          expectedRecipientModule: 'entry.treasury',
          expectedCapability: 'loans:offset_balance:read',
          producerModule: 'entry.loans',
          producerGuid: req.headers['x-module-guid'] || '',
          idempotencyKey: req.headers['idempotency-key'] || '',
          tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || '',
          ledgerId: req.headers['x-ledger-id'] ? Number(req.headers['x-ledger-id']) : null,
          transport: 'sync',
          allowLegacyV1: false,
        });
        if (!decision.allowed) {
          return res.status(decision.status || 403).json({
            error: decision.reason,
            code: decision.code,
          });
        }
        req.crossModuleAuth = decision;
      }
      const ctx = getTreasuryContext(req);
      const feed = ctx.service.getDailyClearedBalanceFeed(req.params.id, {
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
      });
      const requestedGlAccountId = req.query.glAccountId ? Number(req.query.glAccountId) : null;
      if (
        requestedGlAccountId !== null &&
        (!Number.isSafeInteger(requestedGlAccountId) || Number(feed.glAccountId) !== requestedGlAccountId)
      ) {
        return res.status(403).json({
          error: 'Treasury account ownership does not match the requested Loan offset account.',
          code: 'TREASURY_ACCOUNT_OWNERSHIP_MISMATCH',
        });
      }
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
      const eventContext = getTreasuryEventContext(req);
      const payment = ctx.service.initiatePayment({
        ...safeBody,
        ...eventContext,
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
      // Derive approver exclusively from authenticated session (Issue #71)
      const eventContext = getTreasuryEventContext(req);
      const payment = ctx.service.approvePayment({
        paymentId: req.params.id,
        approverId: req.user?.username || 'approver',
        ...eventContext,
      });
      res.json({ payment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments/:id/allocations', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const allocation = ctx.service.allocatePayment({
        ...(req.body ?? {}),
        paymentId: req.params.id,
        ...eventContext,
        createdBy: req.user?.username || 'operator',
      });
      res.status(allocation.idempotentReplay ? 200 : 201).json({ allocation });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments/:id/release', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const payment = ctx.service.releasePayment({
        paymentId: req.params.id,
        releaseReference: req.body?.releaseReference,
        releasedBy: req.user?.username || 'operator',
        ...eventContext,
      });
      res.json({ payment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payments/:id/settle-bank-evidence', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const settlement = ctx.service.settleProviderRemittance({
        paymentId: req.params.id,
        statementLineId: req.body?.statementLineId,
        settledBy: req.user?.username || 'operator',
        ...eventContext,
      });
      res.status(settlement.idempotentReplay ? 200 : 201).json({ settlement });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/remittance-allocations/:allocationId/reverse', authMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const reversal = ctx.service.reverseProviderRemittance({
        allocationId: req.params.allocationId,
        statementLineId: req.body?.statementLineId,
        amountCents: req.body?.amountCents,
        reason: req.body?.reason,
        reversedBy: req.user?.username || 'operator',
        ...eventContext,
      });
      res.status(reversal.idempotentReplay ? 200 : 201).json({ reversal });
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
  router.post('/api/v1/outbox/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const moduleGuid = resolveTreasuryModuleGuid(req);
      const out = await dispatchTreasuryOutbox(ctx.treasuryDb, {
        erpBooksBaseUrl: baseUrl,
        entityId: eventContext.entityId,
        ledgerId: eventContext.ledgerId,
        authHeaders,
        moduleGuid,
        requestTracing: requestTracing || req.app?.locals?.requestTracing || null,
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

  router.get('/api/v1/remittance-outbox', authMw, (req, res) => {
    try {
      const eventContext = getTreasuryEventContext(req);
      const ctx = getTreasuryContext(req);
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const rows = ctx.treasuryDb.prepare(`
        SELECT id, idempotency_key, source_event_id, event_type, aggregate_id, effective_date, status,
               attempts, replay_count, next_retry_at, last_error, leasing_event_id, posted_at, created_at
        FROM treasury_remittance_outbox
        WHERE entity_id = ? AND ledger_id = ? AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT ?
      `).all(eventContext.entityId, eventContext.ledgerId, status, status, limit);
      res.json({ events: rows });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/remittance-outbox/dispatch', authMw, remittanceReleaseMw, async (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const leasingBaseUrl = resolveTrustedLeasingBaseUrl(req);
      const moduleGuid = resolveTreasuryModuleGuid(req);
      const result = await dispatchTreasuryRemittanceOutbox(ctx.treasuryDb, {
        leasingBaseUrl,
        moduleGuid,
        entityId: eventContext.entityId,
        ledgerId: eventContext.ledgerId,
        requestTracing: requestTracing || req.app?.locals?.requestTracing || null,
        limit: req.body?.limit || 25,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/remittance-outbox/:id/replay', authMw, remittanceReleaseMw, (req, res) => {
    try {
      const ctx = getTreasuryContext(req);
      const eventContext = getTreasuryEventContext(req);
      const replay = ctx.service.replayTreasuryRemittanceOutboxEvent({
        outboxEventId: req.params.id,
        replayedBy: req.user?.username || 'operator',
        reason: req.body?.reason,
        ...eventContext,
      });
      res.status(202).json({ replay });
    } catch (err) {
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
