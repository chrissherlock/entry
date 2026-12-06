/**
 * Express router for enterprise control settings and dual-duty approval workflows.
 * Exposes endpoints to read/update control configuration and submit, list,
 * approve, or reject pending approval requests with audit logging.
 */

export function createApprovalsRouter(deps) {
  const {
    express,
    ledger,
    approvals,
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
    res.json(approvals.getControlsConfig(ledgerId));
  });

  router.put('/enterprise/controls', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const config = approvals.updateControlsConfig(ledgerId, req.body ?? {}, req.user);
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
      approvals: approvals.listApprovalRequests(ledgerId, { status: req.query.status || null }),
    });
  });

  router.post('/approvals', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const request = approvals.submitApprovalRequest(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      request,
      approvals: approvals.listApprovalRequests(request.ledgerId),
    });
  });

  router.post('/approvals/:id/approve', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = approvals.approveRequest(req.params.id, ledgerId, req.user);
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
      approvals: approvals.listApprovalRequests(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.post('/approvals/:id/reject', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = approvals.rejectRequest(req.params.id, req.body ?? {}, ledgerId, req.user);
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
      approvals: approvals.listApprovalRequests(activeLedger.id),
    });
  });

  return router;
}
