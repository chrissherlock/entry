/**
 * Entry.Loan Express Sub-App (mounted at `/loans`, or runnable standalone).
 *
 * Uses its own isolated SQLite database (`<dataDir>/apps/loans/<slug>.db`),
 * automatically migrates legacy `loan_*` rows losslessly on first open, and
 * reads GL account balances/lines strictly read-only from Entry without ever
 * writing to Entry's ledger tables.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLoanAudit } from '../../src/models/finance/loan-audit.js';
import { openLoanDatabase } from './db.js';
import { migrateLoansFromEntryDb } from './migrate.js';
import { mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createLoanApp({
  express,
  dataDir,
  resolveSystemSlug,
  resolveSourceEntryDb,
  resolveEntryLedger,
  resolveAudit,
  requireAuth,
  requirePermission,
  requireAppAccess,
  getLedgerId,
  inMemory = false,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('loans', 'Entry.Loan')
    : (_req, _res, next) => next();

  function getLoanContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir), 'apps', 'loans', `${slug}.db`);
      const loanDb = openLoanDatabase(dbPath);
      const migration = migrateLoansFromEntryDb(sourceEntryDb, loanDb);
      entry = { slug, loanDb, migration };
      dbCache.set(slug, entry);
    }

    const entryLedger = resolveEntryLedger?.(req);
    const readOnlyLedgerAdapter = {
      resolveLedger(ledgerId) {
        return entryLedger ? entryLedger.resolveLedger(ledgerId) : { id: Number(ledgerId) || 1, name: 'Default' };
      },
      listAccounts(ledgerId) {
        return entryLedger ? entryLedger.listAccounts(ledgerId) : [];
      },
    };
    const service = createLoanAudit(entry.loanDb, readOnlyLedgerAdapter, { entryDb: sourceEntryDb });
    return { ...entry, service, ledger: readOnlyLedgerAdapter };
  }

  router.use(express.static(PUBLIC_DIR));

  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.use('/api/v1', requireAuth, checkAppAccess);

  mountStandardModuleEndpoints(router, {
    appKey: 'loans',
    appName: 'Entry.Loan',
    getContext: getLoanContext,
    getDb: (ctx) => ctx.loanDb,
    defaults: { defaultDayCountBasis: '365', defaultCutoffMode: 'same_day', defaultVarianceToleranceCents: 2 },
    allowedKeys: ['defaultDayCountBasis', 'defaultCutoffMode', 'defaultVarianceToleranceCents', 'erpBooksBaseUrl'],
    requireAuth,
    requirePermission,
  });

  router.get('/api/v1/status', (req, res) => {
    const ctx = getLoanContext(req);
    res.json({
      app: 'Entry.Loan',
      systemSlug: ctx.slug,
      isolatedDatabase: true,
      migration: ctx.migration,
    });
  });

  router.get('/api/v1/facilities', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({
      app: 'Entry.Loan',
      facilities: ctx.service.listFacilities(active.id),
    });
  });

  router.post('/api/v1/facilities', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const facility = ctx.service.createFacility(active.id, req.body ?? {});
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'loan_audit.facility_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: facility.name,
      details: { app: 'Entry.Loan', facilityId: facility.id },
    });
    res.status(201).json({ facility, facilities: ctx.service.listFacilities(active.id) });
  });

  router.post('/api/v1/facilities/:id/rates', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const facility = ctx.service.addRatePeriod(active.id, req.params.id, req.body ?? {});
    res.status(201).json({ facility });
  });

  router.post('/api/v1/facilities/:id/offsets', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const facility = ctx.service.addOffsetLink(active.id, req.params.id, req.body ?? {});
    res.status(201).json({ facility });
  });

  router.post('/api/v1/facilities/:id/recompute', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.computeSchedule(active.id, req.params.id, {
      startDate: req.body?.startDate,
      endDate: req.body?.endDate,
      persist: req.body?.persist !== false,
      overrides: req.body?.overrides || null,
    });
    res.json(result);
  });

  router.post('/api/v1/facilities/:id/statements', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    const ctx = getLoanContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.recordStatementAndReconcile(active.id, req.params.id, req.body ?? {});
    res.status(201).json(result);
  });

  router.closeAll = () => {
    for (const { loanDb } of dbCache.values()) {
      try {
        loanDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
