import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureAuthTables, utcNowIso } from '../../../src/models/ledger/db.js';
import { hashPassword } from '../../../src/models/auth/password.js';
import { selectEligibleLegacyCatalogAdmins } from '../../../src/models/catalog/migrate-to-catalog.js';

function createLegacyBooksUsersDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('CREATE TABLE IF NOT EXISTS ledgers (id INTEGER PRIMARY KEY AUTOINCREMENT);');
  ensureAuthTables(db, { skipEnvInitialAdmin: true });
  return db;
}

function addUser(db, { username, role, adminRole = null, isDisabled = 0 }) {
  db.prepare(`
    INSERT INTO users (
      username, title, given_name, middle_names, family_name, suffix,
      is_mononym, name_order, full_name, display_name, password_hash,
      role, admin_role, is_disabled, has_default_password, use_system_regional, timezone, created_at
    ) VALUES (?, '', ?, '', '', '', 1, 'given_first', ?, ?, ?, ?, ?, ?, 0, 1, 'UTC', ?)
  `).run(
    username,
    username,
    username,
    username,
    hashPassword('StrongPass!2026'),
    role,
    adminRole,
    isDisabled,
    utcNowIso(),
  );
}

test('#711 AC-01.3: Books Admin Duty (admin_role) alone never qualifies for Catalog Administrator migration', () => {
  const db = createLegacyBooksUsersDb();
  try {
    addUser(db, { username: 'dedicated-admin', role: 'admin', adminRole: null, isDisabled: 0 });
    addUser(db, { username: 'dual-admin', role: 'admin', adminRole: 'admin', isDisabled: 0 });
    addUser(db, { username: 'owner-with-admin-duty', role: 'owner', adminRole: 'admin', isDisabled: 0 });
    addUser(db, { username: 'controller-with-admin-duty', role: 'controller', adminRole: 'admin', isDisabled: 0 });
    addUser(db, { username: 'accountant-plain', role: 'accountant', adminRole: null, isDisabled: 0 });
    addUser(db, { username: 'disabled-admin', role: 'admin', adminRole: 'admin', isDisabled: 1 });

    const { eligible, excluded } = selectEligibleLegacyCatalogAdmins(db);

    assert.deepEqual(
      eligible.map((u) => u.username),
      ['dedicated-admin', 'dual-admin'],
      'only enabled operational role=admin accounts qualify in deterministic id ASC order',
    );

    const excludedByUser = Object.fromEntries(excluded.map((e) => [e.username, e.reason]));
    assert.equal(excludedByUser['owner-with-admin-duty'], 'BOOKS_ADMIN_DUTY_NOT_CATALOG_ELIGIBLE');
    assert.equal(excludedByUser['controller-with-admin-duty'], 'BOOKS_ADMIN_DUTY_NOT_CATALOG_ELIGIBLE');
    assert.equal(excludedByUser['accountant-plain'], 'NON_ADMIN_OPERATIONAL_ROLE');
    assert.equal(excludedByUser['disabled-admin'], 'DISABLED_ACCOUNT');
  } finally {
    db.close();
  }
});

test('#711 AC-01.3: zero enabled role=admin accounts yields empty eligible list even when Admin Duty users exist', () => {
  const db = createLegacyBooksUsersDb();
  try {
    addUser(db, { username: 'owner-duty', role: 'owner', adminRole: 'admin', isDisabled: 0 });
    addUser(db, { username: 'disabled-root', role: 'admin', adminRole: null, isDisabled: 1 });

    const { eligible, excluded } = selectEligibleLegacyCatalogAdmins(db);
    assert.equal(eligible.length, 0, 'must never fall back to admin_role when zero enabled role=admin users exist');
    assert.equal(excluded.length, 2);
  } finally {
    db.close();
  }
});

test('#711 AC-01.3: case-insensitive duplicate eligible usernames deduplicate deterministically by earliest id ASC', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        has_default_password INTEGER NOT NULL DEFAULT 0,
        role TEXT NOT NULL,
        admin_role TEXT,
        is_disabled INTEGER NOT NULL DEFAULT 0
      );
    `);
    db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('AdminOne', 'First', 'h1', 'admin')").run();
    db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('adminone', 'Second', 'h2', 'admin')").run();

    const { eligible, excluded } = selectEligibleLegacyCatalogAdmins(db);
    assert.deepEqual(eligible.map((u) => ({ id: u.id, username: u.username })), [{ id: 1, username: 'AdminOne' }]);
    assert.deepEqual(excluded, [{ id: 2, username: 'adminone', reason: 'DUPLICATE_USERNAME_IGNORED' }]);
  } finally {
    db.close();
  }
});
