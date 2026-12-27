import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('restore operation status API survives Catalog restart, is read-only and redacts internal recovery material', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-status-http-'));
  let catalog = null;
  let app = null;
  let server = null;
  let failAfterBooksSwitch = false;
  let failDuringRollback = false;
  let failAfterSystemRegistration = false;
  const catalogOptions = {
    skipAutoSeed: true,
    withCoreCurrencyProvisioner: true,
    restoreFaultInjector(phase) {
      if (failAfterBooksSwitch && phase === 'after_books_database_switch') {
        failAfterBooksSwitch = false;
        throw new Error('Injected restore publication failure for audit verification.');
      }
      if (failDuringRollback && phase === 'during_rollback_mutation') {
        failDuringRollback = false;
        throw new Error('Injected restore rollback failure for manual-repair audit verification.');
      }
      if (failAfterSystemRegistration && phase === 'after_system_registration') {
        failAfterSystemRegistration = false;
        throw new Error('Injected restore-as-new registration failure for audit verification.');
      }
    },
  };
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createTestCatalog(dataDir, catalogOptions);
  const password = 'A-strong-test-password-123';
  catalog.createCatalogAdmin({
    username: 'restore-status-admin',
    displayName: 'Restore Status Admin',
    password,
  }, 'test');
  const system = catalog.createSystem({
    name: 'Restore Status Tenant',
    currency: 'AUD',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'restore-status-admin');

  const sourceSystem = catalog.createSystem({
    name: 'Restore Status Source',
    currency: 'AUD',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'restore-status-admin');
  const rollbackTarget = catalog.createSystem({
    name: 'Restore Status Rollback Target',
    currency: 'AUD',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'restore-status-admin');
  const tenantPassword = 'A-strong-tenant-password-123';
  const tenantSystem = catalog.createSystem({
    name: 'Restore Status Tenant Caller',
    currency: 'AUD',
    enabledModules: [],
    provisionModulesNow: false,
    initialAdmin: {
      username: 'restore-status-tenant-admin',
      password: tenantPassword,
      adminRole: 'admin',
      givenName: 'Tenant',
      familyName: 'Administrator',
    },
  }, 'restore-status-admin');
  const tenantSession = catalog.getSystemContext(tenantSystem.slug).auth.login({
    username: 'restore-status-tenant-admin',
    password: tenantPassword,
    duty: 'admin',
  }).token;
  const archive = catalog.backupSystemDatabase(sourceSystem.id, 'restore-status-admin').buffer;
  const rollbackArchive = catalog.backupSystemDatabase(rollbackTarget.id, 'restore-status-admin').buffer;

  const operationId = '00000000-0000-4000-8000-000000000011';
  const archiveSha256 = 'a'.repeat(64);
  const recoveryManifestSha256 = 'b'.repeat(64);
  catalog.catalogDb.prepare(`
    INSERT INTO catalog_restore_operations (
      operation_id, mode, generation_id, erp_guid, archive_sha256,
      plan_json, recovery_root, recovery_manifest_sha256, phase,
      disposition, created_at, updated_at
    ) VALUES (?, 'overwrite_same_tenant', ?, ?, ?, ?, ?, ?, 'publishing', NULL, ?, ?)
  `).run(
    operationId,
    system.pathGenerationId,
    system.erpGuid,
    archiveSha256,
    JSON.stringify({
      operationId,
      absoluteTargetPath: path.join(dataDir, 'private-tenant-target'),
      bootstrapPassword: 'NEVER-RETURN-THIS-SECRET',
      bearerToken: 'Bearer NEVER-RETURN-THIS-BEARER-TOKEN',
      serviceToken: 'ent_restore-status-tenant_12345678901234567890123456789012',
    }),
    path.join(dataDir, 'backups', 'restore-recovery', operationId),
    recoveryManifestSha256,
    '2026-12-26T00:00:00.000Z',
    '2026-12-26T00:01:00.000Z',
  );

  // Reopen the same Catalog database to exercise startup reconciliation and
  // read the resulting interrupted/manual-repair disposition over HTTP.
  await catalog.closeAll();
  catalog = createTestCatalog(dataDir, catalogOptions);
  const session = catalog.loginCatalogAdmin({
    username: 'restore-status-admin',
    password,
  }).token;

  app = createApp(catalog);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const request = (route, options = {}) => fetch(new URL(route, baseURL), options);
  const previousRestoreDebug = process.env.ENTRY_RESTORE_DEBUG;
  process.env.ENTRY_RESTORE_DEBUG = '1';
  const restoreDebugOutput = [];
  t.mock.method(process.stderr, 'write', (chunk) => {
    restoreDebugOutput.push(String(chunk));
    return true;
  });
  t.after(() => {
    if (previousRestoreDebug === undefined) delete process.env.ENTRY_RESTORE_DEBUG;
    else process.env.ENTRY_RESTORE_DEBUG = previousRestoreDebug;
  });
  const cookie = `entry_session=${encodeURIComponent(`catalog.${session}`)}`;
  const tenantCookie = `entry_session=${encodeURIComponent(`sys.${tenantSystem.slug}.${tenantSession}`)}`;

  // The restore mutation route is Catalog-plane authority, not tenant-admin
  // authority. Rejected requests must not reserve generations or publish files.
  const restoreBoundarySnapshot = () => ({
    systems: catalog.listSystems({ includeArchived: true }).map((entry) => ({
      id: entry.id,
      erpGuid: entry.erpGuid,
      slug: entry.slug,
      isArchived: entry.isArchived,
    })).sort((left, right) => left.id - right.id),
    restoreOperations: catalog.catalogDb.prepare(
      'SELECT operation_id, mode, generation_id, phase, disposition FROM catalog_restore_operations ORDER BY operation_id'
    ).all(),
    generations: catalog.catalogDb.prepare(
      'SELECT generation_id, lifecycle_state, updated_at FROM catalog_path_generations ORDER BY generation_id'
    ).all(),
    // SQLite may lazily create transient WAL/SHM sidecars when the tenant-auth middleware resolves a tenant session; those are not restore publication or Catalog mutations.
    systemFiles: fs.readdirSync(catalog.systemsDir).filter((name) => !/-wal$|-shm$/.test(name)).sort(),
    erpDirectories: fs.readdirSync(path.join(dataDir, 'erps')).sort(),
  });
  const restoreBoundaryBefore = restoreBoundarySnapshot();
  const unauthorizedRestoreOptions = {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: archive,
  };
  const anonymousRestore = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', unauthorizedRestoreOptions);
  assert.equal(anonymousRestore.status, 401, 'anonymous callers cannot invoke restore');
  const tenantRestore = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
    ...unauthorizedRestoreOptions,
    headers: { ...unauthorizedRestoreOptions.headers, Cookie: tenantCookie },
  });
  assert.equal(tenantRestore.status, 401, 'tenant Admin Duty is not Catalog Admin authority');
  assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, 'unauthorized restore attempts must not mutate Catalog state');

  const authorizedRestoreHeaders = {
    Cookie: cookie,
    'Content-Type': 'application/zip',
    'x-operation-reason': 'Verify HTTP restore authority boundary',
    'x-bootstrap-username': 'http-boundary-bootstrap',
    'x-bootstrap-password': 'A-strong-http-boundary-password-123',
  };
  const invalidHttpOperations = [
    ['', 'missing operation'],
    ['backup_snapshot', 'backup provenance is not a restore operation'],
    ['clone_as_new', 'clone intent is not a restore operation'],
    ['unknown_operation', 'unknown operation'],
  ];
  for (const [operation, label] of invalidHttpOperations) {
    const query = operation ? `?operation=${encodeURIComponent(operation)}` : '';
    const rejected = await request(`/api/v1/catalog/systems/restore${query}`, {
      method: 'POST',
      headers: authorizedRestoreHeaders,
      body: archive,
    });
    assert.equal(rejected.status, 400, `${label} must be rejected at the HTTP boundary`);
    const payload = await rejected.json();
    assert.equal(payload.code, 'RESTORE_OPERATION_INVALID', `${label} must expose a stable safe error code`);
    assert.doesNotMatch(JSON.stringify(payload), /http-boundary-bootstrap|A-strong-http-boundary-password|private-tenant-target|recoveryRoot|planJson/);
    assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, `${label} must not mutate restore targets or reserve a generation`);
  }

  const missingOverwriteTarget = await request('/api/v1/catalog/systems/restore?operation=overwrite_same_tenant', {
    method: 'POST',
    headers: authorizedRestoreHeaders,
    body: archive,
  });
  assert.equal(missingOverwriteTarget.status, 400);
  assert.equal((await missingOverwriteTarget.json()).code, 'RESTORE_OPERATION_INVALID');
  assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, 'overwrite without an explicit target must not mutate Catalog state');

  const incompatibleRestoreTarget = await request(
    `/api/v1/catalog/systems/restore?operation=restore_as_new&overwriteSystemId=${sourceSystem.id}`,
    { method: 'POST', headers: authorizedRestoreHeaders, body: archive },
  );
  assert.equal(incompatibleRestoreTarget.status, 400);
  assert.equal((await incompatibleRestoreTarget.json()).code, 'RESTORE_OPERATION_INVALID');
  assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, 'restore-as-new with an overwrite target must not mutate Catalog state');

  const missingBootstrap = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/zip',
      'x-operation-reason': 'Verify mandatory bootstrap credential evidence',
    },
    body: archive,
  });
  assert.equal(missingBootstrap.status, 400);
  assert.equal((await missingBootstrap.json()).code, 'BOOTSTRAP_ADMIN_USERNAME_INVALID');
  assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, 'restore-as-new without bootstrap credentials must not mutate Catalog state');

  for (const reason of ['', 'too short']) {
    const missingReason = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'x-operation-reason': reason,
        'x-bootstrap-username': 'http-boundary-bootstrap',
        'x-bootstrap-password': 'A-strong-http-boundary-password-123',
      },
      body: archive,
    });
    assert.equal(missingReason.status, 400, 'operator evidence reason must be 10–500 characters');
    assert.doesNotMatch(await missingReason.text(), /A-strong-http-boundary-password-123|http-boundary-bootstrap/);
    assert.deepEqual(restoreBoundarySnapshot(), restoreBoundaryBefore, 'restore without adequate operator evidence must not mutate Catalog state');
  }

  const anonymous = await request('/api/v1/catalog/restore-operations');
  assert.equal(anonymous.status, 401);
  const tenantCaller = await request('/api/v1/catalog/restore-operations', {
    headers: { Cookie: tenantCookie },
  });
  assert.equal(tenantCaller.status, 401);

  const journalBeforeRead = catalog.catalogDb.prepare(
    'SELECT operation_id, phase, disposition, updated_at FROM catalog_restore_operations ORDER BY operation_id'
  ).all();
  const generationBeforeRead = catalog.catalogDb.prepare(
    'SELECT generation_id, lifecycle_state, updated_at, terminal_metadata_json FROM catalog_path_generations WHERE generation_id = ?'
  ).get(system.pathGenerationId);
  const claimsBeforeRead = catalog.catalogDb.prepare(
    'SELECT claim_id, claim_state, updated_at FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
  ).all(system.pathGenerationId);
  const response = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') || '', /no-store/i);
  const payload = await response.json();
  assert.equal(payload.operations.length, 1);
  const journalAfterRead = catalog.catalogDb.prepare(
    'SELECT operation_id, phase, disposition, updated_at FROM catalog_restore_operations ORDER BY operation_id'
  ).all();
  const generationAfterRead = catalog.catalogDb.prepare(
    'SELECT generation_id, lifecycle_state, updated_at, terminal_metadata_json FROM catalog_path_generations WHERE generation_id = ?'
  ).get(system.pathGenerationId);
  const claimsAfterRead = catalog.catalogDb.prepare(
    'SELECT claim_id, claim_state, updated_at FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
  ).all(system.pathGenerationId);
  assert.deepEqual(journalAfterRead, journalBeforeRead, 'status inspection must not mutate journal rows');
  assert.deepEqual(generationAfterRead, generationBeforeRead, 'status inspection must not mutate generation state');
  assert.deepEqual(claimsAfterRead, claimsBeforeRead, 'status inspection must not mutate generation claims');
  assert.deepEqual(payload.operations[0], {
    operationId,
    mode: 'overwrite_same_tenant',
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
    status: 'manual_repair_required',
    phase: 'manual_repair',
    disposition: 'generation_fenced_manual_repair',
    terminal: true,
    interrupted: true,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: payload.operations[0].updatedAt,
  });
  assert.ok(Date.parse(payload.operations[0].updatedAt) > Date.parse(payload.operations[0].createdAt));
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(
    serialized,
    /NEVER-RETURN-THIS-SECRET|NEVER-RETURN-THIS-BEARER-TOKEN|ent_restore-status-tenant_|private-tenant-target|restore-recovery/,
  );
  assert.doesNotMatch(serialized, new RegExp(archiveSha256));
  assert.doesNotMatch(serialized, new RegExp(recoveryManifestSha256));
  assert.equal(Object.hasOwn(payload.operations[0], 'planJson'), false);
  assert.equal(Object.hasOwn(payload.operations[0], 'recoveryRoot'), false);

  for (const action of ['repair', 'resume', 'adopt']) {
    const unsupportedMutation = await request(`/api/v1/catalog/restore-operations/${operationId}/${action}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'This route must not exist' }),
    });
    assert.equal(unsupportedMutation.status, 404, `${action} must not be exposed as an implicit status action`);
  }

  for (const invalid of ['0', '101', 'not-a-number']) {
    const invalidLimit = await request(`/api/v1/catalog/restore-operations?limit=${invalid}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(invalidLimit.status, 400, `limit=${invalid} must be rejected`);
  }

  const bootstrapPassword = 'A-different-strong-bootstrap-password-123';
  const rejectedRestore = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/zip',
      'x-operation-reason': 'Verify rejected restore attempts are auditable',
      'x-bootstrap-username': 'restore-bootstrap-admin',
      'x-bootstrap-password': bootstrapPassword,
    },
    body: Buffer.from('not-a-valid-zip-archive'),
  });
  assert.equal(rejectedRestore.status, 400);

  const auditResponse = await request('/api/v1/catalog/audit-events?limit=100', {
    headers: { Cookie: cookie },
  });
  assert.equal(auditResponse.status, 200);
  const auditPayload = await auditResponse.json();
  const rejectedEvent = auditPayload.events.find((event) =>
    event.action === 'catalog.restore_credential_disposition'
      && event.outcome === 'denied'
      && event.details?.operation === 'restore_as_new'
  );
  assert.ok(rejectedEvent);
  assert.equal(rejectedEvent.actor, 'catalog-admin:restore-status-admin');
  assert.equal(rejectedEvent.reasonCode, 'RESTORE_REJECTED');
  assert.match(rejectedEvent.details.operationId, /^[0-9a-f-]{36}$/i);
  assert.equal(rejectedEvent.details.reason, 'Verify rejected restore attempts are auditable');
  assert.equal(rejectedEvent.details.targetGenerationId, null);
  assert.equal(rejectedEvent.details.targetErpGuid, null);
  assert.equal(rejectedEvent.details.journalPhase, null);
  assert.equal(rejectedEvent.details.journalDisposition, null);
  assert.equal(rejectedEvent.details.credentialDispositionStatus, 'not_started');
  assert.doesNotMatch(JSON.stringify(rejectedEvent), new RegExp(bootstrapPassword));
  assert.doesNotMatch(JSON.stringify(auditPayload), /NEVER-RETURN-THIS-SECRET|NEVER-RETURN-THIS-BEARER-TOKEN|ent_restore-status-tenant_|private-tenant-target|restore-recovery/);
  assert.doesNotMatch(JSON.stringify(auditPayload), new RegExp(archiveSha256));
  assert.doesNotMatch(JSON.stringify(auditPayload), new RegExp(recoveryManifestSha256));

  const successReason = 'Verify successful restore audit correlation';
  const successfulRestore = await request(
    '/api/v1/catalog/systems/restore?operation=restore_as_new&name=Restore%20Status%20Tenant%20Copy',
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'x-operation-reason': successReason,
        'x-bootstrap-username': 'restore-copy-admin',
        'x-bootstrap-password': bootstrapPassword,
      },
      body: archive,
    },
  );
  assert.equal(successfulRestore.status, 201);
  const successfulPayload = await successfulRestore.json();
  assert.match(successfulPayload.operationId, /^[0-9a-f-]{36}$/i);
  assert.equal(successfulPayload.system.name, 'Restore Status Tenant Copy');
  assert.ok(successfulPayload.system.pathGenerationId);
  assert.ok(successfulPayload.system.erpGuid);

  const successfulAuditResponse = await request('/api/v1/catalog/audit-events?limit=100', {
    headers: { Cookie: cookie },
  });
  assert.equal(successfulAuditResponse.status, 200);
  const successfulAudit = await successfulAuditResponse.json();
  const successfulEvent = successfulAudit.events.find((event) =>
    event.action === 'catalog.restore_credential_disposition'
      && event.outcome === 'success'
      && event.details?.operationId === successfulPayload.operationId
  );
  assert.ok(successfulEvent);
  assert.equal(successfulEvent.actor, 'catalog-admin:restore-status-admin');
  assert.equal(successfulEvent.details.reason, successReason);
  assert.equal(successfulEvent.details.targetGenerationId, successfulPayload.system.pathGenerationId);
  assert.equal(successfulEvent.details.targetErpGuid, successfulPayload.system.erpGuid);
  assert.doesNotMatch(JSON.stringify(successfulEvent), new RegExp(bootstrapPassword));
  const integrityResponse = await request('/api/v1/catalog/audit-events/integrity', {
    headers: { Cookie: cookie },
  });
  assert.equal(integrityResponse.status, 200);
  assert.equal((await integrityResponse.json()).valid, true);

  const refreshedStatuses = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(refreshedStatuses.status, 200);
  const refreshedPayload = await refreshedStatuses.json();
  const published = refreshedPayload.operations.find((entry) =>
    entry.operationId === successfulPayload.operationId
  );
  assert.ok(published);
  assert.equal(published.status, 'published');
  assert.equal(published.phase, 'succeeded');
  assert.equal(published.terminal, true);
  assert.equal(published.interrupted, false);

  const failureReason = 'Verify failed overwrite is audited after verified rollback';
  failAfterBooksSwitch = true;
  const failedOverwrite = await request(
    `/api/v1/catalog/systems/restore?operation=overwrite_same_tenant&overwriteSystemId=${rollbackTarget.id}`,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'x-operation-reason': failureReason,
      },
      body: rollbackArchive,
    },
  );
  assert.equal(failedOverwrite.status, 500);
  const failedAuditResponse = await request('/api/v1/catalog/audit-events?limit=100', {
    headers: { Cookie: cookie },
  });
  assert.equal(failedAuditResponse.status, 200);
  const failedAudit = await failedAuditResponse.json();
  const failureEvent = failedAudit.events.find((event) =>
    event.action === 'catalog.restore_credential_disposition'
      && event.outcome === 'failure'
      && event.details?.operation === 'overwrite_same_tenant'
      && event.details?.reason === failureReason
  );
  assert.ok(failureEvent);
  assert.equal(failureEvent.actor, 'catalog-admin:restore-status-admin');
  assert.equal(failureEvent.authMethod, 'catalog-session');
  assert.equal(failureEvent.reasonCode, 'RESTORE_OPERATION_FAILED');
  assert.equal(failureEvent.details.targetGenerationId, rollbackTarget.pathGenerationId);
  assert.equal(failureEvent.details.journalPhase, 'rolled_back');
  assert.equal(failureEvent.details.journalDisposition, 'prior_state_restored_and_verified');
  assert.equal(failureEvent.details.credentialDispositionStatus, 'started');
  assert.equal(failureEvent.details.targetErpGuid, rollbackTarget.erpGuid);
  assert.match(failureEvent.details.operationId, /^[0-9a-f-]{36}$/i);
  const failedStatusResponse = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(failedStatusResponse.status, 200);
  const failedStatus = (await failedStatusResponse.json()).operations.find((entry) =>
    entry.operationId === failureEvent.details.operationId
  );
  assert.ok(failedStatus);
  assert.equal(failedStatus.phase, 'rolled_back');
  assert.equal(failedStatus.disposition, 'prior_state_restored_and_verified');
  assert.equal(failedStatus.terminal, true);
  assert.equal(failedStatus.interrupted, false);
  const failedIntegrity = await request('/api/v1/catalog/audit-events/integrity', {
    headers: { Cookie: cookie },
  });
  assert.equal(failedIntegrity.status, 200);
  assert.equal((await failedIntegrity.json()).valid, true);

  const manualRepairReason = 'Verify failed rollback is audited with manual repair disposition';
  failAfterBooksSwitch = true;
  failDuringRollback = true;
  const failedRollback = await request(
    `/api/v1/catalog/systems/restore?operation=overwrite_same_tenant&overwriteSystemId=${rollbackTarget.id}`,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'x-operation-reason': manualRepairReason,
      },
      body: rollbackArchive,
    },
  );
  assert.equal(failedRollback.status, 500);
  const manualRepairAuditResponse = await request('/api/v1/catalog/audit-events?limit=100', {
    headers: { Cookie: cookie },
  });
  assert.equal(manualRepairAuditResponse.status, 200);
  const manualRepairAudit = await manualRepairAuditResponse.json();
  const manualRepairEvent = manualRepairAudit.events.find((event) =>
    event.action === 'catalog.restore_credential_disposition'
      && event.outcome === 'failure'
      && event.details?.operation === 'overwrite_same_tenant'
      && event.details?.reason === manualRepairReason
  );
  assert.ok(manualRepairEvent);
  assert.equal(manualRepairEvent.actor, 'catalog-admin:restore-status-admin');
  assert.equal(manualRepairEvent.authMethod, 'catalog-session');
  assert.equal(manualRepairEvent.reasonCode, 'RESTORE_OPERATION_FAILED');
  assert.equal(manualRepairEvent.details.targetGenerationId, rollbackTarget.pathGenerationId);
  assert.equal(manualRepairEvent.details.journalPhase, 'manual_repair');
  assert.equal(manualRepairEvent.details.journalDisposition, 'rollback_failed_manual_repair_fence_retained');
  assert.equal(manualRepairEvent.details.credentialDispositionStatus, 'started');
  const manualRepairStatusResponse = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(manualRepairStatusResponse.status, 200);
  const manualRepairStatus = (await manualRepairStatusResponse.json()).operations.find((entry) =>
    entry.operationId === manualRepairEvent.details.operationId
  );
  assert.ok(manualRepairStatus);
  assert.equal(manualRepairStatus.status, 'manual_repair_required');
  assert.equal(manualRepairStatus.phase, 'manual_repair');
  assert.equal(manualRepairStatus.disposition, 'rollback_failed_manual_repair_fence_retained');
  assert.equal(manualRepairStatus.terminal, true);
  assert.equal((await (await request('/api/v1/catalog/audit-events/integrity', {
    headers: { Cookie: cookie },
  })).json()).valid, true);

  const restoreAsNewFailureReason = 'Verify restore-as-new cleanup is correlated in the audit event';
  const restoreAsNewBootstrapPassword = 'Another-strong-bootstrap-password-456';
  failAfterSystemRegistration = true;
  const failedRestoreAsNew = await request(
    '/api/v1/catalog/systems/restore?operation=restore_as_new&name=Restore%20Status%20Failed%20Copy',
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'x-operation-reason': restoreAsNewFailureReason,
        'x-bootstrap-username': 'failed-restore-bootstrap',
        'x-bootstrap-password': restoreAsNewBootstrapPassword,
      },
      body: archive,
    },
  );
  assert.equal(failedRestoreAsNew.status, 500);
  const restoreAsNewFailureAuditResponse = await request('/api/v1/catalog/audit-events?limit=100', {
    headers: { Cookie: cookie },
  });
  assert.equal(restoreAsNewFailureAuditResponse.status, 200);
  const restoreAsNewFailureAudit = await restoreAsNewFailureAuditResponse.json();
  const restoreAsNewFailureEvent = restoreAsNewFailureAudit.events.find((event) =>
    event.action === 'catalog.restore_credential_disposition'
      && event.outcome === 'failure'
      && event.details?.operation === 'restore_as_new'
      && event.details?.reason === restoreAsNewFailureReason
  );
  assert.ok(restoreAsNewFailureEvent);
  assert.equal(restoreAsNewFailureEvent.targetType, 'restore-operation');
  assert.equal(restoreAsNewFailureEvent.targetId, restoreAsNewFailureEvent.details.operationId);
  assert.equal(restoreAsNewFailureEvent.actor, 'catalog-admin:restore-status-admin');
  assert.equal(restoreAsNewFailureEvent.authMethod, 'catalog-session');
  assert.equal(restoreAsNewFailureEvent.reasonCode, 'RESTORE_OPERATION_FAILED');
  assert.ok(restoreAsNewFailureEvent.details.targetGenerationId);
  assert.ok(restoreAsNewFailureEvent.details.targetErpGuid);
  assert.equal(restoreAsNewFailureEvent.details.journalPhase, 'manual_repair');
  assert.equal(restoreAsNewFailureEvent.details.journalDisposition, 'cross_store_state_retained_or_cleanup_unverified_manual_repair');
  assert.equal(restoreAsNewFailureEvent.details.credentialDispositionStatus, 'started');
  assert.doesNotMatch(JSON.stringify(restoreAsNewFailureEvent), new RegExp(restoreAsNewBootstrapPassword));
  const restoreAsNewFailureStatusResponse = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(restoreAsNewFailureStatusResponse.status, 200);
  const restoreAsNewFailureStatus = (await restoreAsNewFailureStatusResponse.json()).operations.find((entry) =>
    entry.operationId === restoreAsNewFailureEvent.details.operationId
  );
  assert.ok(restoreAsNewFailureStatus);
  assert.equal(restoreAsNewFailureStatus.phase, 'manual_repair');
  assert.equal(restoreAsNewFailureStatus.disposition, 'cross_store_state_retained_or_cleanup_unverified_manual_repair');
  assert.equal((await (await request('/api/v1/catalog/audit-events/integrity', {
    headers: { Cookie: cookie },
  })).json()).valid, true);
  const allAuditJson = JSON.stringify(restoreAsNewFailureAudit);
  assert.doesNotMatch(
    allAuditJson,
    /NEVER-RETURN-THIS-SECRET|NEVER-RETURN-THIS-BEARER-TOKEN|ent_restore-status-tenant_|private-tenant-target|restore-recovery|planJson/,
  );
  assert.doesNotMatch(allAuditJson, new RegExp(archiveSha256));
  assert.doesNotMatch(allAuditJson, new RegExp(recoveryManifestSha256));
  const restoreDebugText = restoreDebugOutput.join('');
  assert.ok(restoreDebugText.includes('[restore-pipeline]'));
  assert.doesNotMatch(
    restoreDebugText,
    /A-different-strong-bootstrap-password-123|Another-strong-bootstrap-password-456|NEVER-RETURN-THIS-SECRET|NEVER-RETURN-THIS-BEARER-TOKEN|ent_restore-status-tenant_|private-tenant-target|restore-recovery|planJson|recoveryManifestSha256/,
  );
  assert.doesNotMatch(restoreDebugText, new RegExp(archiveSha256));
  assert.doesNotMatch(restoreDebugText, new RegExp(recoveryManifestSha256));
});
