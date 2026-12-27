import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';

test('entry.core schema: applies the typed-membership schema migration and enforces append-only audit triggers', () => {
  const db = openCoreDatabase(':memory:');
  try {
    const uv = Number(db.prepare('PRAGMA user_version').get().user_version);
    assert.equal(uv, 2, 'Core system currency identity schema is migration v2');
    const migration = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all().map((row) => ({ ...row }));
    assert.deepEqual(migration, [
      {
        version: 1,
        name: 'typed_core_book_membership_subject_and_lifecycle_fields',
      },
      {
        version: 2,
        name: 'core_book_system_currency_identity_binding',
      },
    ]);
    const bookColumns = new Set(
      db.prepare('PRAGMA table_info(books)').all().map((row) => row.name)
    );
    for (const column of ['tenant_erp_guid', 'system_book_id', 'catalog_path_generation_id', 'base_currency_locked_at']) {
      assert.ok(bookColumns.has(column), `Missing Core books column "${column}"`);
    }
    const currencyTriggers = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((row) => row.name)
    );
    assert.ok(currencyTriggers.has('trg_core_books_system_scope_insert'));
    assert.ok(currencyTriggers.has('trg_core_books_system_scope_currency_update'));
    assert.ok(currencyTriggers.has('trg_core_books_system_identity_immutable'));

    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
    );
    for (const t of [
      'books',
      'book_memberships',
      'sod_policies',
      'idempotency_records',
      'parties',
      'party_roles',
      'party_payment_rails',
      'evidence_documents',
      'fx_rates',
      'baseline_items',
      'audit_log_entries',
    ]) {
      assert.ok(tables.has(t), `Missing core table "${t}"`);
    }

    // Verify append-only triggers on audit_log_entries block UPDATE and DELETE
    const now = '2026-12-14T00:00:00.000Z';
    db.prepare(`
      INSERT INTO books (book_id, name, base_currency, profile_mode, created_at, updated_at)
      VALUES ('book_1', 'Test Book', 'AUD', 'MULTI_USER_SOD', ?, ?)
    `).run(now, now);
    db.prepare(`
      INSERT INTO audit_log_entries (
        audit_entry_id, book_id, occurred_at, actor_id, profile_mode,
        module_key, action_type, entity_type, entity_id, request_id, prev_hash, row_hash
      ) VALUES ('aud_1', 'book_1', ?, 'alice', 'MULTI_USER_SOD', 'entry.core', 'CREATE', 'party', 'pty_1', 'req_1', '', 'abc')
    `).run(now);

    assert.throws(
      () => db.prepare("UPDATE audit_log_entries SET actor_id = 'tampered' WHERE audit_entry_id = 'aud_1'").run(),
      /append-only/i
    );
    assert.throws(
      () => db.prepare("DELETE FROM audit_log_entries WHERE audit_entry_id = 'aud_1'").run(),
      /append-only/i
    );
  } finally {
    db.close();
  }
});
