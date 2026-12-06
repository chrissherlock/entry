/**
 * Express router for ledger budget management, providing CRUD endpoints to list,
 * create, inspect, update, and delete budgets with optional state payloads.
 */

export function createBudgetsRouter(deps) {
  const {
    express,
    ledger,
    budgets,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/budgets', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({ budgets: budgets.listBudgets(getLedgerId(req)) });
  });

  router.post('/budgets', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const created = budgets.createBudget(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      ...created,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(created.budget.ledgerId, req.user) } : {}),
    });
  });

  router.get('/budgets/:id', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(budgets.getBudget(req.params.id, ledgerId));
  });

  router.put('/budgets/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const updated = budgets.updateBudget(req.params.id, req.body ?? {}, ledgerId, req.user);
    res.json({
      ...updated,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(updated.budget.ledgerId, req.user) } : {}),
    });
  });

  router.delete('/budgets/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = budgets.deleteBudget(req.params.id, ledgerId, req.user);
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
    });
  });

  return router;
}
