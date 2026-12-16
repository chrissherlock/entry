import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabase,
  runInTransaction,
  withTransaction,
} from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createAuth } from '../src/models/auth/auth.js';
import { createReconciliation } from '../src/models/ledger/reconciliation.js';
import { createRecurring } from '../src/models/ledger/recurring.js';
import { createPeriods } from '../src/models/ledger/periods.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createSystemLogger } from '../src/middleware/logger.js';
import { createApp } from '../src/app.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#7: runInTransaction / withTransaction supports nested savepoints and safe rollback across reconciliation, recurring, and periods', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const reconciliation = createReconciliation(db, ledger);
    const recurring = createRecurring(db, ledger);
    const periods = createPeriods(db, ledger);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };

    // Nested transaction with savepoint rollback inside an outer transaction
    withTransaction(db, () => {
      assert.throws(() => {
        runInTransaction(db, () => {
          db.prepare("INSERT INTO ledgers (name, currency) VALUES ('TempRollback', 'AUD')").run();
          throw new Error('forced inner failure');
        });
      }, /forced inner failure/);

      // Inner insert was rolled back, outer transaction still healthy!
      const rolledBack = db.prepare("SELECT id FROM ledgers WHERE name = 'TempRollback'").get();
      assert.equal(rolledBack, undefined);

      // Call periods, recurring, and reconciliation mutations inside the active outer transaction
      const generated = periods.listFiscalPeriods(1);
      assert.ok(Array.isArray(generated.periods) && generated.periods.length >= 12);

      const accounts = ledger.listAccounts(1);
      const cash = accounts.find((a) => a.type === 'asset');
      const exp = accounts.find((a) => a.type === 'expense');
      assert.ok(cash && exp);

      const tpl = recurring.createTemplate(
        {
          name: 'Nested Monthly Rent',
          description: 'Monthly office rent',
          frequency: 'monthly',
          nextRunDate: '2026-07-15',
          lines: [
            { accountId: exp.id, debit: '100.00', credit: '0.00' },
            { accountId: cash.id, debit: '0.00', credit: '100.00' },
          ],
        },
        1,
        admin
      );
      assert.ok(tpl?.id);

      const rec = reconciliation.startOrUpdateReconciliation(
        {
          accountId: cash.id,
          statementDate: '2026-07-31',
          statementEndingBalance: '0.00',
        },
        1,
        admin
      );
      assert.ok(rec?.id || rec?.reconciliation?.id);
    });
  } finally {
    db.close();
  }
});

test('#7: logger redacts secrets, tracks requestId, and builds sanitized diagnostics bundle', () => {
  const logger = createSystemLogger({ service: 'entry-test' });
  const cyclic = { safe: true };
  cyclic.self = cyclic;

  const extra = {
    requestId: 'req_test_1234',
    password: 'SuperSecretPassword!',
    setupToken: 'raw-setup-token',
    headers: {
      Authorization: 'Bearer secret-token',
      Cookie: 'entry_session=abc123',
      'X-Api-Key': 'key-123',
      'Content-Type': 'application/json',
    },
    hmac: 'sig-123',
    nested: { authorization: 'Bearer secret-token', safe: 'ok' },
    cyclic,
  };

  const rec = logger.recordSystemError(
    'http.error',
    new Error('Failed at file:///Users/secret/src/app.js:42'),
    extra
  );
  assert.equal(rec.password, '[REDACTED]');
  assert.equal(rec.setupToken, '[REDACTED]');
  assert.equal(rec.headers.Authorization, '[REDACTED]');
  assert.equal(rec.headers.Cookie, '[REDACTED]');
  assert.equal(rec.headers['X-Api-Key'], '[REDACTED]');
  assert.equal(rec.headers['Content-Type'], 'application/json');
  assert.equal(rec.hmac, '[REDACTED]');
  assert.equal(rec.nested.authorization, '[REDACTED]');
  assert.equal(rec.nested.safe, 'ok');
  assert.equal(rec.cyclic.safe, true);
  assert.equal(rec.cyclic.self, '[Circular]');

  const bundle = logger.buildDiagnosticBundle({ requestId: 'req_test_1234' });
  assert.equal(bundle.recentErrors.length, 1);
  assert.equal(bundle.recentErrors[0].requestId, 'req_test_1234');
  assert.ok(bundle.logPaths.errLog.endsWith('entry.err.log'));
});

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

