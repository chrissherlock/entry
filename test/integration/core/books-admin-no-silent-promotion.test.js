import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ensureAuthTables, recoverBooksAdministrator } from '../../../src/models/ledger/db.js';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { hashPassword } from '../../../src/models/auth/password.js';

function createBooksDb(dbPath = ':memory:') {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('CREATE TABLE IF NOT EXISTS ledgers (id INTEGER PRIMARY KEY AUTOINCREMENT);');
  ensureAuthTables(db, { skipEnvInitialAdmin: true });
  return db;
}

function insertUser(db, { username, role = 'accountant', adminRole = null, isDisabled = 0 }) {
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

test('#709 AC-01.2: ordinary startup never silently promotes existing users when zero admins exist (repeated restarts, demotion, deletion, imported DB)', () => {
  const db = createBooksDb();
  try {
    // 1. Imported/restored DB with non-admin users only.
    insertUser(db, { username: 'alice-viewer', role: 'viewer' });
    insertUser(db, { username: 'bob-bookkeeper', role: 'bookkeeper' });

    // Run ensureAuthTables repeatedly — neither user may be promoted and no setup token may be provisioned.
    for (let i = 0; i < 3; i += 1) {
      ensureAuthTables(db, { skipEnvInitialAdmin: true });
    }
    const afterImport = db.prepare('SELECT username, role, admin_role FROM users ORDER BY id ASC').all().map((r) => ({ ...r }));
    assert.deepEqual(afterImport, [
      { username: 'alice-viewer', role: 'viewer', admin_role: null },
      { username: 'bob-bookkeeper', role: 'bookkeeper', admin_role: null },
    ]);
    const setupHash = db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    assert.equal(setupHash, '', 'non-empty zero-admin DB must not provision a first-run setup token');

    // 2. Deliberate admin demotion persists across restarts.
    insertUser(db, { username: 'carol-admin', role: 'admin' });
    db.prepare("UPDATE users SET role = 'accountant', admin_role = NULL WHERE username = 'carol-admin'").run();
    ensureAuthTables(db, { skipEnvInitialAdmin: true });
    const afterDemote = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' OR admin_role = 'admin'").get().count;
    assert.equal(Number(afterDemote), 0, 'deliberate demotion must not be undone on startup');

    // 3. Deleted admin does not promote oldest user on restart.
    insertUser(db, { username: 'dave-admin', role: 'admin' });
    db.prepare("DELETE FROM users WHERE username = 'dave-admin'").run();
    ensureAuthTables(db, { skipEnvInitialAdmin: true });
    const afterDelete = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' OR admin_role = 'admin'").get().count;
    assert.equal(Number(afterDelete), 0, 'deleting admin must not silently promote oldest user');
  } finally {
    db.close();
  }
});

test('#709 AC-01.3: explicit recoverBooksAdministrator enforces fail-closed guards, preserves operational role, and commits durable audit atomically', () => {
  const db = createBooksDb();
  try {
    insertUser(db, { username: 'alice-owner', role: 'owner' });
    insertUser(db, { username: 'disabled-user', role: 'accountant', isDisabled: 1 });

    // Missing operator/reason or disabled/unknown user fail closed.
    assert.throws(() => recoverBooksAdministrator(db, {
      targetUsername: 'alice-owner',
      operatorActor: '',
      reason: 'Emergency recovery',
    }), (err) => err.code === 'BOOKS_RECOVERY_INVALID_INPUT');

    assert.throws(() => recoverBooksAdministrator(db, {
      targetUsername: 'nonexistent',
      operatorActor: 'ops-chris',
      reason: 'Emergency recovery',
    }), (err) => err.code === 'BOOKS_RECOVERY_TARGET_NOT_FOUND');

    assert.throws(() => recoverBooksAdministrator(db, {
      targetUsername: 'disabled-user',
      operatorActor: 'ops-chris',
      reason: 'Emergency recovery',
    }), (err) => err.code === 'BOOKS_RECOVERY_TARGET_DISABLED');

    // Audit failure rolls back role update atomically.
    db.exec(`
      CREATE TRIGGER trg_test_fail_audit
      BEFORE INSERT ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'Simulated audit failure'); END;
    `);
    assert.throws(() => recoverBooksAdministrator(db, {
      targetUsername: 'alice-owner',
      operatorActor: 'ops-chris',
      reason: 'Ticket INC-709 recovery',
    }), /Simulated audit failure/);
    const rolledBack = db.prepare("SELECT role, admin_role FROM users WHERE username = 'alice-owner'").get();
    assert.equal(rolledBack.role, 'owner');
    assert.equal(rolledBack.admin_role, null);
    db.exec('DROP TRIGGER trg_test_fail_audit;');

    // Valid explicit recovery grants admin_role='admin' while preserving operational role='owner' and writing audit_logs.
    const result = recoverBooksAdministrator(db, {
      targetUsername: 'alice-owner',
      operatorActor: 'ops-chris',
      reason: 'Ticket INC-709 approved break-glass recovery',
    });
    assert.equal(result.recovered, true);
    assert.equal(result.previousRole, 'owner');
    assert.equal(result.nextAdminRole, 'admin');
    assert.ok(result.auditLogId > 0);

    const updated = db.prepare("SELECT role, admin_role FROM users WHERE username = 'alice-owner'").get();
    assert.equal(updated.role, 'owner');
    assert.equal(updated.admin_role, 'admin');

    const audit = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(result.auditLogId);
    assert.equal(audit.action, 'books.admin.recover');
    assert.equal(audit.actor_username, 'ops-chris');
    assert.equal(audit.target_label, 'alice-owner');
    const details = JSON.parse(audit.details_json);
    assert.equal(details.reason, 'Ticket INC-709 approved break-glass recovery');
    assert.equal(details.nextAdminRole, 'admin');

    // Once an active admin exists, subsequent recovery without allowWhenAdminExists fails closed.
    insertUser(db, { username: 'bob-user', role: 'accountant' });
    assert.throws(() => recoverBooksAdministrator(db, {
      targetUsername: 'bob-user',
      operatorActor: 'ops-chris',
      reason: 'Duplicate recovery attempt',
    }), (err) => err.code === 'BOOKS_ADMIN_ALREADY_EXISTS');
  } finally {
    db.close();
  }
});

test('#709 AC-01.3 CLI: scripts/recover-books-admin.mjs recovers an existing user and records durable audit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-709-cli-'));
  const dbPath = path.join(dir, 'books.db');
  const scriptPath = path.resolve(import.meta.dirname, '../../../scripts/recover-books-admin.mjs');
  try {
    const db = createBooksDb(dbPath);
    insertUser(db, { username: 'ops-owner', role: 'owner' });
    db.close();

    // Missing required flags must fail closed.
    assert.throws(() => execFileSync(process.execPath, [scriptPath, '--db', dbPath], { stdio: 'pipe' }));

    // Valid invocation succeeds and updates DB + audit_logs.
    const stdout = execFileSync(process.execPath, [
      scriptPath,
      '--db', dbPath,
      '--username', 'ops-owner',
      '--operator', 'sre-lead',
      '--reason', 'Approved break-glass recovery for zero-admin restore',
    ], { encoding: 'utf8' });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.recovered, true);
    assert.equal(parsed.targetUsername, 'ops-owner');

    const verifyDb = new DatabaseSync(dbPath);
    try {
      const user = verifyDb.prepare("SELECT role, admin_role FROM users WHERE username = 'ops-owner'").get();
      assert.equal(user.role, 'owner');
      assert.equal(user.admin_role, 'admin');
      const auditCount = verifyDb.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'books.admin.recover'").get().count;
      assert.equal(Number(auditCount), 1);
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
