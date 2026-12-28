import test from 'node:test';
import assert from 'node:assert/strict';
import { openAssetsDatabase } from '../../../../apps/assets/db.js';
import { createAssetsService } from '../../../../apps/assets/service.js';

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


test('Wave 0.5 assets: independent residual-value, depreciation-rounding and disposal vectors', () => {
  const db = openAssetsDatabase(':memory:');
  const svc = createAssetsService(db);
  try {
    // Straight-line: (1,001 - 101) / 7 = 128.571... cents.
    // Half-up monthly rounding gives 129 for six periods; the final period is capped at 126
    // so cumulative depreciation is exactly the 900-cent depreciable base.
    const { asset: straightLine } = svc.capitalizeAsset({
      assetCode: 'SL-ROUND',
      name: 'Rounding boundary asset',
      costCents: 1001,
      residualValueCents: 101,
      usefulLifeMonths: 7,
      depreciationMethod: 'STRAIGHT_LINE',
    });
    const slAmounts = [];
    for (const periodDate of [
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30',
      '2026-05-31', '2026-06-30', '2026-07-31',
    ]) {
      slAmounts.push(svc.runMonthlyDepreciation({ assetId: straightLine.id, periodDate }).depreciationCents);
    }
    assert.deepEqual(slAmounts, [129, 129, 129, 129, 129, 129, 126]);
    assert.equal(slAmounts.reduce((sum, amount) => sum + amount, 0), 900);
    assert.equal(svc.getAsset(straightLine.id).netBookValueCents, 101);

    // 200% diminishing value: round-half-up(NBV * 2 / 3), capped at remaining depreciable
    // value above the $1.01 residual: 667, then 223, then cap the last 74 to 10 cents.
    const { asset: diminishing } = svc.capitalizeAsset({
      assetCode: 'DV-RESIDUAL',
      name: 'Diminishing value residual test',
      costCents: 1001,
      residualValueCents: 101,
      usefulLifeMonths: 3,
      depreciationMethod: 'DIMINISHING_VALUE',
    });
    const dvAmounts = [];
    for (const periodDate of ['2026-01-31', '2026-02-28', '2026-03-31']) {
      dvAmounts.push(svc.runMonthlyDepreciation({ assetId: diminishing.id, periodDate }).depreciationCents);
    }
    assert.deepEqual(dvAmounts, [667, 223, 10]);
    assert.equal(dvAmounts.reduce((sum, amount) => sum + amount, 0), 900);
    assert.equal(svc.getAsset(diminishing.id).netBookValueCents, 101);
    assert.equal(svc.runMonthlyDepreciation({ assetId: diminishing.id, periodDate: '2026-04-30' }).depreciationCents, 0);

    // Five months × $250 depreciation leaves $8,750 NBV; disposal for $8,000 creates
    // an independently calculated $750 loss, including the exact outbox payload.
    const { asset: disposedAsset } = svc.capitalizeAsset({
      assetCode: 'DISPOSAL-AFTER-DEP',
      name: 'Asset disposed after five periods',
      costCents: 1_000_000,
      residualValueCents: 100_000,
      usefulLifeMonths: 36,
      depreciationMethod: 'STRAIGHT_LINE',
    });
    for (const periodDate of [
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31',
    ]) {
      assert.equal(svc.runMonthlyDepreciation({ assetId: disposedAsset.id, periodDate }).depreciationCents, 25_000);
    }
    const disposal = svc.disposeAsset({
      assetId: disposedAsset.id,
      disposedDate: '2026-06-15',
      proceedsCents: 800_000,
    });
    assert.equal(disposal.netBookValueAtDisposalCents, 875_000);
    assert.equal(disposal.gainLossCents, -75_000);
    const event = db.prepare('SELECT payload_json FROM asset_events_outbox WHERE id = ?').get(disposal.outboxEvent.outboxEventId);
    assert.deepEqual(JSON.parse(event.payload_json), {
      assetId: disposedAsset.id,
      costCents: 1_000_000,
      accumulatedDepreciationCents: 125_000,
      proceedsCents: 800_000,
      disposalCostsCents: 0,
      netBookValueCents: 875_000,
      gainLossCents: -75_000,
      amountCents: 1_000_000,
    });
  } finally {
    db.close();
  }
});
