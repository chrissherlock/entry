import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../src/models/accounting/ledger-events.js';
import { MODULE_MANIFESTS } from '../src/models/shared/compatibility.js';
import { openAssetsDatabase } from '../apps/assets/db.js';
import { createAssetsService } from '../apps/assets/service.js';
import { ensureWarehouseSchema, createWarehouseEngine } from '../apps/stock/warehouse-engine.js';
import { openProjectsDatabase } from '../apps/projects/db.js';
import { createProjectsService } from '../apps/projects/service.js';
import { ensureJobCostingSchema, createJobCostingService } from '../apps/projects/job-costing.js';

test('Issue #98: MODULE_MANIFESTS includes all Layer 2-4 modules and OpenAPI v1.json documents /ledger-events', () => {
  for (const mod of ['treasury', 'payables', 'tax', 'assets', 'projects', 'investments']) {
    assert.ok(MODULE_MANIFESTS[mod], `MODULE_MANIFESTS should define ${mod}`);
    assert.equal(MODULE_MANIFESTS[mod].moduleType, mod);
  }
  const spec = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'docs/openapi/v1.json'), 'utf8')
  );
  assert.ok(spec.paths['/ledger-events']?.post?.parameters?.some((p) => p.name === 'Idempotency-Key'));
  assert.ok(spec.paths['/ledger-events/types']?.get);
});

test('Issues #114 & #116: canonical key-sorted payload hash allows key-reordered replay and unmapped events fail fast', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  const svc = createLedgerEventsService(db, ledger);
  try {
    const res1 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 1500, reference: 'FEE-1', meta: { b: 2, a: 1 } },
    });
    assert.equal(res1.status, 'posted');
    assert.equal(res1.idempotentReplay, false);

    // Same payload with keys in different order must replay cleanly (not 409)
    const res2 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { meta: { a: 1, b: 2 }, reference: 'FEE-1', amountCents: 1500 },
    });
    assert.equal(res2.idempotentReplay, true);
    assert.equal(res2.journalEntryId, res1.journalEntryId);

    // Unknown event type fails fast with 422 UNMAPPED_EVENT_TYPE
    assert.throws(
      () =>
        svc.processLedgerEvent({
          idempotencyKey: 'unmapped-1',
          eventType: 'MYSTERY_UNMAPPED_EVENT',
          sourceSystem: 'entry.treasury',
          effectiveDate: '2026-12-10',
          payload: { amountCents: 1000 },
        }),
      (err) => err.status === 422 && err.code === 'UNMAPPED_EVENT_TYPE'
    );
  } finally {
    db.close();
  }
});

test('Issue #115: disposeAsset emits ASSET_DISPOSED outbox event atomically', () => {
  const db = openAssetsDatabase(':memory:');
  const svc = createAssetsService(db);
  try {
    const { asset } = svc.capitalizeAsset({
      name: 'MacBook Pro',
      costCents: 300000,
      usefulLifeMonths: 36,
      acquisitionDate: '2026-01-01',
    });
    const disposed = svc.disposeAsset({
      assetId: asset.id,
      disposedDate: '2026-12-01',
      proceedsCents: 180000,
    });
    assert.equal(disposed.asset.status, 'DISPOSED');
    assert.ok(disposed.outboxEvent?.outboxEventId);
    const ev = db
      .prepare("SELECT event_type AS eventType, payload_json AS payloadJson FROM asset_events_outbox WHERE id = ?")
      .get(disposed.outboxEvent.outboxEventId);
    assert.equal(ev.eventType, 'ASSET_DISPOSED');
    const payload = JSON.parse(ev.payloadJson);
    assert.equal(payload.proceedsCents, 180000);
    assert.equal(payload.gainLossCents, -120000);
  } finally {
    db.close();
  }
});

test('Issues #95 & #108: warehouse engine rejects negative stock value and uses largest-remainder landed-cost allocation', () => {
  const db = new DatabaseSync(':memory:');
  ensureWarehouseSchema(db);
  const eng = createWarehouseEngine(db);
  try {
    const loc = eng.createLocation({ code: 'WH1', name: 'Main Warehouse' });
    eng.receiveAtLocation({ sku: 'SKU-A', locationId: loc.id, qty: 10, totalCostCents: 1000 });
    eng.receiveAtLocation({ sku: 'SKU-B', locationId: loc.id, qty: 10, totalCostCents: 1000 });
    eng.receiveAtLocation({ sku: 'SKU-C', locationId: loc.id, qty: 10, totalCostCents: 1000 });

    // Negative value adjustment beyond available value must be rejected (not silently clamped by MAX(0, ...))
    assert.throws(
      () =>
        eng.recordReasonAdjustment({
          sku: 'SKU-A',
          locationId: loc.id,
          reasonCode: 'DAMAGE',
          qtyDelta: -1,
          valueDeltaCents: -2000,
        }),
      (err) => err.status === 409 && err.code === 'NEGATIVE_STOCK_VALUE_FORBIDDEN'
    );

    // 100 cents across 3 equal weights -> 34, 33, 33 (largest remainder, sum === 100)
    const alloc = eng.allocateLandedCost({
      costType: 'FREIGHT',
      totalCostCents: 100,
      allocationBasis: 'VALUE',
      targets: [
        { sku: 'SKU-A', locationId: loc.id },
        { sku: 'SKU-B', locationId: loc.id },
        { sku: 'SKU-C', locationId: loc.id },
      ],
    });
    const amounts = alloc.allocations.map((a) => a.allocatedCents);
    assert.equal(amounts.reduce((s, x) => s + x, 0), 100);
    assert.deepEqual(amounts, [34, 33, 33]);
  } finally {
    db.close();
  }
});

test('Issue #111: job-costing time entry uses exact integer BigInt math without floating-point drift', () => {
  const db = openProjectsDatabase(':memory:');
  ensureJobCostingSchema(db);
  const prjSvc = createProjectsService(db);
  const svc = createJobCostingService(db);
  try {
    const project = prjSvc.createProject({ projectCode: 'PRJ-1', name: 'Job Costing Test' });
    const entry = svc.recordTimeEntry({
      projectId: project.id,
      workerName: 'Alice',
      hours: 1.15,
      costRateCents: 10000,
      billableRateCents: 15000,
    });
    assert.equal(entry.cost_total_cents, 11500);
    assert.equal(entry.billable_total_cents, 17250);
  } finally {
    db.close();
  }
});
