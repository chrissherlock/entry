import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTrustedIdentityContext } from '../../../packages/shared-identity/index.js';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreMembershipLookup } from '../../../src/models/core/membership-lookup.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = '2026-12-27T00:00:00.000Z';

function insertBook(db, bookId, tenantErpGuid = TENANT_A) {
  db.prepare(`
    INSERT INTO books (
      book_id, name, base_currency, profile_mode, tenant_erp_guid, created_at, updated_at
    ) VALUES (?, ?, 'AUD', 'MULTI_USER_SOD', ?, ?, ?)
  `).run(bookId, bookId, tenantErpGuid, NOW, NOW);
}

function insertTypedMembership(db, {
  membershipId = 'mem_1',
  bookId = 'book_1',
  tenantErpGuid = TENANT_A,
  principalType = 'human',
  principalId = '42',
  roleKey = 'VIEWER',
  status = 'ACTIVE',
  isActive = status === 'ACTIVE' ? 1 : 0,
} = {}) {
  db.prepare(`
    INSERT INTO book_memberships (
      membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      membership_status, membership_version, capability_policy_version, created_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, 0, 0, 0, ?, ?, 1, 'core-membership-v1', ?)
  `).run(
    membershipId, bookId, tenantErpGuid, principalType, principalId, roleKey, isActive, status, NOW
  );
}

test('Core typed membership schema binds exact book, tenant and typed principal with constrained current grants', () => {
  const db = openCoreDatabase(':memory:');
  try {
    const membershipColumns = new Map(
      db.prepare('PRAGMA table_info(book_memberships)').all().map((column) => [column.name, column])
    );
    for (const name of [
      'tenant_erp_guid',
      'principal_type',
      'principal_id',
      'membership_status',
      'effective_from',
      'effective_until',
      'membership_version',
      'capability_policy_version',
      'updated_at',
    ]) {
      assert.ok(membershipColumns.has(name), `Missing membership field ${name}`);
    }
    assert.equal(membershipColumns.get('actor_id').notnull, 0, 'legacy actor is optional and is not the typed subject');
    assert.equal(membershipColumns.get('tenant_erp_guid').notnull, 0, 'legacy memberships remain untyped');
    const bookColumns = new Map(db.prepare('PRAGMA table_info(books)').all().map((column) => [column.name, column]));
    assert.equal(bookColumns.get('tenant_erp_guid').notnull, 0, 'existing alpha books remain unbound until trusted provisioning');

    insertBook(db, 'book_1');
    insertTypedMembership(db);
    assert.equal(
      db.prepare('SELECT membership_status FROM book_memberships WHERE membership_id = ?').get('mem_1').membership_status,
      'ACTIVE'
    );
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET principal_id = '99' WHERE membership_id = 'mem_1'").run(),
      /subject and role are immutable/i
    );
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET role_key = 'AUDITOR' WHERE membership_id = 'mem_1'").run(),
      /subject and role are immutable/i
    );
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET can_prepare = 1 WHERE membership_id = 'mem_1'").run(),
      /next membership_version/i
    );
    db.prepare(`
      UPDATE book_memberships
      SET can_prepare = 1, membership_version = 2, updated_at = ?
      WHERE membership_id = 'mem_1'
    `).run(NOW);
    assert.equal(
      db.prepare('SELECT membership_version FROM book_memberships WHERE membership_id = ?').get('mem_1').membership_version,
      2
    );
    assert.throws(
      () => db.prepare("DELETE FROM book_memberships WHERE membership_id = 'mem_1'").run(),
      /history is immutable/i
    );
    assert.throws(
      () => db.prepare("DELETE FROM books WHERE book_id = 'book_1'").run(),
      /FOREIGN KEY constraint failed|history is immutable/i
    );

    assert.throws(() => insertTypedMembership(db, { membershipId: 'mem_duplicate' }), /UNIQUE constraint failed/i);
    insertTypedMembership(db, { membershipId: 'mem_second_role', roleKey: 'AUDITOR' });

    assert.throws(
      () => insertTypedMembership(db, { membershipId: 'mem_wrong_tenant', tenantErpGuid: TENANT_B }),
      /FOREIGN KEY constraint failed/i
    );
    assert.throws(
      () => insertTypedMembership(db, { membershipId: 'mem_bad_type', principalType: 'service_token' }),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => insertTypedMembership(db, { membershipId: 'mem_bad_human_id', principalId: 'alice' }),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO book_memberships (
          membership_id, book_id, tenant_erp_guid, principal_type, role_key,
          membership_status, capability_policy_version, created_at
        ) VALUES ('mem_incomplete', 'book_1', ?, 'human', 'VIEWER', 'ACTIVE', 'core-membership-v1', ?)
      `).run(TENANT_A, NOW),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => db.prepare('UPDATE books SET tenant_erp_guid = ? WHERE book_id = ?').run(TENANT_B, 'book_1'),
      /tenant identity is immutable/i
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO books (book_id, name, base_currency, profile_mode, tenant_erp_guid, created_at, updated_at)
        VALUES ('bad_tenant_book', 'Bad', 'AUD', 'MULTI_USER_SOD', 'not-a-guid', ?, ?)
      `).run(NOW, NOW),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO book_memberships (
          membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
          role_key, membership_status, membership_version, capability_policy_version, created_at, is_active
        ) VALUES ('mem_actor_and_typed', 'book_1', 'legacy-alice', ?, 'human', '43',
                  'VIEWER', 'ACTIVE', 1, 'core-membership-v1', ?, 1)
      `).run(TENANT_A, NOW),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO book_memberships (
          membership_id, book_id, tenant_erp_guid, principal_type, principal_id,
          role_key, membership_status, membership_version, capability_policy_version, created_at, is_active
        ) VALUES ('mem_bad_version', 'book_1', ?, 'human', '44',
                  'VIEWER', 'ACTIVE', 0, 'core-membership-v1', ?, 1)
      `).run(TENANT_A, NOW),
      /CHECK constraint failed/i
    );
    assert.throws(
      () => db.prepare(`
        INSERT INTO book_memberships (
          membership_id, book_id, tenant_erp_guid, principal_type, principal_id,
          role_key, membership_status, effective_from, effective_until,
          capability_policy_version, created_at, is_active
        ) VALUES ('mem_bad_window', 'book_1', ?, 'human', '45',
                  'VIEWER', 'ACTIVE', '2026-12-28T00:00:00.000Z',
                  '2026-12-27T00:00:00.000Z', 'core-membership-v1', ?, 1)
      `).run(TENANT_A, NOW),
      /CHECK constraint failed/i
    );

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkViolations, []);
  } finally {
    db.close();
  }
});

