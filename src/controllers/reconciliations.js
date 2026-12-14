/**
 * Express router for account reconciliations, supporting reconciliation
 * sessions, cleared-line updates, adjustment entries, statement imports,
 * bank categorization rules, automatic inter-account transfer pairing,
 * completion, reopening, and cancellation.
 */

import {
  listBankRules,
  createBankRule,
  updateBankRule,
  deleteBankRule,
  categorizeStatementLines,
} from '../models/ledger/bank-rules.js';

export function createReconciliationsRouter(deps) {
  const {
    express,
    ledger,
    reconciliation,
    audit,
    resolveDb,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    statementJsonParser,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  // --- Bank Categorization Rules & Auto-Transfer Pairing ---
  router.get('/reconciliations/rules', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json({ rules: listBankRules(resolveDb(req), active.id) });
  });

  router.post('/reconciliations/rules', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const rule = createBankRule(resolveDb(req), active.id, req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'bank_rule.create',
      targetType: 'bank_rule',
      targetId: rule.id,
      targetLabel: rule.name,
      details: { pattern: rule.pattern, matchType: rule.matchType, targetAccountId: rule.targetAccountId },
    });
    res.status(201).json({ rule });
  });

  router.patch('/reconciliations/rules/:ruleId', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const rule = updateBankRule(resolveDb(req), active.id, req.params.ruleId, req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'bank_rule.update',
      targetType: 'bank_rule',
      targetId: rule.id,
      targetLabel: rule.name,
      details: { pattern: rule.pattern, isActive: rule.isActive, targetAccountId: rule.targetAccountId },
    });
    res.json({ rule });
  });

  router.delete('/reconciliations/rules/:ruleId', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const result = deleteBankRule(resolveDb(req), active.id, req.params.ruleId);
    audit.record({
      actor: req.user,
      action: 'bank_rule.delete',
      targetType: 'bank_rule',
      targetId: Number(req.params.ruleId),
      targetLabel: `Bank Rule #${req.params.ruleId}`,
    });
    res.json(result);
  });

  router.post('/reconciliations/rules/categorize', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const body = req.body ?? {};
    const result = categorizeStatementLines(
      resolveDb(req),
      active.id,
      body.accountId,
      Array.isArray(body.lines) ? body.lines : [],
      { windowDays: body.windowDays ? Number(body.windowDays) : 3 }
    );
    res.json(result);
  });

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
