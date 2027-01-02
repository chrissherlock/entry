/**
 * Entry.Loan Express Sub-App (mounted at `/loans`, or runnable standalone).
 *
 * Uses its own isolated SQLite database (`<dataDir>/apps/loans/<slug>.db`),
 * automatically migrates legacy `loan_*` rows losslessly on first open, and
 * reads GL account balances/lines strictly read-only from Entry without ever
 * writing to Entry's ledger tables.
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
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
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { createCorporateLoanService, CorporateLoanError } from './corporate-debt-service.js';
import { fetchInvestmentsInstrument, LoanInvestmentsApiError } from './investments-api-client.js';
import { listHedgeLinks, unlinkHedgeLink, refreshHedgeInstrumentLink, reconcileHedgeInstrumentLinks } from './hedge-and-collateral.js';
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
import {
  fetchTreasuryDailyBalances,
  LoanTreasuryFeedError,
} from './treasury-api-client.js';
import {
  fetchLoanBooksData,
  LoanBooksApiError,
} from './books-api-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createLoanApp({
  express,
  dataDir,
  resolveSystemSlug,
  resolveSourceEntryDb,
  resolveAudit,
  requireAuth,
  requirePermission,
  requireSubrole,
  requireAppAccess,
  requireCapabilityNode = null,
  getLedgerId,
  resolveModuleGuid = null,
  fetchImpl = globalThis.fetch,
  inMemory = false,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('loans', 'Entry.Loan')
    : (_req, _res, next) => next();

  function resolveLoanEntityId(req) {
    return String(
      req?.identityContext?.tenantErpGuid ||
        req?.user?.activeEntityId ||
        req?.headers?.['x-entity-id'] ||
        req?.system?.erpGuid ||
        req?._forcedSlug ||
        resolveSystemSlug?.(req) ||
        'default'
    ).trim() || 'default';
  }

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

    const booksData = req.loanBooks || null;
    const ledgerByBook = new Map(
      (booksData?.ledgers || []).map((row) => [Number(row.id), row])
    );
    const readOnlyLedgerAdapter = {
      resolveLedger(ledgerId) {
        if (booksData) {
          const resolved = ledgerByBook.get(Number(ledgerId));
          if (!resolved) {
            const err = new Error(`Ledger #${ledgerId} was not found through the Books API.`);
            err.status = 404;
            throw err;
          }
          return resolved;
        }
        return { id: Number(ledgerId) || 1, name: 'Default' };
      },
      listAccounts() {
        return booksData?.accounts || [];
      },
    };
    const service = createLoanAudit(entry.loanDb, readOnlyLedgerAdapter, {
      accounts: booksData ? booksData.accounts : null,
      journalEntries: booksData ? booksData.journalEntries : null,
    });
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
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.loan', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.use('/api/v1', async (req, res, next) => {
    const path = String(req.path || '');
    if (!/^(?:\/api\/v1)?\/facilities(?:\/|$)/.test(path)) return next();
    try {
      const ledgerId = Number(getLedgerId(req));
      req.loanBooks = await fetchLoanBooksData({ req, ledgerId, fetchImpl });
      return next();
    } catch (err) {
      if (err instanceof LoanBooksApiError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return res.status(Number.isInteger(err?.status) ? err.status : 500).json({
        error: err?.message || 'Loan Books API hydration failed.',
      });
    }
  });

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
    const facility = ctx.service.createFacility(active.id, {
      ...(req.body ?? {}),
      entityId: resolveLoanEntityId(req),
    });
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

  // Layer 2: Micro-Cent Bank Interest Statement Audit (consuming Entry.Treasury daily cleared offset balances over HTTP)
  router.post(
    '/api/v1/audits/interest-cycle',
    requireAuth,
    requirePermission('loan_audit.manage'),
    async (req, res) => {
    try {
      const ctx = getLoanContext(req);
      const b = req.body ?? {};
      if (Object.prototype.hasOwnProperty.call(b, 'treasuryDailyBalances')) {
        return res.status(400).json({
          error: 'Caller-supplied treasuryDailyBalances are forbidden. Loan reads cleared balances only through the published Entry.Treasury API.',
          code: 'TREASURY_BODY_BALANCES_FORBIDDEN',
        });
      }
      const activeLedgerId = Number(getLedgerId(req));
      const activeLedger = ctx.ledger.resolveLedger(activeLedgerId);
      const facilityId = Number(b.facilityId);
      if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
        return res.status(400).json({ error: 'A valid loan facilityId is required.', code: 'LOAN_FACILITY_REQUIRED' });
      }
      const facility = ctx.service.getFacility(activeLedger.id, facilityId);
      const periodStart = String(b.periodStart || '').slice(0, 10);
      const periodEnd = String(b.periodEnd || '').slice(0, 10);
      const activeLinks = (facility.offsetLinks || []).filter((link) => {
        const fromOk = !link.activeFrom || link.activeFrom <= periodStart;
        const toOk = !link.activeTo || link.activeTo >= periodEnd;
        return fromOk && toOk;
      });
      const link = activeLinks.find((item) => item.isPrimary) || activeLinks[0] || null;
      if (!link) {
        return res.status(422).json({
          error: 'The Loan facility has no active offset account link for the requested period.',
          code: 'LOAN_OFFSET_LINK_REQUIRED',
        });
      }
      const treasuryAccountId = Number(b.treasuryAccountId);
      if (!Number.isSafeInteger(treasuryAccountId) || treasuryAccountId <= 0) {
        return res.status(400).json({
          error: 'A valid treasuryAccountId is required to query Entry.Treasury.',
          code: 'TREASURY_ACCOUNT_REQUIRED',
        });
      }
      const entityId = resolveLoanEntityId(req);
      const moduleGuid = resolveModuleGuid?.(req, 'loans') || '';
      const feed = await fetchTreasuryDailyBalances({
        req,
        accountId: treasuryAccountId,
        fromDate: periodStart,
        toDate: periodEnd,
        glAccountId: link.offsetAccountId,
        ledgerId: activeLedger.id,
        entityId,
        facilityId,
        moduleGuid,
        fetchImpl,
      });
      const ledgerCurrency = String(activeLedger.currency || '').trim().toUpperCase();
      const feedCurrency = String(feed.currency || '').trim().toUpperCase();
      if (ledgerCurrency && feedCurrency && ledgerCurrency !== feedCurrency) {
        return res.status(409).json({
          error: 'Entry.Treasury account currency does not match the Loan ledger currency.',
          code: 'TREASURY_FEED_CURRENCY_MISMATCH',
        });
      }
      const treasuryDailyBalances = feed.daily;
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
    res.status(201).json({ audit, treasuryFeed: { accountId: feed.accountId, glAccountId: feed.glAccountId ?? null, fromDate: feed.fromDate, toDate: feed.toDate } });
    } catch (err) {
      if (err instanceof LoanTreasuryFeedError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      if (Number.isInteger(err?.status) && err?.message) {
        return res.status(err.status).json({ error: err.message });
      }
      return res.status(500).json({ error: err?.message || 'Internal loan interest audit error' });
    }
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

  router.post('/api/v1/master-facilities', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const facility = svc.createMasterFacility(req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json({ facility });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/master-facilities/:id', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      res.json({ facility: svc.getMasterFacility(req.params.id) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.patch('/api/v1/master-facilities/:id/covenant-status', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const facility = svc.setFacilityCovenantStatus(req.params.id, req.body ?? {});
      res.json({ facility });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/tranches', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.drawTranche(req.params.id, req.body ?? {}, { userId: req.user?.username || 'system' });
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/master-facilities/:id/commitment-fee', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.accrueUndrawnCommitmentFee(req.params.id, req.body ?? {});
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/repay', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      res.json(svc.repayTranchePrincipal(req.params.id, req.body ?? {}));
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/tranches/:id/modifications', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const idem = String(req.headers?.['idempotency-key'] || req.body?.operationKey || '').trim();
      if (idem.length < 6) {
        return res.status(400).json({ error: 'A stable Idempotency-Key header or operationKey of at least 6 characters is required.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
      }
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.applyLoanModification(req.params.id, { ...(req.body ?? {}), operationKey: idem }, { userId: req.user?.username || 'system', approvedBy: req.body?.approvedBy || null });
      res.status(201).json(result);
    } catch (err) { handleCorpErr(res, err); }
  });

  router.post('/api/v1/reclassifications/run', requireAuth, requirePermission('loan_audit.manage'), (req, res) => {
    try {
      const idem = String(req.headers?.['idempotency-key'] || req.body?.operationKey || '').trim();
      if (idem.length < 6) {
        return res.status(400).json({ error: 'A stable Idempotency-Key header or operationKey of at least 6 characters is required.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
      }
      const svc = createCorporateLoanService(getLoanContext(req).loanDb);
      const result = svc.reclassifyLoanLiabilities({ ...(req.body ?? {}), operationKey: idem }, { userId: req.user?.username || 'system' });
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
    try {
      const ctx = getLoanContext(req);
      const ledgerId = Number(getLedgerId(req));
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required.', code: 'LEDGER_CONTEXT_REQUIRED' });
      }
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const moduleGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
      const entityId = resolveLoanEntityId(req);
      res.json(getLoanControlBalances(ctx.loanDb, { asOfDate, moduleGuid, ledgerId, entityId }));
    } catch (err) {
      if (err instanceof LoanOutboxSecurityError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      return res.status(Number.isInteger(err?.status) ? err.status : 500).json({ error: err?.message || 'Loan control balance query failed.' });
    }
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

  function loanHedgeBookId(req) {
    return String(resolveSystemSlug?.(req) || req.system?.slug || req._forcedSlug || resolveLoanEntityId(req) || 'default').trim() || 'default';
  }

  async function readHedgeInstrument(req, instrumentId, bookId) {
    return fetchInvestmentsInstrument({
      req,
      instrumentId,
      bookId,
      entityId: bookId,
      ledgerId: Number(getLedgerId(req)) || 1,
      moduleGuid: resolveModuleGuid?.(req, 'loans') || '',
      fetchImpl,
    });
  }

  router.post('/api/v1/tranches/:id/hedges', requireAuth, async (req, res) => {
    try {
      const b = req.body ?? {};
      if (!Number.isSafeInteger(Number(b.investmentsInstrumentId)) || Number(b.investmentsInstrumentId) <= 0) {
        return res.status(400).json({ error: 'investmentsInstrumentId is required.', code: 'INVESTMENTS_INSTRUMENT_ID_REQUIRED' });
      }
      const idem = String(req.headers['idempotency-key'] || b.operationKey || '').trim();
      if (idem.length < 6) return res.status(400).json({ error: 'A stable Idempotency-Key or operationKey is required.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
      const bookId = loanHedgeBookId(req);
      const instrument = await readHedgeInstrument(req, b.investmentsInstrumentId, bookId);
      const hedge = linkTrancheToHedge(getLoanContext(req).loanDb, req.params.id, {
        ...b,
        operationKey: idem,
        hedgeInstrumentRef: b.hedgeInstrumentRef || instrument.ticker,
        instrumentSnapshot: instrument,
        bookId,
        effectiveDate: b.effectiveDate || null,
        actor: req.user?.username || null,
        correlationId: req.headers['x-correlation-id'] || req.requestId || null,
      });
      res.status(201).json({ hedge });
    } catch (err) {
      if (err instanceof LoanInvestmentsApiError) return res.status(err.status).json({ error: err.message, code: err.code });
      handleCorpErr(res, err);
    }
  });

  router.post('/api/v1/tranches/:id/hedges/:hedgeId/refresh', requireAuth, async (req, res) => {
    try {
      const db = getLoanContext(req).loanDb;
      const links = listHedgeLinks(db, req.params.id);
      const link = links.find((item) => item.id === Number(req.params.hedgeId));
      if (!link) return res.status(404).json({ error: 'Loan hedge link not found.', code: 'HEDGE_LINK_NOT_FOUND' });
      const bookId = loanHedgeBookId(req);
      const instrument = await readHedgeInstrument(req, link.investmentsInstrumentId, bookId);
      const hedge = refreshHedgeInstrumentLink(db, link.id, instrument, { asOfDate: req.body?.effectiveDate || null });
      res.json({ hedge });
    } catch (err) {
      if (err instanceof LoanInvestmentsApiError) return res.status(err.status).json({ error: err.message, code: err.code });
      handleCorpErr(res, err);
    }
  });

  router.post('/api/v1/tranches/:id/hedges/:hedgeId/unlink', requireAuth, (req, res) => {
    try {
      const db = getLoanContext(req).loanDb;
      const links = listHedgeLinks(db, req.params.id);
      if (!links.some((item) => item.id === Number(req.params.hedgeId))) {
        return res.status(404).json({ error: 'Loan hedge link not found.', code: 'HEDGE_LINK_NOT_FOUND' });
      }
      res.json({ hedge: unlinkHedgeLink(db, req.params.hedgeId, { actor: req.user?.username || null }) });
    } catch (err) { handleCorpErr(res, err); }
  });

  router.get('/api/v1/reconciliations/hedge-instruments', requireAuth, async (req, res) => {
    try {
      const db = getLoanContext(req).loanDb;
      const bookId = loanHedgeBookId(req);
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const activeLinks = listHedgeLinks(db).filter((item) => item.linkStatus === 'ACTIVE' && item.investmentsInstrumentId);
      const currentInstruments = new Map();
      for (const link of activeLinks) {
        try {
          currentInstruments.set(link.investmentsInstrumentId, await readHedgeInstrument(req, link.investmentsInstrumentId, bookId));
        } catch {
          currentInstruments.set(link.investmentsInstrumentId, null);
        }
      }
      res.json(reconcileHedgeInstrumentLinks(db, { asOfDate, currentInstruments }));
    } catch (err) {
      if (err instanceof LoanInvestmentsApiError) return res.status(err.status).json({ error: err.message, code: err.code });
      handleCorpErr(res, err);
    }
  });

  router.get('/api/v1/analytics/rate-exposure', requireAuth, (req, res) => {
    try {
      res.json(getFixedVsFloatingExposure(getLoanContext(req).loanDb, { asOfDate: req.query.asOf || undefined }));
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

  router.getControlBalancesForSlug = (slug, { asOfDate, moduleGuid = null, ledgerId = 1, entityId = 'default' } = {}) => {
    const ctx = getLoanContext({ _forcedSlug: slug });
    return getLoanControlBalances(ctx.loanDb, { asOfDate, moduleGuid, ledgerId, entityId });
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
