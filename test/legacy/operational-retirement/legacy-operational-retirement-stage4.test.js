import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createDatabase } from '../../../src/models/ledger/db.js';
import {
  exportLegacyOperationalArchive,
  executeStage4LegacyTableDrop,
} from '../../../src/models/ledger/legacy-retirement.js';
import { createLegacyOperationalGuard } from '../../../src/middleware/legacy-operational-deprecation.js';

test('Legacy retirement helper smoke test: archive and drop its supported legacy table subset only', () => {
  const db = createDatabase(':memory:');
  try {
    // Seed one legacy row so we verify Stage 3 archive + Stage 4 non-empty blocker
    const acc = db.prepare('SELECT id FROM accounts LIMIT 1').get();
    db.prepare(
      `INSERT INTO inventory_items (ledger_id, sku, name, inventory_account_id, cogs_account_id, created_at)
       VALUES (1, 'RET-01', 'Legacy SKU', ?, ?, '2026-01-01T00:00:00Z')`
    ).run(acc.id, acc.id);

    // 1. Stage 3 archive exports rows with verifiable SHA-256 hash
    const archive = exportLegacyOperationalArchive(db, { archivedAt: '2026-12-15T00:00:00.000Z' });
    assert.equal(archive.totalRows, 1);
    assert.equal(archive.tables.inventory_items.length, 1);
    const recomputed = crypto
      .createHash('sha256')
      .update(JSON.stringify({ archivedAt: archive.archivedAt, totalRows: archive.totalRows, tables: archive.tables }))
      .digest('hex');
    assert.equal(archive.archiveHash, recomputed);

    // 2. Stage 4 safety gates
    assert.throws(
      () => executeStage4LegacyTableDrop(db, { writeFreezeEnabled: true, confirmDrop: false }),
      /confirmDrop/i
    );
    assert.throws(
      () => executeStage4LegacyTableDrop(db, { writeFreezeEnabled: false, confirmDrop: true }),
      /write freeze/i
    );
    assert.throws(
      () => executeStage4LegacyTableDrop(db, { writeFreezeEnabled: true, confirmDrop: true }),
      /unmigrated row/i
    );

    // 3. Drain migrated legacy row -> dry-run previews drop, real drop removes all legacy tables
    db.prepare('DELETE FROM inventory_items').run();

    const preview = executeStage4LegacyTableDrop(db, { writeFreezeEnabled: true, dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.ok(preview.wouldDropTables.includes('inventory_items'));

    const dropped = executeStage4LegacyTableDrop(db, { writeFreezeEnabled: true, confirmDrop: true });
    assert.equal(dropped.dryRun, false);
    assert.ok(dropped.droppedTables.includes('inventory_items'));
    // This helper's Loan/Novated table inventory is known to be stale. Do not treat
    // its postDropReadiness payload as proof that every operational table was retired;
    // #159 replaces it with a verified local migration before schema deletion.
  } finally {
    db.close();
  }
});

test('Legacy Operational Retirement guard: disableRoutes=true blocks the remaining Novated Lease route on GET and POST', () => {
  const guard = createLegacyOperationalGuard({ disableRoutes: true });
  for (const method of ['GET', 'POST']) {
    let statusCode = null;
    let body = null;
    const headers = {};
    const res = {
      setHeader(k, v) { headers[k] = v; },
      status(code) {
        statusCode = code;
        return { json(payload) { body = payload; } };
      },
    };
    let calledNext = false;
    guard({ path: '/novated-leases', method, requestId: 'req-s4' }, res, () => {
      calledNext = true;
    });
    assert.equal(calledNext, false);
    assert.equal(statusCode, 410);
    assert.equal(body.code, 'LEGACY_OPERATIONAL_ROUTE_RETIRED');
    assert.equal(headers['X-Canonical-Module'], 'entry.lease');
  }
});
