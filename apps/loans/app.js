/**
 * Entry.Loan Express Sub-App (mounted at `/loans`, or runnable standalone).
 *
 * Uses its own isolated SQLite database (`<dataDir>/apps/loans/<slug>.db`),
 * automatically migrates legacy `loan_*` rows losslessly on first open, and
 * reads GL account balances/lines strictly read-only from Entry without ever
 * writing to Entry's ledger tables.
 */

import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import { createLoanAudit } from './loan-audit-service.js';
import { openLoanDatabase } from './db.js';
import { migrateLoansFromEntryDb } from './migrate.js';
import {
  auditLoanInterestCycle,
  computeTransferCorrectionImpact,
  simulateDebtPayoffStrategies,
} from './interest-engine.js';
import {
  LoanOutboxSecurityError,
  enqueueLoanOutboxEvent,
  dispatchLoanOutbox,
  getLoanControlBalances,
} from './outbox-dispatcher.js';
import { createCorporateLoanService, CorporateLoanError } from './corporate-debt-service.js';
import {
  addCovenantRule,
  evaluateFacilityCovenants,
  linkTrancheToHedge,
  getFixedVsFloatingExposure,
  registerCollateralLink,
  listCollateralLinks,
  remeasureForeignCurrencyTranche,
  computeBorrowingCostTaxWorkpaper,
  computeIntercompanyLoanElimination,
  simulateLoanRefinance,
  upsertBenchmarkRate,
  lookupBenchmarkRate,
  runFloatingRateResetBatch,
  runLoanPeriodEndBatch,
  getLoanCriticalDateAlerts,
  attachLoanDocument,
  listLoanDocuments,
} from './treasury-remediation-tools.js';
import {
  mountStandardModuleEndpoints,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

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
  requireSubrole,
  requireAppAccess,
  getLedgerId,
  inMemory = false,
  treasuryApp = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('loans', 'Entry.Loan')
    : (_req, _res, next) => next();

  function getLoanContext(req) {
    const slug = String(req?._forcedSlug || resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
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

  router.use('/api/v1', requireAuth, checkAppAccess, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.loan',
    getDb: (req) => getLoanContext(req).loanDb,
    resolveAudit,
    getLedgerId,
  }));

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

  const requireLoansView = requireSubrole
    ? requireSubrole('loans:facility:viewer')
    : requirePermission('ledger.view');

  router.get('/api/v1/facilities', requireAuth, requireLoansView, (req, res) => {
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

  // Layer 2: Micro-Cent Bank Interest Statement Audit (consuming Entry.Treasury daily cleared offset balances)
  router.post('/api/v1/audits/interest-cycle', requireAuth, (req, res) => {
    const ctx = getLoanContext(req);
    const b = req.body ?? {};
    let treasuryDailyBalances = Array.isArray(b.treasuryDailyBalances) ? b.treasuryDailyBalances : [];
    if (b.treasuryAccountId && treasuryApp && typeof treasuryApp.getTreasuryContextForSlug === 'function') {
      const slug = String(req?._forcedSlug || resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
      const tCtx = treasuryApp.getTreasuryContextForSlug(slug);
      const feed = tCtx.service.getDailyClearedBalanceFeed(b.treasuryAccountId, {
        fromDate: b.periodStart,
        toDate: b.periodEnd,
      });
      treasuryDailyBalances = feed.daily;
    }
    const audit = auditLoanInterestCycle({
      ...b,
      treasuryDailyBalances,
    });
    ctx.loanDb
      .prepare(`
        INSERT INTO loan_statement_audits (
          facility_id, period_start, period_end, calculated_interest_cents,
          bank_charged_cents, variance_cents, audit_status, treasury_account_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        Number(b.facilityId || 0),
        audit.periodStart,
        audit.periodEnd,
        audit.totalCalculatedInterestCents,
        audit.bankChargedCents,
        audit.varianceCents,
        audit.auditStatus,
        b.treasuryAccountId ? Number(b.treasuryAccountId) : null
      );
    res.status(201).json({ audit });
  });

  router.post('/api/v1/audits/transfer-impact', requireAuth, (req, res) => {
    res.json({ impact: computeTransferCorrectionImpact(req.body ?? {}) });
  });

  router.post('/api/v1/payoff-compare', requireAuth, (req, res) => {
    res.json({ comparison: simulateDebtPayoffStrategies(req.body ?? {}) });
  });

  // Privileged authorization guard for direct Loan outbox enqueue/dispatch (#248)
  const requireLoanOutboxPrivilege = (req, res, next) => {
    const user = req.user;
    if (!user || typeof user !== 'object') {
      return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    }
    const loanGrant = req.moduleGrants?.loans || user.moduleGrants?.loans || null;
    if (loanGrant) {
      const tier = String(loanGrant.operationalRole || 'none').toLowerCase();
      if (!['approver', 'owner'].includes(tier)) {
        return res.status(403).json({
          error: 'Privileged Entry.Loan approver or owner authority is required for direct outbox operations.',
          code: 'LOAN_OUTBOX_FORBIDDEN',
        });
      }
      return next();
    }
    const role = String(user.role || '').toLowerCase();
    const privilegedRoles = new Set(['owner', 'admin', 'controller']);
    if (!privilegedRoles.has(role)) {
      return res.status(403).json({
        error: 'Privileged Entry.Loan authority is required for direct outbox operations.',
        code: 'LOAN_OUTBOX_FORBIDDEN',
      });
    }
    return next();
  };

  router.post('/api/v1/outbox/enqueue', requireAuth, checkAppAccess, requireLoanOutboxPrivilege, (req, res) => {
    try {
      const ctx = getLoanContext(req);
      const body = req.body ?? {};
      const activeLedgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : null;
      if (
        Number.isSafeInteger(activeLedgerId) &&
        activeLedgerId > 0 &&
        body.ledgerId !== undefined &&
        body.ledgerId !== null &&
        Number(body.ledgerId) !== activeLedgerId
      ) {
        return res.status(403).json({
          error: 'Cross-ledger outbox enqueue is forbidden.',
          code: 'LOAN_OUTBOX_SCOPE_MISMATCH',
        });
      }
      const activeEntityId = req.user?.activeEntityId ? String(req.user.activeEntityId).trim() : null;
      if (
        activeEntityId &&
        body.entityId !== undefined &&
        body.entityId !== null &&
        String(body.entityId).trim() !== activeEntityId
      ) {
        return res.status(403).json({
          error: 'Cross-entity outbox enqueue is forbidden.',
          code: 'LOAN_OUTBOX_SCOPE_MISMATCH',
        });
      }
      const headerIdem = req.headers?.['idempotency-key'];
      const evt = enqueueLoanOutboxEvent(ctx.loanDb, {
        ...body,
        ledgerId: Number.isSafeInteger(activeLedgerId) && activeLedgerId > 0 ? activeLedgerId : (body.ledgerId ?? 1),
        entityId: activeEntityId || body.entityId || 'default',
        idempotencyKey: headerIdem || body.idempotencyKey || null,
        requireExplicitIdempotencyKey: true,
        enforceEventAllowlist: true,
        actor: req.user,
      });
      res.status(evt.idempotentReplay ? 200 : 201).json({ outboxEvent: evt });
    } catch (err) {
      if (err instanceof LoanOutboxSecurityError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      throw err;
    }
  });

  router.get('/api/v1/outbox', requireAuth, (req, res) => {
    const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
    if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      return res.status(403).json({ error: 'An authorized ledger context is required for Loan outbox recovery.', code: 'LOAN_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
    }
    const status = String(req.query.status || '').trim();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const rows = getLoanContext(req).loanDb.prepare(`
      SELECT * FROM loan_events_outbox
      WHERE ledger_id = ? AND (? = '' OR status = ?)
      ORDER BY id DESC LIMIT ?
    `).all(ledgerId, status, status, limit);
    res.json({ events: mapOutboxRecoveryRows(rows) });
  });

  router.post('/api/v1/outbox/dispatch', requireAuth, checkAppAccess, requireLoanOutboxPrivilege, async (req, res) => {
    try {
      const ctx = getLoanContext(req);
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {}; // Shared Books adapter owns reserved transport headers.
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await dispatchLoanOutbox(ctx.loanDb, {
        erpBooksBaseUrl: baseUrl,
        authHeaders,
        moduleGuid: req.headers['x-module-guid'] || req.body?.moduleGuid || null,
        limit: req.body?.limit || 25,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      throw err;
    }
  });

  // --- Entry.Loan Tier 1 Corporate Debt & AASB 9/101/7 Remediation Routes ---
  const handleCorpErr = (res, err) => {
    if (err instanceof CorporateLoanError) {
      return res.status(err.status).json({ error: err.message, code: err.code, details: err.details || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal corporate loan error' });
  };

  router.post('/api/v1/master-facilities', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const facility = svc.createMasterFacility(req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json({ facility });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/master-facilities/:id', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      res.json({ facility: svc.getMasterFacility(req.params.id) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.patch('/api/v1/master-facilities/:id/covenant-status', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const facility = svc.setFacilityCovenantStatus(req.params.id, req.body ?? {});
      res.json({ facility });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/tranches', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.drawTranche(req.params.id, req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/commitment-fee', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.accrueUndrawnCommitmentFee(req.params.id, req.body ?? {});
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/repay', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      res.json(svc.repayTranchePrincipal(req.params.id, req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/modifications', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.applyLoanModification(req.params.id, req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/reclassifications/run', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.reclassifyLoanLiabilities(req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/disclosures/statutory', requireAuth, (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      res.json(
        svc.getStatutoryDisclosurePack({
          fromDate: req.query.fromDate || undefined,
          toDate: req.query.toDate || undefined,
          entityId: req.query.entityId || 'default',
          ledgerId: req.query.ledgerId ? Number(req.query.ledgerId) : 1,
          leaseLiabilitiesCents: req.query.leaseLiabilitiesCents ? Number(req.query.leaseLiabilitiesCents) : 0,
          unrestrictedCashCents: req.query.unrestrictedCashCents ? Number(req.query.unrestrictedCashCents) : 0,
        })
      );
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/reconciliation/control-balances', requireAuth, (req, res) => {
    const ctx = getLoanContext(req);
    const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const moduleGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
    res.json(getLoanControlBalances(ctx.loanDb, { asOfDate, moduleGuid }));
  });

  // --- Entry.Loan Tier 2 & Phase 6 Treasury Remediation Endpoints (§4 & §6) ---
  router.post('/api/v1/master-facilities/:id/covenants', requireAuth, (req, res) => {
    try {
      res.status(201).json({ rule: addCovenantRule(getLoanContext(req).loanDb, req.params.id, req.body ?? {}) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/covenants/evaluate', requireAuth, (req, res) => {
    try {
      const cert = evaluateFacilityCovenants(getLoanContext(req).loanDb, req.params.id, {
        ...(req.body ?? {}),
        actor: req.user?.username || 'system',
      });
      res.status(201).json({ certificate: cert });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/hedges', requireAuth, (req, res) => {
    try {
      res.status(201).json({ hedge: linkTrancheToHedge(getLoanContext(req).loanDb, req.params.id, req.body ?? {}) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/analytics/rate-exposure', requireAuth, (req, res) => {
    try {
      res.json(getFixedVsFloatingExposure(getLoanContext(req).loanDb));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/collateral', requireAuth, (req, res) => {
    try {
      res.status(201).json({ collateral: registerCollateralLink(getLoanContext(req).loanDb, req.params.id, req.body ?? {}) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/master-facilities/:id/collateral', requireAuth, (req, res) => {
    try {
      res.json({ collateral: listCollateralLinks(getLoanContext(req).loanDb, req.params.id) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/fx-remeasure', requireAuth, (req, res) => {
    try {
      res.json(remeasureForeignCurrencyTranche(getLoanContext(req).loanDb, req.params.id, req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/reconciliations/tax-borrowing-costs', requireAuth, (req, res) => {
    try {
      res.json(
        computeBorrowingCostTaxWorkpaper(getLoanContext(req).loanDb, {
          periodMonths: req.query.periodMonths ? Number(req.query.periodMonths) : 12,
          taxRate: req.query.taxRate ? Number(req.query.taxRate) : 0.30,
        })
      );
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/reconciliations/intercompany-elimination', requireAuth, (req, res) => {
    try {
      res.json(computeIntercompanyLoanElimination(req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/simulator/refinance', requireAuth, (req, res) => {
    try {
      res.json(simulateLoanRefinance(req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/benchmark-rates', requireAuth, (req, res) => {
    try {
      res.status(201).json({ rate: upsertBenchmarkRate(getLoanContext(req).loanDb, req.body ?? {}) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/benchmark-rates/lookup', requireAuth, (req, res) => {
    try {
      res.json({
        rate: lookupBenchmarkRate(getLoanContext(req).loanDb, {
          benchmarkCode: req.query.benchmarkCode || 'BBSW',
          currency: req.query.currency || 'AUD',
          tenorMonths: req.query.tenorMonths ? Number(req.query.tenorMonths) : 3,
          asOfDate: req.query.asOfDate || undefined,
        }),
      });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/batch/rate-reset', requireAuth, (req, res) => {
    try {
      res.json(runFloatingRateResetBatch(getLoanContext(req).loanDb, req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/period-end/run-batch', requireAuth, (req, res) => {
    try {
      const loanDb = getLoanContext(req).loanDb;
      const corpSvc = createCorporateLoanService(loanDb);
      const result = runLoanPeriodEndBatch(loanDb, corpSvc, {
        ...(req.body ?? {}),
        actor: { userId: req.user?.username || 'system' },
      });
      res.status(result.dryRun ? 200 : 201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/alerts/critical-dates', requireAuth, (req, res) => {
    try {
      res.json(
        getLoanCriticalDateAlerts(getLoanContext(req).loanDb, {
          asOfDate: req.query.asOfDate || undefined,
          horizonMonths: req.query.horizonMonths ? Number(req.query.horizonMonths) : 12,
        })
      );
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/documents', requireAuth, (req, res) => {
    try {
      res.status(201).json({
        document: attachLoanDocument(getLoanContext(req).loanDb, req.params.id, {
          ...(req.body ?? {}),
          uploadedBy: req.user?.username || 'system',
        }),
      });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/master-facilities/:id/documents', requireAuth, (req, res) => {
    try {
      res.json({ documents: listLoanDocuments(getLoanContext(req).loanDb, req.params.id) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.getControlBalancesForSlug = (slug, { asOfDate, moduleGuid = null } = {}) => {
    const ctx = getLoanContext({ _forcedSlug: slug });
    return getLoanControlBalances(ctx.loanDb, { asOfDate, moduleGuid });
  };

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
