/**
 * Express router for fixed assets and deferred/prepaid amortization schedules.
 * Handles CRUD operations, monthly depreciation and amortization runs, and asset
 * disposals with audit logging and optional state snapshots.
 */

export function createAssetsRouter(deps) {
  const {
    express,
    ledger,
    assets,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/fixed-assets', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(assets.listFixedAssets(ledgerId));
  });

  router.post('/fixed-assets', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const asset = assets.createFixedAsset(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      asset,
      ...assets.listFixedAssets(asset.ledgerId),
    });
  });

  router.delete('/fixed-assets/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = assets.deleteFixedAsset(req.params.id, ledgerId, req.user);
    res.json({
      ...result,
      ...assets.listFixedAssets(ledgerId),
    });
  });

  router.post(
    '/fixed-assets/depreciate',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const run = assets.postMonthlyDepreciation(ledgerId, req.body ?? {}, req.user);
      const activeLedger = ledger.resolveLedger(ledgerId);
      if (run.postedCount > 0) {
        audit.record({
          actor: req.user,
          action: 'fixed_asset.depreciate',
          targetType: 'system',
          targetId: activeLedger.id,
          targetLabel: `${activeLedger.name} · ${run.periodMonth}`,
          details: {
            periodMonth: run.periodMonth,
            postedCount: run.postedCount,
            totalAmountCents: run.totalAmountCents,
          },
        });
      }
      res.status(201).json({
        ...run,
        register: assets.listFixedAssets(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/fixed-assets/:id/dispose',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = assets.disposeFixedAsset(req.params.id, req.body ?? {}, ledgerId, req.user);
      const activeLedger = ledger.resolveLedger(result.asset.ledgerId);
      audit.record({
        actor: req.user,
        action: 'fixed_asset.dispose',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: `${activeLedger.name} · ${result.asset.name}`,
        details: {
          assetId: result.asset.id,
          disposalDate: result.asset.disposalDate,
          proceedsCents: result.proceedsCents,
          bookValueCents: result.bookValueCents,
          gainLossCents: result.gainLossCents,
          disposalEntryId: result.disposalEntry.id,
        },
      });
      res.status(201).json({
        ...result,
        register: assets.listFixedAssets(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.get('/amortization-schedules', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(assets.listAmortizationSchedules(ledgerId));
  });

  router.post(
    '/amortization-schedules',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const schedule = assets.createAmortizationSchedule(req.body ?? {}, ledgerId, req.user);
      res.status(201).json({
        schedule,
        ...assets.listAmortizationSchedules(schedule.ledgerId),
      });
    }
  );

  router.delete(
    '/amortization-schedules/:id',
    requireAuth,
    requirePermission('accounts.manage'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = assets.deleteAmortizationSchedule(req.params.id, ledgerId, req.user);
      res.json({
        ...result,
        ...assets.listAmortizationSchedules(ledgerId),
      });
    }
  );

  router.post(
    '/amortization-schedules/recognize',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const run = assets.postMonthlyAmortization(ledgerId, req.body ?? {}, req.user);
      const activeLedger = ledger.resolveLedger(ledgerId);
      if (run.postedCount > 0) {
        audit.record({
          actor: req.user,
          action: 'schedule.amortize',
          targetType: 'system',
          targetId: activeLedger.id,
          targetLabel: `${activeLedger.name} · ${run.periodMonth}`,
          details: {
            periodMonth: run.periodMonth,
            postedCount: run.postedCount,
            totalAmountCents: run.totalAmountCents,
          },
        });
      }
      res.status(201).json({
        ...run,
        schedulesData: assets.listAmortizationSchedules(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  return router;
}
