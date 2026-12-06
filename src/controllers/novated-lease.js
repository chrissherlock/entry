/**
 * Express router for Salary-Packaged Novated Leases & Tax Savings:
 * packaging accounts, multi-vehicle fleet management, write-off/early
 * termination settlements, effective-dated deduction schedules, confirmation
 * text parsing, pool reconciliation events, and Australian FY/FBT tax & GST
 * savings reports.
 */

export function createNovatedLeaseRouter(deps) {
  const {
    express,
    ledger,
    novatedLease,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  router.get('/novated-leases/accounts', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    res.json({
      accounts: novatedLease.listPackagingAccounts(active.id, req.query.asOfDate || null),
    });
  });

  router.post(
    '/novated-leases/accounts',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const account = novatedLease.createPackagingAccount(active.id, req.body ?? {});
      audit?.record?.({
        actor: req.user,
        action: 'novated_lease.account_create',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${account.employeeName} · ${account.providerName}`,
        details: { accountId: account.id, payFrequency: account.payFrequency },
      });
      res.status(201).json({
        account,
        accounts: novatedLease.listPackagingAccounts(active.id),
      });
    }
  );

  router.delete(
    '/novated-leases/accounts/:id',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.deletePackagingAccount(active.id, req.params.id);
      res.json({ ...result, accounts: novatedLease.listPackagingAccounts(active.id) });
    }
  );

  router.post(
    '/novated-leases/accounts/:id/vehicles',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.createLease(active.id, req.params.id, req.body ?? {});
      const createdLease = result.account?.leases?.find((l) => l.id === result.leaseId);
      audit?.record?.({
        actor: req.user,
        action: 'novated_lease.vehicle_create',
        targetType: 'system',
        targetId: active.id,
        targetLabel: createdLease?.vehicleLabel || `Lease #${result.leaseId}`,
        details: {
          accountId: Number(req.params.id),
          leaseId: result.leaseId,
          status: createdLease?.status || null,
          fbtTreatment: createdLease?.fbtTreatment || null,
        },
      });
      res.status(201).json(result);
    }
  );

  router.patch(
    '/novated-leases/accounts/:id/vehicles/:leaseId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.updateLease(active.id, req.params.id, req.params.leaseId, req.body ?? {});
      if (result.changes && Object.keys(result.changes).length > 0) {
        audit?.record?.({
          actor: req.user,
          action: 'novated_lease.vehicle_update',
          targetType: 'system',
          targetId: active.id,
          targetLabel: result.lease?.vehicleLabel || `Lease #${req.params.leaseId}`,
          details: {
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
    '/novated-leases/accounts/:id/vehicles/:leaseId/settlement',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.recordTerminationSettlement(
        active.id,
        req.params.id,
        req.params.leaseId,
        req.body ?? {}
      );
      audit?.record?.({
        actor: req.user,
        action: 'novated_lease.settlement',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `Lease #${req.params.leaseId} (${result.settlement.status})`,
        details: result.settlement,
      });
      res.json(result);
    }
  );

  router.delete(
    '/novated-leases/accounts/:id/vehicles/:leaseId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.deleteLease(active.id, req.params.id, req.params.leaseId);
      audit?.record?.({
        actor: req.user,
        action: 'novated_lease.vehicle_delete',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `Lease #${req.params.leaseId}`,
        details: {
          accountId: Number(req.params.id),
          leaseId: Number(req.params.leaseId),
        },
      });
      res.json(result);
    }
  );

  router.post(
    '/novated-leases/accounts/:id/schedules',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.addScheduleItem(active.id, req.params.id, req.body ?? {});
      res.status(201).json(result);
    }
  );

  router.post(
    '/novated-leases/accounts/:id/schedules/parse',
    requireAuth,
    requirePermission('ledger.view'),
    (req, res) => {
      const items = novatedLease.parseConfirmationReportText(req.body?.text || '');
      res.json({ items });
    }
  );

  router.delete(
    '/novated-leases/accounts/:id/schedules/:scheduleId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.deleteScheduleItem(active.id, req.params.id, req.params.scheduleId);
      res.json(result);
    }
  );

  router.post(
    '/novated-leases/accounts/:id/events',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.addEvent(active.id, req.params.id, req.body ?? {});
      res.status(201).json(result);
    }
  );

  router.delete(
    '/novated-leases/accounts/:id/events/:eventId',
    requireAuth,
    requirePermission('novated_leases.manage'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.deleteEvent(active.id, req.params.id, req.params.eventId);
      res.json(result);
    }
  );

  router.get(
    '/novated-leases/accounts/:id/tax-savings',
    requireAuth,
    requirePermission('ledger.view'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = novatedLease.getTaxSavingsReport(active.id, req.params.id, req.query ?? {});
      res.json(result);
    }
  );

  return router;
}
