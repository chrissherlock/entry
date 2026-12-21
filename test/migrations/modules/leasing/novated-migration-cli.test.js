import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/migrate-novated-to-canonical.mjs', import.meta.url));

function createLegacyBooksFixture(sourcePath) {
  const db = createDatabase(sourcePath, {
    initialAdmin: { username: 'admin.mig', password: 'AdminPassword123!' },
  });
  try {
    const account = db.prepare(
      "INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency) VALUES (1, 'Migration Test', 'Example Employer', 'Example Provider', 'fortnightly')"
    ).run();
    db.prepare(
      "INSERT INTO novated_leases (packaging_account_id, vehicle_label, financier_name, status, lease_start_date, lease_end_date) VALUES (?, 'Migration Test Vehicle', 'Example Finance', 'active', '2026-07-01', '2030-06-30')"
    ).run(Number(account.lastInsertRowid));
  } finally {
    db.close();
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 30000 });
}

function readCount(dbPath, sql) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return Number(db.prepare(sql).get().count); }
  finally { db.close(); }
}

test('Novated local migration CLI defaults to a non-mutating dry-run and requires offline apply with consistent backups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-cli-test-'));
  const sourcePath = path.join(dir, 'books.db');
  const targetPath = path.join(dir, 'leasing.db');
  const backupDir = path.join(dir, 'backups');
  try {
    createLegacyBooksFixture(sourcePath);
    const target = openLeasingDatabase(targetPath);
    target.close();

    const aliasPath = path.join(dir, 'books-alias.db');
    fs.symlinkSync(sourcePath, aliasPath);
    const aliasAttempt = runCli(['--source-db', sourcePath, '--target-db', aliasPath, '--source-key', 'books']);
    assert.notEqual(aliasAttempt.status, 0);
    assert.match(aliasAttempt.stderr, /same database file/);

    const args = ['--source-db', sourcePath, '--target-db', targetPath, '--source-key', 'books'];
    const preview = runCli(args);
    assert.equal(preview.status, 0, preview.stderr || preview.stdout);
    const previewResult = JSON.parse(preview.stdout);
    assert.equal(previewResult.mode, 'dry-run');
    assert.equal(previewResult.persistentTargetChanged, false);
    assert.equal(previewResult.report.complete, true);
    assert.equal(readCount(targetPath, 'SELECT COUNT(*) AS count FROM novated_packaging_profiles'), 0);

    const unconfirmed = runCli([...args, '--apply', '--backup-dir', backupDir]);
    assert.notEqual(unconfirmed.status, 0);
    assert.match(unconfirmed.stderr, /--confirm-offline/);
    assert.equal(fs.existsSync(backupDir), false);
    assert.equal(readCount(targetPath, 'SELECT COUNT(*) AS count FROM novated_packaging_profiles'), 0);

    const applied = runCli([...args, '--apply', '--confirm-offline', '--backup-dir', backupDir]);
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    const appliedResult = JSON.parse(applied.stdout);
    assert.equal(appliedResult.mode, 'apply');
    assert.equal(appliedResult.sourcePreserved, true);
    assert.equal(appliedResult.report.complete, true);
    assert.ok(fs.existsSync(appliedResult.backup.source));
    assert.ok(fs.existsSync(appliedResult.backup.target));

    assert.equal(readCount(sourcePath, 'SELECT COUNT(*) AS count FROM packaging_accounts'), 1);
    assert.equal(readCount(appliedResult.backup.source, 'SELECT COUNT(*) AS count FROM packaging_accounts'), 1);
    assert.equal(readCount(appliedResult.backup.target, 'SELECT COUNT(*) AS count FROM novated_packaging_profiles'), 0);
    assert.equal(readCount(targetPath, 'SELECT COUNT(*) AS count FROM novated_packaging_profiles'), 1);
    assert.equal(readCount(targetPath, 'SELECT COUNT(*) AS count FROM novated_deeds'), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
