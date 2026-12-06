/**
 * Express router for tax configuration, jurisdiction presets, tax codes,
 * taxed transactions, tax return reporting, and tax settlement entries.
 */

export function createTaxRouter(deps) {
  const {
    express,
    ledger,
    reports,
    tax,
    audit,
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
    res.json({ taxConfig: tax.getTaxConfig(active.id) });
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
    const taxConfig = tax.updateTaxCode(active.id, req.params.id, req.body ?? {});
    const updatedCode = taxConfig.codes.find((c) => Number(c.id) === Number(req.params.id));
    audit.record({
      actor: req.user,
      action: 'tax.code_update',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${updatedCode?.code || req.params.id}`,
      details: { codeId: Number(req.params.id), rateBps: updatedCode?.rateBps, isActive: updatedCode?.isActive },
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

  return router;
}
