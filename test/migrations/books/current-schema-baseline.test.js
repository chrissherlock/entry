import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';

test('fresh Books database starts with the current control-account, posting-rule and FX schema', () => {
  const db = createDatabase(':memory:');
  try {
    const columns = (table) => new Set(
      db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)
    );
    const accounts = columns('accounts');
    for (const name of [
      'is_control_account',
      'owner_module_key',
      'owner_module_guid',
      'allow_manual_override',
    ]) {
      assert.ok(accounts.has(name), `accounts is missing ${name}`);
    }

    const journalEntries = columns('journal_entries');
    for (const name of [
      'source_channel',
      'source_module_key',
      'source_module_guid',
      'override_category',
      'override_reason',
      'override_authorized_by',
      'override_authorized_at',
    ]) {
      assert.ok(journalEntries.has(name), `journal_entries is missing ${name}`);
    }

    const journalLines = columns('journal_lines');
    for (const name of [
      'tx_currency',
      'tx_amount_cents',
      'fx_rate',
      'fx_rate_date',
      'fx_rate_source',
      'fx_rounding_cents',
    ]) {
      assert.ok(journalLines.has(name), `journal_lines is missing ${name}`);
    }

    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    );
    assert.ok(tables.has('posting_rules'));

    const objects = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger')").all().map((row) => row.name)
    );
    for (const name of [
      'idx_posting_rules_lookup',
      'idx_accounts_control',
      'idx_journal_entries_source',
      'idx_journal_entries_override',
      'trg_accounts_control_owner_insert',
      'trg_accounts_control_owner_update',
      'trg_journal_entries_immutable_core',
      'trg_journal_lines_immutable_core',
    ]) {
      assert.ok(objects.has(name), `fresh Books schema is missing ${name}`);
    }
  } finally {
    db.close();
  }
});