test('Core typed membership schema permits a new grant after a terminal grant and keeps role grants separate', () => {
  const db = openCoreDatabase(':memory:');
  try {
    insertBook(db, 'book_1');
    insertTypedMembership(db, { membershipId: 'mem_revoked', status: 'REVOKED' });
    insertTypedMembership(db, { membershipId: 'mem_new', status: 'ACTIVE' });
    insertTypedMembership(db, { membershipId: 'mem_auditor', roleKey: 'AUDITOR' });
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET membership_status = 'ACTIVE', is_active = 1, membership_version = 2 WHERE membership_id = 'mem_revoked'").run(),
      /Terminal Core memberships are immutable/i
    );
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET can_approve = 1, membership_version = 2 WHERE membership_id = 'mem_revoked'").run(),
      /Terminal Core memberships are immutable/i
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM book_memberships').get().count, 3);
  } finally {
    db.close();
  }
});

test('Core alpha schema migration preserves legacy actor rows as unresolved and creates a recoverable pre-migration backup', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-membership-migration-'));
  const dbPath = path.join(directory, 'core.db');
  const legacy = new DatabaseSync(dbPath);
  try {
    legacy.exec(`
      CREATE TABLE books (
        book_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_currency TEXT NOT NULL CHECK (length(base_currency) = 3),
        profile_mode TEXT NOT NULL CHECK (profile_mode IN ('MULTI_USER_SOD', 'SOLE_TRADER', 'PERSONAL_BOOK')),
        fiscal_year_start_md TEXT NOT NULL DEFAULT '07-01',
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE book_memberships (
        membership_id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        role_key TEXT NOT NULL CHECK (role_key IN ('OWNER', 'ADMIN', 'PREPARER', 'APPROVER', 'TREASURER', 'AUDITOR', 'VIEWER')),
        can_prepare INTEGER NOT NULL DEFAULT 0 CHECK (can_prepare IN (0, 1)),
        can_approve INTEGER NOT NULL DEFAULT 0 CHECK (can_approve IN (0, 1)),
        can_release_funds INTEGER NOT NULL DEFAULT 0 CHECK (can_release_funds IN (0, 1)),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (book_id, actor_id, role_key)
      );
      INSERT INTO books (book_id, name, base_currency, profile_mode, created_at, updated_at)
      VALUES ('legacy_book', 'Legacy', 'AUD', 'MULTI_USER_SOD', '${NOW}', '${NOW}');
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, role_key, can_prepare, can_approve,
        can_release_funds, is_active, created_at
      ) VALUES ('legacy_mem', 'legacy_book', 'usr_alice', 'VIEWER', 1, 0, 0, 1, '${NOW}');
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, role_key, can_prepare, can_approve,
        can_release_funds, is_active, created_at
      ) VALUES ('legacy_numeric_actor', 'legacy_book', '42', 'OWNER', 1, 1, 1, 1, '${NOW}');
    `);
  } finally {
    legacy.close();
  }

  const db = openCoreDatabase(dbPath);
  try {
    const row = db.prepare(`
      SELECT membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
             role_key, can_prepare, can_approve, can_release_funds, is_active,
             membership_status, membership_version, capability_policy_version, created_at
      FROM book_memberships WHERE membership_id = 'legacy_mem'
    `).get();
    assert.deepEqual({ ...row }, {
      membership_id: 'legacy_mem',
      book_id: 'legacy_book',
      actor_id: 'usr_alice',
      tenant_erp_guid: null,
      principal_type: null,
      principal_id: null,
      role_key: 'VIEWER',
      can_prepare: 1,
      can_approve: 0,
      can_release_funds: 0,
      is_active: 1,
      membership_status: 'UNRESOLVED',
      membership_version: 1,
      capability_policy_version: null,
      created_at: NOW,
    });
    assert.equal(db.prepare('SELECT tenant_erp_guid FROM books WHERE book_id = ?').get('legacy_book').tenant_erp_guid, null);
    const numericLegacy = db.prepare(`
      SELECT actor_id, tenant_erp_guid, principal_type, principal_id, membership_status
      FROM book_memberships WHERE membership_id = 'legacy_numeric_actor'
    `).get();
    assert.deepEqual({ ...numericLegacy }, {
      actor_id: '42',
      tenant_erp_guid: null,
      principal_type: null,
      principal_id: null,
      membership_status: 'UNRESOLVED',
    });

    // Even when a legacy actor string exactly resembles the authenticated
    // principal ID, migration must not turn it into a typed authorization grant.
    db.prepare('UPDATE books SET tenant_erp_guid = ? WHERE book_id = ?').run(TENANT_A, 'legacy_book');
    const lookup = createCoreMembershipLookup(db, {
      resolveBookTenant: () => TENANT_A,
      resolvePrincipal: () => ({
        tenantErpGuid: TENANT_A,
        principalType: 'human',
        principalId: '42',
        isActive: true,
      }),
      now: () => NOW,
    });
    const identityContext = createTrustedIdentityContext({
      tenantErpGuid: TENANT_A,
      principalType: 'human',
      principalId: '42',
    });
    assert.equal(
      lookup.lookupMembership({ bookId: 'legacy_book', identityContext }).authorized,
      false
    );
    assert.throws(
      () => db.prepare("UPDATE book_memberships SET actor_id = 'mapped-human' WHERE membership_id = 'legacy_mem'").run(),
      /subject and role are immutable/i
    );
    assert.throws(
      () => db.prepare("DELETE FROM book_memberships WHERE membership_id = 'legacy_mem'").run(),
      /history is immutable/i
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);

    const backupPath = fs.readdirSync(directory).find((name) => name.startsWith('core.db.pre-core-membership-v1-'));
    assert.ok(backupPath, 'expected a pre-migration backup');
    const backup = new DatabaseSync(path.join(directory, backupPath));
    try {
      const backupColumns = new Set(backup.prepare('PRAGMA table_info(book_memberships)').all().map((column) => column.name));
      assert.equal(backupColumns.has('tenant_erp_guid'), false, 'backup must retain the pre-migration schema');
      assert.equal(
        backup.prepare('SELECT actor_id FROM book_memberships WHERE membership_id = ?').get('legacy_mem').actor_id,
        'usr_alice'
      );
    } finally {
      backup.close();
    }
  } finally {
    db.close();
  }

  const reopened = openCoreDatabase(dbPath);
  try {
    assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM book_memberships').get().count, 2);
  } finally {
    reopened.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test('Core membership schema migration rolls back schema changes when legacy references violate integrity', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-membership-rollback-'));
  const dbPath = path.join(directory, 'core.db');
  const legacy = new DatabaseSync(dbPath);
  try {
    legacy.exec('PRAGMA foreign_keys = OFF;');
    legacy.exec(`
      CREATE TABLE books (
        book_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_currency TEXT NOT NULL,
        profile_mode TEXT NOT NULL,
        fiscal_year_start_md TEXT NOT NULL DEFAULT '07-01',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE book_memberships (
        membership_id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(book_id),
        actor_id TEXT NOT NULL,
        role_key TEXT NOT NULL,
        can_prepare INTEGER NOT NULL DEFAULT 0,
        can_approve INTEGER NOT NULL DEFAULT 0,
        can_release_funds INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, role_key, created_at
      ) VALUES ('orphan_mem', 'missing_book', 'legacy-actor', 'VIEWER', '${NOW}');
    `);
  } finally {
    legacy.close();
  }

  assert.throws(() => openCoreDatabase(dbPath), /FOREIGN KEY constraint failed/i);

  const recovered = new DatabaseSync(dbPath);
  try {
    assert.equal(recovered.prepare('PRAGMA user_version').get().user_version, 0);
    const bookColumns = new Set(recovered.prepare('PRAGMA table_info(books)').all().map((column) => column.name));
    const membershipColumns = new Set(recovered.prepare('PRAGMA table_info(book_memberships)').all().map((column) => column.name));
    assert.equal(bookColumns.has('tenant_erp_guid'), false, 'book tenant column must roll back with the failed migration');
    assert.equal(membershipColumns.has('principal_type'), false, 'typed membership table rebuild must roll back');
    assert.equal(
      recovered.prepare('SELECT actor_id FROM book_memberships WHERE membership_id = ?').get('orphan_mem').actor_id,
      'legacy-actor'
    );
    assert.ok(
      fs.readdirSync(directory).some((name) => name.startsWith('core.db.pre-core-membership-v1-')),
      'pre-migration backup must remain available after rollback'
    );
  } finally {
    recovered.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test('Core v1-to-v2 currency binding migration backs up the existing database before applying schema changes', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-v2-backup-'));
  const dbPath = path.join(directory, 'core.db');
  const v2 = openCoreDatabase(dbPath);
  try {
    const triggers = v2.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%core_system_book_bindings%'"
    ).all();
    for (const trigger of triggers) {
      v2.exec(`DROP TRIGGER "${String(trigger.name).replaceAll('"', '""')}"`);
    }
    v2.exec('DROP TABLE core_system_book_bindings;');
    v2.exec('DELETE FROM schema_migrations WHERE version >= 2;');
    v2.exec('PRAGMA user_version = 1;');
  } finally {
    v2.close();
  }

  const upgraded = openCoreDatabase(dbPath);
  try {
    assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 2);
    assert.ok(upgraded.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'core_system_book_bindings'"
    ).get());
    const backupName = fs.readdirSync(directory).find((name) =>
      name.startsWith('core.db.pre-core-system-book-currency-v2-')
    );
    assert.ok(backupName, 'v1-to-v2 migration must retain a pre-migration backup');
    const backup = new DatabaseSync(path.join(directory, backupName));
    try {
      assert.equal(
        backup.prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'core_system_book_bindings'"
        ).get(),
        undefined
      );
      assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1);
    } finally {
      backup.close();
    }
  } finally {
    upgraded.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Core opener rejects a newer schema before baseline initialization mutates the database', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-newer-schema-'));
  const dbPath = path.join(directory, 'core.db');
  const newer = new DatabaseSync(dbPath);
  try {
    newer.exec('PRAGMA user_version = 3;');
  } finally {
    newer.close();
  }

  assert.throws(
    () => openCoreDatabase(dbPath),
    (error) => error.code === 'SCHEMA_NEWER_THAN_APP'
  );

  const unchanged = new DatabaseSync(dbPath);
  try {
    assert.equal(unchanged.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(
      unchanged.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'books'").get().count,
      0,
      'newer Core database must not receive baseline tables from this older binary'
    );
    assert.equal(
      unchanged.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get().count,
      0,
      'dry-run preflight must not create a migration ledger'
    );
  } finally {
    unchanged.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
