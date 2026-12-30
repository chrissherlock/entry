import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function reservedGenerationTargetPath(catalog, dataDir, targetRole) {
  const row = catalog.catalogDb.prepare(
    'SELECT generation_id AS generationId, erp_guid AS erpGuid FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
  ).get();
  assert.ok(row, 'clone must reserve a path generation before touching target storage');
  const generation = catalog.pathReservations.read({
    generationId: row.generationId,
    erpGuid: row.erpGuid,
  });
  const claim = generation?.claims.find((entry) => entry.targetRole === targetRole);
  assert.ok(claim, `clone generation must reserve the ${targetRole} path`);
  return path.resolve(fs.realpathSync(dataDir), ...claim.relativePath.split('/'));
}

function assertFreshRegisteredIdentity(catalog, source, target) {
  assert.notEqual(target.erpGuid, source.erpGuid, 'new tenant must receive a fresh ERP GUID');
  const sourceErp = catalog.catalogDb.prepare(
    'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
  ).get(source.erpGuid);
  const targetErp = catalog.catalogDb.prepare(
    'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
  ).get(target.erpGuid);
  assert.deepEqual({ ...sourceErp }, {
    erp_guid: source.erpGuid,
    lifecycle_state: 'ACTIVE',
    origin_system_id: source.id,
  });
  assert.equal(targetErp?.lifecycle_state, 'ACTIVE');
  assert.equal(targetErp?.origin_system_id, target.id);

  const sourceModules = catalog.catalogDb.prepare(
    'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
  ).all(source.erpGuid);
  const targetModules = catalog.catalogDb.prepare(
    'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
  ).all(target.erpGuid);
  assert.equal(targetModules.length, sourceModules.length, 'target must register every source module type');
  assert.deepEqual(sourceModules.map((row) => row.module_type), targetModules.map((row) => row.module_type));
  for (let index = 0; index < sourceModules.length; index += 1) {
    assert.notEqual(
      targetModules[index].module_guid,
      sourceModules[index].module_guid,
      `target ${targetModules[index].module_type} module GUID must be fresh`,
    );
    assert.equal(targetModules[index].lifecycle_state, 'ACTIVE');
  }
  assert.equal(
    new Set(targetModules.map((row) => row.module_guid)).size,
    targetModules.length,
    'target module GUIDs must be unique',
  );
  assert.equal(
    catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).count,
    1,
    'clone must not duplicate or replace the source ERP identity row',
  );
}

function assertPersistedErpIdentity(ctx, system) {
  const rows = ctx.erpStore.db.prepare(
    'SELECT id, erp_guid FROM erp_metadata ORDER BY id'
  ).all();
  assert.deepEqual(
    rows.map((row) => ({ id: Number(row.id), erp_guid: row.erp_guid })),
    [{ id: 1, erp_guid: system.erpGuid }],
    'the target ERP metadata row must contain exactly the fresh Catalog GUID',
  );
}

