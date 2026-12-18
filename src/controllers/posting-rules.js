/**
 * Express router for the Configurable Posting Rules Engine (`books-api 1.2`).
 * Maps `(moduleKey, eventType, roleScope, taxTreatment)` -> GL accounts.
 */

import { createPostingRulesService } from '../models/accounting/posting-rules.js';
import { seedDefaultPostingRulesForModules } from '../models/accounting/posting-rule-presets.js';

export function createPostingRulesRouter(deps) {
  const {
    express,
    ledger,
    audit,
    resolveDb,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  const hasBooksGovernanceAdmin = (req) => {
    if (req.user?.isCatalogAdmin === true) return true;
    if (String(req.user?.activeDuty || '').toLowerCase() !== 'admin') return false;
    const erpStore = req.ctx?.erpStore;
    if (erpStore && req.user?.id) {
      const grants = erpStore.getUserGrants(req.user.id);
      return Boolean(grants?.isErpAdmin || grants?.modules?.books?.isModuleAdmin);
    }
    return false;
  };

  const requireManageOrAdminDuty = (req, res, next) => {
    if (hasBooksGovernanceAdmin(req)) {
      next();
      return;
    }
    return requirePermission('accounts.manage')(req, res, next);
  };

  const requireViewOrAdminDuty = (req, res, next) => {
    if (hasBooksGovernanceAdmin(req)) {
      next();
      return;
    }
    return requirePermission('ledger.view')(req, res, next);
  };

  function getRequestLedger(req) {
    return req.ctx?.ledger || ledger;
  }

  function getService(req) {
    const db = typeof resolveDb === 'function' ? resolveDb(req) : null;
    return createPostingRulesService(db, getRequestLedger(req));
  }

  router.get('/posting-rules', requireAuth, requireViewOrAdminDuty, (req, res) => {
    const svc = getService(req);
    const ledgerId = getLedgerId(req);
    const rules = svc.listPostingRules(ledgerId, {
      moduleKey: req.query.moduleKey || '',
      eventType: req.query.eventType || '',
      includeInactive: req.query.includeInactive !== '0' && req.query.includeInactive !== 'false',
    });
    res.json({ rules });
  });

  router.get('/posting-rules/accounts', requireAuth, requireViewOrAdminDuty, (req, res) => {
    const ledgerId = getLedgerId(req);
    const accounts = getRequestLedger(req)
      .listAccounts(ledgerId)
      .filter((a) => a.isActive !== false && !a.isSystem)
      .map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        type: a.type,
        isControlAccount: Boolean(a.isControlAccount),
        ownerModuleKey: a.ownerModuleKey || null,
      }));
    res.json({ accounts });
  });

  router.post('/posting-rules/preview', requireAuth, requireViewOrAdminDuty, (req, res) => {
    const svc = getService(req);
    const ledgerId = getLedgerId(req);
    const preview = svc.previewPostingRule(req.body ?? {}, ledgerId);
    res.json(preview);
  });

  router.post('/posting-rules/seed-defaults', requireAuth, requireManageOrAdminDuty, (req, res) => {
    const db = typeof resolveDb === 'function' ? resolveDb(req) : null;
    const ledgerId = getLedgerId(req);
    const body = req.body ?? {};
    const enabledFromSystem = Array.isArray(req.system?.modules)
      ? req.system.modules.filter((m) => m.status === 'active' && m.moduleType !== 'books').map((m) => m.moduleType)
      : null;
    const modules = Array.isArray(body.modules) && body.modules.length > 0 ? body.modules : enabledFromSystem;
    const gstRegistered =
      body.gstRegistered !== undefined
        ? Boolean(body.gstRegistered)
        : Boolean(req.ctx?.erpStore?.getEntityContext?.()?.taxRegistrations?.gstRegistered);

    const result = seedDefaultPostingRulesForModules(db, {
      ledgerId,
      modules,
      gstRegistered,
      actor: req.user,
    });
    audit?.record?.({
      actor: req.user,
      action: 'posting_rule.seed_defaults',
      targetType: 'posting_rule',
      targetId: String(ledgerId),
      targetLabel: `Seeded ${result.rulesCreated} default rules`,
      details: result,
    });
    res.json(result);
  });

  router.post('/posting-rules', requireAuth, requireManageOrAdminDuty, (req, res) => {
    const svc = getService(req);
    const ledgerId = getLedgerId(req);
    const rule = svc.upsertPostingRule(req.body ?? {}, ledgerId, req.user);
    audit?.record?.({
      actor: req.user,
      action: 'posting_rule.upsert',
      targetType: 'posting_rule',
      targetId: rule.id,
      targetLabel: `${rule.moduleKey} · ${rule.eventType}`,
      details: {
        moduleKey: rule.moduleKey,
        eventType: rule.eventType,
        roleScope: rule.roleScope,
        taxTreatment: rule.taxTreatment,
        debitAccountCode: rule.debitAccountCode,
        creditAccountCode: rule.creditAccountCode,
        taxAccountCode: rule.taxAccountCode,
        taxRateBps: rule.taxRateBps,
      },
    });
    req.ctx?.erpStore?.recordErpAudit?.(
      req.user || 'system',
      'books.posting_rule.upserted',
      'posting_rule',
      String(rule.id),
      {
        moduleKey: rule.moduleKey,
        eventType: rule.eventType,
        debitAccountId: rule.debitAccountId,
        creditAccountId: rule.creditAccountId,
        taxAccountId: rule.taxAccountId,
        requestId: req.requestId || '',
      }
    );
    res.status(201).json({ rule });
  });

  router.patch('/posting-rules/:id', requireAuth, requireManageOrAdminDuty, (req, res) => {
    const svc = getService(req);
    const ledgerId = getLedgerId(req);
    const rule = svc.updatePostingRule(req.params.id, req.body ?? {}, ledgerId, req.user);
    audit?.record?.({
      actor: req.user,
      action: 'posting_rule.update',
      targetType: 'posting_rule',
      targetId: rule.id,
      targetLabel: `${rule.moduleKey} · ${rule.eventType}`,
      details: {
        isActive: rule.isActive,
        debitAccountCode: rule.debitAccountCode,
        creditAccountCode: rule.creditAccountCode,
      },
    });
    req.ctx?.erpStore?.recordErpAudit?.(
      req.user || 'system',
      'books.posting_rule.updated',
      'posting_rule',
      String(rule.id),
      {
        moduleKey: rule.moduleKey,
        eventType: rule.eventType,
        isActive: rule.isActive,
        debitAccountId: rule.debitAccountId,
        creditAccountId: rule.creditAccountId,
        taxAccountId: rule.taxAccountId,
        requestId: req.requestId || '',
      }
    );
    res.json({ rule });
  });

  router.delete('/posting-rules/:id', requireAuth, requireManageOrAdminDuty, (req, res) => {
    const svc = getService(req);
    const ledgerId = getLedgerId(req);
    const existing = svc.getPostingRule(req.params.id, ledgerId);
    const result = svc.deletePostingRule(req.params.id, ledgerId);
    audit?.record?.({
      actor: req.user,
      action: 'posting_rule.delete',
      targetType: 'posting_rule',
      targetId: existing.id,
      targetLabel: `${existing.moduleKey} · ${existing.eventType}`,
      details: { moduleKey: existing.moduleKey, eventType: existing.eventType },
    });
    req.ctx?.erpStore?.recordErpAudit?.(
      req.user || 'system',
      'books.posting_rule.deleted',
      'posting_rule',
      String(existing.id),
      {
        moduleKey: existing.moduleKey,
        eventType: existing.eventType,
        requestId: req.requestId || '',
      }
    );
    res.json(result);
  });

  return router;
}
