import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { getSchemaVersion } from '../../../src/models/shared/migrations.js';

function makeV5Copy(dbPath, label) {
  const db = createDatabase(dbPath);
  try {
    const ledgerId = Number(db.prepare('SELECT id FROM ledgers ORDER BY id LIMIT 1').get().id);
    const accountId = Number(db.prepare(
      'SELECT id FROM accounts WHERE ledger_id = ? ORDER BY id LIMIT 1'
    ).get(ledgerId).id);
    const entry = db.prepare(
      'INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type) VALUES (?, ?, ?, ?)'
    ).run(ledgerId, '2026-01-01', `${label} preserved journal`, 'standard');
    db.prepare(
      'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, 12345, 0, ?)'
    ).run(Number(entry.lastInsertRowid), accountId, `${label} preserved line`);

    const taxCode = db.prepare(`
      INSERT INTO tax_codes (ledger_id, code, name, rate_bps, applies_to, is_recoverable, report_category)
      VALUES (?, ?, ?, 1000, 'both', 1, 'standard')
    `).run(ledgerId, `${label}_GST`, `${label} GST`);
    db.prepare(`
      INSERT INTO tax_code_versions (
        ledger_id, tax_code_id, effective_from, rate_bps, applies_to,
        is_recoverable, report_category, is_active, provenance
      ) VALUES (?, ?, '2026-01-01', 1000, 'both', 1, 'standard', 1, 'configured')
    `).run(ledgerId, Number(taxCode.lastInsertRowid));

    const missingVersionCode = db.prepare(`
      INSERT INTO tax_codes (ledger_id, code, name, rate_bps, applies_to, is_recoverable, report_category)
      VALUES (?, ?, ?, 500, 'purchases', 1, 'standard')
    `).run(ledgerId, `${label}_NO_VERSION`, `${label} code awaiting baseline`);

    // Recreate the relevant v5 shape: pre-v2/v3/v4 Books objects are absent.
    db.exec(`
      DROP TRIGGER IF EXISTS trg_accounts_control_owner_insert;
      DROP TRIGGER IF EXISTS trg_accounts_control_owner_update;
      DROP TRIGGER IF EXISTS trg_journal_entries_immutable_core;
      DROP TRIGGER IF EXISTS trg_journal_lines_immutable_core;
      DROP INDEX IF EXISTS idx_accounts_control;
      DROP INDEX IF EXISTS idx_journal_entries_source;
      DROP INDEX IF EXISTS idx_journal_entries_override;
      DROP INDEX IF EXISTS idx_posting_rules_lookup;
      DROP TABLE posting_rules;

      ALTER TABLE accounts DROP COLUMN allow_manual_override;
      ALTER TABLE accounts DROP COLUMN owner_module_guid;
      ALTER TABLE accounts DROP COLUMN owner_module_key;
      ALTER TABLE accounts DROP COLUMN is_control_account;

      ALTER TABLE journal_entries DROP COLUMN override_authorized_at;
      ALTER TABLE journal_entries DROP COLUMN override_authorized_by;
      ALTER TABLE journal_entries DROP COLUMN override_reason;
      ALTER TABLE journal_entries DROP COLUMN override_category;
      ALTER TABLE journal_entries DROP COLUMN source_module_guid;
      ALTER TABLE journal_entries DROP COLUMN source_module_key;
      ALTER TABLE journal_entries DROP COLUMN source_channel;

      ALTER TABLE journal_lines DROP COLUMN fx_rounding_cents;
      ALTER TABLE journal_lines DROP COLUMN fx_rate_source;
      ALTER TABLE journal_lines DROP COLUMN fx_rate_date;
      ALTER TABLE journal_lines DROP COLUMN fx_rate;
      ALTER TABLE journal_lines DROP COLUMN tx_amount_cents;
      ALTER TABLE journal_lines DROP COLUMN tx_currency;

      DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_insert;
      DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;
      DROP TRIGGER IF EXISTS trg_books_currency_anchor_immutable;
      DROP TRIGGER IF EXISTS trg_books_currency_anchor_identity_immutable;
      DROP TRIGGER IF EXISTS trg_books_currency_anchor_first_ledger_monotonic;
      DROP TABLE IF EXISTS books_system_currency_anchor;
      DELETE FROM schema_migrations WHERE version >= 6;
      PRAGMA user_version = 5;
    `);
    return { ledgerId, entryId: Number(entry.lastInsertRowid), accountId, taxCodeId: Number(taxCode.lastInsertRowid), missingTaxCodeId: Number(missingVersionCode.lastInsertRowid) };
  } finally {
    db.close();
  }
}

for (const label of ['personal', 'tutorial']) {
  test(`v5-to-current Books upgrade preserves ${label} data and leaves currency unbound`, () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-${label}-v7-`));
    const dbPath = path.join(tmpDir, 'books.db');
    try {
      const fixture = makeV5Copy(dbPath, label);
      const upgraded = createDatabase(dbPath);
      try {
        assert.equal(getSchemaVersion(upgraded), 10);
        assert.equal(
          upgraded.prepare('SELECT description FROM journal_entries WHERE id = ?').get(fixture.entryId).description,
          `${label} preserved journal`
        );
        assert.equal(
          upgraded.prepare('SELECT memo, debit_cents FROM journal_lines WHERE entry_id = ?').get(fixture.entryId).memo,
          `${label} preserved line`
        );
        assert.equal(
          Number(upgraded.prepare('SELECT debit_cents FROM journal_lines WHERE entry_id = ?').get(fixture.entryId).debit_cents),
          12345
        );
        const preservedVersions = upgraded.prepare(
          'SELECT effective_from AS effectiveFrom, provenance FROM tax_code_versions WHERE tax_code_id = ?'
        ).all(fixture.taxCodeId);
        assert.equal(preservedVersions.length, 1);
        assert.equal(preservedVersions[0].effectiveFrom, '2026-01-01');
        assert.equal(preservedVersions[0].provenance, 'configured');

        const versions = upgraded.prepare(
          'SELECT effective_from AS effectiveFrom, provenance FROM tax_code_versions WHERE tax_code_id = ?'
        ).all(fixture.missingTaxCodeId);
        assert.equal(versions.length, 1);
        assert.equal(versions[0].provenance, 'legacy_baseline_unknown');
        assert.equal(
          upgraded.prepare('PRAGMA foreign_key_check').all().length,
          0
        );
        assert.ok(fs.existsSync(`${dbPath}.pre-v7.bak`));
        const backup = new DatabaseSync(`${dbPath}.pre-v7.bak`);
        try {
          const backupAccounts = new Set(
            backup.prepare('PRAGMA table_info(accounts)').all().map((row) => row.name)
          );
          assert.equal(backupAccounts.has('is_control_account'), false);
          assert.equal(
            backup.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'posting_rules'").get(),
            undefined
          );
        } finally {
          backup.close();
        }
      } finally {
        upgraded.close();
      }

      // A second open must be a no-op; the one-off conversion is idempotent.
      const reopened = createDatabase(dbPath);
      try {
        assert.equal(getSchemaVersion(reopened), 10);
        assert.equal(
          reopened.prepare('SELECT COUNT(*) AS count FROM tax_code_versions WHERE tax_code_id = ?')
            .get(fixture.missingTaxCodeId).count,
          1
        );
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}
