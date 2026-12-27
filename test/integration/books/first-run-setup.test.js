import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase, hashSetupToken, writeFirstRunSetupTokenFile } from '../../../src/models/ledger/db.js';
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
    const tokenStat = fs.lstatSync(tokenFile);
    assert.equal(tokenStat.isSymbolicLink(), false);
    if (process.platform !== 'win32') assert.equal(tokenStat.mode & 0o077, 0);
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


test('Books first-run setup-token creation refuses to overwrite an existing regular file', () => {
  const dir = makeTempDir('entry-first-run-token-existing-');
  const tokenFile = path.join(dir, '.first-run-setup-token');
  const sentinel = 'operator-owned-token-file\\n';
  try {
    fs.writeFileSync(tokenFile, sentinel, { mode: 0o600 });
    assert.throws(
      () => writeFirstRunSetupTokenFile(dir, 'new-secret-token'),
      (error) => error.code === 'EEXIST',
    );
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), sentinel);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books first-run setup-token creation refuses symlink destinations without writing through them', (t) => {
  if (process.platform === 'win32') t.skip('Symlink creation requires platform-specific privileges on Windows.');
  const dir = makeTempDir('entry-first-run-token-symlink-');
  const outsideDir = makeTempDir('entry-first-run-token-outside-');
  const tokenFile = path.join(dir, '.first-run-setup-token');
  const outsideFile = path.join(outsideDir, 'operator-sentinel.txt');
  const sentinel = 'do-not-overwrite\\n';
  try {
    fs.writeFileSync(outsideFile, sentinel);
    try {
      fs.symlinkSync(outsideFile, tokenFile);
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) {
        t.skip(`Symlink creation is unavailable: ${error.code}`);
        return;
      }
      throw error;
    }
    assert.throws(
      () => writeFirstRunSetupTokenFile(dir, 'new-secret-token'),
      (error) => error.code === 'EEXIST',
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), sentinel);
    assert.equal(fs.lstatSync(tokenFile).isSymbolicLink(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Books first-run setup-token creation refuses dangling symlink destinations', (t) => {
  if (process.platform === 'win32') t.skip('Symlink creation requires platform-specific privileges on Windows.');
  const dir = makeTempDir('entry-first-run-token-dangling-');
  const tokenFile = path.join(dir, '.first-run-setup-token');
  try {
    try {
      fs.symlinkSync(path.join(dir, 'missing-target'), tokenFile);
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) {
        t.skip(`Symlink creation is unavailable: ${error.code}`);
        return;
      }
      throw error;
    }
    assert.throws(
      () => writeFirstRunSetupTokenFile(dir, 'new-secret-token'),
      (error) => error.code === 'EEXIST',
    );
    assert.equal(fs.lstatSync(tokenFile).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(dir, 'missing-target')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books first-run setup-token creation refuses a directory at the destination', () => {
  const dir = makeTempDir('entry-first-run-token-directory-');
  const tokenFile = path.join(dir, '.first-run-setup-token');
  try {
    fs.mkdirSync(tokenFile);
    assert.throws(
      () => writeFirstRunSetupTokenFile(dir, 'new-secret-token'),
      (error) => error.code === 'EEXIST' || error.code === 'EISDIR',
    );
    assert.equal(fs.lstatSync(tokenFile).isDirectory(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books first-run setup-token creation removes only its own partial file after a write failure', () => {
  const dir = makeTempDir('entry-first-run-token-write-failure-');
  const tokenFile = path.join(dir, '.first-run-setup-token');
  const writeFailure = new Error('injected token write failure');
  const originalWriteFileSync = fs.writeFileSync;
  try {
    fs.writeFileSync = function patchedWriteFileSync(target, ...args) {
      if (typeof target === 'number') throw writeFailure;
      return originalWriteFileSync.call(this, target, ...args);
    };
    assert.throws(
      () => writeFirstRunSetupTokenFile(dir, 'new-secret-token'),
      (error) => error === writeFailure,
    );
    assert.equal(fs.existsSync(tokenFile), false);
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Books recovers a token file left behind before the database hash was committed', () => {
  const dir = makeTempDir('entry-books-token-file-first-');
  const dbPath = path.join(dir, 'ledger.db');
  const token = 'books-recovery-token-2026';
  const tokenPath = path.join(dir, '.first-run-setup-token');
  try {
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
    const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    try {
      const hash = db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
      assert.equal(hash, (hashSetupToken(token)));
      assert.equal(fs.readFileSync(tokenPath, 'utf8'), `${token}\n`);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books republishes only ENTRY_SETUP_TOKEN matching an existing hash after restart', () => {
  const dir = makeTempDir('entry-books-token-republish-');
  const dbPath = path.join(dir, 'ledger.db');
  const token = 'books-configured-recovery-token';
  const originalSetupToken = process.env.ENTRY_SETUP_TOKEN;
  try {
    process.env.ENTRY_SETUP_TOKEN = token;
    const first = createDatabase(dbPath, {
      skipEnvInitialAdmin: true,
      writeSetupTokenFile: false,
    });
    const originalHash = first.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    first.close();

    const recovered = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    try {
      assert.equal(recovered.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, originalHash);
      assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
    } finally {
      recovered.close();
    }
  } finally {
    if (originalSetupToken === undefined) delete process.env.ENTRY_SETUP_TOKEN;
    else process.env.ENTRY_SETUP_TOKEN = originalSetupToken;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books refuses to replace a committed setup-token hash when the configured recovery token differs', () => {
  const dir = makeTempDir('entry-books-token-mismatch-');
  const dbPath = path.join(dir, 'ledger.db');
  const token = 'books-original-recovery-token';
  try {
    const first = createDatabase(dbPath, {
      skipEnvInitialAdmin: true,
      setupToken: token,
      writeSetupTokenFile: false,
    });
    const originalHash = first.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    first.close();

    assert.throws(
      () => createDatabase(dbPath, { skipEnvInitialAdmin: true, setupToken: 'different-recovery-token' }),
      /does not match the committed first-run setup token hash/i,
    );
    const probe = new DatabaseSync(dbPath);
    try {
      assert.equal(probe.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, originalHash);
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books token publication failure leaves no committed hash and restart can complete setup-token publication', () => {
  const dir = makeTempDir('entry-books-token-publication-retry-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const token = 'books-publication-retry-token';
  try {
    fs.mkdirSync(tokenPath);
    assert.throws(
      () => createDatabase(dbPath, { skipEnvInitialAdmin: true, setupToken: token }),
      /must be a regular, non-symlink file/i,
    );
    const probe = new DatabaseSync(dbPath);
    try {
      const settingsTable = probe.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'system_settings'"
      ).get();
      assert.equal(settingsTable, undefined, 'failed first-run setup must roll back the schema/hash transaction');
    } finally {
      probe.close();
    }
    fs.rmSync(tokenPath, { recursive: true, force: true });
    const recovered = createDatabase(dbPath, { skipEnvInitialAdmin: true, setupToken: token });
    try {
      assert.equal(recovered.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, (hashSetupToken(token)));
      assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
    } finally {
      recovered.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



test('Books refuses to recover a committed hash when ENTRY_SETUP_TOKEN is absent', () => {
  const dir = makeTempDir('entry-books-token-absent-');
  const dbPath = path.join(dir, 'ledger.db');
  const token = 'books-original-token-when-env-absent';
  const originalSetupToken = process.env.ENTRY_SETUP_TOKEN;
  try {
    delete process.env.ENTRY_SETUP_TOKEN;
    const first = createDatabase(dbPath, {
      skipEnvInitialAdmin: true,
      setupToken: token,
      writeSetupTokenFile: false,
    });
    const originalHash = first.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    first.close();
    assert.throws(
      () => createDatabase(dbPath, { skipEnvInitialAdmin: true }),
      /token hash exists but its token file is missing/i,
    );
    const probe = new DatabaseSync(dbPath);
    try {
      assert.equal(probe.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, originalHash);
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }
  } finally {
    if (originalSetupToken === undefined) delete process.env.ENTRY_SETUP_TOKEN;
    else process.env.ENTRY_SETUP_TOKEN = originalSetupToken;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Books preserves an existing valid setup token file and matching hash across restart', () => {
  const dir = makeTempDir('entry-books-token-valid-restart-');
  const dbPath = path.join(dir, 'ledger.db');
  let first;
  let restarted;
  try {
    first = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    const tokenPath = path.join(dir, '.first-run-setup-token');
    const originalToken = fs.readFileSync(tokenPath, 'utf8');
    const originalHash = first.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash;
    first.close();
    first = null;

    restarted = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    assert.equal(restarted.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, originalHash);
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), originalToken);
  } finally {
    restarted?.close();
    first?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Books injected token-file write failure rolls back the hash and permits restart recovery', () => {
  const dir = makeTempDir('entry-books-token-write-injected-');
  const dbPath = path.join(dir, 'ledger.db');
  const token = 'books-injected-write-failure-token';
  const injectedFailure = new Error('injected Books token-file publication failure');
  const originalWriteFileSync = fs.writeFileSync;
  let recovered;
  try {
    fs.writeFileSync = function patchedWriteFileSync(target, ...args) {
      if (typeof target === 'number') throw injectedFailure;
      return originalWriteFileSync.call(this, target, ...args);
    };
    assert.throws(
      () => createDatabase(dbPath, { skipEnvInitialAdmin: true, setupToken: token }),
      (error) => error === injectedFailure,
    );
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }

  try {
    const probe = new DatabaseSync(dbPath);
    try {
      const settingsTable = probe.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'system_settings'"
      ).get();
      assert.equal(settingsTable, undefined);
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }

    recovered = createDatabase(dbPath, { skipEnvInitialAdmin: true, setupToken: token });
    assert.equal(recovered.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, hashSetupToken(token));
    assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
  } finally {
    recovered?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Books setup keeps administrator creation committed and retries token retirement after unlink failure', () => {
  const dir = makeTempDir('entry-books-token-retirement-retry-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const auth = createAuth(db);
  const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();
  const originalUnlinkSync = fs.unlinkSync;
  const originalWarn = console.warn;
  const warnings = [];

  try {
    fs.unlinkSync = function patchedUnlinkSync(target, ...args) {
      if (path.resolve(String(target)) === path.resolve(tokenPath)) {
        const error = new Error('injected setup-token retirement permission failure');
        error.code = 'EACCES';
        throw error;
      }
      return originalUnlinkSync.call(this, target, ...args);
    };
    console.warn = (...args) => warnings.push(args);

    const result = auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'books.retirement.admin',
      givenName: 'Books',
      familyName: 'Retirement',
      password: 'StrongPassword#2026!',
    });

    assert.equal(result.user.username, 'books.retirement.admin');
    assert.equal(auth.hasUsers(), true);
    assert.equal(auth.isSetupRequired(), false);
    assert.equal(fs.existsSync(tokenPath), true);
    assert.equal(
      db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      hashSetupToken(rawToken),
      'the hash remains only as a pending-cleanup identity marker',
    );
    assert.equal(warnings.length, 1);
    const warningText = warnings.flat().map((value) => (
      typeof value === 'string' ? value : JSON.stringify(value)
    )).join(' ');
    assert.match(warningText, /EACCES/);
    assert.doesNotMatch(warningText, new RegExp(rawToken));
  } finally {
    fs.unlinkSync = originalUnlinkSync;
    console.warn = originalWarn;
    db.close();
  }

  const retryWarnings = [];
  const originalRetryWarn = console.warn;
  let failedRetry;
  try {
    fs.unlinkSync = function patchedRetryUnlinkSync(target, ...args) {
      if (path.resolve(String(target)) === path.resolve(tokenPath)) {
        const error = new Error('injected setup-token retirement I/O failure');
        error.code = 'EIO';
        throw error;
      }
      return originalUnlinkSync.call(this, target, ...args);
    };
    console.warn = (...args) => retryWarnings.push(args);
    failedRetry = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    assert.equal(fs.existsSync(tokenPath), true, 'an I/O failure preserves the expected token file for another retry');
    assert.equal(
      failedRetry.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      hashSetupToken(rawToken),
    );
    const retryWarningText = retryWarnings.flat().map((value) => (
      typeof value === 'string' ? value : JSON.stringify(value)
    )).join(' ');
    assert.match(retryWarningText, /EIO/);
    assert.doesNotMatch(retryWarningText, new RegExp(rawToken));
  } finally {
    fs.unlinkSync = originalUnlinkSync;
    console.warn = originalRetryWarn;
    if (failedRetry) failedRetry.close();
  }

  const restarted = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  try {
    assert.equal(fs.existsSync(tokenPath), false, 'startup retries and completes the matching token-file retirement');
    assert.equal(
      restarted.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      '',
      'the cleanup marker is cleared only after the file is absent',
    );
    assert.equal(Number(restarted.prepare('SELECT COUNT(*) AS count FROM users').get().count), 1);
  } finally {
    restarted.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books setup preserves a replaced symlink and does not delete its outside target during retirement', (t) => {
  if (process.platform === 'win32') t.skip('Symlink creation requires platform-specific privileges on Windows.');
  const dir = makeTempDir('entry-books-token-retirement-symlink-');
  const outsideDir = makeTempDir('entry-books-token-retirement-outside-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const outsideFile = path.join(outsideDir, 'operator-sentinel.txt');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const auth = createAuth(db);
  const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();
  const originalWarn = console.warn;
  const warnings = [];

  try {
    fs.writeFileSync(outsideFile, 'preserve-this-operator-file');
    fs.unlinkSync(tokenPath);
    fs.symlinkSync(outsideFile, tokenPath);
    console.warn = (...args) => warnings.push(args);

    const result = auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'books.symlink.admin',
      givenName: 'Books',
      familyName: 'Symlink',
      password: 'StrongPassword#2026!',
    });

    assert.equal(result.user.username, 'books.symlink.admin');
    assert.equal(auth.hasUsers(), true);
    assert.equal(fs.lstatSync(tokenPath).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'preserve-this-operator-file');
    assert.equal(
      db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      hashSetupToken(rawToken),
    );
    const warningText = warnings.flat().map((value) => (
      typeof value === 'string' ? value : JSON.stringify(value)
    )).join(' ');
    assert.doesNotMatch(warningText, new RegExp(rawToken));
  } finally {
    console.warn = originalWarn;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Books setup treats an already-absent token file as retired and clears its hash marker', () => {
  const dir = makeTempDir('entry-books-token-retirement-absent-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const auth = createAuth(db);
  const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();

  try {
    fs.unlinkSync(tokenPath);
    const result = auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'books.absent.admin',
      givenName: 'Books',
      familyName: 'Absent',
      password: 'StrongPassword#2026!',
    });
    assert.equal(result.user.username, 'books.absent.admin');
    assert.equal(fs.existsSync(tokenPath), false);
    assert.equal(
      db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      '',
    );
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Books startup warns and preserves a legacy stale token file when its cleanup hash is already empty', () => {
  const dir = makeTempDir('entry-books-token-retirement-legacy-stale-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const auth = createAuth(db);
  const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();
  const originalWarn = console.warn;
  let restarted;

  try {
    auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'books.legacy.stale.admin',
      givenName: 'Books',
      familyName: 'Legacy',
      password: 'StrongPassword#2026!',
    });
    assert.equal(fs.existsSync(tokenPath), false);

    // Simulate a pre-fix installation where cleanup failed after the hash was cleared.
    fs.writeFileSync(tokenPath, `${rawToken}\n`, { mode: 0o600 });
    let legacyCleanupWarning = '';
    console.warn = (...args) => {
      const text = args.map((value) => (
        typeof value === 'string' ? value : JSON.stringify(value)
      )).join(' ');
      assert.doesNotMatch(text, new RegExp(rawToken));
      if (text.includes('SETUP_TOKEN_CLEANUP_HASH_MISSING')) {
        legacyCleanupWarning = text;
      }
    };
    db.close();

    restarted = createDatabase(dbPath, { skipEnvInitialAdmin: true });
    assert.equal(fs.existsSync(tokenPath), true, 'legacy file is preserved because its identity cannot be proven');
    assert.equal(
      restarted.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash,
      '',
    );
    assert.match(legacyCleanupWarning, /SETUP_TOKEN_CLEANUP_HASH_MISSING/);
  } finally {
    console.warn = originalWarn;
    if (restarted) restarted.close();
    try { db.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Books setup preserves a token file whose contents no longer match its cleanup hash', () => {
  const dir = makeTempDir('entry-books-token-retirement-hash-mismatch-');
  const dbPath = path.join(dir, 'ledger.db');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const auth = createAuth(db);
  const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();
  const originalWarn = console.warn;
  const warnings = [];
  try {
    fs.writeFileSync(tokenPath, 'different-content\n', { mode: 0o600 });
    console.warn = (...args) => warnings.push(args);
    const result = auth.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'books.mismatch.admin',
      givenName: 'Books',
      familyName: 'Mismatch',
      password: 'StrongPassword#2026!',
    });
    assert.equal(result.user.username, 'books.mismatch.admin');
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), 'different-content\n');
    assert.equal(db.prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1').get().hash, hashSetupToken(rawToken));
    const warningText = warnings.flat().map((value) => typeof value === 'string' ? value : JSON.stringify(value)).join(' ');
    assert.match(warningText, /ERR_SETUP_TOKEN_FILE_HASH_MISMATCH/);
    assert.doesNotMatch(warningText, new RegExp(rawToken));
  } finally {
    console.warn = originalWarn;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
