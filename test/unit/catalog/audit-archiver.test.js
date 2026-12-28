import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { createCatalogAuditEvents } from '../../../src/models/catalog/audit-events.js';
import { createCatalogAuditArchiver } from '../../../src/models/catalog/audit-archiver.js';

test('#714: optional audit archiver checkpoints incrementally, detects tampering, and survives destination outages', async () => {
  const db = new DatabaseSync(':memory:');
  const audit = createCatalogAuditEvents(db);
  audit.record({ actor: 'admin', action: 'catalog.test_1', outcome: 'success' });
  audit.record({ actor: 'admin', action: 'catalog.test_2', outcome: 'success' });

  // Unconfigured archiver is a clean no-op
  const noopArchiver = createCatalogAuditArchiver(db, { destinationId: 'unconfigured' });
  const noop = await noopArchiver.archivePendingBatch();
  assert.equal(noop.archived, false);
  assert.equal(noop.reason, 'not-configured');

  // Destination outage records degraded state without advancing checkpoint
  let shouldFail = true;
  const uploaded = [];
  const adapter = {
    async putArchiveBatch(batch) {
      if (shouldFail) throw new Error('S3 WORM endpoint unreachable');
      uploaded.push(batch);
      return { objectRef: `s3://audit-worm/${batch.batchKey}.ndjson` };
    },
  };
  const archiver = createCatalogAuditArchiver(db, { destinationId: 's3-worm', adapter, batchSize: 10 });
  const failRes = await archiver.archivePendingBatch();
  assert.equal(failRes.archived, false);
  assert.equal(failRes.reason, 'destination-error');
  assert.equal(failRes.state.lastArchivedEventId, 0);
  assert.equal(failRes.state.backlogCount, 2);

  // Recovery archives events 1..2 with verifiable manifest and advances checkpoint
  shouldFail = false;
  const ok1 = await archiver.archivePendingBatch();
  assert.equal(ok1.archived, true);
  assert.equal(ok1.manifest.fromEventId, 1);
  assert.equal(ok1.manifest.toEventId, 2);
  assert.equal(ok1.manifest.eventCount, 2);
  assert.equal(ok1.state.lastArchivedEventId, 2);
  assert.equal(ok1.state.backlogCount, 0);

  // Second run with no new events is up-to-date
  const idle = await archiver.archivePendingBatch();
  assert.equal(idle.archived, false);
  assert.equal(idle.reason, 'up-to-date');

  // Tampering with local history blocks archival and flags integrityStatus = 'tampered'
  audit.record({ actor: 'admin', action: 'catalog.test_3', outcome: 'success' });
  db.exec('DROP TRIGGER catalog_audit_events_no_update');
  db.prepare("UPDATE catalog_audit_events SET action = 'tampered' WHERE id = 3").run();
  const tampered = await archiver.archivePendingBatch();
  assert.equal(tampered.archived, false);
  assert.equal(tampered.reason, 'integrity-failed');
  assert.equal(tampered.state.integrityStatus, 'tampered');
  db.close();
});
