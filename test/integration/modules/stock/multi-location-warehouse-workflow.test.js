import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createWarehouseEngine } from '../../../../apps/stock/warehouse-engine.js';

describe('Issue #28: Multi-Location Inventory, UoM Conversions, Value-Neutral Transfers & Landed Costs', () => {
  it('handles UoM conversions, value-neutral IN_TRANSIT -> RECEIVED transfers, landed cost allocation, reason adjustments & reorder alerts', () => {
    const db = openStockDatabase(':memory:');
    const eng = createWarehouseEngine(db);

    try {
      const syd = eng.createLocation({ code: 'SYD-WH', name: 'Sydney Warehouse' });
      const mel = eng.createLocation({ code: 'MEL-WH', name: 'Melbourne Warehouse' });
      eng.registerUom({ code: 'BOX', name: 'Box of 12', baseUomCode: 'EA', conversionFactor: 12 });

      // Receive 10 BOX (= 120 EA) @ $1,200.00 + 5 BOX (= 60 EA) of SKU-B @ $600.00
      const b1 = eng.receiveAtLocation({
        sku: 'SKU-A',
        locationId: syd.id,
        qty: 10,
        uomCode: 'BOX',
        totalCostCents: 120000,
        reorderThreshold: 50,
        lotNumber: 'LOT-2026-01',
      });
      assert.equal(b1.qty_base, 120);

      eng.receiveAtLocation({
        sku: 'SKU-B',
        locationId: syd.id,
        qty: 5,
        uomCode: 'BOX',
        totalCostCents: 60000,
        reorderThreshold: 20,
      });

      // Allocate $90.00 FREIGHT proportionally by value (2/3 to SKU-A = $60.00, 1/3 to SKU-B = $30.00)
      const landed = eng.allocateLandedCost({
        costType: 'FREIGHT',
        totalCostCents: 9000,
        allocationBasis: 'VALUE',
        targets: [
          { sku: 'SKU-A', locationId: syd.id, lotNumber: 'LOT-2026-01' },
          { sku: 'SKU-B', locationId: syd.id },
        ],
      });
      assert.equal(landed.allocations[0].allocatedCents, 6000);
      assert.equal(landed.allocations[1].allocatedCents, 3000);
      const valBeforeTransfer = eng.getTotalValuationSummary();
      assert.equal(valBeforeTransfer.totalInventoryCents, 189000);

      // Value-neutral transfer: move 7 BOX (= 84 EA) of SKU-A from SYD -> MEL (leaves 36 EA in SYD -> triggers reorder alert <= 50!)
      const tr = eng.dispatchTransfer({
        sku: 'SKU-A',
        fromLocationId: syd.id,
        toLocationId: mel.id,
        qty: 7,
        uomCode: 'BOX',
        lotNumber: 'LOT-2026-01',
      });
      assert.equal(tr.status, 'IN_TRANSIT');
      assert.equal(tr.qty_base, 84);

      // Total inventory value (On-Hand + In-Transit) is conserved to $0.00 variance!
      const valInTransit = eng.getTotalValuationSummary();
      assert.equal(valInTransit.totalInventoryCents, valBeforeTransfer.totalInventoryCents);
      assert.equal(valInTransit.inTransitCents, tr.transfer_value_cents);

      // Receive transfer at MEL -> In-Transit drops to $0.00, total still conserved!
      const received = eng.receiveTransfer(tr.id);
      assert.equal(received.status, 'RECEIVED');
      const valAfter = eng.getTotalValuationSummary();
      assert.equal(valAfter.inTransitCents, 0);
      assert.equal(valAfter.totalInventoryCents, valBeforeTransfer.totalInventoryCents);

      // Reorder alert triggers for SYD-WH SKU-A (36 <= 50)
      const alerts = eng.getReorderAlerts();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].sku, 'SKU-A');
      assert.equal(alerts[0].qtyBase, 36);

      // Reason-coded adjustment: write off 6 damaged units at MEL-WH
      const adj = eng.recordReasonAdjustment({
        sku: 'SKU-A',
        locationId: mel.id,
        reasonCode: 'DAMAGE',
        qtyDelta: -6,
        lotNumber: 'LOT-2026-01',
        notes: 'Forklift puncture during unloading',
      });
      assert.equal(adj.reason_code, 'DAMAGE');
      assert.ok(adj.value_delta_cents < 0);
    } finally {
      db.close();
    }
  });
});
