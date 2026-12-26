import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';
import {
  bootstrapLocalErpIdentity,
  ensureLocalErpIdentitySchema,
  resolveLocalErpIdentity,
  LOCAL_ERP_IDENTITY_BOOTSTRAP_EVENT,
} from '../../../src/models/auth/local-erp-identity.js';
import { startHttpServer } from '../../helpers/http.js';

const SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../scripts/bootstrap-local-erp-identity.mjs'
);

function createDb() {
  return createDatabase(':memory:', { seedDefaultAdmin: true });
}

async function login(baseUrl) {
  const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ username: 'admin', password: 'admin' }),
  });
  assert.equal(response.status, 200);
  return (response.headers.get('set-cookie') || '').split(';')[0];
}

test('single-database app creates only inert local identity schema and denies authenticated context until explicit bootstrap', async () => {
  const db = createDb();
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await startHttpServer(app);
  try {
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_metadata').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_bootstrap_audit').get().count), 0);
    const cookie = await login(server.baseUrl);
    const response = await fetch(`${server.baseUrl}/api/v1/identity/context`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, 'ERP_IDENTITY_MISSING');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_metadata').get().count), 0);
  } finally {
    await server.close();
    db.close();
  }
});

test('single-database app startup fails when local identity schema guards are missing', () => {
  const db = createDb();
  try {
    ensureLocalErpIdentitySchema(db);
    db.exec('DROP TRIGGER trg_local_erp_identity_bootstrap_audit_no_delete;');
    assert.throws(
      () => createApp(db),
      (error) => error.code === 'ERP_IDENTITY_MALFORMED'
    );
  } finally {
    db.close();
  }
});

