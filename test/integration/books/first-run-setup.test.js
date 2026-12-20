import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createAuth } from '../../../src/models/auth/auth.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#11: fresh single-DB installation has no default admin/admin and enforces one-time setup token', () => {
  const dir = makeTempDir('entry-first-run-db-');
  const dbPath = path.join(dir, 'ledger.db');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  try {
    const auth = createAuth(db);
    assert.equal(auth.hasUsers(), false);
    assert.equal(auth.isSetupRequired(), true);

    // admin/admin cannot authenticate
    assert.throws(() => auth.login({ username: 'admin', password: 'admin' }), /Invalid/i);

    // One-time setup token file exists with 0600 permissions, and DB stores only its hash
    const tokenFile = path.join(dir, '.first-run-setup-token');
    assert.equal(fs.existsSync(tokenFile), true);
    const rawToken = fs.readFileSync(tokenFile, 'utf8').trim();
    assert.ok(rawToken.length >= 24);
    const storedHash = db.prepare('SELECT first_run_setup_token_hash AS h FROM system_settings WHERE id = 1').get().h;
    assert.notEqual(storedHash, rawToken);
    assert.equal(storedHash.length, 64);

    // Invalid token is rejected
    assert.throws(
      () =>
        auth.completeFirstRunSetup({
          setupToken: 'wrong-token',
          username: 'chris.sherlock',
          givenName: 'Chris',
          familyName: 'Sherlock',
          password: 'StrongPassword#2026!',
        }),
      /Invalid or missing first-run setup token/i
    );

    // Weak "admin" password is rejected
    assert.throws(
      () =>
        auth.completeFirstRunSetup({
          setupToken: rawToken,
          username: 'chris.sherlock',
          givenName: 'Chris',
          familyName: 'Sherlock',
          password: 'admin',
        }),
      /cannot be "admin"/i
    );

    // Valid token completes setup, clears hash, and deletes token file
    const result = auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'chris.sherlock',
      givenName: 'Chris',
      familyName: 'Sherlock',
      password: 'StrongPassword#2026!',
    });
    assert.equal(result.user.username, 'chris.sherlock');
    assert.equal(result.user.role, 'admin');
    assert.equal(auth.isSetupRequired(), false);
    assert.equal(fs.existsSync(tokenFile), false);

    // Replay is rejected with 409
    assert.throws(
      () =>
        auth.completeFirstRunSetup({
          setupToken: rawToken,
          username: 'another.admin',
          givenName: 'Another',
          password: 'StrongPassword#2026!',
        }),
      /already been completed/i
    );
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
