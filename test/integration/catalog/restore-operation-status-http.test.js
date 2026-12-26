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
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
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
  const archive = catalog.backupSystemDatabase(sourceSystem.id, 'restore-status-admin').buffer;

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
    }),
    path.join(dataDir, 'backups', 'restore-recovery', operationId),
    recoveryManifestSha256,
    '2026-12-26T00:00:00.000Z',
    '2026-12-26T00:01:00.000Z',
  );

  // Reopen the same Catalog database to exercise startup reconciliation and
  // read the resulting interrupted/manual-repair disposition over HTTP.
  await catalog.closeAll();
  catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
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
  const cookie = `entry_session=${encodeURIComponent(`catalog.${session}`)}`;

  const anonymous = await request('/api/v1/catalog/restore-operations');
  assert.equal(anonymous.status, 401);

  const journalCountBeforeRead = catalog.catalogDb.prepare(
    'SELECT COUNT(*) AS count FROM catalog_restore_operations'
  ).get().count;
  const response = await request('/api/v1/catalog/restore-operations?limit=10', {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') || '', /no-store/i);
  const payload = await response.json();
  assert.equal(payload.operations.length, 1);
  const journalCountAfterRead = catalog.catalogDb.prepare(
    'SELECT COUNT(*) AS count FROM catalog_restore_operations'
  ).get().count;
  assert.equal(journalCountAfterRead, journalCountBeforeRead);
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
  assert.doesNotMatch(serialized, /NEVER-RETURN-THIS-SECRET|private-tenant-target|restore-recovery/);
  assert.doesNotMatch(serialized, new RegExp(archiveSha256));
  assert.doesNotMatch(serialized, new RegExp(recoveryManifestSha256));
  assert.equal(Object.hasOwn(payload.operations[0], 'planJson'), false);
  assert.equal(Object.hasOwn(payload.operations[0], 'recoveryRoot'), false);

  const invalidLimit = await request('/api/v1/catalog/restore-operations?limit=101', {
    headers: { Cookie: cookie },
  });
  assert.equal(invalidLimit.status, 400);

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
  assert.doesNotMatch(JSON.stringify(rejectedEvent), new RegExp(bootstrapPassword));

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
});