test('#11: fresh multi-DB catalog enforces first-run setup and supports automated initialAdmin provisioning', () => {
  const dir1 = makeTempDir('entry-first-run-cat1-');
  const dir2 = makeTempDir('entry-first-run-cat2-');
  const cat1 = createCatalog(dir1, { skipEnvInitialAdmin: true });
  const cat2 = createCatalog(dir2, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'ops.bootstrap',
      displayName: 'Ops Bootstrap',
      password: 'AutomatedStrongPassword#2026!',
    },
  });
  try {
    // Interactive fresh catalog: no admin/admin, setup required
    assert.equal(cat1.isSetupRequired(), true);
    assert.throws(() => cat1.loginCatalogAdmin({ username: 'admin', password: 'admin' }), /Invalid/i);
    const tokenPath = path.join(dir1, '.first-run-setup-token');
    assert.equal(fs.existsSync(tokenPath), true);
    const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();

    const setupRes = cat1.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'chris.catalog',
      displayName: 'Chris Sherlock',
      password: 'CatalogStrongPassword#2026!',
    });
    assert.equal(setupRes.user.username, 'chris.catalog');
    assert.equal(cat1.isSetupRequired(), false);
    assert.equal(fs.existsSync(tokenPath), false);

    // Non-interactive automated catalog: seeded immediately with provided credentials
    assert.equal(cat2.isSetupRequired(), false);
    const autoLogin = cat2.loginCatalogAdmin({
      username: 'ops.bootstrap',
      password: 'AutomatedStrongPassword#2026!',
    });
    assert.equal(autoLogin.user.username, 'ops.bootstrap');
  } finally {
    cat1.closeAll();
    cat2.closeAll();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('#7 + #11: Express API enforces first-run setup, returns X-Request-Id, and serves admin diagnostics + idempotent mutations', async () => {
  const dir = makeTempDir('entry-http-phase0-');
  const dbPath = path.join(dir, 'ledger.db');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Setup status reports setupRequired = true
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/setup-status`);
    assert.equal(statusRes.status, 200);
    assert.ok(statusRes.headers.get('x-request-id'));
    const statusBody = await statusRes.json();
    assert.equal(statusBody.setupRequired, true);

    // 2. Login with admin/admin is blocked with 403 and includes requestId
    const blockedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(blockedLogin.status, 403);
    const blockedBody = await blockedLogin.json();
    assert.ok(blockedBody.requestId);
    assert.equal(blockedBody.requestId, blockedLogin.headers.get('x-request-id'));

    // 3. Complete first-run setup via POST /api/v1/auth/setup
    const rawToken = fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8').trim();
    const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        setupToken: rawToken,
        username: 'chris.sherlock',
        givenName: 'Chris',
        familyName: 'Sherlock',
        password: 'StrongPassword#2026!',
      }),
    });
    assert.equal(setupRes.status, 201);
    const adminCookie = setupRes.headers.get('set-cookie').split(';')[0];

    // 4. Admin diagnostics endpoint returns logPaths and recent errors filtered by requestId
    const diagRes = await fetch(
      `${baseUrl}/api/v1/diagnostics?requestId=${encodeURIComponent(blockedBody.requestId)}`,
      { headers: { Cookie: adminCookie } }
    );
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.ok(diagBody.logPaths?.errLog);
    assert.ok(diagBody.recentErrors.some((e) => e.requestId === blockedBody.requestId));

    // 5. Sign in with operational duty to exercise idempotent fiscal-period task creation + replay + payload conflict
    const opsLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'chris.sherlock',
        password: 'StrongPassword#2026!',
        duty: 'operator',
      }),
    });
    assert.equal(opsLogin.status, 200);
    const opsCookie = opsLogin.headers.get('set-cookie').split(';')[0];

    const fpListRes = await fetch(`${baseUrl}/api/v1/fiscal-periods`, {
      headers: { Cookie: opsCookie },
    });
    assert.equal(fpListRes.status, 200);
    const fpList = await fpListRes.json();
    const firstPeriodId = fpList.periods[0].id;

    const idemKey = 'idem-period-task-001';
    const p1 = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Verify Bank Statements', category: 'reconciliation' }),
    });
    assert.equal(p1.status, 201);
    const p1Body = await p1.json();

    const p2 = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Verify Bank Statements', category: 'reconciliation' }),
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.headers.get('idempotent-replayed'), 'true');
    const p2Body = await p2.json();
    assert.deepEqual(p2Body, p1Body);

    const pConflict = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Different Payload Title', category: 'reconciliation' }),
    });
    assert.equal(pConflict.status, 422);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
