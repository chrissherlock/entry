import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { inspectLegacyOperationalTables } from '../../../src/models/ledger/legacy-parity.js';

test('Legacy Operational Parity Inspector reports Stage 4 readiness accurately across write-freeze and non-empty tables', () => {
  const db = createDatabase(':memory:');
  try {
    // Fresh DB: empty legacy tables, write freeze OFF -> not Stage 4 ready yet
    const r1 = inspectLegacyOperationalTables(db, { writeFreezeEnabled: false });
    assert.equal(r1.totalLegacyRows, 0);
    assert.equal(r1.stage4Ready, false);
    assert.equal(r1.domains.length, 4);

    // Fresh DB: empty legacy tables, write freeze ON -> Stage 4 ready!
    const r2 = inspectLegacyOperationalTables(db, { writeFreezeEnabled: true });
    assert.equal(r2.totalLegacyRows, 0);
    assert.equal(r2.stage4Ready, true);

    // Insert a legacy inventory row -> blocks Stage 4 readiness even when write freeze is ON
    const invTableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_items'")
      .get();
    if (invTableExists) {
      const acc = db.prepare('SELECT id FROM accounts LIMIT 1').get();
      db.prepare(
        `INSERT INTO inventory_items (ledger_id, sku, name, inventory_account_id, cogs_account_id, created_at)
         VALUES (1, 'LEGACY-01', 'Old Widget', ?, ?, '2026-01-01T00:00:00Z')`
      ).run(acc.id, acc.id);
      const r3 = inspectLegacyOperationalTables(db, { writeFreezeEnabled: true });
      assert.equal(r3.totalLegacyRows, 1);
      assert.equal(r3.stage4Ready, false);
      const invDomain = r3.domains.find((d) => d.domain === 'inventory');
      assert.equal(invDomain.status, 'MIGRATION_REQUIRED');
    }
  } finally {
    db.close();
  }
});
