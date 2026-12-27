/**
 * Entry.Pay Express Sub-App (mounted at `/payroll`, or runnable standalone).
 *
 * Owns operational payroll runs and employee pay lines in its isolated SQLite
 * database (`<dataDir>/apps/payroll/<slug>.db`), migrates legacy payroll rows
 * losslessly on first open, and delegates all financial postings (wages,
 * PAYG withholding, employer super, net pay disbursement) to Entry's
 * authoritative ledger.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPayroll, parsePayrollCsv } from './payroll-service.js';
import { openPayrollDatabase } from './db.js';
import { calculateEmployeePayLine, validatePayRunTransition, PayrollEngineError } from './gross-to-net.js';
import { migratePayrollFromEntryDb } from './migrate.js';
import { dispatchPayrollAcknowledgementOutbox } from './acknowledgement-dispatcher.js';
import { mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

function normalizeReconciliationDate(value) {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const error = new Error('The asOf parameter must be a valid YYYY-MM-DD date.');
    error.status = 400;
    error.code = 'INVALID_RECONCILIATION_DATE';
    throw error;
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    const error = new Error('The asOf parameter must be a valid YYYY-MM-DD date.');
    error.status = 400;
    error.code = 'INVALID_RECONCILIATION_DATE';
    throw error;
  }
  return date;
}

function tableExists(db, tableName) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName));
}

/**
 * Payroll currently has no obligation-level balance and settlement subledger.
 * Until that source exists, expose operational posting facts separately and
 * explicitly mark the Books control-account reconciliation unavailable.
 */
export function buildPayrollControlBalanceReconciliation(payrollDb, {
  ledgerId,
  asOfDate,
} = {}) {
  const date = normalizeReconciliationDate(asOfDate);
  const id = Number(ledgerId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const error = new Error('A valid active ledger ID is required for Payroll reconciliation.');
    error.status = 400;
    error.code = 'INVALID_RECONCILIATION_LEDGER';
    throw error;
  }

  const runs = payrollDb.prepare(`
    SELECT
      COUNT(*) AS persistedRunCount,
      SUM(CASE WHEN journal_entry_id IS NOT NULL THEN 1 ELSE 0 END) AS journalLinkedRunCount,
      SUM(CASE WHEN journal_entry_id IS NULL THEN 1 ELSE 0 END) AS missingJournalIdentityRunCount,
      COALESCE(SUM(total_gross_cents), 0) AS grossPayrollCents
    FROM payroll_runs
    WHERE ledger_id = ? AND pay_date <= ?
  `).get(id, date);

  const pendingBooksPostingOperationCount = tableExists(payrollDb, 'payroll_posting_operations')
    ? Number(payrollDb.prepare(
      "SELECT COUNT(*) AS count FROM payroll_posting_operations WHERE ledger_id = ? AND status = 'PENDING_BOOKS'"
    ).get(id).count)
    : null;
  const unresolvedLeasingAcknowledgementCount = tableExists(payrollDb, 'payroll_acknowledgement_outbox')
    ? Number(payrollDb.prepare(
      "SELECT COUNT(*) AS count FROM payroll_acknowledgement_outbox WHERE ledger_id = ? AND status != 'posted'"
    ).get(id).count)
    : null;

  return {
    reconciliationStatus: 'UNAVAILABLE',
    moduleKey: 'entry.pay',
    scope: {
      ledgerId: id,
      entityId: null,
      entityScopeStatus: 'NOT_PERSISTED_ON_PAYROLL_RUN',
      currency: null,
      currencyStatus: 'NOT_PERSISTED_ON_LEGACY_PAYROLL_RUN',
      asOfDate: date,
    },
    balances: [],
    operationalSummary: {
      persistedRunCount: Number(runs.persistedRunCount || 0),
      journalLinkedRunCount: Number(runs.journalLinkedRunCount || 0),
      missingJournalIdentityRunCount: Number(runs.missingJournalIdentityRunCount || 0),
      grossPayrollCents: Number(runs.grossPayrollCents || 0),
      grossPayrollMeaning: 'Cumulative gross payroll for persisted runs; not a GL or control-account balance.',
      pendingBooksPostingOperationCount,
      unresolvedLeasingAcknowledgementCount,
      leasingAcknowledgementMeaning: 'Operational Payroll-to-Leasing notification delivery only; not evidence of payroll liability settlement.',
    },
    unavailableReasons: [
      'Payroll does not yet persist obligation-level subledger balances linked to the corresponding Books journal lines and confirmed settlement events.',
      'Legacy payroll run records do not carry authoritative entity and currency identities required for a scoped control-account tie-out.',
    ],
  };
}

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
  getLedgerId,
  inMemory = false,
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

  function ensureAcknowledgementWorker(ctx, leasingBaseUrl) {
    if (!leasingBaseUrl || acknowledgementWorkerTimers.has(ctx.slug)) return;
    const timer = setInterval(() => {
      void dispatchPayrollAcknowledgementOutbox(ctx.payrollDb, { leasingBaseUrl }).catch(() => {});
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
      entry = { slug, payrollDb, migration };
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

  router.use('/api/v1', requireAuth, checkAppAccess);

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
    const result = ctx.service.createPayrollRunFromCalculationBatch({
      calculationBatchId: req.params.id,
      idempotencyKey,
      entityId: req.context?.activeEntityId || 'default',
    }, active.id, req.user);
    // Best-effort immediate delivery. The durable outbox remains authoritative;
    // the dispatch endpoint and expired-lease recovery handle retries.
    const leasingBaseUrl = resolveLeasingDeliveryBaseUrl(req);
    if (leasingBaseUrl) {
      ensureAcknowledgementWorker(ctx, leasingBaseUrl);
      void dispatchPayrollAcknowledgementOutbox(ctx.payrollDb, { leasingBaseUrl }).catch(() => {});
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

  router.get('/api/v1/reconciliation/control-balances', requireAuth, (req, res) => {
    try {
      const ctx = getPayrollContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const asOfDate = req.query.asOf || new Date().toISOString().slice(0, 10);
      return res.json(buildPayrollControlBalanceReconciliation(ctx.payrollDb, {
        ledgerId: active.id,
        asOfDate,
      }));
    } catch (error) {
      const status = Number(error?.status || 500);
      return res.status(status).json({
        error: status === 400
          ? error?.message || 'Invalid Payroll reconciliation request.'
          : 'Unable to produce Payroll reconciliation status.',
        code: error?.code || 'PAYROLL_RECONCILIATION_FAILED',
      });
    }
  });

  router.closeAll = () => {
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
