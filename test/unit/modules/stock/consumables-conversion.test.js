import test from 'node:test';
import assert from 'node:assert/strict';
import { convertPackToUnits } from '../../../../apps/stock/consumables.js';

test('Layer 3 Slice 3: Bulk pack-to-unit conversion calculates exact micro-cent unit cost', () => {
  // 2 boxes x 500 rubber bands = 1,000 units for $12.50 (1250 cents) -> 1.25 cents = 12,500 micro-cents/unit
  const conv = convertPackToUnits({ packs: 2, packSizeUnits: 500, totalCostCents: 1250 });
  assert.equal(conv.totalUnits, 1000);
  assert.equal(conv.unitCostMicrocents, 12500);
});
