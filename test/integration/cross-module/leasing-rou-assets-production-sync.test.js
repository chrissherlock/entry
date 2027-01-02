import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createLeasingRouter } from '../../../apps/leasing/app.js';
import { createAssetsApp } from '../../../apps/assets/app.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

async function mountComposition(t, dataDir = null, { roles = true } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1113-rou-sync-'));
  const assetsRouter = createAssetsApp({
    express,
    dataDir: dir,
    resolveSystemSlug: (req) => String(req.headers['x-test-book'] || 'default'),
    requireAuth: (req, _res, next) => {
      const username = String(req.headers['x-test-user'] || 'admin.user');
      req.user = username === 'admin.user'
        ? { id: 1, username, role: 'admin', activeDuty: 'admin' }
        : { id: 2, username, role: 'bookkeeper', activeDuty: 'operator' };
      next();
    },
  });
  const leasingRouter = createLeasingRouter({
    express,
    dataDir: dir,
    resolveSystemSlug: (req) => String(req.headers['x-test-book'] || 'default'),
    resolveAssetsService: (req) => assetsRouter.getServiceForRequest(req),
    requireAuth: (req, _res, next) => {
      const username = String(req.headers['x-test-user'] || 'admin.user');
      req.user = username === 'admin.user'
        ? { id: 1, username, role: 'admin', activeDuty: 'admin' }
        : { id: 2, username, role: 'bookkeeper', activeDuty: 'operator' };
      next();
    },
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/assets', assetsRouter);
  app.use('/leasing', leasingRouter);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({
      error: typeof err?.message === 'string' ? err.message : 'Request failed',
      code: err?.code || 'REQUEST_FAILED',
    });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => server.close(resolve));
    leasingRouter.closeAll();
    assetsRouter.closeAll();
  };
  if (t) t.after(async () => {
    await close();
    if (!dataDir) fs.rmSync(dir, { recursive: true, force: true });
  });
  const request = async (method, urlPath, { body = null, actor = 'admin.user', book = 'default' } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-User': actor,
        'X-Test-Book': book,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  if (roles) {
    const role = await request('POST', '/leasing/api/v1/roles', {
      body: { userId: 'acct.user', roleKey: 'LEASE_ACCOUNTANT' },
    });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const adminRole = await request('POST', '/leasing/api/v1/roles', {
      body: { userId: 'acct.user', roleKey: 'LEASING_ADMIN' },
    });
    assert.equal(adminRole.status, 201, JSON.stringify(adminRole.body));
  }
  return {
    dir,
    base,
    request,
    leasingRouter,
    assetsRouter,
    leasingDbPath: path.join(dir, 'apps', 'leasing', 'default.db'),
    assetsDbPath: path.join(dir, 'apps', 'assets', 'default.db'),
    close,
  };
}

async function createClassifiedContract(fx) {
  const created = await fx.request('POST', '/leasing/api/v1/contracts', {
    actor: 'acct.user',
    body: {
      contractNumber: 'LSE-1113-01',
      title: 'ROU Sync Press',
      role: 'LESSEE',
      leaseType: 'finance',
      counterpartyName: 'Equipment Finance Co',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 50_000,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const contract = created.body.contract;
  const classified = await fx.request('POST', `/leasing/api/v1/contracts/${contract.id}/classify`, {
    actor: 'acct.user',
    body: {
      accountingStandard: 'AASB16_IFRS16',
      termMonths: 36,
      monthlyPaymentCents: 50_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    },
  });
  assert.equal(classified.status, 201, JSON.stringify(classified.body));
  return { contract, classified: classified.body };
}

function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

test('#1113 AC-03.1/AC-04.1: mounted ROU sync activates, replays duplicates, remeasures and retires one sourced asset without Books duplicate', async (t) => {
  const fx = await mountComposition(t);
  const { contract, classified } = await createClassifiedContract(fx);

  const eventsBefore = await fx.request('GET', '/leasing/api/v1/assets-sync/events');
  assert.equal(eventsBefore.status, 200);
  assert.equal(eventsBefore.body.events.length, 1);
  assert.equal(eventsBefore.body.events[0].event_type, 'lease.activated');
  assert.equal(eventsBefore.body.events[0].book_id, 'default');
  assert.equal(eventsBefore.body.events[0].ledger_id, 1);
  assert.equal(eventsBefore.body.events[0].source_version, 1);

  const leaseOutboxBeforeDispatch = withDb(fx.leasingDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM outbox_events WHERE contract_id = ?').get(contract.id).count);
  const firstDispatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(firstDispatch.status, 200, JSON.stringify(firstDispatch.body));
  assert.equal(firstDispatch.body.syncedCount, 1);
  assert.equal(firstDispatch.body.failedCount, 0);
  const assetId = Number(firstDispatch.body.synced[0].syncedAssetId);
  assert.ok(assetId > 0);
  assert.equal(withDb(fx.leasingDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM outbox_events WHERE contract_id = ?').get(contract.id).count), leaseOutboxBeforeDispatch);

  const assetsAfterActivation = await fx.request('GET', '/assets/api/v1/assets');
  assert.equal(assetsAfterActivation.status, 200);
  assert.equal(assetsAfterActivation.body.assets.length, 1);
  const activeAsset = assetsAfterActivation.body.assets[0];
  assert.equal(activeAsset.id, assetId);
  assert.equal(activeAsset.assetCode, `ROU-${contract.id}`);
  assert.equal(activeAsset.assetClass, 'ROU_ASSET');
  assert.equal(activeAsset.sourceSystem, 'entry.lease');
  assert.equal(activeAsset.sourceRecordId, `lease_contract:${contract.id}`);
  assert.equal(activeAsset.sourceVersion, 1);
  assert.equal(activeAsset.sourceEventId.startsWith('lease_asset_sync:'), true);
  assert.equal(activeAsset.costCents, classified.initialRouAssetCents);
  assert.equal(activeAsset.netBookValueCents, classified.initialRouAssetCents);
  assert.equal(activeAsset.acquisitionDate, '2026-07-01');
  assert.equal(activeAsset.usefulLifeMonths, 36);
  assert.equal(activeAsset.status, 'ACTIVE');

  // Duplicate activation delivery with the same source version must replay the same asset.
  const duplicateEventId = withDb(fx.leasingDbPath, (db) => {
    const original = db.prepare("SELECT * FROM lease_asset_sync_events WHERE contract_id = ? AND event_type = 'lease.activated'").get(contract.id);
    const info = db.prepare(`
      INSERT INTO lease_asset_sync_events (
        contract_id, event_type, effective_date, rou_asset_cents, useful_life_months,
        payload_json, status, book_id, ledger_id, source_version
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(
      original.contract_id,
      original.event_type,
      original.effective_date,
      original.rou_asset_cents,
      original.useful_life_months,
      original.payload_json,
      original.book_id,
      original.ledger_id,
      original.source_version
    );
    return Number(info.lastInsertRowid);
  });
  const duplicateDispatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(duplicateDispatch.status, 200);
  assert.equal(duplicateDispatch.body.syncedCount, 1);
  assert.equal(duplicateDispatch.body.synced[0].syncEventId, duplicateEventId);
  assert.equal(duplicateDispatch.body.synced[0].idempotentReplay, true);
  assert.equal(Number(duplicateDispatch.body.synced[0].syncedAssetId), assetId);
  assert.equal(withDb(fx.assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM fixed_assets').get().count), 1);

  // Simulate a lost Leasing acknowledgement after the Assets commit; retry must replay safely.
  withDb(fx.leasingDbPath, (db) => {
    db.prepare("UPDATE lease_asset_sync_events SET status = 'pending', synced_asset_id = NULL, synced_at = NULL WHERE id = ?").run(duplicateEventId);
  });
  const lostAckRetry = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(lostAckRetry.status, 200);
  assert.equal(lostAckRetry.body.syncedCount, 1);
  assert.equal(lostAckRetry.body.synced[0].idempotentReplay, true);
  assert.equal(Number(lostAckRetry.body.synced[0].syncedAssetId), assetId);
  assert.equal(withDb(fx.assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM fixed_assets').get().count), 1);

  const modification = await fx.request('POST', `/leasing/api/v1/contracts/${contract.id}/modifications`, {
    actor: 'acct.user',
    body: {
      modificationType: 'PARTIAL_SCOPE_REDUCTION',
      effectiveDate: '2027-07-01',
      scopeReductionPct: 0.20,
      revisedIbrAnnual: 0.07,
      reason: 'Production line scope reduced by 20%.',
    },
  });
  assert.equal(modification.status, 201, JSON.stringify(modification.body));
  assert.equal(modification.body.scheduleVersion, 2);
  const leaseOutboxBeforeModificationDispatch = withDb(fx.leasingDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM outbox_events WHERE contract_id = ?').get(contract.id).count);
  const modificationDispatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(modificationDispatch.status, 200, JSON.stringify(modificationDispatch.body));
  assert.equal(modificationDispatch.body.syncedCount, 1);
  assert.equal(Number(modificationDispatch.body.synced[0].syncedAssetId), assetId);
  assert.equal(withDb(fx.leasingDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM outbox_events WHERE contract_id = ?').get(contract.id).count), leaseOutboxBeforeModificationDispatch);

  const afterModification = (await fx.request('GET', '/assets/api/v1/assets')).body.assets;
  assert.equal(afterModification.length, 1);
  assert.equal(afterModification[0].sourceVersion, 2);
  assert.equal(afterModification[0].netBookValueCents, modification.body.newRouAssetCents);
  assert.equal(afterModification[0].costCents, modification.body.newRouAssetCents);
  assert.equal(afterModification[0].usefulLifeMonths, modification.body.revisedRemainingMonths);

  const termination = await fx.request('POST', `/leasing/api/v1/contracts/${contract.id}/modifications`, {
    actor: 'acct.user',
    body: {
      modificationType: 'EARLY_TERMINATION',
      effectiveDate: '2028-01-01',
      terminationPenaltyCents: 50_000,
      reason: 'Equipment returned early.',
    },
  });
  assert.equal(termination.status, 201, JSON.stringify(termination.body));
  assert.equal(termination.body.scheduleVersion, 3);
  const terminationDispatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(terminationDispatch.status, 200, JSON.stringify(terminationDispatch.body));
  assert.equal(terminationDispatch.body.syncedCount, 1);
  assert.equal(Number(terminationDispatch.body.synced[0].syncedAssetId), assetId);

  const afterTermination = (await fx.request('GET', '/assets/api/v1/assets')).body.assets;
  assert.equal(afterTermination.length, 1);
  assert.equal(afterTermination[0].status, 'DISPOSED');
  assert.equal(afterTermination[0].disposedDate, '2028-01-01');
  assert.equal(afterTermination[0].sourceVersion, 3);

  const syncRows = withDb(fx.leasingDbPath, (db) => db.prepare(
    'SELECT event_type, status, synced_asset_id, synced_at, source_version, attempts, last_error FROM lease_asset_sync_events WHERE contract_id = ? ORDER BY id ASC'
  ).all(contract.id));
  assert.equal(syncRows.length, 4);
  assert.deepEqual(syncRows.map((row) => row.status), ['synced', 'synced', 'synced', 'synced']);
  assert.equal(new Set(syncRows.map((row) => Number(row.synced_asset_id))).size, 1);
  assert.ok(syncRows.every((row) => row.synced_at));
  assert.equal(withDb(fx.assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM asset_events_outbox').get().count), 0);
});

test('#1113 AC-03.1: pending ROU sync event survives process restart and completes through mounted composition', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1113-rou-restart-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const first = await mountComposition(t, dataDir);
  const { contract } = await createClassifiedContract(first);
  assert.equal(withDb(first.leasingDbPath, (db) => db.prepare("SELECT COUNT(*) AS count FROM lease_asset_sync_events WHERE status = 'pending'").get().count), 1);
  await first.close();

  const restarted = await mountComposition(t, dataDir, { roles: false });
  assert.equal(withDb(restarted.leasingDbPath, (db) => db.prepare("SELECT COUNT(*) AS count FROM lease_asset_sync_events WHERE status = 'pending'").get().count), 1);
  const dispatch = await restarted.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.syncedCount, 1);
  assert.equal(dispatch.body.failedCount, 0);
  const assets = (await restarted.request('GET', '/assets/api/v1/assets')).body.assets;
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceRecordId, `lease_contract:${contract.id}`);
  assert.equal(assets[0].status, 'ACTIVE');
  await restarted.close();
});

test('#1113 AC-03.1: main createApp composition dispatches ROU sync through the injected Assets service', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1113-rou-main-app-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem({
    name: 'ROU Sync Main App',
    slug: 'rou-1113',
    environment: 'prod',
    enabledModules: ['leases', 'assets'],
    adminUser: {
      username: 'main.admin',
      givenName: 'Main',
      familyName: 'Admin',
      password: 'MainPassword123!',
      adminRole: 'admin',
    },
  }, 'sysadmin');
  const ctx = catalog.getSystemContext(sys.slug);
  const syncUser = ctx.auth.createUser({
    username: 'sync.admin',
    givenName: 'Sync',
    familyName: 'Admin',
    password: 'SyncPassword123!',
    role: 'admin',
    allSystemsAccess: true,
  });
  ctx.erpStore.setUserGrants(
    syncUser.id,
    { isErpAdmin: false, enforceSod: false, modules: { leases: { operationalRole: 'owner', isModuleAdmin: true }, assets: { operationalRole: 'owner', isModuleAdmin: true } } },
    { id: 'sys', username: 'sysadmin', role: 'admin', activeDuty: 'admin' }
  );
  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const loginDuty = async (duty) => {
    const response = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sync.admin', password: 'SyncPassword123!', duty, systemSlug: sys.slug }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.getSetCookie().map((entry) => entry.split(';')[0]).join('; ');
  };
  const operatorCookie = await loginDuty('operator');
  const request = async (method, urlPath, body = null, cookie = operatorCookie) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        Cookie: cookie,
        'X-Requested-With': 'fetch',
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };

  const assignRole = await request('POST', '/leasing/api/v1/roles', {
    userId: 'sync.admin',
    roleKey: 'LEASE_ACCOUNTANT',
  });
  assert.equal(assignRole.status, 201, JSON.stringify(assignRole.body));
  const created = await request('POST', '/leasing/api/v1/contracts', {
    contractNumber: 'LSE-1113-MAIN',
    title: 'Main App ROU Asset',
    role: 'LESSEE',
    leaseType: 'finance',
    entityId: sys.slug,
    ledgerId: 1,
    startDate: '2026-07-01',
    endDate: '2029-06-30',
    monthlyPaymentCents: 50_000,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const contractId = created.body.contract.id;
  const classified = await request('POST', `/leasing/api/v1/contracts/${contractId}/classify`, {
    accountingStandard: 'AASB16_IFRS16',
    termMonths: 36,
    monthlyPaymentCents: 50_000,
    discountRateAnnual: 0.06,
    startDate: '2026-07-01',
  });
  assert.equal(classified.status, 201, JSON.stringify(classified.body));

  const dispatch = await request('POST', '/leasing/api/v1/assets-sync/dispatch', {});
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.syncedCount, 1);
  assert.equal(dispatch.body.failedCount, 0);
  const assets = await request('GET', '/assets/api/v1/assets');
  assert.equal(assets.status, 200, JSON.stringify(assets.body));
  assert.equal(assets.body.assets.length, 1);
  assert.equal(assets.body.assets[0].sourceRecordId, `lease_contract:${contractId}`);
  assert.equal(assets.body.assets[0].bookId, sys.slug);
  assert.equal(assets.body.assets[0].status, 'ACTIVE');
});

test('#1113 AC-03.1: missing asset, stale source version and scope mismatch fail closed and remain retryable', async (t) => {
  const fx = await mountComposition(t);
  const { contract } = await createClassifiedContract(fx);
  withDb(fx.leasingDbPath, (db) => {
    db.prepare("DELETE FROM lease_asset_sync_events WHERE contract_id = ? AND event_type = 'lease.activated'").run(contract.id);
  });
  const mod = await fx.request('POST', `/leasing/api/v1/contracts/${contract.id}/modifications`, {
    actor: 'acct.user',
    body: {
      modificationType: 'TERM_EXTENSION_REASSESSMENT',
      effectiveDate: '2027-07-01',
      revisedRemainingMonths: 24,
      revisedMonthlyPaymentCents: 55_000,
      revisedIbrAnnual: 0.07,
      reason: 'Extend term without prior asset activation.',
    },
  });
  assert.equal(mod.status, 201, JSON.stringify(mod.body));
  const missing = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(missing.status, 200);
  assert.equal(missing.body.failedCount, 1);
  assert.equal(missing.body.failed[0].errorCode, 'ASSET_SOURCE_ASSET_MISSING');
  const missingRow = withDb(fx.leasingDbPath, (db) => db.prepare(
    "SELECT status, attempts, last_error FROM lease_asset_sync_events WHERE contract_id = ? AND event_type = 'lease.modified' ORDER BY id DESC LIMIT 1"
  ).get(contract.id));
  assert.equal(missingRow.status, 'pending');
  assert.equal(Number(missingRow.attempts), 1);
  assert.match(missingRow.last_error, /sourced fixed asset/i);

  const second = await createClassifiedContract(fx);
  const activation = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(activation.status, 200);
  assert.equal(activation.body.syncedCount, 1);
  const assetId = Number(activation.body.synced[0].syncedAssetId);
  const modification = await fx.request('POST', `/leasing/api/v1/contracts/${second.contract.id}/modifications`, {
    actor: 'acct.user',
    body: {
      modificationType: 'PARTIAL_SCOPE_REDUCTION',
      effectiveDate: '2027-07-01',
      scopeReductionPct: 0.20,
      revisedIbrAnnual: 0.07,
      reason: 'Reduce scope before stale-version checks.',
    },
  });
  assert.equal(modification.status, 201, JSON.stringify(modification.body));
  const modDispatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(modDispatch.status, 200);
  assert.equal(modDispatch.body.syncedCount, 1);

  withDb(fx.leasingDbPath, (db) => {
    db.prepare(`
      INSERT INTO lease_asset_sync_events (
        contract_id, event_type, effective_date, rou_asset_cents, useful_life_months,
        payload_json, status, book_id, ledger_id, source_version
      ) VALUES (?, 'lease.modified', '2027-08-01', 100000, 24, ?, 'pending', 'default', 1, 1)
    `).run(second.contract.id, JSON.stringify({ scheduleVersion: 1 }));
  });
  const stale = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(stale.status, 200);
  assert.ok(stale.body.failed.some((item) => item.contractId === second.contract.id && item.errorCode === 'ASSET_SOURCE_VERSION_STALE'), JSON.stringify(stale.body));
  const staleRow = withDb(fx.leasingDbPath, (db) => db.prepare(
    "SELECT status, attempts, last_error FROM lease_asset_sync_events WHERE contract_id = ? AND source_version = 1 AND event_type = 'lease.modified' ORDER BY id DESC LIMIT 1"
  ).get(second.contract.id));
  assert.equal(staleRow.status, 'pending');
  assert.equal(Number(staleRow.attempts), 1);
  assert.match(staleRow.last_error, /stale/i);

  withDb(fx.leasingDbPath, (db) => {
    db.prepare(`
      INSERT INTO lease_asset_sync_events (
        contract_id, event_type, effective_date, rou_asset_cents, useful_life_months,
        payload_json, status, book_id, ledger_id, source_version
      ) VALUES (?, 'lease.modified', '2027-09-01', 90000, 20, ?, 'pending', 'book-b', 1, 3)
    `).run(second.contract.id, JSON.stringify({ scheduleVersion: 3 }));
  });
  const mismatch = await fx.request('POST', '/leasing/api/v1/assets-sync/dispatch', { body: {} });
  assert.equal(mismatch.status, 200);
  assert.ok(mismatch.body.failed.some((item) => item.contractId === second.contract.id && item.errorCode === 'ASSET_SOURCE_SCOPE_MISMATCH'), JSON.stringify(mismatch.body));
  const mismatchRow = withDb(fx.leasingDbPath, (db) => db.prepare(
    "SELECT status, attempts, last_error FROM lease_asset_sync_events WHERE contract_id = ? AND book_id = 'book-b' ORDER BY id DESC LIMIT 1"
  ).get(second.contract.id));
  assert.equal(mismatchRow.status, 'pending');
  assert.equal(Number(mismatchRow.attempts), 1);
  assert.match(mismatchRow.last_error, /book or ledger scope/i);

  const assetAfterFailures = (await fx.request('GET', '/assets/api/v1/assets')).body.assets.find((asset) => asset.id === assetId);
  assert.equal(assetAfterFailures.sourceVersion, 2);
  assert.equal(assetAfterFailures.status, 'ACTIVE');
});