test('explicit local bootstrap binds the persisted tenant GUID and authenticated human principal', async () => {
  const db = createDb();
  try {
    const identity = bootstrapLocalErpIdentity(db, {
      actor: 'test-operator',
      reason: 'Initialise an isolated single-database identity test fixture.',
    });
    assert.match(identity.erpGuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.deepEqual(resolveLocalErpIdentity(db), identity);
    const audit = db.prepare(
      'SELECT event_type AS eventType, erp_guid AS erpGuid, actor, reason FROM erp_identity_bootstrap_audit'
    ).get();
    assert.equal(audit.eventType, LOCAL_ERP_IDENTITY_BOOTSTRAP_EVENT);
    assert.equal(audit.erpGuid, identity.erpGuid);
    assert.equal(audit.actor, 'test-operator');
    assert.equal(audit.reason, 'Initialise an isolated single-database identity test fixture.');
    assert.throws(
      () => bootstrapLocalErpIdentity(db, { actor: 'second-operator', reason: 'Must not replace identity.' }),
      (error) => error.code === 'ERP_IDENTITY_ALREADY_INITIALIZED'
    );

    const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
    const server = await startHttpServer(app);
    try {
      const cookie = await login(server.baseUrl);
      const response = await fetch(`${server.baseUrl}/api/v1/identity/context?erpGuid=00000000-0000-4000-8000-000000000001&tenantErpGuid=00000000-0000-4000-8000-000000000001`, {
        headers: { Cookie: cookie, 'X-ERP-Id': '00000000-0000-4000-8000-000000000001' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-erp-id'), identity.erpGuid);
      const body = await response.json();
      assert.equal(body.context.erpGuid, identity.erpGuid);
      assert.deepEqual(body.identityContext, {
        tenantErpGuid: identity.erpGuid,
        principalType: 'human',
        principalId: '1',
      });
    } finally {
      await server.close();
    }
  } finally {
    db.close();
  }
});


test('single-database human sessions and managed integration bearers produce equivalent trusted envelope shapes', async () => {
  const db = createDb();
  try {
    const identity = bootstrapLocalErpIdentity(db, {
      actor: 'test-operator',
      reason: 'Verify equivalent local human and integration identity envelopes.',
    });
    const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
    const server = await startHttpServer(app);
    try {
      const cookie = await login(server.baseUrl);
      const humanResponse = await fetch(`${server.baseUrl}/api/v1/identity/context`, {
        headers: { Cookie: cookie },
      });
      assert.equal(humanResponse.status, 200);
      const humanPayload = await humanResponse.json();
      assert.deepEqual(Object.keys(humanPayload.identityContext).sort(), [
        'principalId',
        'principalType',
        'tenantErpGuid',
      ]);
      assert.deepEqual(humanPayload.identityContext, {
        tenantErpGuid: identity.erpGuid,
        principalType: 'human',
        principalId: String(humanPayload.context.userId),
      });
      const humanClaims = JSON.parse(
        Buffer.from(humanPayload.contextToken.split('.')[1], 'base64url').toString('utf8')
      );
      assert.deepEqual(
        {
          tenantErpGuid: humanClaims.tenantErpGuid,
          principalType: humanClaims.principalType,
          principalId: humanClaims.principalId,
        },
        humanPayload.identityContext,
        'human signed token claims must exactly match the trusted request envelope'
      );

      const integrationResponse = await fetch(`${server.baseUrl}/api/v1/integrations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: cookie,
        },
        body: JSON.stringify({
          name: 'Local identity envelope test integration',
          slug: 'local-identity-envelope-test',
          applicationName: 'AC-04.1 regression',
          capabilityTier: 'read',
          permissions: ['audit.view'],
          reason: 'Verify local managed-integration principal envelope.',
        }),
      });
      assert.equal(integrationResponse.status, 201);
      const created = await integrationResponse.json();
      // Force distinct record IDs so the principal/credential separation assertion
      // cannot pass or fail merely because independent AUTOINCREMENT tables both start at 1.
      const distinctCredentialId = created.credential.id + 1000;
      db.prepare('UPDATE api_tokens SET id = ? WHERE id = ?')
        .run(distinctCredentialId, created.credential.id);
      created.credential.id = distinctCredentialId;

      const bearerResponse = await fetch(`${server.baseUrl}/api/v1/identity/context`, {
        headers: { Authorization: `Bearer ${created.token}` },
      });
      assert.equal(bearerResponse.status, 200);
      const integrationPayload = await bearerResponse.json();
      assert.deepEqual(
        Object.keys(integrationPayload.identityContext).sort(),
        Object.keys(humanPayload.identityContext).sort(),
        'human and integration paths must expose the same envelope schema'
      );
      assert.deepEqual(integrationPayload.identityContext, {
        tenantErpGuid: identity.erpGuid,
        principalType: 'integration',
        principalId: String(created.integration.id),
      });
      assert.notEqual(
        integrationPayload.identityContext.principalId,
        String(created.credential.id),
        'integration principal identity must not be the credential ID'
      );

      const claims = JSON.parse(
        Buffer.from(integrationPayload.contextToken.split('.')[1], 'base64url').toString('utf8')
      );
      assert.deepEqual(
        {
          tenantErpGuid: claims.tenantErpGuid,
          principalType: claims.principalType,
          principalId: claims.principalId,
        },
        integrationPayload.identityContext,
        'signed token claims must exactly match the trusted request envelope'
      );
      assert.equal(claims.tenantErpGuid, humanPayload.identityContext.tenantErpGuid);
      assert.equal(humanPayload.identityContext.principalType, 'human');
      assert.equal(integrationPayload.identityContext.principalType, 'integration');
    } finally {
      await server.close();
    }
  } finally {
    db.close();
  }
});

test('local identity and bootstrap audit are immutable; an unexpected GUID change fails closed', async () => {
  const db = createDb();
  try {
    const identity = bootstrapLocalErpIdentity(db, {
      actor: 'test-operator',
      reason: 'Verify immutable local identity.',
    });
    assert.match(identity.erpGuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.throws(
      () => db.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1').run('00000000-0000-4000-8000-000000000002'),
      /Local ERP identity is immutable/
    );
    assert.throws(
      () => db.prepare('DELETE FROM erp_metadata WHERE id = 1').run(),
      /Local ERP identity cannot be deleted/
    );
    assert.throws(
      () => db.prepare('UPDATE erp_identity_bootstrap_audit SET reason = ? WHERE id = 1').run('rewritten'),
      /bootstrap audit is immutable/
    );

    db.exec('DROP TRIGGER trg_local_erp_metadata_no_update;');
    db.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1')
      .run('00000000-0000-4000-8000-000000000002');
    db.exec(`
      CREATE TRIGGER trg_local_erp_metadata_no_update
      BEFORE UPDATE ON erp_metadata
      BEGIN
        SELECT RAISE(ABORT, 'Local ERP identity is immutable');
      END;
    `);
    assert.throws(
      () => resolveLocalErpIdentity(db),
      (error) => error.code === 'ERP_IDENTITY_CONFLICT'
    );
    assert.equal(resolveLocalErpIdentitySafe(db), 'ERP_IDENTITY_CONFLICT');
    assert.equal(
      db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid,
      '00000000-0000-4000-8000-000000000002',
      'failed validation must not repair or replace the changed identity'
    );
    const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
    const server = await startHttpServer(app);
    try {
      const cookie = await login(server.baseUrl);
      const response = await fetch(`${server.baseUrl}/api/v1/identity/context`, {
        headers: { Cookie: cookie },
      });
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.equal(body.code, 'ERP_IDENTITY_CONFLICT');
      assert.equal(
        db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid,
        '00000000-0000-4000-8000-000000000002'
      );
    } finally {
      await server.close();
    }
  } finally {
    db.close();
  }
});

function resolveLocalErpIdentitySafe(db) {
  try {
    return resolveLocalErpIdentity(db).erpGuid;
  } catch (error) {
    return error.code;
  }
}

test('failed local bootstrap rolls back both identity and audit rows', () => {
  const db = createDb();
  try {
    ensureLocalErpIdentitySchema(db);
    db.exec(`
      CREATE TRIGGER test_reject_local_identity_audit
      BEFORE INSERT ON erp_identity_bootstrap_audit
      BEGIN
        SELECT RAISE(ABORT, 'injected audit persistence failure');
      END;
    `);
    assert.throws(
      () => bootstrapLocalErpIdentity(db, {
        actor: 'test-operator',
        reason: 'Exercise atomic bootstrap rollback.',
      }),
      /injected audit persistence failure/
    );
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_metadata').get().count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_bootstrap_audit').get().count), 0);
  } finally {
    db.close();
  }
});

test('local bootstrap CLI requires explicit operator confirmation and refuses repeat bootstrap', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-local-identity-')));
  const databasePath = path.join(directory, 'books.db');
  const db = createDatabase(databasePath, { seedDefaultAdmin: true });
  db.close();
  const baseArgs = [
    SCRIPT_PATH,
    '--database', databasePath,
    '--actor', 'cli-test-operator',
    '--reason', 'Initialise a disposable test Books database.',
  ];
  try {
    const refused = spawnSync(process.execPath, baseArgs, { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /explicit --confirm are required/);

    const bootstrapped = spawnSync(process.execPath, [...baseArgs, '--confirm'], { encoding: 'utf8' });
    assert.equal(bootstrapped.status, 0, bootstrapped.stderr);
    assert.match(bootstrapped.stdout, /Local ERP identity bootstrapped successfully/);

    const repeated = spawnSync(process.execPath, [...baseArgs, '--confirm'], { encoding: 'utf8' });
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /already initialised/);

    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const identity = resolveLocalErpIdentity(verifyDb);
      assert.match(identity.erpGuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(Number(verifyDb.prepare('SELECT COUNT(*) AS count FROM erp_identity_bootstrap_audit').get().count), 1);
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('local bootstrap CLI refuses a Catalog-managed systems database path', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-local-identity-catalog-')));
  const systemsDirectory = path.join(directory, 'systems');
  fs.mkdirSync(systemsDirectory, { recursive: true });
  const databasePath = path.join(systemsDirectory, 'books.db');
  const db = createDatabase(databasePath, { seedDefaultAdmin: true });
  db.close();
  try {
    const result = spawnSync(process.execPath, [
      SCRIPT_PATH,
      '--database', databasePath,
      '--actor', 'cli-test-operator',
      '--reason', 'This target belongs to Catalog.',
      '--confirm',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Catalog-managed systems\/ERP directory/);
    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        Number(verifyDb.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'erp_metadata'"
        ).get().count),
        0
      );
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('malformed GUIDs, duplicate metadata rows and missing guards fail closed', () => {
  const malformedGuidDb = createDb();
  try {
    bootstrapLocalErpIdentity(malformedGuidDb, {
      actor: 'test-operator',
      reason: 'Verify malformed local identity rejection.',
    });
    malformedGuidDb.exec('DROP TRIGGER trg_local_erp_metadata_no_update;');
    malformedGuidDb.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1').run('not-a-uuid');
    malformedGuidDb.exec(`
      CREATE TRIGGER trg_local_erp_metadata_no_update
      BEFORE UPDATE ON erp_metadata
      BEGIN
        SELECT RAISE(ABORT, 'Local ERP identity is immutable');
      END;
    `);
    assert.throws(
      () => resolveLocalErpIdentity(malformedGuidDb),
      (error) => error.code === 'ERP_IDENTITY_MALFORMED'
    );
  } finally {
    malformedGuidDb.close();
  }

  const missingGuardDb = createDb();
  try {
    bootstrapLocalErpIdentity(missingGuardDb, {
      actor: 'test-operator',
      reason: 'Verify missing local identity guard rejection.',
    });
    missingGuardDb.exec('DROP TRIGGER trg_local_erp_metadata_no_delete;');
    assert.throws(
      () => resolveLocalErpIdentity(missingGuardDb),
      (error) => error.code === 'ERP_IDENTITY_MALFORMED'
    );
  } finally {
    missingGuardDb.close();
  }

  const duplicateDb = new DatabaseSync(':memory:');
  try {
    duplicateDb.exec(`
      CREATE TABLE accounts (id INTEGER PRIMARY KEY);
      CREATE TABLE journal_entries (id INTEGER PRIMARY KEY);
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE erp_metadata (
        id INTEGER,
        erp_guid TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (id = 1)
      );
      CREATE TABLE erp_identity_bootstrap_audit (
        id INTEGER,
        event_type TEXT NOT NULL,
        erp_guid TEXT NOT NULL,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        CHECK (id = 1)
      );
      INSERT INTO erp_metadata VALUES
        (1, '00000000-0000-4000-8000-000000000001', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z'),
        (1, '00000000-0000-4000-8000-000000000002', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z');
      INSERT INTO erp_identity_bootstrap_audit VALUES
        (1, 'LOCAL_ERP_IDENTITY_BOOTSTRAPPED', '00000000-0000-4000-8000-000000000001', 'test-operator', 'duplicate fixture', '2026-12-26T00:00:00.000Z');
    `);
    assert.throws(
      () => resolveLocalErpIdentity(duplicateDb),
      (error) => error.code === 'ERP_IDENTITY_MALFORMED'
    );
  } finally {
    duplicateDb.close();
  }
});

test('interrupted local identity bootstrap transaction leaves neither row committed', async () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-local-identity-interrupted-')));
  const databasePath = path.join(directory, 'books.db');
  const workerPath = path.join(directory, 'interrupt-bootstrap.mjs');
  const db = createDatabase(databasePath, { seedDefaultAdmin: true });
  ensureLocalErpIdentitySchema(db);
  db.close();
  fs.writeFileSync(workerPath, [
    "import { DatabaseSync } from 'node:sqlite';",
    `const db = new DatabaseSync(${JSON.stringify(databasePath)});`,
    "db.exec('BEGIN IMMEDIATE');",
    "db.prepare('INSERT INTO erp_metadata (id, erp_guid, created_at, updated_at) VALUES (1, ?, ?, ?)').run('00000000-0000-4000-8000-000000000001', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z');",
    "process.stdout.write('READY\\n', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000));",
  ].join('\n'));
  const child = spawn(process.execPath, [workerPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Interrupted bootstrap worker did not reach its transaction checkpoint.')), 5000);
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('READY')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (!output.includes('READY')) reject(new Error(`Bootstrap worker exited before checkpoint: ${code ?? signal}`));
      });
    });
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    child.kill('SIGKILL');
    const exit = await exited;
    assert.equal(exit.signal, 'SIGKILL');
    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(Number(verifyDb.prepare('SELECT COUNT(*) AS count FROM erp_metadata').get().count), 0);
      assert.equal(Number(verifyDb.prepare('SELECT COUNT(*) AS count FROM erp_identity_bootstrap_audit').get().count), 0);
    } finally {
      verifyDb.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('local bootstrap CLI rejects an ineligible non-Books database without creating identity schema', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-local-identity-ineligible-')));
  const databasePath = path.join(directory, 'unrelated.db');
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE unrelated_records (id INTEGER PRIMARY KEY);');
  db.close();
  try {
    const result = spawnSync(process.execPath, [
      SCRIPT_PATH,
      '--database', databasePath,
      '--actor', 'cli-test-operator',
      '--reason', 'This is not a Books database.',
      '--confirm',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not an eligible Books database/);
    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        Number(verifyDb.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'erp_metadata'"
        ).get().count),
        0
      );
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('local bootstrap CLI refuses symlinked directory aliases to Books databases', () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-local-identity-symlink-')));
  const targetDirectory = path.join(directory, 'systems');
  const aliasDirectory = path.join(directory, 'alias');
  fs.mkdirSync(targetDirectory, { recursive: true });
  const databasePath = path.join(targetDirectory, 'books.db');
  const db = createDatabase(databasePath, { seedDefaultAdmin: true });
  db.close();
  fs.symlinkSync(targetDirectory, aliasDirectory, 'dir');
  const aliasedDatabasePath = path.join(aliasDirectory, 'books.db');
  try {
    const result = spawnSync(process.execPath, [
      SCRIPT_PATH,
      '--database', aliasedDatabasePath,
      '--actor', 'cli-test-operator',
      '--reason', 'This path aliases a Catalog-managed database.',
      '--confirm',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /symlinked or non-canonical directory/);
    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        Number(verifyDb.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'erp_metadata'"
        ).get().count),
        0
      );
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
