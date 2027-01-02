/**
 * Express router for the Canonical Accounting Command & Posting Boundary (#18).
 */

import { SUPPORTED_ACCOUNTING_COMMAND_VERSIONS } from '../models/shared/compatibility.js';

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
    const body = req.body ?? {};
    const commandVersion = body.commandVersion !== undefined ? body.commandVersion : 1;
    if (
      typeof commandVersion !== 'number' ||
      !Number.isSafeInteger(commandVersion) ||
      commandVersion <= 0 ||
      !SUPPORTED_ACCOUNTING_COMMAND_VERSIONS.includes(commandVersion)
    ) {
      return res.status(400).json({
        error: `Unsupported accounting commandVersion "${body.commandVersion}". Supported versions: ${SUPPORTED_ACCOUNTING_COMMAND_VERSIONS.join(', ')}.`,
        code: 'UNSUPPORTED_COMMAND_VERSION',
      });
    }
    const ledgerId = getLedgerId(req);
    const outcome = accountingCommands.executeCommand(
      { ...body, commandVersion },
      ledgerId,
      req.user
    );
    res.status(201).json(outcome);
  });

  return router;
}
