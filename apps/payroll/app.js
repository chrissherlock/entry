/**
 * Entry.Pay Express Sub-App (mounted at `/payroll`, or runnable standalone).
 *
 * Owns operational payroll runs and employee pay lines in its isolated SQLite
 * database (`<dataDir>/apps/payroll/<slug>.db`), migrates legacy payroll rows
 * losslessly on first open, and delegates all financial postings (wages,
 * PAYG withholding, employer super, net pay disbursement) to Entry's
 * authoritative ledger.
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import { createPayroll, parsePayrollCsv } from './payroll-service.js';
import { openPayrollDatabase } from './db.js';
import { calculateEmployeePayLine, validatePayRunTransition, PayrollEngineError } from './gross-to-net.js';
import { migratePayrollFromEntryDb } from './migrate.js';
import { dispatchPayrollAcknowledgementOutbox } from './acknowledgement-dispatcher.js';
import { mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { normalizePayrollCurrency } from './payroll-currency.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createPayrollApp({
  express,
  dataDir,
  resolveSystemSlug,
  resolveSourceEntryDb,
  resolveEntryLedger,
  resolveAccountingCommands,
  resolveAudit,
  requireAuth,
  requirePermission,
  requireAppAccess,
  requireCapabilityNode = null,
  getLedgerId,
  inMemory = false,
  requestTracing = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const acknowledgementWorkerTimers = new Map();

  function resolveLeasingDeliveryBaseUrl(req) {
    const configured = String(process.env.ENTRY_LEASING_BASE_URL || '').trim();
    if (configured) return configured;
    const localPort = req.socket?.localPort || req.connection?.localPort || null;
    return localPort ? `http://127.0.0.1:${localPort}` : '';
  }

  function payrollWorkerTraceContext(ctx) {
    return {
      tenantSlug: ctx.slug,
      databaseId: null,
      ledgerId: null,
      actorId: null,
      duty: 'system',
      module: 'entry.pay',
    };
  }
  function ensureAcknowledgementWorker(ctx, leasingBaseUrl) {
    if (ctx.closed || !leasingBaseUrl || acknowledgementWorkerTimers.has(ctx.slug)) return;
    const timer = setInterval(() => {
      if (ctx.closed || !ctx.payrollDb) return;
      void dispatchPayrollAcknowledgementOutbox(ctx.payrollDb, {
        leasingBaseUrl,
        requestTracing,
        traceContext: payrollWorkerTraceContext(ctx),
      }).catch(() => {});
    }, 30000);
    timer.unref?.();
    acknowledgementWorkerTimers.set(ctx.slug, timer);
  }
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('payroll', 'Entry.Pay')
    : (_req, _res, next) => next();

  const requireAccountingConfiguration = (req, res, next) => {
    const user = req.user;
    const allowed = user && (
      user.activeDuty === 'admin' ||
      user.role === 'admin' ||
      user.role === 'owner' ||
      actorHasPermission(user, 'settings.system')
    );
    if (!allowed) {
      return res.status(403).json({
        error: 'Administrator or Owner privileges are required to modify Payroll accounting configuration.',
        code: 'PAYROLL_ACCOUNTING_CONFIG_FORBIDDEN',
      });
    }
    return next();
  };

  function getPayrollContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir), 'apps', 'payroll', `${slug}.db`);
      const payrollDb = openPayrollDatabase(dbPath);
      const migration = migratePayrollFromEntryDb(sourceEntryDb, payrollDb);
      entry = { slug, payrollDb, migration, closed: false };
      dbCache.set(slug, entry);
    }

    const entryLedger = resolveEntryLedger?.(req);
    const service = createPayroll(entry.payrollDb, entryLedger, { entryDb: sourceEntryDb, accountingCommands: resolveAccountingCommands?.(req) || null });
    const context = { ...entry, service, ledger: entryLedger };
    // Reattach the tenant's retry poller after process restart on the first
    // authenticated Payroll API request, even when no new payroll run is posted.
    ensureAcknowledgementWorker(context, resolveLeasingDeliveryBaseUrl(req));
    return context;
  }

  router.use(express.static(PUBLIC_DIR));

  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.use('/api/v1', requireAuth, checkAppAccess, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.pay',
    getDb: (req) => getPayrollContext(req).payrollDb,
    resolveAudit,
    getLedgerId,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.pay', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  mountStandardModuleEndpoints(router, {
    appKey: 'payroll',
    appName: 'Entry.Pay',
    getContext: getPayrollContext,
    getDb: (ctx) => ctx.payrollDb,
    defaults: { defaultPayCycle: 'fortnightly', defaultSuperRatePct: 11.5, defaultCurrency: 'AUD' },
    allowedKeys: ['defaultPayCycle', 'defaultSuperRatePct', 'defaultCurrency', 'erpBooksBaseUrl'],
    requireAuth,
    requirePermission,
  });

  // Payroll account-role configuration is backend-only in this interim release.
  // The existing Payroll UI remains unchanged; accounting mappings are not operator inputs.
  router.get('/api/v1/accounting-mappings', requireAuth, checkAppAccess, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({
      ledgerId: active.id,
      mappings: ctx.service.listPayrollAccountMappings(active.id),
    });
  });

  router.put('/api/v1/accounting-mappings', requireAuth, checkAppAccess, requireAccountingConfiguration, (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const mappings = ctx.service.savePayrollAccountMappings(req.body ?? {}, active.id, req.user);
    resolveAudit?.(req)?.record?.({
      actor: req.user,
      action: 'payroll.accounting_mappings_update',
      targetType: 'ledger',
      targetId: active.id,
      targetLabel: 'Payroll accounting role mappings',
      details: {
        effectiveFrom: req.body?.effectiveFrom || null,
        mappings: req.body?.mappings || {},
      },
    });
    res.json({ ledgerId: active.id, mappings });
  });

  router.get('/api/v1/status', (req, res) => {
    const ctx = getPayrollContext(req);
    res.json({
      app: 'Entry.Pay',
      systemSlug: ctx.slug,
      isolatedDatabase: true,
      migration: ctx.migration,
    });
  });

  router.get('/api/v1/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({
      app: 'Entry.Pay',
      runs: ctx.service.listPayrollRuns(active.id, req.user),
    });
  });

  router.post('/api/v1/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    if (!idempotencyKey) return res.status(400).json({ error: 'Idempotency-Key is required to post a payroll run.' });
    const result = ctx.service.createPayrollRun({ ...(req.body ?? {}), idempotencyKey }, active.id, req.user);
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'payroll.run_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: result.run?.description || `Payroll Run #${result.run?.id}`,
      details: { app: 'Entry.Pay', runId: result.run?.id, journalEntryId: result.journalEntry?.id },
    });
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  });

  router.post('/api/v1/parse-csv', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const lines = parsePayrollCsv(req.body?.csvText || '');
    res.json({ lines });
  });

  // Layer 3: Deterministic 7-Step Gross-to-Net & Pay-Run SoD Transition Check
  router.post('/api/v1/calculations', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.createPayrollCalculationBatch({
      ...(req.body ?? {}),
      idempotencyKey: req.body?.idempotencyKey || req.headers['idempotency-key'],
    }, active.id, req.user);
    res.status(result.idempotentReplay ? 200 : 201).json({ calculation: result });
  });

  router.post('/api/v1/calculations/:id/post', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    if (!idempotencyKey) return res.status(400).json({ error: 'Idempotency-Key is required to post a calculated payroll run.' });
    const verifiedScope = req.context?.accountingScope || null;
    if (verifiedScope) {
      if (String(verifiedScope.ledgerRef) !== String(active.id)) {
        return res.status(403).json({
          error: 'Verified accounting scope ledgerRef does not match the active Books ledger.',
          code: 'PAYROLL_LEDGER_SCOPE_MISMATCH',
        });
      }
      const callerEntityOverride = String(req.body?.entityId || req.headers['x-entity-id'] || '').trim();
      if (callerEntityOverride && callerEntityOverride !== verifiedScope.entityRef) {
        return res.status(403).json({
          error: 'Caller-supplied entityId conflicts with the verified canonical accountingScope.entityRef.',
          code: 'PAYROLL_ENTITY_SCOPE_MISMATCH',
        });
      }
    }
    const entityId = verifiedScope?.entityRef || req.context?.activeEntityId || 'default';
    const result = ctx.service.createPayrollRunFromCalculationBatch({
      calculationBatchId: req.params.id,
      idempotencyKey,
      entityId,
    }, active.id, req.user);
    // Best-effort immediate delivery. The durable outbox remains authoritative;
    // the dispatch endpoint and expired-lease recovery handle retries.
    const leasingBaseUrl = resolveLeasingDeliveryBaseUrl(req);
    if (leasingBaseUrl) {
      ensureAcknowledgementWorker(ctx, leasingBaseUrl);
      void dispatchPayrollAcknowledgementOutbox(ctx.payrollDb, { leasingBaseUrl, requestTracing }).catch(() => {});
    }
    resolveAudit?.(req)?.record?.({
      actor: req.user,
      action: 'payroll.calculation_batch_post',
      targetType: 'payroll_calculation_batch',
      targetId: Number(req.params.id),
      targetLabel: `Payroll Calculation Batch #${req.params.id}`,
      details: { runId: result.run?.id, journalEntryId: result.journalEntry?.id },
    });
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  });

  // Retry delivery of durable Payroll acknowledgement facts to Leasing.
  // The destination is server-configured or derived from the local listener port;
  // Host and forwarded-host headers are deliberately not trusted.
  router.post('/api/v1/acknowledgement-outbox/dispatch', requireAuth, requirePermission('payroll.manage'), async (req, res) => {
    try {
      const ctx = getPayrollContext(req);
      const leasingBaseUrl = resolveLeasingDeliveryBaseUrl(req);
      if (!leasingBaseUrl) {
        return res.status(503).json({ error: 'No trusted local Leasing endpoint is available for Payroll acknowledgement delivery.' });
      }
      ensureAcknowledgementWorker(ctx, leasingBaseUrl);
      const result = await dispatchPayrollAcknowledgementOutbox(ctx.payrollDb, {
        leasingBaseUrl,
        requestTracing: requestTracing || req.app?.locals?.requestTracing || null,
        limit: req.body?.limit,
      });
      return res.json(result);
    } catch (error) {
      return res.status(Number(error?.status || 502)).json({
        error: error?.message || 'Unable to dispatch Payroll acknowledgement outbox.',
        code: error?.code || 'PAYROLL_ACKNOWLEDGEMENT_DISPATCH_FAILED',
      });
    }
  });

  router.get('/api/v1/calculations/:id', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ctx = getPayrollContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const calculation = ctx.service.getPayrollCalculationBatch(req.params.id, active.id, req.user);
    res.json({ calculation });
  });

  router.post('/api/v1/gross-to-net/calculate', requireAuth, (req, res) => {
    try {
      const result = calculateEmployeePayLine(req.body ?? {});
      res.json(result);
    } catch (err) {
      if (err instanceof PayrollEngineError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: err?.message || 'Payroll engine error' });
    }
  });

  router.post('/api/v1/pay-runs/validate-transition', requireAuth, (req, res) => {
    try {
      const result = validatePayRunTransition(req.body ?? {});
      res.json(result);
    } catch (err) {
      if (err instanceof PayrollEngineError) {
        return res.status(err.status).json({ error: err.message, code: err.code, details: err.details || null });
      }
      return res.status(500).json({ error: err?.message || 'Payroll transition error' });
    }
  });

  function parseStrictCalendarDate(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      return new Date().toISOString().slice(0, 10);
    }
    const text = String(raw).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const [y, m, d] = text.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return text;
  }

  router.get('/api/v1/reconciliation/control-balances', requireAuth, (req, res) => {
    const asOfDate = parseStrictCalendarDate(req.query.asOf);
    if (!asOfDate) {
      return res.status(400).json({
        error: 'Query parameter "asOf" must be a valid calendar date in YYYY-MM-DD format.',
        code: 'PAYROLL_INVALID_AS_OF_DATE',
      });
    }
    const ctx = getPayrollContext(req);
    const activeLedger = ctx.ledger.resolveLedger(getLedgerId(req));
    const ledgerCurrency = normalizePayrollCurrency(activeLedger?.currency);
    if (!ledgerCurrency) {
      return res.status(409).json({
        error: 'The resolved Books ledger has no verified functional currency; Payroll reconciliation cannot aggregate amounts.',
        code: 'PAYROLL_LEDGER_CURRENCY_UNAVAILABLE',
      });
    }

    const opRow = ctx.payrollDb
      .prepare(`SELECT
        COALESCE(SUM(CASE WHEN currency_verified = 1 AND currency = ? THEN total_gross_cents ELSE 0 END), 0) AS gross,
        COUNT(*) AS cnt,
        COALESCE(SUM(CASE WHEN currency_verified <> 1 OR currency IS NULL OR TRIM(currency) = '' THEN 1 ELSE 0 END), 0) AS unknown_currency_count,
        COALESCE(SUM(CASE WHEN currency_verified = 1 AND currency IS NOT NULL AND TRIM(currency) <> '' AND currency <> ? THEN 1 ELSE 0 END), 0) AS currency_mismatch_count
        FROM payroll_runs WHERE ledger_id = ? AND pay_date <= ?`)
      .get(ledgerCurrency, ledgerCurrency, activeLedger.id, asOfDate);
    const verifiedGrossCents = Number(opRow?.gross || 0);
    if (!Number.isSafeInteger(verifiedGrossCents)) {
      return res.status(409).json({
        error: 'Payroll reconciliation gross total exceeds the safe integer-cent range.',
        code: 'PAYROLL_RECONCILIATION_AMOUNT_UNSAFE',
      });
    }

    const pendingOutboxRow = ctx.payrollDb
      .prepare("SELECT COUNT(*) AS count FROM payroll_acknowledgement_outbox WHERE ledger_id = ? AND status != 'sent'")
      .get(activeLedger.id);

    const recon = ctx.service.reconcilePayrollObligations({ asOfDate }, activeLedger.id);
    const unknownCurrencyRunCount = Number(opRow?.unknown_currency_count || 0);
    const currencyMismatchRunCount = Number(opRow?.currency_mismatch_count || 0);

    const balances = recon.rows.map((row) => ({
      controlAccountRole: row.obligationRoleRef,
      accountId: row.accountId,
      currency: row.currency,
      status: row.status,
      postedObligationCents: row.postedObligationCents,
      postedSettledNetCents: row.postedSettledNetCents,
      subledgerBalanceCents: row.expectedOutstandingCents,
      subledgerBalance: Number((row.expectedOutstandingCents / 100).toFixed(2)),
      booksControlBalanceCents: row.booksControlBalanceCents,
      varianceCents: row.varianceCents,
      evidence: row.obligations,
    }));

    res.json({
      asOfDate,
      ledgerId: Number(activeLedger.id),
      entityRef: req.accountingScope?.entityRef || null,
      currency: ledgerCurrency,
      moduleKey: 'entry.pay',
      moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
      reconciliationStatus: recon.status,
      balances,
      operationalMetrics: {
        payrollRunCount: Number(opRow?.cnt || 0),
        verifiedSameCurrencyGrossCents: verifiedGrossCents,
        currencyStatus: unknownCurrencyRunCount || currencyMismatchRunCount ? 'REVIEW_REQUIRED' : 'VERIFIED',
        unknownCurrencyRunCount,
        currencyMismatchRunCount,
        legacyUnreconciledRunIds: recon.legacyUnreconciledRunIds,
        unclassifiedObligationCount: recon.unclassifiedObligationCount,
        pendingPostingOperationCount: recon.pendingPostingOperationCount,
        pendingAcknowledgementOutboxCount: Number(pendingOutboxRow?.count || 0),
        pendingSettlementEventCount: recon.pendingSettlementEventRefs.length,
        disputedSettlementEventCount: recon.disputedSettlementEventRefs.length,
      },
    });
  });

  router.closeAll = () => {
    for (const entry of dbCache.values()) entry.closed = true;
    for (const [slug, timer] of acknowledgementWorkerTimers.entries()) {
      clearInterval(timer);
      acknowledgementWorkerTimers.delete(slug);
    }
    for (const { payrollDb } of dbCache.values()) {
      try {
        payrollDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
