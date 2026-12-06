/**
 * Express router for account reconciliations, supporting reconciliation
 * sessions, cleared-line updates, adjustment entries, statement imports,
 * completion, reopening, and cancellation.
 */

export function createReconciliationsRouter(deps) {
  const {
    express,
    ledger,
    reconciliation,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    statementJsonParser,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/reconciliations', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(reconciliation.listReconciliations(req.query.accountId, ledgerId));
  });

  router.post('/reconciliations', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const workspace = reconciliation.startOrUpdateReconciliation(req.body ?? {}, ledgerId, req.user);
    res.status(201).json(workspace);
  });

  router.get('/reconciliations/:id', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(reconciliation.getReconciliation(req.params.id, ledgerId));
  });

  router.patch(
    '/reconciliations/:id/lines',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const workspace = reconciliation.setReconciliationLines(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      res.json(workspace);
    }
  );

  router.post(
    '/reconciliations/:id/adjustments',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = reconciliation.postReconciliationAdjustment(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      res.status(201).json({
        ...result,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(result.workspace.reconciliation.ledgerId, req.user) } : {}),
      });
    }
  );

  router.post(
    '/reconciliations/:id/import',
    requireAuth,
    requirePermission('journal.create'),
    statementJsonParser,
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const body = req.body ?? {};
      const result = reconciliation.importAndMatchStatement(
        req.params.id,
        {
          content: body.content,
          dateFormat: body.dateFormat || req.user?.dateFormat || 'DMY',
          invertSign: body.invertSign,
          autoClear: body.autoClear !== false,
        },
        ledgerId,
        req.user
      );
      res.json(result);
    }
  );

  router.post(
    '/reconciliations/:id/complete',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const workspace = reconciliation.completeReconciliation(req.params.id, ledgerId, req.user);
      const rec = workspace.reconciliation;
      audit.record({
        actor: req.user,
        action: 'reconciliation.complete',
        targetType: 'account',
        targetId: rec.accountId,
        targetLabel: `${workspace.account.code} ${workspace.account.name}`,
        details: {
          reconciliationId: rec.id,
          statementDate: rec.statementDate,
          statementEndingBalanceCents: rec.statementEndingBalanceCents,
          clearedCount: workspace.summary.clearedCount,
        },
      });
      res.json({
        workspace,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(rec.ledgerId, req.user) } : {}),
      });
    }
  );

  router.post(
    '/reconciliations/:id/reopen',
    requireAuth,
    requirePermission('journal.void'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const workspace = reconciliation.reopenReconciliation(req.params.id, ledgerId, req.user);
      const rec = workspace.reconciliation;
      audit.record({
        actor: req.user,
        action: 'reconciliation.reopen',
        targetType: 'account',
        targetId: rec.accountId,
        targetLabel: `${workspace.account.code} ${workspace.account.name}`,
        details: {
          reconciliationId: rec.id,
          statementDate: rec.statementDate,
        },
      });
      res.json({
        workspace,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(rec.ledgerId, req.user) } : {}),
      });
    }
  );

  router.delete(
    '/reconciliations/:id',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = reconciliation.cancelReconciliation(req.params.id, ledgerId, req.user);
      res.json(result);
    }
  );

  return router;
}
