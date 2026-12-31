/**
 * Entry.Lease Express Sub-App (mounted at `/leases`, or runnable standalone).
 *
 * Uses its own isolated SQLite database (`<dataDir>/apps/leases/<slug>.db`),
 * automatically migrates legacy `novated_lease_*` rows losslessly on first
 * open, and reads GL account balances strictly through a read-only Entry
 * adapter without ever writing directly to Entry's ledger SQLite tables.
 */

import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import { createNovatedLease } from '../../src/models/finance/novated-lease.js';
import { estimateAtoMinimumResidual } from '../leasing/ato-residual.js';
import { openLeaseDatabase } from './db.js';
import { migrateLeasesFromEntryDb } from './migrate.js';
import { mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createLeaseApp({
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
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('leases', 'Entry.Lease')
    : (_req, _res, next) => next();

  function getLeaseContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir), 'apps', 'leases', `${slug}.db`);
      const leaseDb = openLeaseDatabase(dbPath);
      const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
      const migration = migrateLeasesFromEntryDb(sourceEntryDb, leaseDb);
      entry = { slug, leaseDb, migration };
      dbCache.set(slug, entry);
    }

    const entryLedger = resolveEntryLedger?.(req);
    const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
    const readOnlyLedgerAdapter = {
      resolveLedger(ledgerId) {
        return entryLedger ? entryLedger.resolveLedger(ledgerId) : { id: Number(ledgerId) || 1, name: 'Default' };
      },
      listAccounts(ledgerId) {
        return entryLedger ? entryLedger.listAccounts(ledgerId) : [];
      },
      getAccountLiveBalance(ledgerId, accountId) {
        if (!sourceEntryDb || !accountId) return null;
        const acc = sourceEntryDb
          .prepare('SELECT id, code, name, type, normal_balance AS normalBalance FROM accounts WHERE id = ? AND ledger_id = ?')
          .get(Number(accountId), Number(ledgerId));
        if (!acc) return null;
        const totals = sourceEntryDb
          .prepare(`
            SELECT COALESCE(SUM(jl.debit_cents), 0) AS dr, COALESCE(SUM(jl.credit_cents), 0) AS cr
            FROM journal_lines jl
            JOIN journal_entries je ON je.id = jl.entry_id
            WHERE je.ledger_id = ? AND jl.account_id = ?
          `)
          .get(Number(ledgerId), Number(accountId));
        const cents = acc.normalBalance === 'credit'
          ? Number(totals.cr || 0) - Number(totals.dr || 0)
          : Number(totals.dr || 0) - Number(totals.cr || 0);
        return {
          accountId: Number(acc.id),
          code: acc.code,
          name: acc.name,
          type: acc.type,
          balance: Math.round((cents / 100) * 100) / 100,
        };
      },
    };
    const service = createNovatedLease(entry.leaseDb, readOnlyLedgerAdapter);
    return { ...entry, service, ledger: readOnlyLedgerAdapter };
  }

  router.use(express.static(PUBLIC_DIR));

  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.use('/api/v1', requireAuth, checkAppAccess, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.lease',
    getDb: (req) => getLeaseContext(req).leaseDb,
    resolveAudit,
    getLedgerId,
  }));

  mountStandardModuleEndpoints(router, {
    appKey: 'leases',
    appName: 'Entry.Lease',
    getContext: getLeaseContext,
    getDb: (ctx) => ctx.leaseDb,
    defaults: { defaultProvider: 'SmartSalary', defaultPayFrequency: 'fortnightly', defaultFbtTreatment: 'statutory_fraction' },
    allowedKeys: ['defaultProvider', 'defaultPayFrequency', 'defaultFbtTreatment', 'erpBooksBaseUrl'],
    requireAuth,
    requirePermission,
  });

  router.get('/api/v1/status', (req, res) => {
    const ctx = getLeaseContext(req);
    res.json({
      app: 'Entry.Lease',
      systemSlug: ctx.slug,
      isolatedDatabase: true,
      migration: ctx.migration,
    });
  });

  router.get('/api/v1/ato-residual-estimate', requireAuth, (req, res) => {
    const result = estimateAtoMinimumResidual({
      leaseStartDate: req.query.leaseStart || req.query.leaseStartDate,
      leaseEndDate: req.query.leaseEnd || req.query.leaseEndDate,
      fbtBaseCost: req.query.fbtBaseCost !== undefined ? Number(req.query.fbtBaseCost) : 0,
      termYears: req.query.termYears ? Number(req.query.termYears) : null,
    });
    res.json(result);
  });

  const requireLeasesView = requireSubrole
    ? requireSubrole('leases:contract:viewer')
    : requirePermission('ledger.view');

  router.get('/api/v1/accounts', requireAuth, requireLeasesView, (req, res) => {
    const ctx = getLeaseContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({
      app: 'Entry.Lease',
      accounts: ctx.service.listPackagingAccounts(active.id, req.query.asOfDate || null),
    });
  });

  router.post('/api/v1/accounts', requireAuth, requirePermission('novated_leases.manage'), (req, res) => {
    const ctx = getLeaseContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const account = ctx.service.createPackagingAccount(active.id, req.body ?? {});
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'novated_lease.account_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${account.employeeName} · ${account.providerName}`,
      details: { app: 'Entry.Lease', accountId: account.id, payFrequency: account.payFrequency },
    });
    res.status(201).json({ account, accounts: ctx.service.listPackagingAccounts(active.id) });
  });

  router.post('/api/v1/accounts/:id/vehicles', requireAuth, requirePermission('novated_leases.manage'), (req, res) => {
    const ctx = getLeaseContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.createLease(active.id, req.params.id, req.body ?? {});
    const createdLease = result.account?.leases?.find((l) => l.id === result.leaseId);
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'novated_lease.vehicle_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: createdLease?.vehicleLabel || `Lease #${result.leaseId}`,
      details: { app: 'Entry.Lease', accountId: Number(req.params.id), leaseId: result.leaseId },
    });
    res.status(201).json(result);
  });

  router.patch(
    '/api/v1/accounts/:id/vehicles/:leaseId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.updateLease(active.id, req.params.id, req.params.leaseId, req.body ?? {});
      if (result.changes && Object.keys(result.changes).length > 0) {
        const audit = resolveAudit?.(req);
        audit?.record?.({
          actor: req.user,
          action: 'novated_lease.vehicle_update',
          targetType: 'system',
          targetId: active.id,
          targetLabel: result.lease?.vehicleLabel || `Lease #${req.params.leaseId}`,
          details: {
            app: 'Entry.Lease',
            accountId: Number(req.params.id),
            leaseId: Number(req.params.leaseId),
            changes: result.changes,
          },
        });
      }
      res.json(result);
    }
  );

  router.post(
    '/api/v1/accounts/:id/schedules',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.addScheduleItem(active.id, req.params.id, req.body ?? {});
      const audit = resolveAudit?.(req);
      for (const created of result.createdItems || []) {
        const diffDetails = {
          app: 'Entry.Lease',
          packagingAccountId: Number(req.params.id),
          vehicleId: created.vehicleId,
          scheduleId: created.id,
          requestId: req.requestId || '',
          after: {
            vehicleId: created.vehicleId,
            component: created.component,
            taxType: created.taxType,
            amountCents: created.amountCents,
            effectiveFrom: created.effectiveFrom,
            effectiveTo: created.effectiveTo,
          },
        };
        audit?.record?.({
          actor: req.user,
          action: 'novated_lease.schedule_create',
          targetType: 'system',
          targetId: active.id,
          targetLabel: `Deduction #${created.id} (${created.component})`,
          details: diffDetails,
        });
        req.ctx?.erpStore?.recordErpAudit?.(
          req.user || 'system',
          'leases.schedule.created',
          'lease_deduction_schedule',
          String(created.id),
          diffDetails
        );
      }
      res.status(201).json(result);
    }
  );

  router.patch(
    '/api/v1/accounts/:id/schedules/:scheduleId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.updateScheduleItem(
        active.id,
        req.params.id,
        req.params.scheduleId,
        req.body ?? {}
      );
      if (result.changes && Object.keys(result.changes).length > 0) {
        const audit = resolveAudit?.(req);
        const diffDetails = {
          app: 'Entry.Lease',
          packagingAccountId: Number(req.params.id),
          vehicleId: result.schedule?.vehicleId ?? null,
          scheduleId: Number(req.params.scheduleId),
          requestId: req.requestId || '',
          before: result.before,
          after: result.after,
          changes: result.changes,
        };
        audit?.record?.({
          actor: req.user,
          action: 'novated_lease.schedule_update',
          targetType: 'system',
          targetId: active.id,
          targetLabel: `Deduction #${req.params.scheduleId} (${result.schedule?.component || ''})`,
          details: diffDetails,
        });
        req.ctx?.erpStore?.recordErpAudit?.(
          req.user || 'system',
          'leases.schedule.updated',
          'lease_deduction_schedule',
          String(req.params.scheduleId),
          diffDetails
        );
      }
      res.json(result);
    }
  );

  router.delete(
    '/api/v1/accounts/:id/schedules/:scheduleId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.deleteScheduleItem(active.id, req.params.id, req.params.scheduleId);
      const audit = resolveAudit?.(req);
      const del = result.deletedItem || {};
      const diffDetails = {
        app: 'Entry.Lease',
        packagingAccountId: Number(req.params.id),
        vehicleId: del.vehicleId ?? null,
        scheduleId: Number(req.params.scheduleId),
        requestId: req.requestId || '',
        before: del,
      };
      audit?.record?.({
        actor: req.user,
        action: 'novated_lease.schedule_delete',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `Deduction #${req.params.scheduleId} (${del.component || ''})`,
        details: diffDetails,
      });
      req.ctx?.erpStore?.recordErpAudit?.(
        req.user || 'system',
        'leases.schedule.deleted',
        'lease_deduction_schedule',
        String(req.params.scheduleId),
        diffDetails
      );
      res.json(result);
    }
  );

  router.post(
    '/api/v1/accounts/:id/events',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.addEvent(active.id, req.params.id, req.body ?? {});
      res.status(201).json(result);
    }
  );

  router.post(
    '/api/v1/accounts/:id/vehicles/:leaseId/settle',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const ctx = getLeaseContext(req);
      const active = ctx.ledger.resolveLedger(getLedgerId(req));
      const result = ctx.service.recordTerminationSettlement(active.id, req.params.id, req.params.leaseId, req.body ?? {});
      res.json(result);
    }
  );

  router.get('/api/v1/accounts/:id/tax-report', requireAuth, requireLeasesView, (req, res) => {
    const ctx = getLeaseContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const data = ctx.service.getTaxSavingsReport(active.id, req.params.id, {
      periodType: req.query.periodType || 'fy',
      periodYear: req.query.periodYear ? Number(req.query.periodYear) : undefined,
      grossAnnualIncome: req.query.grossAnnualIncome ? Number(req.query.grossAnnualIncome) : 110000,
      includeMedicareLevy: req.query.includeMedicareLevy !== '0' && req.query.includeMedicareLevy !== 'false',
    });
    res.json(data);
  });

  router.closeAll = () => {
    for (const { leaseDb } of dbCache.values()) {
      try {
        leaseDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