function snapshotBooksLogicalState(db) {
  const schema = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all().map((row) => ({ ...row }));
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const tableContents = tables.map(({ name }) => {
    const quotedName = `"${String(name).replaceAll('"', '""')}"`;
    const rows = db.prepare(`SELECT * FROM ${quotedName}`).all()
      .map((row) => ({ ...row }))
      .sort((left, right) => {
        const leftKey = JSON.stringify(left);
        const rightKey = JSON.stringify(right);
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      });
    return { name, rows };
  });
  return { schema, tableContents };
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function assertActivePathGeneration(catalog, system) {
  assert.ok(system.pathGenerationId, 'new systems must expose their immutable path-generation ID');
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
  assert.ok(generation.claims.length > 0);
  return generation;
}

function snapshotUsernameAttribution(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const snapshot = {};
  for (const { name: tableName } of tables) {
    if (tableName === 'audit_logs') continue;
    const quotedTable = `"${String(tableName).replaceAll('"', '""')}"`;
    const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
    for (const column of columns) {
      if (!String(column.name || '').toLowerCase().endsWith('_username')) continue;
      const quotedColumn = `"${String(column.name).replaceAll('"', '""')}"`;
      snapshot[`${tableName}.${column.name}`] = db.prepare(
        `SELECT ${quotedColumn} AS value FROM ${quotedTable}
         WHERE ${quotedColumn} IS NOT NULL AND TRIM(CAST(${quotedColumn} AS TEXT)) <> ''
         ORDER BY ${quotedColumn}`
      ).all().map((row) => String(row.value));
    }
  }
  return snapshot;
}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 1) {
test('DEV/TEST/PROD environments, default system selection, and De-Identified vs Structure-Only cloning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-clone-'));
  let catalog = null;
  try {
    catalog = createCatalog(tmpDir);
    const prod = catalog.createSystem({
      name: 'Acme Pty Ltd',
      currency: 'AUD',
      environment: 'prod',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'alice.smith',
        email: 'alice.smith@example.com',
        givenName: 'Alice',
        familyName: 'Realname',
        password: 'RealProdPassword123',
        adminRole: 'admin',
      },
    });
    assert.equal(prod.environment, 'prod');
    assertActivePathGeneration(catalog, prod);

    // Seed PROD with an operational user, sensitive contact PII, a balanced journal entry, and an attachment metadata row
    const prodCtx = catalog.getSystemContext(prod.slug);
    const prodOp = prodCtx.auth.createUser({
      username: 'bob.operator@example.com',
      email: 'bob.operator@example.com',
      givenName: 'Bob',
      familyName: 'Operator',
      password: 'OperatorPassword123',
      role: 'owner',
    });
    // This source username deliberately collides with the first normal target pseudonym.
    prodCtx.auth.createUser({
      username: 'sandbox-user-000001',
      email: 'collision@example.com',
      givenName: 'Collision',
      familyName: 'Sentinel',
      password: 'CollisionSourcePassword123',
      role: 'owner',
    });
    prodCtx.db
      .prepare(
        `INSERT INTO contacts (ledger_id, contact_type, name, email, phone, tax_id, address, notes, created_at)
         VALUES (1, 'vendor', 'Secret Supplier Pty Ltd', 'billing@secretsupplier.com.au', '+61 412 345 678', '51 824 753 556', '123 Real St Sydney', 'VIP', '2026-02-01T00:00:00Z')`
      )
      .run();
    const cash = prodCtx.ledger.listAccounts(1).find((a) => a.code === '1000');
    const equity = prodCtx.ledger.listAccounts(1).find((a) => a.type === 'equity');
    const je = prodCtx.ledger.createJournalEntry(
      {
        entryDate: '2026-02-01',
        description: 'Payment to Secret Supplier Pty Ltd (billing@secretsupplier.com.au)',
        lines: [
          { accountId: cash.id, debit: '2500.00', memo: 'Call +61 412 345 678' },
          { accountId: equity.id, credit: '2500.00' },
        ],
      },
      1,
      prodOp
    );
    prodCtx.db
      .prepare(
        `INSERT INTO entry_attachments (ledger_id, entry_id, filename, mime_type, size_bytes, sha256, storage_key, uploaded_by_username)
         VALUES (1, ?, 'secret-receipt.pdf', 'application/pdf', 1024, 'deadbeef', 'secret.pdf', 'alice.smith')`
      )
      .run(je.id);

    const prodAdminId = Number(prodCtx.db.prepare(
      "SELECT id FROM users WHERE username = 'alice.smith'"
    ).get().id);
    prodCtx.db.prepare(
      `INSERT INTO approval_requests (
        ledger_id, entity_type, entity_id, amount_cents, summary, payload_json, status,
        created_by_user_id, created_by_username, approved_by_user_id, approved_by_username,
        approved_at, rejection_reason, created_at
      ) VALUES (1, 'journal_entry', ?, 250000, 'Source approval', '{}', 'posted',
        ?, ?, ?, 'alice.smith', '2026-02-01T00:00:00Z', '', '2026-02-01T00:00:00Z')`
    ).run(je.id, prodOp.id, prodOp.username, prodAdminId);
    const commandLogExists = prodCtx.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'accounting_command_log'"
    ).get();
    if (commandLogExists) {
      prodCtx.db.prepare(
        "INSERT INTO accounting_command_log (ledger_id, command_type, actor_username) VALUES (1, 'clone-identity-test', 'external-operator@example.com')"
      ).run();
    }
    const sourceUsersBefore = prodCtx.db.prepare(
      'SELECT id, username, email, role, admin_role, password_hash, admin_password_hash FROM users ORDER BY id'
    ).all().map((row) => ({ ...row }));
    const sourceAttributionBefore = snapshotUsernameAttribution(prodCtx.db);

    // 1. De-Identified Data Clone into DEV
    const devClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (DEV)',
      environment: 'dev',
      cloneMode: 'deidentified',
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'SandboxDevPassword1',
    });
    assert.equal(devClone.system.environment, 'dev');
    const devGeneration = assertActivePathGeneration(catalog, devClone.system);
    assert.notEqual(devClone.system.pathGenerationId, prod.pathGenerationId);
    assertFreshRegisteredIdentity(catalog, prod, devClone.system);
    assert.ok(devGeneration.claims.some((claim) => claim.relativePath === `apps/leasing/${devClone.system.slug}.db`));
    assert.equal(devClone.deidentifySummary.contactsScrubbed, 1);
    assert.equal(devClone.deidentifySummary.attachmentsStripped, 1);
    assert.ok(devClone.deidentifySummary.usernameAttributionsPseudonymised >= 2);

    const devCtx = catalog.getSystemContext(devClone.system.slug);
    assertPersistedErpIdentity(devCtx, devClone.system);

    const copiedUsers = devCtx.db.prepare(
      'SELECT id, username, email, role, admin_role, is_disabled, password_hash, admin_password_hash FROM users WHERE id <= ? ORDER BY id'
    ).all(sourceUsersBefore.at(-1).id);
    assert.equal(copiedUsers.length, sourceUsersBefore.length);
    for (let index = 0; index < sourceUsersBefore.length; index += 1) {
      const sourceUser = sourceUsersBefore[index];
      const copiedUser = copiedUsers[index];
      const suffix = String(sourceUser.id).padStart(6, '0');
      assert.equal(copiedUser.id, sourceUser.id);
      assert.equal(copiedUser.username, `sandbox-clone-user-1-${suffix}`);
      assert.equal(copiedUser.email, `${copiedUser.username}@redacted.invalid`);
      assert.equal(copiedUser.role, sourceUser.role);
      assert.equal(copiedUser.admin_role, sourceUser.admin_role);
      assert.equal(copiedUser.is_disabled, 1);
      assert.equal(copiedUser.password_hash, '');
      assert.equal(copiedUser.admin_password_hash, '');
    }
    assert.equal(new Set(copiedUsers.map((row) => row.username.toLowerCase())).size, copiedUsers.length);
    assert.equal(new Set(copiedUsers.map((row) => row.email.toLowerCase())).size, copiedUsers.length);
    assert.deepEqual(devCtx.db.prepare('PRAGMA foreign_key_check').all(), []);

    const sourceIdentifiers = new Set([
      ...sourceUsersBefore.flatMap((row) => [row.username, row.email]),
      ...Object.values(sourceAttributionBefore).flat().filter((value) =>
        !['system', 'anonymous', 'unknown', 'service'].includes(String(value).trim().toLowerCase())
      ),
    ].filter(Boolean).map((value) => String(value).trim().toLowerCase()));
    const clonedAttribution = snapshotUsernameAttribution(devCtx.db);
    for (const [field, values] of Object.entries(clonedAttribution)) {
      for (const value of values) {
        assert.equal(
          sourceIdentifiers.has(value.trim().toLowerCase()),
          false,
          `source user identifier survived in cloned attribution field ${field}: ${value}`,
        );
      }
    }
    const clonedApproval = devCtx.db.prepare(
      'SELECT created_by_username, approved_by_username FROM approval_requests ORDER BY id DESC LIMIT 1'
    ).get();
    assert.equal(clonedApproval.created_by_username, `sandbox-clone-user-1-${String(prodOp.id).padStart(6, '0')}`);
    assert.equal(clonedApproval.approved_by_username, `sandbox-clone-user-1-${String(prodAdminId).padStart(6, '0')}`);
    if (commandLogExists) {
      const clonedCommand = devCtx.db.prepare(
        "SELECT actor_username FROM accounting_command_log WHERE command_type = 'clone-identity-test'"
      ).get();
      assert.match(clonedCommand.actor_username, /^sandbox-actor-\d{3,}$/);
    }

    assert.deepEqual(
      prodCtx.db.prepare(
        'SELECT id, username, email, role, admin_role, password_hash, admin_password_hash FROM users ORDER BY id'
      ).all().map((row) => ({ ...row })),
      sourceUsersBefore,
      'de-identification must not mutate source user identity or credentials',
    );
    assert.deepEqual(snapshotUsernameAttribution(prodCtx.db), sourceAttributionBefore);
    assert.equal(
      devCtx.auth.login({ username: 'test-bootstrap-operator', password: 'SandboxDevPassword1', duty: 'admin' }).user.username,
      'test-bootstrap-operator',
      'the fresh bootstrap administrator must remain usable',
    );
    assert.throws(
      () => devCtx.auth.login({ username: copiedUsers[0].username, password: 'RealProdPassword123', duty: 'admin' }),
      (error) => error?.status === 401 || error?.statusCode === 401,
      'copied source credentials must not authenticate in the clone',
    );
    const devContacts = devCtx.db.prepare('SELECT name, email, phone, tax_id FROM contacts').all();
    assert.equal(devContacts[0].name, 'Vendor 001');
    assert.match(devContacts[0].email, /@redacted\.invalid$/);
    assert.equal(devContacts[0].phone, '');
    assert.equal(devContacts[0].tax_id, '');

    // Attachments stripped, sessions wiped, and PII scrubbed from journal entry text
    assert.equal(devCtx.db.prepare('SELECT COUNT(*) AS c FROM entry_attachments').get().c, 0);
    const devJe = devCtx.db.prepare('SELECT description FROM journal_entries WHERE id = ?').get(je.id);
    assert.ok(!devJe.description.includes('Secret Supplier'));
    assert.ok(!devJe.description.includes('billing@secretsupplier.com.au'));
    assert.ok(devJe.description.includes('Vendor 001'));

    // Trial Balance remains 100% balanced in the de-identified clone!
    const devLines = devCtx.db
      .prepare('SELECT SUM(debit_cents) AS dr, SUM(credit_cents) AS cr FROM journal_lines')
      .get();
    assert.equal(devLines.dr, 250000);
    assert.equal(devLines.cr, 250000);

    // 2. Structure-Only Clone into TEST (zero transactions, full CoA)
    const testClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (TEST)',
      environment: 'test',
      cloneMode: 'structure_only',
      selectedUserIds: [prodOp.id],
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'SandboxTestPassword1',
    });
    assert.equal(testClone.system.environment, 'test');
    assertActivePathGeneration(catalog, testClone.system);
    assert.notEqual(testClone.system.pathGenerationId, prod.pathGenerationId);
    assertFreshRegisteredIdentity(catalog, prod, testClone.system);
    const testCtx = catalog.getSystemContext(testClone.system.slug);
    assertPersistedErpIdentity(testCtx, testClone.system);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, 0);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM contacts').get().c, 0);
    assert.ok(testCtx.ledger.listAccounts(1).length >= prodCtx.ledger.listAccounts(1).length);
    assert.equal(testClone.userMigrationSummary.migratedCount, 1);
    const selectedStructureUser = testCtx.db.prepare(
      'SELECT username, email, role, is_disabled, password_hash, admin_password_hash FROM users WHERE username = ?'
    ).get(prodOp.username);
    assert.ok(selectedStructureUser, 'explicitly selected structure-clone users must be retained');
    assert.equal(selectedStructureUser.email, 'bob.operator@example.com');
    assert.equal(selectedStructureUser.role, 'owner');
    assert.equal(selectedStructureUser.is_disabled, 1);
    assert.equal(selectedStructureUser.password_hash, '');
    assert.equal(selectedStructureUser.admin_password_hash, '');
    assert.equal(
      testCtx.auth.login({ username: 'test-bootstrap-operator', password: 'SandboxTestPassword1', duty: 'admin' }).user.username,
      'test-bootstrap-operator',
      'the structure-clone bootstrap administrator must remain usable',
    );
    assert.throws(
      () => testCtx.auth.login({ username: prodOp.username, password: 'OperatorPassword123', duty: 'operator' }),
      (error) => error?.status === 401 || error?.status === 403,
      'selected copied users must require fresh credentials under the existing policy',
    );

    // 3. A failed clone copy must roll back only its newly reserved generation.
    const outsideSentinel = path.join(tmpDir, 'outside-clone-sentinel.txt');
    fs.writeFileSync(outsideSentinel, 'must remain untouched');
    const sourceSymlink = path.join(tmpDir, 'systems', prod.attachmentsDirname, 'linked-outside.txt');
    fs.symlinkSync(outsideSentinel, sourceSymlink);
    assert.throws(
      () => catalog.cloneSystem(prod.id, {
        name: 'Acme Pty Ltd (SYMLINK FAIL)',
        environment: 'dev',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'SandboxDevPassword1',
      }),
      /symbolic link/i,
    );
    assert.equal(fs.readFileSync(outsideSentinel, 'utf8'), 'must remain untouched');
    const failedCloneGenerationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(failedCloneGenerationRow.lifecycleState, 'retired');
    const failedCloneGeneration = catalog.pathReservations.read({
      generationId: failedCloneGenerationRow.generationId,
      erpGuid: failedCloneGenerationRow.erpGuid,
    });
    assert.ok(failedCloneGeneration.claims.every((claim) => claim.state === 'released'));
    for (const claim of failedCloneGeneration.claims) {
      assert.equal(
        fs.existsSync(path.join(tmpDir, ...claim.relativePath.split('/'))),
        false,
        `failed clone must remove ${claim.relativePath}`,
      );
    }
    fs.unlinkSync(sourceSymlink);

    // 4. Default System selection
    catalog.setDefaultSystem(prod.id, 'admin');
    assert.equal(catalog.getDefaultSystemId(), prod.id);
    assert.equal(catalog.getSystemById(prod.id).isDefault, true);
    assert.equal(catalog.getSystemById(devClone.system.id).isDefault, false);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 1) {
test('clone-as-new rejects archived sources before provisioning a target', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-archived-source-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Archived Clone Source',
    provisionModulesNow: false,
  });
  // Keep another active bookkeeping system so Catalog permits archiving the source.
  catalog.createSystem({
    name: 'Active Clone Control System',
    provisionModulesNow: false,
  });
  catalog.setSystemArchived(source.id, true, 'admin');

  assert.throws(
    () => catalog.cloneSystem(source.id, {
      name: 'Must Not Clone Archived Source',
      cloneMode: 'structure_only',
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'FreshClonePassword123',
    }),
    (error) => error?.code === 'CLONE_SOURCE_NOT_ACTIVE',
  );
  assert.equal(catalog.getSystemById(source.id).isArchived, true);
  assert.equal(catalog.listSystems({ includeArchived: true }).some(
    (system) => system.name === 'Must Not Clone Archived Source'
  ), false);
});


}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 1) {
test('clone idempotency is bound to the authenticated actor and unchanged target state', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-actor-idempotency-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Actor-Bound Clone Source',
    provisionModulesNow: false,
  });
  const request = {
    name: 'Actor-Bound Clone Target',
    cloneMode: 'structure_only',
    devAdminUsername: 'test-bootstrap-operator',
    devPassword: 'FreshClonePassword123',
    provisioningOperationKey: 'actor-bound-clone-operation-1',
    actorId: 'catalog-admin:101',
  };
  const created = catalog.cloneSystem(source.id, request, 'catalog-admin');
  assert.equal(created.system.name, request.name);

  assert.throws(
    () => catalog.cloneSystem(source.id, { ...request, actorId: 'catalog-admin:202' }, 'catalog-admin'),
    (error) => error?.code === 'IDEMPOTENCY_KEY_REUSED',
  );

  catalog.setSystemArchived(created.system.id, true, 'catalog-admin');
  assert.throws(
    () => catalog.cloneSystem(source.id, request, 'catalog-admin'),
    (error) => error?.code === 'IDEMPOTENCY_TARGET_CHANGED',
  );
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 1) {
test('clone modes enforce exact Books, ERP, satellite and attachment data boundaries', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-data-boundary-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Clone Data Boundary Source',
    provisionModulesNow: false,
  });
  const sourceCtx = catalog.getSystemContext(source.slug);
  sourceCtx.db.exec('CREATE TABLE clone_source_books_marker (value TEXT NOT NULL)');
  sourceCtx.db.prepare('INSERT INTO clone_source_books_marker (value) VALUES (?)').run('BOOKS_SOURCE_SENTINEL');
  sourceCtx.erpStore.db.exec('CREATE TABLE clone_source_erp_marker (value TEXT NOT NULL)');
  sourceCtx.erpStore.db.prepare('INSERT INTO clone_source_erp_marker (value) VALUES (?)').run('ERP_SOURCE_SENTINEL');

  const attachmentName = 'clone-boundary-source.bin';
  const attachmentBytes = Buffer.from('SOURCE_ATTACHMENT_SENTINEL');
  const sourceAttachmentPath = path.join(tmpDir, 'systems', source.attachmentsDirname, attachmentName);
  fs.writeFileSync(sourceAttachmentPath, attachmentBytes);

  const sourceLeases = source.modules.find((module) => module.moduleType === 'leases');
  assert.ok(sourceLeases?.dbFilename, 'source lease module must expose its root-relative database path');
  const sourceSatellitePath = path.join(tmpDir, sourceLeases.dbFilename);
  fs.mkdirSync(path.dirname(sourceSatellitePath), { recursive: true });
  fs.writeFileSync(sourceSatellitePath, 'SOURCE_SATELLITE_SENTINEL');

  const cases = [
    { mode: 'deidentified', environment: 'dev', password: 'BoundaryDevPassword123' },
    { mode: 'full_unmasked', environment: 'prod', password: 'BoundaryProdPassword123', confirmUnmaskedData: true },
    { mode: 'structure_only', environment: 'test', password: 'BoundaryTestPassword123' },
  ];

  for (const entry of cases) {
    const cloned = catalog.cloneSystem(source.id, {
      name: `Clone Boundary ${entry.mode}`,
      environment: entry.environment,
      cloneMode: entry.mode,
      confirmUnmaskedData: entry.confirmUnmaskedData === true,
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: entry.password,
    });
    assertFreshRegisteredIdentity(catalog, source, cloned.system);

    const targetCtx = catalog.getSystemContext(cloned.system.slug);
    assertPersistedErpIdentity(targetCtx, cloned.system);
    const booksMarker = targetCtx.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clone_source_books_marker'"
    ).get();
    if (entry.mode === 'structure_only') {
      assert.equal(booksMarker, undefined, 'structure-only must not copy source Books database bytes');
      assert.equal(targetCtx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
    } else {
      assert.ok(booksMarker, `${entry.mode} must start from the source Books database`);
      assert.equal(
        targetCtx.db.prepare('SELECT value FROM clone_source_books_marker').get().value,
        'BOOKS_SOURCE_SENTINEL'
      );
    }

    const targetErpMarker = targetCtx.erpStore.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clone_source_erp_marker'"
    ).get();
    assert.equal(targetErpMarker, undefined, `${entry.mode} must create a fresh ERP database, not copy source ERP bytes`);

    const targetLeases = cloned.system.modules.find((module) => module.moduleType === 'leases');
    const targetSatellitePath = path.join(tmpDir, targetLeases.dbFilename);
    if (fs.existsSync(targetSatellitePath)) {
      assert.notEqual(
        fs.readFileSync(targetSatellitePath, 'utf8'),
        'SOURCE_SATELLITE_SENTINEL',
        `${entry.mode} must not copy source satellite database bytes`
      );
    }

    const targetAttachmentPath = path.join(tmpDir, 'systems', cloned.system.attachmentsDirname, attachmentName);
    assert.equal(
      fs.existsSync(targetAttachmentPath),
      entry.mode === 'full_unmasked',
      `${entry.mode} attachment disposition must match the approved clone-mode matrix`
    );
    if (entry.mode === 'full_unmasked') {
      assert.deepEqual(fs.readFileSync(targetAttachmentPath), attachmentBytes);
    } else {
      assert.equal(
        targetCtx.db.prepare('SELECT COUNT(*) AS count FROM entry_attachments').get().count,
        0,
        `${entry.mode} must not retain source attachment metadata`
      );
    }

  }

  assert.equal(fs.readFileSync(sourceSatellitePath, 'utf8'), 'SOURCE_SATELLITE_SENTINEL');
  assert.deepEqual(fs.readFileSync(sourceAttachmentPath), attachmentBytes);
});


}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 1) {
test('clone rejects unknown modes and unconfirmed unmasked clones before target reservation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-invalid-mode-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Invalid Clone Mode Source',
    provisionModulesNow: false,
  });
  const snapshot = () => ({
    systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
    systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
    erpDirectories: fs.readdirSync(path.join(tmpDir, 'erps')).sort(),
    generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
  });
  const before = snapshot();

  for (const invalidMode of ['future_mode', null, 'DEIDENTIFIED']) {
    assert.throws(
      () => catalog.cloneSystem(source.id, {
        name: `Invalid Clone ${String(invalidMode)}`,
        cloneMode: invalidMode,
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'InvalidModePassword123',
      }),
      (error) => error?.code === 'CLONE_MODE_INVALID',
    );
    assert.deepEqual(snapshot(), before, 'invalid clone mode must leave no Catalog or filesystem target residue');
  }

  assert.throws(
    () => catalog.cloneSystem(source.id, {
      name: 'Unconfirmed Unmasked Clone',
      cloneMode: 'full_unmasked',
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'UnconfirmedClonePassword123',
    }),
    /Explicit confirmation is required/,
  );
  assert.deepEqual(snapshot(), before, 'unconfirmed unmasked clone must leave no target reservation or files');
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 2) {
test('clone rejects inconsistent source module registry and enablement state before target reservation', async (t) => {
  const cases = [
    {
      label: 'malformed enabled-module JSON',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run('{broken', source.id),
    },
    {
      label: 'unknown enabled module',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run(JSON.stringify(['leases', 'ghost-module']), source.id),
    },
    {
      label: 'duplicate enabled module',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run(JSON.stringify(['leases', 'leases']), source.id),
    },
    {
      label: 'enabled module marked disabled in Catalog',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        "UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'"
      ).run(source.erpGuid),
    },
    {
      label: 'missing Catalog module row',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'DELETE FROM erp_modules WHERE erp_guid = ? AND module_type = ?'
      ).run(source.erpGuid, 'leases'),
    },
    {
      label: 'non-ACTIVE permanent module identity',
      mutate: (catalog, source) => {
        catalog.catalogDb.prepare(
          'DELETE FROM erp_modules WHERE erp_guid = ? AND module_type = ?'
        ).run(source.erpGuid, 'leases');
        catalog.catalogDb.prepare(
          "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND module_type = ?"
        ).run(new Date().toISOString(), source.erpGuid, 'leases');
      },
    },
  ];

  for (const [index, entry] of cases.entries()) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-module-state-${index}-`));
    const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
    try {
      const source = catalog.createSystem({
        name: `Clone Module State Source ${index}`,
        provisionModulesNow: false,
      });
      entry.mutate(catalog, source);
      const snapshot = () => ({
        systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
        generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
        systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
        erpDirectories: fs.readdirSync(path.join(tmpDir, 'erps')).sort(),
      });
      const before = snapshot();
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: `Rejected Clone ${index}`,
          cloneMode: 'structure_only',
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'RejectedClonePassword123',
        }),
        (error) => error?.code === 'CLONE_SOURCE_MODULE_STATE_INVALID',
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation`);
    } finally {
      await catalog.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 2) {
test('clone preserves a disabled optional module identity without enabling it', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-disabled-module-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const source = catalog.createSystem({ name: 'Disabled Module Source', provisionModulesNow: false });
  catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
    .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
  catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
    .run(source.erpGuid);

  const cloned = catalog.cloneSystem(source.id, {
    name: 'Disabled Module Clone',
    cloneMode: 'structure_only',
    devAdminUsername: 'test-bootstrap-operator',
    devPassword: 'DisabledModuleClone123',
  });
  assert.equal(cloned.system.enabledModules.includes('leases'), false);
  const leasesModule = cloned.system.modules.find((module) => module.moduleType === 'leases');
  assert.equal(leasesModule.status, 'disabled');
  assert.equal(
    catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
      .get(leasesModule.moduleGuid).lifecycle_state,
    'ACTIVE',
    'disabled optional modules retain an ACTIVE permanent identity'
  );
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 2) {
test('clone-as-new rolls back owned targets and tombstones published identities after late failure', async (t) => {
  const diagnosticsEnabled = process.env.ENTRY_CATALOG_CLONE_TEST_TRACE === '1';
  const testStartedAt = process.hrtime.bigint();
  const elapsedMs = () => Number(process.hrtime.bigint() - testStartedAt) / 1e6;
  const trace = (mode, stage, details = {}) => {
    if (!diagnosticsEnabled) return;
    console.log('[catalog-clone-test-trace]', JSON.stringify({
      test: 'clone-as-new-rolls-back-owned-targets',
      mode,
      stage,
      elapsedMs: Number(elapsedMs().toFixed(2)),
      ...details,
    }));
  };

  trace('all', 'test-start', { modes: ['structure_only', 'deidentified'] });
  for (const mode of ['structure_only', 'deidentified']) {
    const modeStartedAt = process.hrtime.bigint();
    const modeElapsedMs = () => Number(process.hrtime.bigint() - modeStartedAt) / 1e6;
    let tmpDir;
    let catalog;
    trace(mode, 'setup-start');
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-rollback-${mode}-`));
      trace(mode, 'temporary-directory-created');
      catalog = createCatalog(tmpDir, { skipAutoSeed: true, disableTraceStore: true });
      trace(mode, 'catalog-created', { traceStoreEnabled: Boolean(catalog.traceStore) });

      const source = catalog.createSystem({ name: `Rollback Source ${mode}`, provisionModulesNow: false });
      const unrelated = catalog.createSystem({ name: `Unrelated Rollback Tenant ${mode}`, provisionModulesNow: false });
      const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
      trace(mode, 'source-system-created', { sourceSystemId: source.id });
      const sourceBooksPath = path.join(tmpDir, 'systems', source.dbFilename);
      const sourceBooksDb = catalog.getSystemContext(source.slug).db;
      const sourceBooksLogicalStateBefore = snapshotBooksLogicalState(sourceBooksDb);
      const sourceErpIdentityBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(source.erpGuid);
      const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(source.erpGuid).map((row) => ({ ...row }));
      const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
      const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
      const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
      trace(mode, 'baseline-captured', {
        sourceBooksTableCount: sourceBooksLogicalStateBefore.tableContents.length,
        systemFileCount: beforeSystemFiles.length,
        erpDirectoryCount: beforeErpDirectories.length,
        moduleIdentityCount: sourceModuleIdentitiesBefore.length,
      });

      catalog.catalogDb.exec(`
        CREATE TRIGGER test_inject_clone_activation_failure
        BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
        WHEN NEW.lifecycle_state = 'active'
        BEGIN
          SELECT RAISE(ABORT, 'INJECTED_${mode.toUpperCase()}_ACTIVATION_FAILURE');
        END;
      `);
      trace(mode, 'failure-trigger-installed');

      const cloneStartedAt = process.hrtime.bigint();
      try {
        assert.throws(
          () => catalog.cloneSystem(source.id, {
            name: `Rollback Target ${mode}`,
            cloneMode: mode,
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'RollbackTargetPassword123',
          }),
          new RegExp(`INJECTED_${mode.toUpperCase()}_ACTIVATION_FAILURE`)
        );
        trace(mode, 'clone-failed-as-injected', {
          cloneDurationMs: Number((Number(process.hrtime.bigint() - cloneStartedAt) / 1e6).toFixed(2)),
        });
      } catch (error) {
        trace(mode, 'clone-assertion-failed', {
          cloneDurationMs: Number((Number(process.hrtime.bigint() - cloneStartedAt) / 1e6).toFixed(2)),
          errorName: error?.name,
          errorCode: error?.code,
          errorMessage: error?.message,
        });
        throw error;
      }

      trace(mode, 'assert-system-list-start');
      assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
      trace(mode, 'assert-source-books-start', { sourceBooksPath });
      const sourceBooksLogicalStateAfter = snapshotBooksLogicalState(sourceBooksDb);
      assert.deepEqual(
        sourceBooksLogicalStateAfter,
        sourceBooksLogicalStateBefore,
        'source Books schema and every user-table row must remain unchanged',
      );
      assert.equal(
        sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check,
        'ok',
        'source Books database must remain structurally valid after the clone checkpoint',
      );
      trace(mode, 'assert-source-books-complete');
      trace(mode, 'assert-source-erp-identity-start');
      assert.deepEqual(
        { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
        { ...sourceErpIdentityBefore }
      );
      trace(mode, 'assert-source-module-identities-start');
      assert.deepEqual(
        catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
          .all(source.erpGuid).map((row) => ({ ...row })),
        sourceModuleIdentitiesBefore
      );
      trace(mode, 'assert-tombstoned-identities-start');
      const failedIdentity = catalog.catalogDb.prepare(
        "SELECT erp_guid, lifecycle_state FROM catalog_erp_identities WHERE lifecycle_state = 'TOMBSTONED' ORDER BY rowid DESC LIMIT 1"
      ).get();
      assert.equal(failedIdentity?.lifecycle_state, 'TOMBSTONED', 'published failed target identity must remain permanently tombstoned');
      assert.equal(
        catalog.catalogDb.prepare(
          "SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
        ).get(failedIdentity.erp_guid).count,
        0,
        'all failed target module identities must be tombstoned'
      );
      const failedGenerationRow = catalog.catalogDb.prepare(
        'SELECT generation_id AS generationId, lifecycle_state FROM catalog_path_generations WHERE erp_guid = ?'
      ).get(failedIdentity.erp_guid);
      assert.equal(failedGenerationRow.lifecycle_state, 'retired');
      const failedGeneration = catalog.pathReservations.read({
        generationId: failedGenerationRow.generationId,
        erpGuid: failedIdentity.erp_guid,
      });
      assert.ok(failedGeneration.claims.every((claim) => claim.state === 'released'));
      trace(mode, 'assert-filesystem-rollback-start');
      assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
      assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
      assert.equal(fs.existsSync(path.join(tmpDir, 'erps', failedIdentity.erp_guid)), false);
      assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
      trace(mode, 'assertions-complete', { modeDurationMs: Number(modeElapsedMs().toFixed(2)) });
    } catch (error) {
      trace(mode, 'mode-failed', {
        modeDurationMs: Number(modeElapsedMs().toFixed(2)),
        errorName: error?.name,
        errorCode: error?.code,
        errorMessage: error?.message,
      });
      throw error;
    } finally {
      if (catalog) {
        trace(mode, 'catalog-close-start');
        const closeStartedAt = process.hrtime.bigint();
        const closeHeartbeat = diagnosticsEnabled ? setInterval(() => {
          trace(mode, 'catalog-close-still-pending', {
            closeElapsedMs: Number((Number(process.hrtime.bigint() - closeStartedAt) / 1e6).toFixed(2)),
          });
        }, 5000) : null;
        closeHeartbeat?.unref();
        try {
          await catalog.closeAll();
          trace(mode, 'catalog-close-complete', {
            closeDurationMs: Number((Number(process.hrtime.bigint() - closeStartedAt) / 1e6).toFixed(2)),
          });
        } catch (error) {
          trace(mode, 'catalog-close-failed', {
            errorName: error?.name,
            errorCode: error?.code,
            errorMessage: error?.message,
          });
          throw error;
        } finally {
          if (closeHeartbeat) clearInterval(closeHeartbeat);
        }
      }
      if (tmpDir) {
        trace(mode, 'temporary-directory-cleanup-start');
        fs.rmSync(tmpDir, { recursive: true, force: true });
        trace(mode, 'temporary-directory-cleanup-complete', {
          modeDurationMs: Number(modeElapsedMs().toFixed(2)),
        });
      }
    }
  }
  trace('all', 'test-complete');
});


}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 2) {
test('clone-as-new preserves an unowned file and marks manual repair when attachment rollback is unsafe', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-unowned-'));
  // This fixture verifies filesystem rollback only; keep the unrelated diagnostics worker out of teardown.
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true, disableTraceStore: true });
  try {
    const source = catalog.createSystem({ name: 'Rollback Unowned Source', provisionModulesNow: false });
    const unrelated = catalog.createSystem({ name: 'Unrelated Rollback Unowned Tenant', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const sourceAttachments = path.join(tmpDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'source-attachment.bin'), 'SOURCE_ATTACHMENT');
    const sourceBooksDb = catalog.getSystemContext(source.slug).db;
    const sourceBooksLogicalStateBefore = snapshotBooksLogicalState(sourceBooksDb);
    const sourceIdentityBefore = catalog.catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const originalCopy = fs.copyFileSync;
    let injected = false;
    let unownedPath = '';
    fs.copyFileSync = function (sourcePath, targetPath, flags) {
      if (!injected && String(targetPath).endsWith('source-attachment.bin')) {
        injected = true;
        unownedPath = path.join(path.dirname(targetPath), 'unowned-after-preflight.txt');
        fs.writeFileSync(unownedPath, 'DO_NOT_DELETE');
        throw new Error('INJECTED_ATTACHMENT_PUBLICATION_FAILURE');
      }
      return originalCopy.call(this, sourcePath, targetPath, flags);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: 'Rollback Unowned Target',
          cloneMode: 'full_unmasked',
          confirmUnmaskedData: true,
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'RollbackUnownedPassword123',
        }),
        /INJECTED_ATTACHMENT_PUBLICATION_FAILURE/
      );
    } finally {
      fs.copyFileSync = originalCopy;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    assert.equal(fs.readFileSync(path.join(sourceAttachments, 'source-attachment.bin'), 'utf8'), 'SOURCE_ATTACHMENT');
    assert.deepEqual(
      snapshotBooksLogicalState(sourceBooksDb),
      sourceBooksLogicalStateBefore,
      'source Books schema and table row counts must remain unchanged',
    );
    assert.equal(
      sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check,
      'ok',
      'source Books database must remain structurally valid after the clone checkpoint',
    );
    assert.deepEqual(
      { ...catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
      { ...sourceIdentityBefore }
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      [source.id, unrelated.id].sort(),
      'failed clone target must be removed while source and unrelated tenant remain registered',
    );
    const repairGeneration = catalog.catalogDb.prepare(
      "SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state FROM catalog_path_generations WHERE lifecycle_state = 'manual_repair' ORDER BY rowid DESC LIMIT 1"
    ).get();
    assert.equal(repairGeneration?.lifecycle_state, 'manual_repair');
    const repairGenerationState = catalog.pathReservations.read({
      generationId: repairGeneration.generationId,
      erpGuid: repairGeneration.erpGuid,
    });
    assert.ok(repairGenerationState.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ?').get(repairGeneration.erpGuid).count,
      0,
      'clone attachment failure occurs before identity publication, so no permanent ERP identity may be left behind',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ?').get(repairGeneration.erpGuid).count,
      0,
      'clone attachment failure occurs before identity publication, so no permanent module identities may be left behind',
    );
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 3) {
test('clone-as-new cleans target-allocation and Books-publication failures before identity publication', async (t) => {
  for (const failurePoint of ['target-allocation', 'books-publication']) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-rollback-early-${failurePoint}-`));
    const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
    const targetName = `Clone Early Failure ${failurePoint}`;
    try {
      const source = catalog.createSystem({ name: `Clone Early Source ${failurePoint}`, provisionModulesNow: false });
      const unrelated = catalog.createSystem({ name: `Clone Early Unrelated ${failurePoint}`, provisionModulesNow: false });
      const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
      const sourceBooksDb = catalog.getSystemContext(source.slug).db;
      const sourceBooksBefore = snapshotBooksLogicalState(sourceBooksDb);
      const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
        'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(source.erpGuid) };
      const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(source.erpGuid).map((row) => ({ ...row }));
      const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
      const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
      const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
      const beforeIdentityCounts = {
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      };
      let injected = false;
      const originalMkdir = fs.mkdirSync;
      const originalCopy = fs.copyFileSync;
      if (failurePoint === 'target-allocation') {
        fs.mkdirSync = function (targetPath, options) {
          if (!injected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'system-directory')) {
            injected = true;
            throw new Error('INJECTED_CLONE_TARGET_ALLOCATION_FAILURE');
          }
          return originalMkdir.call(this, targetPath, options);
        };
      } else {
        fs.copyFileSync = function (sourcePath, targetPath, flags) {
          if (!injected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'books-database')) {
            injected = true;
            throw new Error('INJECTED_CLONE_BOOKS_PUBLICATION_FAILURE');
          }
          return originalCopy.call(this, sourcePath, targetPath, flags);
        };
      }
      try {
        assert.throws(
          () => catalog.cloneSystem(source.id, {
            name: targetName,
            cloneMode: 'deidentified',
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'CloneEarlyFailurePassword123',
          }),
          new RegExp(`INJECTED_CLONE_${failurePoint === 'target-allocation' ? 'TARGET_ALLOCATION' : 'BOOKS_PUBLICATION'}_FAILURE`)
        );
      } finally {
        fs.mkdirSync = originalMkdir;
        fs.copyFileSync = originalCopy;
      }
      assert.equal(injected, true);
      assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystems);
      assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
      assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
      assert.deepEqual(snapshotBooksLogicalState(sourceBooksDb), sourceBooksBefore);
      assert.equal(sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(
        { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
        sourceErpIdentityBefore,
      );
      assert.deepEqual(
        catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
          .all(source.erpGuid).map((row) => ({ ...row })),
        sourceModuleIdentitiesBefore,
      );
      assert.deepEqual({
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      }, beforeIdentityCounts);
      assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
    } finally {
      await catalog.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 3) {
test('clone-as-new completes generation cleanup when an owned-file unlink initially fails', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-unlink-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  try {
    const source = catalog.createSystem({ name: 'Unlink Failure Source', provisionModulesNow: false });
    const unrelated = catalog.createSystem({ name: 'Unlink Failure Unrelated', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
    const targetName = 'Unlink Failure Clone Target';

    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_clone_unlink_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_CLONE_UNLINK_ACTIVATION_FAILURE');
      END;
    `);

    const originalRm = fs.rmSync;
    let unlinkInjected = false;
    fs.rmSync = function (targetPath, options) {
      if (!unlinkInjected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'books-database')) {
        unlinkInjected = true;
        throw new Error('INJECTED_OWNED_FILE_UNLINK_FAILURE');
      }
      return originalRm.call(this, targetPath, options);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: targetName,
          cloneMode: 'deidentified',
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'CloneUnlinkFailurePassword123',
        }),
        /INJECTED_CLONE_UNLINK_ACTIVATION_FAILURE/
      );
    } finally {
      fs.rmSync = originalRm;
    }

    assert.equal(unlinkInjected, true);
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);

    const generationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(generationRow.lifecycleState, 'retired');
    const generation = catalog.pathReservations.read({
      generationId: generationRow.generationId,
      erpGuid: generationRow.erpGuid,
    });
    assert.ok(generation.claims.every((claim) => claim.state === 'released'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(generationRow.erpGuid).lifecycle_state,
      'TOMBSTONED',
    );
    assert.equal(
      catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state != 'TOMBSTONED'").get(generationRow.erpGuid).count,
      0,
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 3) {
test('structure-only clone retains manual repair when an owned system directory gains unowned content', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-owned-dir-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  try {
    const source = catalog.createSystem({
      name: 'Module Directory Rollback Source',
      enabledModules: ['leases'],
      provisionModulesNow: false,
    });
    const unrelated = catalog.createSystem({ name: 'Module Directory Rollback Unrelated', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const targetName = 'Module Directory Rollback Target';
    let unownedPath = null;

    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_structure_clone_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_STRUCTURE_CLONE_ACTIVATION_FAILURE');
      END;
    `);

    const originalRmdir = fs.rmdirSync;
    let unownedContentInjected = false;
    fs.rmdirSync = function (targetPath) {
      if (!unownedContentInjected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'system-directory')) {
        unownedContentInjected = true;
        unownedPath = path.join(String(targetPath), 'unowned-after-preflight.txt');
        fs.writeFileSync(unownedPath, 'DO_NOT_DELETE');
      }
      return originalRmdir.call(this, targetPath);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: targetName,
          cloneMode: 'structure_only',
          devAdminUsername: 'clone-bootstrap',
          devPassword: 'StructureCloneBootstrapPassword123',
        }),
        /INJECTED_STRUCTURE_CLONE_ACTIVATION_FAILURE/
      );
    } finally {
      fs.rmdirSync = originalRmdir;
    }

    assert.equal(unownedContentInjected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      beforeSystemIds,
    );
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);

    const generationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(generationRow.lifecycleState, 'manual_repair');
    const generation = catalog.pathReservations.read({
      generationId: generationRow.generationId,
      erpGuid: generationRow.erpGuid,
    });
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(generationRow.erpGuid).lifecycle_state,
      'TOMBSTONED',
    );
    assert.equal(
      catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state != 'TOMBSTONED'").get(generationRow.erpGuid).count,
      0,
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_ENV_CLONING || '1') === 3) {
test('AC-06.01/06.02/06.03/06.04: every clone mode starts with fresh bootstrap credentials', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-session-boundary-')));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({
      name: 'Session Boundary Clone Source',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'session-admin',
        givenName: 'Session',
        familyName: 'Administrator',
        password: 'SessionBoundaryPassword123',
        adminRole: 'admin',
      },
    }, 'admin');
    const sourceContext = catalog.getSystemContext(source.slug);
    const sourceAdmin = sourceContext.auth.listUsers().find((user) => user.username === 'session-admin');
    assert.ok(sourceAdmin, 'the fixture must contain its explicit administrator');
    const sourceSession = sourceContext.auth.createSession(sourceAdmin.id, 'operator');
    assert.ok(sourceContext.auth.getSessionUser(sourceSession.token), 'source session must be valid before cloning');
    const sourceServiceToken = sourceContext.auth.createServiceToken(
      { name: 'Clone source service token', permissions: ['audit.view'] },
      sourceAdmin,
      source.slug
    );
    assert.ok(
      sourceContext.auth.authenticateServiceToken(sourceServiceToken.token),
      'source service token must be valid before cloning',
    );
    const integrationId = Number(sourceContext.db.prepare(
      `INSERT INTO integrations (slug, name, application_name, owner_entity, capability_tier, permissions_json)
       VALUES ('clone-connector', 'Clone Connector', 'External ERP', 'test-entity', 'command', '["ledger.view"]')`
    ).run().lastInsertRowid);
    const ledgerId = Number(sourceContext.db.prepare('SELECT id FROM ledgers ORDER BY id LIMIT 1').get().id);
    const webhookId = Number(sourceContext.db.prepare(
      `INSERT INTO webhook_subscriptions (ledger_id, name, target_url, event_types_json, signing_secret, previous_signing_secret)
       VALUES (?, 'Clone Webhook', 'https://receiver.example.test/events', '["*"]', 'whsec_clone_current', 'whsec_clone_previous')`
    ).run(ledgerId).lastInsertRowid);

    const cloneCases = [
      {
        name: 'Session Boundary Deidentified Clone',
        environment: 'dev',
        cloneMode: 'deidentified',
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
      {
        name: 'Session Boundary Full Clone',
        environment: 'test',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
      {
        name: 'Session Boundary Structure Clone',
        environment: 'prod',
        cloneMode: 'structure_only',
        selectedUserIds: [sourceAdmin.id],
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
    ];

    for (const cloneCase of cloneCases) {
      const cloned = catalog.cloneSystem(source.id, cloneCase, 'admin');
      const targetContext = catalog.getSystemContext(cloned.system.slug);
      const copiedUsername = cloneCase.cloneMode === 'deidentified'
        ? `sandbox-user-${String(sourceAdmin.id).padStart(6, '0')}`
        : 'session-admin';
      const copiedAdmin = cloneCase.cloneMode === 'deidentified'
        ? targetContext.db.prepare(
            'SELECT username, is_disabled, password_hash, admin_password_hash FROM users WHERE id = ?'
          ).get(sourceAdmin.id)
        : targetContext.db.prepare(
            'SELECT username, is_disabled, password_hash, admin_password_hash FROM users WHERE username = ?'
          ).get(copiedUsername);
      assert.ok(copiedAdmin, `${cloneCase.cloneMode} clone must retain the selected copied account`);
      assert.equal(copiedAdmin.username, copiedUsername);
      assert.deepEqual({
        is_disabled: copiedAdmin.is_disabled,
        password_hash: copiedAdmin.password_hash,
        admin_password_hash: copiedAdmin.admin_password_hash,
      }, {
        is_disabled: 1,
        password_hash: '',
        admin_password_hash: '',
      }, `${cloneCase.cloneMode} clone must disable copied accounts and discard both password hashes`);
      assert.throws(
        () => targetContext.auth.login({ username: copiedUsername, password: 'SessionBoundaryPassword123' }),
        /Invalid|disabled/i,
        `${cloneCase.cloneMode} clone must reject the copied password`,
      );
      assert.equal(
        targetContext.auth.getSessionUser(sourceSession.token),
        null,
        `${cloneCase.cloneMode} clone must not copy a source session`,
      );
      assert.equal(
        targetContext.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
        0,
        `${cloneCase.cloneMode} clone must start with an empty sessions table`,
      );
      assert.equal(
        targetContext.auth.authenticateServiceToken(sourceServiceToken.token),
        null,
        `${cloneCase.cloneMode} clone must not copy a source service bearer token`,
      );
      assert.equal(
        targetContext.db.prepare('SELECT COUNT(*) AS count FROM api_tokens').get().count,
        0,
        `${cloneCase.cloneMode} clone must start without copied API tokens`,
      );
      if (cloneCase.cloneMode === 'deidentified') {
        assert.equal(
          cloned.deidentifySummary?.revokedApiTokens, 1,
          '#737: de-identification summary must report the count of revoked API tokens',
        );
        assert.doesNotMatch(
          JSON.stringify(cloned.deidentifySummary || {}),
          new RegExp(sourceServiceToken.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
          '#737: de-identification summary must never expose raw token material',
        );
      }
      const copiedIntegration = targetContext.db.prepare(
        'SELECT is_disabled FROM integrations WHERE id = ?'
      ).get(integrationId);
      if (cloneCase.cloneMode === 'structure_only') {
        assert.equal(
          copiedIntegration,
          undefined,
          'structure_only clone must not copy external integration principals',
        );
      } else {
        assert.equal(
          copiedIntegration?.is_disabled,
          1,
          `${cloneCase.cloneMode} clone must keep copied integration principals disabled`,
        );
      }
      const clonedWebhook = targetContext.db.prepare(
        'SELECT is_active, signing_secret, previous_signing_secret FROM webhook_subscriptions WHERE id = ?'
      ).get(webhookId);
      if (cloneCase.cloneMode === 'structure_only') {
        assert.equal(
          clonedWebhook,
          undefined,
          'structure_only clone must not copy external webhook subscriptions',
        );
      } else {
        assert.deepEqual(
          clonedWebhook && { ...clonedWebhook },
          { is_active: 0, signing_secret: '', previous_signing_secret: '' },
          `${cloneCase.cloneMode} clone must deactivate webhook subscriptions and discard signing secrets`,
        );
      }
      const bootstrapLogin = targetContext.auth.login({
        username: 'clone-bootstrap',
        password: 'FreshCloneBootstrapPassword123!',
      });
      assert.equal(bootstrapLogin.user.username, 'clone-bootstrap');
      const reopenedSourceContext = catalog.getSystemContext(source.slug);
      assert.ok(
        reopenedSourceContext.auth.getSessionUser(sourceSession.token),
        'cloning must not invalidate the source tenant session',
      );
      assert.ok(
        reopenedSourceContext.auth.authenticateServiceToken(sourceServiceToken.token),
        'cloning must not invalidate the source tenant service token',
      );
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

}

