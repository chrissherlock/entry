import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { getSchemaVersion, listAppliedMigrations } from '../../../src/models/shared/migrations.js';

test('fresh Books database starts directly at the complete current schema', () => {
  const db = createDatabase(':memory:');
  try {
    const columns = (table) => new Set(
      db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)
    );
    const accounts = columns('accounts');
    for (const name of [
      'is_control_account', 'owner_module_key', 'owner_module_guid', 'allow_manual_override',
    ]) assert.ok(accounts.has(name), `accounts is missing ${name}`);

    const journalEntries = columns('journal_entries');
    for (const name of [
      'source_channel', 'source_module_key', 'source_module_guid', 'override_category',
      'override_reason', 'override_authorized_by', 'override_authorized_at',
    ]) assert.ok(journalEntries.has(name), `journal_entries is missing ${name}`);

    const journalLines = columns('journal_lines');
    for (const name of [
      'tx_currency', 'tx_amount_cents', 'fx_rate', 'fx_rate_date', 'fx_rate_source',
      'fx_rounding_cents', 'tax_code_id', 'merchant_name', 'merchant_category',
      'receipt_ref', 'is_tax_deductible', 'gift_receipt_ref', 'gift_notes',
      'tax_rate_bps', 'tax_code_version_id', 'tax_applies_to', 'tax_is_recoverable',
      'tax_report_category', 'net_amount_cents', 'tax_amount_cents',
    ]) assert.ok(journalLines.has(name), `journal_lines is missing ${name}`);

    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
    );
    assert.ok(tables.has('posting_rules'));
    assert.ok(tables.has('tax_code_versions'));
    assert.ok(tables.has('control_account_role_assignments'));
    assert.ok(tables.has('books_governance_audit_events'));
    assert.ok(tables.has('books_governance_audit_outbox'));
    assert.ok(tables.has('accounting_command_log'));

    const objects = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger')").all().map((row) => row.name)
    );
    for (const name of [
      'idx_posting_rules_lookup', 'idx_accounts_control', 'idx_journal_entries_source',
      'idx_journal_entries_override', 'trg_accounts_control_owner_insert',
      'trg_accounts_control_owner_update', 'trg_journal_entries_immutable_core',
      'trg_journal_lines_immutable_core', 'tax_code_versions_no_update',
      'tax_code_versions_no_delete',
    ]) assert.ok(objects.has(name), `fresh Books schema is missing ${name}`);

    const commandLogColumns = columns('accounting_command_log');
    for (const name of ['correlation_id', 'request_hash', 'response_json']) {
      assert.ok(commandLogColumns.has(name), `accounting_command_log is missing ${name}`);
    }
    assert.ok(objects.has('idx_acc_cmd_ledger_source'));

    assert.equal(getSchemaVersion(db), 10);
    assert.deepEqual(listAppliedMigrations(db).map((migration) => migration.version), [6, 7, 8, 9, 10]);
    const anchor = db.prepare('SELECT functional_currency AS currency, provisioning_state AS state, first_ledger_created AS firstLedgerCreated FROM books_system_currency_anchor WHERE id = 1').get();
    assert.equal(anchor.currency, 'AUD');
    assert.equal(anchor.state, 'ACTIVE');
    assert.equal(anchor.firstLedgerCreated, 1);
  } finally {
    db.close();
  }
});
