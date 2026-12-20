import test from 'node:test';
import assert from 'node:assert/strict';
import { openAssetsDatabase } from '../../../../apps/assets/db.js';
import { createAssetsService } from '../../../../apps/assets/service.js';

test('Issue #115: disposeAsset emits ASSET_DISPOSED outbox event atomically', () => {
  let db = null;
  try {
    db = openAssetsDatabase(':memory:');
    const svc = createAssetsService(db);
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
    db?.close();
  }
});
