/**
 * Express router for tax configuration, jurisdiction presets, tax codes,
 * taxed transactions, tax return reporting, and tax settlement entries.
 */

import {
  computeBasWorksheet,
  lodgeBasSnapshot,
  listBasSnapshots,
  recordBasAdjustment,
  listBasAdjustments,
} from '../models/finance/bas-snapshots.js';

export function createTaxRouter(deps) {
  const {
    express,
    ledger,
    reports,
    tax,
    audit,
    resolveDb,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/tax/config', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const effectiveDate = req.query?.effectiveDate ? String(req.query.effectiveDate) : null;
    res.json({ taxConfig: tax.getTaxConfig(active.id, effectiveDate) });
  });

  router.get('/tax/codes/:id/versions', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const versions = tax.listTaxCodeVersions(active.id, req.params.id);
    res.json({ taxCodeId: Number(req.params.id), versions });
  });

  router.post('/tax/preset', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const taxConfig = tax.applyJurisdictionPreset(active.id, req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'tax.preset_apply',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${taxConfig.settings.jurisdiction} (${taxConfig.settings.taxLabel})`,
      details: {
        jurisdiction: taxConfig.settings.jurisdiction,
        isTaxRegistered: taxConfig.settings.isTaxRegistered,
        reportingFrequency: taxConfig.settings.reportingFrequency,
      },
    });
    res.json({
      taxConfig,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  router.patch('/tax/settings', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const taxConfig = tax.updateTaxSettings(active.id, req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'tax.settings_update',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${taxConfig.settings.taxLabel}`,
      details: {
        isTaxRegistered: taxConfig.settings.isTaxRegistered,
        jurisdiction: taxConfig.settings.jurisdiction,
        reportingBasis: taxConfig.settings.reportingBasis,
        reportingFrequency: taxConfig.settings.reportingFrequency,
        defaultPriceMode: taxConfig.settings.defaultPriceMode,
      },
    });
    res.json({
      taxConfig,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  router.post('/tax/codes', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const taxConfig = tax.createTaxCode(active.id, req.body ?? {});
    const createdCode = taxConfig.codes.find(
      (c) => c.code === String(req.body?.code || '').trim().toUpperCase()
    );
    audit.record({
      actor: req.user,
      action: 'tax.code_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${createdCode?.code || req.body?.code || 'TAX'}`,
      details: { code: createdCode?.code, rateBps: createdCode?.rateBps, appliesTo: createdCode?.appliesTo },
    });
    res.status(201).json({
      taxCode: createdCode || null,
      taxConfig,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  router.patch('/tax/codes/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const priorVersions = tax.listTaxCodeVersions(active.id, req.params.id);
    const taxConfig = tax.updateTaxCode(active.id, req.params.id, req.body ?? {});
    const updatedCode = taxConfig.codes.find((c) => Number(c.id) === Number(req.params.id));
    const versions = tax.listTaxCodeVersions(active.id, req.params.id);
    const newVersion = versions.length > priorVersions.length ? versions[0] : null;
    audit.record({
      actor: req.user,
      action: 'tax.code_update',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${updatedCode?.code || req.params.id}`,
      details: {
        codeId: Number(req.params.id),
        versionId: newVersion?.versionId || null,
        rateBps: newVersion?.rateBps ?? updatedCode?.rateBps,
        appliesTo: newVersion?.appliesTo ?? updatedCode?.appliesTo,
        isRecoverable: newVersion?.isRecoverable ?? updatedCode?.isRecoverable,
        reportCategory: newVersion?.reportCategory ?? updatedCode?.reportCategory,
        isActive: newVersion?.isActive ?? updatedCode?.isActive,
        effectiveFrom: newVersion?.effectiveFrom || null,
        versioned: Boolean(newVersion),
      },
    });
    res.json({
      taxCode: updatedCode || null,
      taxConfig,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  router.post('/tax/transactions', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const result = tax.createTaxedTransaction(active.id, req.body ?? {}, req.user);
    audit.record({
      actor: req.user,
      action: 'tax.transaction_post',
      targetType: 'journal_entry',
      targetId: result.entry.id,
      targetLabel: result.entry.description,
      details: {
        taxCode: result.taxCode.code,
        netCents: result.breakdown.netCents,
        taxCents: result.breakdown.taxCents,
        grossCents: result.breakdown.grossCents,
      },
    });
    res.status(201).json({
      entry: result.entry,
      breakdown: result.breakdown,
      taxCode: result.taxCode,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  router.get('/reports/tax-return', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const report = tax.generateTaxReturnReport(active.id, {
      startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
      endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
    });
    res.json({ report });
  });

  router.post('/tax/settle', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const { entry, report } = tax.postTaxSettlement(active.id, req.body ?? {}, req.user);
    audit.record({
      actor: req.user,
      action: 'tax.settlement_post',
      targetType: 'journal_entry',
      targetId: entry.id,
      targetLabel: entry.description,
      details: {
        startDate: report.period.startDate,
        endDate: report.period.endDate,
        netTaxPayableCents: report.summary.netTaxPayableCents,
      },
    });
    res.status(201).json({
      entry,
      report,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(active.id, req.user) } : {}),
    });
  });

  // --- Cash-Basis vs. Accrual BAS Worksheet & Immutable Lodged BAS Snapshots (#57) ---
  router.get('/tax/bas-worksheet', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const worksheet = computeBasWorksheet(resolveDb(req), tax, active.id, {
      startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
      endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
      basis: typeof req.query.basis === 'string' ? req.query.basis : undefined,
    });
    res.json({ worksheet });
  });

  router.get('/tax/bas-snapshots', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json({ snapshots: listBasSnapshots(resolveDb(req), active.id) });
  });

  router.post('/tax/bas-snapshots', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const body = req.body ?? {};
    const snapshot = lodgeBasSnapshot(resolveDb(req), tax, active.id, {
      startDate: body.startDate,
      endDate: body.endDate,
      basis: body.basis,
      actor: req.user,
    });
    audit.record({
      actor: req.user,
      action: 'tax.bas_snapshot_lodge',
      targetType: 'bas_snapshot',
      targetId: snapshot.id,
      targetLabel: `BAS ${snapshot.basis} (${snapshot.periodStart} → ${snapshot.periodEnd})`,
      details: {
        basis: snapshot.basis,
        netGstPayableCents: snapshot.netGstPayableCents,
        snapshotHash: snapshot.snapshotHash,
      },
    });
    res.status(201).json({ snapshot });
  });

  router.get('/tax/bas-snapshots/:id/adjustments', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json({ adjustments: listBasAdjustments(resolveDb(req), active.id, req.params.id) });
  });

  router.post('/tax/bas-snapshots/:id/adjustments', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const adjustment = recordBasAdjustment(resolveDb(req), active.id, req.params.id, req.body ?? {}, req.user);
    audit.record({
      actor: req.user,
      action: 'tax.bas_snapshot_adjustment',
      targetType: 'bas_snapshot',
      targetId: Number(req.params.id),
      targetLabel: `BAS Adjustment #${adjustment.id}`,
      details: {
        delta1aCents: adjustment.delta1aCents,
        delta1bCents: adjustment.delta1bCents,
        netDeltaPayableCents: adjustment.netDeltaPayableCents,
        reason: adjustment.reason,
      },
    });
    res.status(201).json({ adjustment });
  });

  return router;
}
