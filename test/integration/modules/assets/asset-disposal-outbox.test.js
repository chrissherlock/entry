import test from 'node:test';
import assert from 'node:assert/strict';
import { openAssetsDatabase } from '../../../../apps/assets/db.js';
import { createAssetsService } from '../../../../apps/assets/service.js';

test('Issue #115: disposeAsset emits ASSET_DISPOSED with the correct event identity and payload', () => {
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


test('asset disposal rolls back when the outbox insert fails', () => {
  const db = openAssetsDatabase(':memory:');
  try {
    const svc = createAssetsService(db);
    const { asset } = svc.capitalizeAsset({
      name: 'Rollback fixture asset',
      costCents: 300000,
      usefulLifeMonths: 36,
      acquisitionDate: '2026-01-01',
    });

    db.exec(`
      CREATE TRIGGER reject_asset_disposal_outbox
      BEFORE INSERT ON asset_events_outbox
      BEGIN
        SELECT RAISE(ABORT, 'forced asset outbox insert failure');
      END;
    `);

    assert.throws(
      () => svc.disposeAsset({
        assetId: asset.id,
        disposedDate: '2026-12-01',
        proceedsCents: 180000,
      }),
      /forced asset outbox insert failure/
    );

    const persisted = svc.getAsset(asset.id);
    assert.equal(persisted.status, 'ACTIVE');
    assert.equal(persisted.disposedDate, null);
    assert.equal(persisted.disposalProceedsCents, null);
    assert.equal(
      Number(db.prepare('SELECT COUNT(*) AS count FROM asset_events_outbox WHERE asset_id = ? AND event_type = 'ASSET_DISPOSED'').get(asset.id).count),
      0
    );
  } finally {
    db.close();
  }
});
