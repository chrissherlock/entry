import test from 'node:test';
import assert from 'node:assert/strict';
import { openAssetsDatabase } from '../apps/assets/db.js';
import { createAssetsService } from '../apps/assets/service.js';

test('Layer 4 Slice 3: Straight-Line and Diminishing Value depreciation + disposal gain/loss in exact integer cents', () => {
  const db = openAssetsDatabase(':memory:');
  const svc = createAssetsService(db);
  try {
    // $12,000 equipment, $0 residual, 60 months Straight-Line -> $200/month (20,000 cents)
    const { asset: sl } = svc.capitalizeAsset({
      bookId: 'b1',
      name: 'Commercial Espresso Machine',
      costCents: 1200000,
      residualValueCents: 0,
      usefulLifeMonths: 60,
      depreciationMethod: 'STRAIGHT_LINE',
      sourceProjectId: 42,
    });
    assert.equal(sl.netBookValueCents, 1200000);

    const dep1 = svc.runMonthlyDepreciation({ assetId: sl.id, periodDate: '2026-11-30' });
    assert.equal(dep1.depreciationCents, 20000);
    assert.equal(dep1.asset.netBookValueCents, 1180000);

    // Dispose for $12,500 -> +$700 gain over $11,800 NBV
    const disp = svc.disposeAsset({ assetId: sl.id, disposedDate: '2026-12-05', proceedsCents: 1250000 });
    assert.equal(disp.gainLossCents, 70000);
    assert.equal(disp.asset.status, 'DISPOSED');

    // Diminishing Value (200%): $12,000 / 60 * 2 = $400 first month
    const { asset: dv } = svc.capitalizeAsset({
      bookId: 'b1',
      name: 'Delivery Van',
      costCents: 1200000,
      usefulLifeMonths: 60,
      depreciationMethod: 'DIMINISHING_VALUE',
    });
    const dvDep = svc.runMonthlyDepreciation({ assetId: dv.id, periodDate: '2026-11-30' });
    assert.equal(dvDep.depreciationCents, 40000);
  } finally {
    db.close();
  }
});
