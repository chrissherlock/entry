/**
 * Express router for the Canonical Accounting Command & Posting Boundary (#18).
 */

export function createAccountingCommandsRouter(deps) {
  const { express, accountingCommands, requireAuth, requirePermission, getLedgerId } = deps;
  const router = express.Router();
  const requireLedgerView =
    typeof requirePermission === 'function'
      ? requirePermission('ledger.view')
      : (_req, _res, next) => next();

  router.get('/accounting/commands/contracts', requireAuth, (_req, res) => {
    res.json({ contracts: accountingCommands.listContracts() });
  });

  router.get('/accounting/commands', requireAuth, requireLedgerView, (req, res) => {
    const ledgerId = getLedgerId(req);
    const commands = accountingCommands.listCommands(ledgerId, {
      sourceSystem: req.query.sourceSystem || '',
      externalReference: req.query.externalReference || '',
      limit: req.query.limit || 50,
    });
    res.json({ commands });
  });

  router.post('/accounting/commands', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const outcome = accountingCommands.executeCommand(req.body ?? {}, ledgerId, req.user);
    res.status(201).json(outcome);
  });

  return router;
}
