export function createEnterpriseRouter(deps) {
  const {
    express,
    ledger,
    enterprise,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/enterprise/controls', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(enterprise.getControlsConfig(ledgerId));
  });

  router.put('/enterprise/controls', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const config = enterprise.updateControlsConfig(ledgerId, req.body ?? {}, req.user);
    const activeLedger = ledger.resolveLedger(config.ledgerId);
    audit.record({
      actor: req.user,
      action: 'enterprise.controls_update',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: activeLedger.name,
      details: config,
    });
    res.json(config);
  });

  router.get('/approvals', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({
      approvals: enterprise.listApprovalRequests(ledgerId, { status: req.query.status || null }),
    });
  });

  router.post('/approvals', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const request = enterprise.submitApprovalRequest(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      request,
      approvals: enterprise.listApprovalRequests(request.ledgerId),
    });
  });

  router.post('/approvals/:id/approve', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = enterprise.approveRequest(req.params.id, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(result.request.ledgerId);
    audit.record({
      actor: req.user,
      action: 'approval.approve',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · Approval #${result.request.id}`,
      details: {
        requestId: result.request.id,
        entityType: result.request.entityType,
        entityId: result.request.entityId,
        createdByUsername: result.request.createdByUsername,
      },
    });
    res.json({
      ...result,
      approvals: enterprise.listApprovalRequests(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.post('/approvals/:id/reject', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = enterprise.rejectRequest(req.params.id, req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(result.request.ledgerId);
    audit.record({
      actor: req.user,
      action: 'approval.reject',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · Approval #${result.request.id}`,
      details: {
        requestId: result.request.id,
        reason: result.request.rejectionReason,
      },
    });
    res.json({
      ...result,
      approvals: enterprise.listApprovalRequests(activeLedger.id),
    });
  });

  router.get('/inventory/items', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ items: enterprise.listInventoryItems(ledgerId) });
  });

  router.post('/inventory/items', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const item = enterprise.createInventoryItem(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      item,
      items: enterprise.listInventoryItems(item.ledgerId),
    });
  });

  router.post(
    '/inventory/items/:id/purchase',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = enterprise.recordInventoryPurchase(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(201).json({
        ...result,
        items: enterprise.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/inventory/items/:id/sale',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = enterprise.recordInventorySale(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(201).json({
        ...result,
        items: enterprise.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/inventory/items/:id/count',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = enterprise.recordPhysicalCount(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(result.journalEntry ? 201 : 200).json({
        ...result,
        items: enterprise.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.get('/payroll/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ runs: enterprise.listPayrollRuns(ledgerId, req.user) });
  });

  router.post('/payroll/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { run, journalEntry } = enterprise.createPayrollRun(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(run.ledgerId);
    audit.record({
      actor: req.user,
      action: 'payroll.run_post',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${run.payDate}`,
      details: {
        runId: run.id,
        employees: run.lines.length,
        totalGrossCents: run.totalGrossCents,
        totalNetPayCents: run.totalNetPayCents,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      run,
      journalEntry,
      runs: enterprise.listPayrollRuns(activeLedger.id, req.user),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  return router;
}
