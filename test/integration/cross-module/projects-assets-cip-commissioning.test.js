import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createProjectsApp } from '../../../apps/projects/app.js';
import { createAssetsApp } from '../../../apps/assets/app.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

async function mountStandalone(t, dataDir = null) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1114-cip-'));
  const auth = (req, _res, next) => {
    const username = String(req.headers['x-test-user'] || 'maker.user');
    req.user = { id: username === 'approver.user' ? 2 : 1, username, role: 'owner', activeDuty: 'operator' };
    next();
  };
  const assetsRouter = createAssetsApp({
    express,
    dataDir: dir,
    resolveSystemSlug: (req) => String(req.headers['x-test-book'] || 'default'),
    requireAuth: auth,
  });
  const projectsRouter = createProjectsApp({
    express,
    dataDir: dir,
    resolveSystemSlug: (req) => String(req.headers['x-test-book'] || 'default'),
    requireAuth: auth,
    getLedgerId: () => 1,
    resolveAssetsService: (req) => assetsRouter.getServiceForRequest(req),
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/assets', assetsRouter);
  app.use('/projects', projectsRouter);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({
      error: err?.message || 'Request failed',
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
    projectsRouter.closeAll();
    assetsRouter.closeAll();
  };
  if (t) t.after(async () => {
    await close();
    if (!dataDir) fs.rmSync(dir, { recursive: true, force: true });
  });
  const request = async (method, urlPath, { body = null, actor = 'maker.user', idem = null, book = 'default' } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-User': actor,
        'X-Test-Book': book,
        ...(idem ? { 'Idempotency-Key': idem } : {}),
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    dir,
    request,
    assetsRouter,
    projectsRouter,
    assetsDbPath: path.join(dir, 'apps', 'assets', 'default.db'),
    projectsDbPath: path.join(dir, 'apps', 'projects', 'default.db'),
    close,
  };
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

async function createCipProject(fx, { code = 'CIP-1114', amountCents = 120000 } = {}) {
  const project = await fx.request('POST', '/projects/api/v1/projects', {
    body: {
      bookId: 'default',
      projectCode: code,
      name: `Project ${code}`,
      accountingTrack: 'INTERNAL_CAPEX',
      budgetTotalCents: amountCents * 2,
    },
  });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const projectId = project.body.project.id;
  const wbs = await fx.request('POST', `/projects/api/v1/projects/${projectId}/wbs`, {
    body: {
      wbsCode: '1.1',
      name: 'CIP Work Package',
      costTreatment: 'EXPENSE_IMMEDIATE',
      capitalizationGateStatus: 'RESEARCH_EXPENSE',
      baselineBudgetCents: amountCents * 2,
    },
  });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const wbsId = wbs.body.wbs.id;
  const gate = await fx.request('POST', `/projects/api/v1/wbs/${wbsId}/approve-capex-gate`, {
    actor: 'approver.user',
    body: { notes: 'Approved for CIP' },
  });
  assert.equal(gate.status, 200, JSON.stringify(gate.body));
  const cost = await fx.request('POST', `/projects/api/v1/projects/${projectId}/costs`, {
    body: {
      wbsElementId: wbsId,
      costType: 'S',
      amountCents,
      effectiveDate: '2026-12-01',
      description: 'Commissionable CIP cost',
    },
  });
  assert.equal(cost.status, 201, JSON.stringify(cost.body));
  assert.equal(cost.body.effectiveTreatment, 'CAPITALIZE_TO_CIP');
  return { projectId, wbsId, costEntryId: cost.body.costEntryId };
}

async function requestAndApprove(fx, projectInfo, { idem = 'cip-op-1', inServiceDate = '2026-12-31' } = {}) {
  const requested = await fx.request('POST', `/projects/api/v1/projects/${projectInfo.projectId}/cip-commissionings`, {
    idem,
    body: {
      inServiceDate,
      assetName: `Commissioned ${projectInfo.projectId}`,
      assetClass: 'PPE',
      usefulLifeMonths: 60,
      residualValueCents: 0,
      wbsElementIds: [projectInfo.wbsId],
    },
  });
  assert.equal(requested.status, 201, JSON.stringify(requested.body));
  const commissioningId = requested.body.commissioning.id;
  const approved = await fx.request('POST', `/projects/api/v1/cip-commissionings/${commissioningId}/approve`, {
    actor: 'approver.user',
    body: { notes: 'Approved commission' },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.commissioning.status, 'APPROVED');
  return { requested, commissioningId };
}

test('#1114 AC-03.1: mounted commissioning request/approve/dispatch creates one sourced asset and survives duplicate and lost-response replay', async (t) => {
  const fx = await mountStandalone(t);
  const info = await createCipProject(fx);

  const requested = await fx.request('POST', `/projects/api/v1/projects/${info.projectId}/cip-commissionings`, {
    idem: 'cip-op-1',
    body: {
      inServiceDate: '2026-12-31',
      assetName: 'Commissioned CIP Asset',
      assetClass: 'PPE',
      usefulLifeMonths: 60,
      residualValueCents: 0,
      wbsElementIds: [info.wbsId],
    },
  });
  assert.equal(requested.status, 201, JSON.stringify(requested.body));
  assert.equal(requested.body.idempotentReplay, false);
  assert.equal(requested.body.commissioning.status, 'PENDING_APPROVAL');
  assert.equal(requested.body.commissioning.totalCipCents, 120000);
  assert.equal(requested.body.commissioning.sourceCostVersion, info.costEntryId);
  const commissioningId = requested.body.commissioning.id;

  const duplicateRequest = await fx.request('POST', `/projects/api/v1/projects/${info.projectId}/cip-commissionings`, {
    idem: 'cip-op-1',
    body: {
      inServiceDate: '2026-12-31',
      assetName: 'Commissioned CIP Asset',
      assetClass: 'PPE',
      usefulLifeMonths: 60,
      residualValueCents: 0,
      wbsElementIds: [info.wbsId],
    },
  });
  assert.equal(duplicateRequest.status, 201);
  assert.equal(duplicateRequest.body.idempotentReplay, true);
  assert.equal(duplicateRequest.body.commissioning.id, commissioningId);
  const conflictRequest = await fx.request('POST', `/projects/api/v1/projects/${info.projectId}/cip-commissionings`, {
    idem: 'cip-op-1',
    body: {
      inServiceDate: '2027-01-01',
      assetName: 'Commissioned CIP Asset',
      assetClass: 'PPE',
      usefulLifeMonths: 60,
      residualValueCents: 0,
      wbsElementIds: [info.wbsId],
    },
  });
  assert.equal(conflictRequest.status, 409);
  assert.equal(conflictRequest.body.code, 'PROJECT_COMMISSIONING_IDEMPOTENCY_CONFLICT');

  const selfApprove = await fx.request('POST', `/projects/api/v1/cip-commissionings/${commissioningId}/approve`, {
    actor: 'maker.user',
    body: {},
  });
  assert.equal(selfApprove.status, 409);
  assert.equal(selfApprove.body.code, 'PROJECT_COMMISSIONING_SELF_APPROVAL');
  const approved = await fx.request('POST', `/projects/api/v1/cip-commissionings/${commissioningId}/approve`, {
    actor: 'approver.user',
    body: { notes: 'Approved commission' },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.commissioning.status, 'APPROVED');
  const duplicateApprove = await fx.request('POST', `/projects/api/v1/cip-commissionings/${commissioningId}/approve`, {
    actor: 'approver.user',
    body: { notes: 'Approved commission' },
  });
  assert.equal(duplicateApprove.status, 200);
  assert.equal(duplicateApprove.body.idempotentReplay, true);

  const dispatch = await fx.request('POST', '/projects/api/v1/cip-commissionings/dispatch', {
    actor: 'approver.user',
    body: {},
  });
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.commissionedCount, 1);
  assert.equal(dispatch.body.failedCount, 0);
  const assetId = dispatch.body.commissioned[0].assetId;
  assert.ok(assetId > 0);
  assert.ok(dispatch.body.commissioned[0].outboxEventId > 0);
  const assets = await fx.request('GET', '/assets/api/v1/assets');
  assert.equal(assets.status, 200);
  assert.equal(assets.body.assets.length, 1);
  const asset = assets.body.assets[0];
  assert.equal(asset.id, assetId);
  assert.equal(asset.sourceSystem, 'entry.projects');
  assert.equal(asset.sourceRecordId, `project_cip:${info.projectId}`);
  assert.equal(asset.sourceVersion, info.costEntryId);
  assert.equal(asset.sourceProjectId, info.projectId);
  assert.equal(asset.costCents, 120000);
  assert.equal(asset.netBookValueCents, 120000);
  assert.equal(asset.acquisitionDate, '2026-12-31');
  assert.equal(asset.status, 'ACTIVE');
  assert.equal(withDb(fx.assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM asset_events_outbox').get().count), 0);

  const projects = await fx.request('GET', '/projects/api/v1/projects');
  const project = projects.body.projects.find((item) => item.id === info.projectId);
  assert.equal(project.status, 'CAPITALIZED');
  assert.equal(project.linked_asset_id, assetId);
  const commissionings = await fx.request('GET', `/projects/api/v1/cip-commissionings?projectId=${info.projectId}`);
  assert.equal(commissionings.body.commissionings[0].status, 'COMMISSIONED');
  assert.equal(commissionings.body.commissionings[0].assetsAssetId, assetId);
  assert.equal(withDb(fx.projectsDbPath, (db) => db.prepare("SELECT COUNT(*) AS count FROM project_events_outbox WHERE event_type = 'PROJECT_ASSET_CAPITALIZED'").get().count), 1);

  // Simulate lost Projects acknowledgement after Assets commit: reset to APPROVED and remove the event.
  withDb(fx.projectsDbPath, (db) => {
    db.prepare("UPDATE project_cip_commissionings SET status = 'APPROVED', assets_asset_id = NULL, outbox_event_id = NULL, commissioned_at = NULL WHERE id = ?").run(commissioningId);
    db.prepare("UPDATE projects SET status = 'ACTIVE', linked_asset_id = NULL WHERE id = ?").run(info.projectId);
    db.prepare("UPDATE wbs_elements SET capitalization_gate_status = 'GATE_APPROVED_CAPEX' WHERE id = ?").run(info.wbsId);
    db.prepare("DELETE FROM project_events_outbox WHERE event_type = 'PROJECT_ASSET_CAPITALIZED'").run();
  });
  const replay = await fx.request('POST', '/projects/api/v1/cip-commissionings/dispatch', {
    actor: 'approver.user',
    body: {},
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.commissionedCount, 1);
  assert.equal(replay.body.commissioned[0].assetId, assetId);
  assert.equal(replay.body.commissioned[0].idempotentReplay, true);
  assert.equal((await fx.request('GET', '/assets/api/v1/assets')).body.assets.length, 1);
  assert.equal(withDb(fx.projectsDbPath, (db) => db.prepare("SELECT COUNT(*) AS count FROM project_events_outbox WHERE event_type = 'PROJECT_ASSET_CAPITALIZED'").get().count), 1);
  const noOp = await fx.request('POST', '/projects/api/v1/cip-commissionings/dispatch', { actor: 'approver.user', body: {} });
  assert.equal(noOp.body.processedCount, 0);
});

test('#1114 AC-03.1: invalid project/WBS, rejection, stale costs and scope mismatch fail closed', async (t) => {
  const fx = await mountStandalone(t);
  const missingProject = await fx.request('POST', '/projects/api/v1/projects/9999/cip-commissionings', {
    idem: 'missing-project',
    body: { inServiceDate: '2026-12-31', usefulLifeMonths: 60 },
  });
  assert.equal(missingProject.status, 404);

  const invalidProject = await fx.request('POST', '/projects/api/v1/projects', {
    body: { bookId: 'default', projectCode: 'CIP-BAD', name: 'Unapproved CIP', accountingTrack: 'INTERNAL_CAPEX', budgetTotalCents: 100000 },
  });
  const invalidWbs = await fx.request('POST', `/projects/api/v1/projects/${invalidProject.body.project.id}/wbs`, {
    body: { wbsCode: '1.1', name: 'Unapproved', costTreatment: 'EXPENSE_IMMEDIATE', capitalizationGateStatus: 'RESEARCH_EXPENSE' },
  });
  const invalidRequest = await fx.request('POST', `/projects/api/v1/projects/${invalidProject.body.project.id}/cip-commissionings`, {
    idem: 'invalid-wbs',
    body: { inServiceDate: '2026-12-31', usefulLifeMonths: 60, wbsElementIds: [invalidWbs.body.wbs.id] },
  });
  assert.equal(invalidRequest.status, 422);
  assert.equal(invalidRequest.body.code, 'WBS_CIP_GATE_NOT_APPROVED');

  const rejectedInfo = await createCipProject(fx, { code: 'CIP-REJECT' });
  const rejectedReq = await fx.request('POST', `/projects/api/v1/projects/${rejectedInfo.projectId}/cip-commissionings`, {
    idem: 'cip-reject',
    body: { inServiceDate: '2026-12-31', usefulLifeMonths: 60, wbsElementIds: [rejectedInfo.wbsId] },
  });
  const rejected = await fx.request('POST', `/projects/api/v1/cip-commissionings/${rejectedReq.body.commissioning.id}/reject`, {
    actor: 'approver.user',
    body: { reason: 'Commissioning deferred by committee.' },
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.commissioning.status, 'REJECTED');

  const staleInfo = await createCipProject(fx, { code: 'CIP-STALE' });
  await requestAndApprove(fx, staleInfo, { idem: 'cip-stale' });
  const extraCost = await fx.request('POST', `/projects/api/v1/projects/${staleInfo.projectId}/costs`, {
    body: { wbsElementId: staleInfo.wbsId, costType: 'S', amountCents: 50000, effectiveDate: '2026-12-15', description: 'Late cost' },
  });
  assert.equal(extraCost.status, 201);
  const staleDispatch = await fx.request('POST', '/projects/api/v1/cip-commissionings/dispatch', { actor: 'approver.user', body: {} });
  assert.equal(staleDispatch.status, 200);
  assert.ok(staleDispatch.body.failed.some((item) => item.projectId === staleInfo.projectId && item.errorCode === 'PROJECT_CIP_SOURCE_STALE'), JSON.stringify(staleDispatch.body));
  const staleRows = await fx.request('GET', `/projects/api/v1/cip-commissionings?projectId=${staleInfo.projectId}`);
  assert.equal(staleRows.body.commissionings[0].status, 'APPROVED');
  assert.equal(staleRows.body.commissionings[0].attempts, 1);
  assert.match(staleRows.body.commissionings[0].lastError, /changed/i);

  const scopeInfo = await createCipProject(fx, { code: 'CIP-SCOPE' });
  const scopeReq = await fx.request('POST', `/projects/api/v1/projects/${scopeInfo.projectId}/cip-commissionings`, {
    idem: 'cip-scope',
    body: { inServiceDate: '2026-12-31', usefulLifeMonths: 60, wbsElementIds: [scopeInfo.wbsId] },
  });
  await fx.request('POST', `/projects/api/v1/cip-commissionings/${scopeReq.body.commissioning.id}/approve`, {
    actor: 'approver.user',
    body: {},
  });
  const assetsService = fx.assetsRouter.getServiceForRequest({ headers: {} });
  assetsService.capitalizeProjectCipAsset({
    sourceRecordId: `project_cip:${scopeInfo.projectId}`,
    sourceVersion: scopeInfo.costEntryId,
    sourceEventId: 'pre-existing-other-book',
    bookId: 'other-book',
    ledgerId: 1,
    assetCode: 'OTHER-BOOK-CIP',
    name: 'Other Book Asset',
    assetClass: 'PPE',
    acquisitionDate: '2026-12-31',
    costCents: 120000,
    usefulLifeMonths: 60,
    sourceProjectId: scopeInfo.projectId,
  });
  const scopeDispatch = await fx.request('POST', '/projects/api/v1/cip-commissionings/dispatch', { actor: 'approver.user', body: {} });
  assert.equal(scopeDispatch.status, 200);
  assert.ok(scopeDispatch.body.failed.some((item) => item.projectId === scopeInfo.projectId && item.errorCode === 'ASSET_SOURCE_SCOPE_MISMATCH'), JSON.stringify(scopeDispatch.body));
  const projects = (await fx.request('GET', '/projects/api/v1/projects')).body.projects;
  const scopeProject = projects.find((item) => item.id === scopeInfo.projectId);
  assert.equal(scopeProject.linked_asset_id, null);
  assert.equal(withDb(fx.projectsDbPath, (db) => db.prepare(`SELECT COUNT(*) AS count FROM project_events_outbox WHERE project_id = ? AND event_type = 'PROJECT_ASSET_CAPITALIZED'`).get(scopeInfo.projectId).count), 0);
});

test('#1114 AC-03.1: approved commissioning survives process restart and completes through mounted composition', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1114-restart-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const first = await mountStandalone(t, dataDir);
  const info = await createCipProject(first);
  const { commissioningId } = await requestAndApprove(first, info, { idem: 'cip-restart' });
  await first.close();
  assert.equal(withDb(first.projectsDbPath, (db) => db.prepare("SELECT status FROM project_cip_commissionings WHERE id = ?").get(commissioningId).status), 'APPROVED');

  const restarted = await mountStandalone(t, dataDir);
  const dispatch = await restarted.request('POST', '/projects/api/v1/cip-commissionings/dispatch', { actor: 'approver.user', body: {} });
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.commissionedCount, 1);
  const assets = (await restarted.request('GET', '/assets/api/v1/assets')).body.assets;
  assert.equal(assets.length, 1);
  assert.equal(assets[0].sourceRecordId, `project_cip:${info.projectId}`);
  assert.equal(assets[0].status, 'ACTIVE');
  await restarted.close();
});

test('#1114 AC-04.1: mounted commissioning reconciles source CIP to Assets and Books without double capitalization', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1114-main-'));
  let catalog = null;
  let server = null;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (catalog) await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem({
    name: 'Projects Assets CIP 1114',
    slug: 'cip-1114',
    environment: 'prod',
    enabledModules: ['projects', 'assets'],
    adminUser: {
      username: 'main.cip',
      givenName: 'Main',
      familyName: 'CIP',
      password: 'MainPassword123!',
      adminRole: 'admin',
    },
  }, 'sysadmin');
  const ctx = catalog.getSystemContext(sys.slug);
  const makeUser = (username, password) => {
    const user = ctx.auth.createUser({ username, givenName: username, familyName: 'User', password, role: 'owner', allSystemsAccess: true });
    ctx.erpStore.setUserGrants(
      user.id,
      { isErpAdmin: false, enforceSod: false, modules: { projects: { operationalRole: 'owner', isModuleAdmin: true }, assets: { operationalRole: 'owner', isModuleAdmin: true } } },
      { id: 'sys', username: 'sysadmin', role: 'admin', activeDuty: 'admin' }
    );
    return user;
  };
  makeUser('maker.cip', 'MakerPassword123!');
  makeUser('approver.cip', 'ApproverPassword123!');
  const ledgerId = Number(ctx.ledger.resolveLedger(null).id);
  const cipAccount = ctx.ledger.createAccount({ ledgerId, code: '1590', name: 'Project CIP Work in Progress', type: 'asset', isControlAccount: true, ownerModuleKey: 'entry.projects' });
  const ppeAccount = ctx.ledger.createAccount({ ledgerId, code: '1500', name: 'Fixed Asset Control', type: 'asset', isControlAccount: true, ownerModuleKey: 'entry.assets' });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (username, password) => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, duty: 'operator', systemSlug: sys.slug }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return res.headers.getSetCookie().map((entry) => entry.split(';')[0]).join('; ');
  };
  const makerCookie = await login('maker.cip', 'MakerPassword123!');
  const approverCookie = await login('approver.cip', 'ApproverPassword123!');
  const request = async (method, urlPath, body = null, cookie = makerCookie, idem = null) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        Cookie: cookie,
        'X-Requested-With': 'fetch',
        ...(idem ? { 'Idempotency-Key': idem } : {}),
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };

  const project = await request('POST', '/projects/api/v1/projects', {
    bookId: sys.slug,
    projectCode: '26-CIP-1114',
    name: 'Commissioned Plant',
    accountingTrack: 'INTERNAL_CAPEX',
    budgetTotalCents: 240000,
  });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const projectId = project.body.project.id;
  const wbs = await request('POST', `/projects/api/v1/projects/${projectId}/wbs`, {
    wbsCode: '1.1', name: 'Plant Build', costTreatment: 'EXPENSE_IMMEDIATE', capitalizationGateStatus: 'RESEARCH_EXPENSE', baselineBudgetCents: 240000,
  });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const wbsId = wbs.body.wbs.id;
  const gate = await request('POST', `/projects/api/v1/wbs/${wbsId}/approve-capex-gate`, { notes: 'Approved CapEx' }, approverCookie);
  assert.equal(gate.status, 200, JSON.stringify(gate.body));
  const cost = await request('POST', `/projects/api/v1/projects/${projectId}/costs`, {
    wbsElementId: wbsId, costType: 'S', amountCents: 120000, effectiveDate: '2026-12-01', description: 'Plant build cost',
  });
  assert.equal(cost.status, 201, JSON.stringify(cost.body));
  const costDispatch = await request('POST', '/projects/api/v1/outbox/dispatch', { erpBooksBaseUrl: base }, makerCookie);
  assert.equal(costDispatch.status, 200, JSON.stringify(costDispatch.body));
  assert.equal(costDispatch.body.postedCount, 1);

  const balanceFor = (accountId) => Number(ctx.db.prepare(`
    SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS net
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
    WHERE jl.account_id = ?
  `).get(Number(accountId)).net);
  assert.equal(balanceFor(cipAccount.id), 120000);
  assert.equal(balanceFor(ppeAccount.id), 0);

  const commissioningReq = await request('POST', `/projects/api/v1/projects/${projectId}/cip-commissionings`, {
    inServiceDate: '2026-12-31', assetName: 'Commissioned Plant', assetClass: 'PPE', usefulLifeMonths: 60, residualValueCents: 0, wbsElementIds: [wbsId],
  }, makerCookie, 'cip-main-op-1');
  assert.equal(commissioningReq.status, 201, JSON.stringify(commissioningReq.body));
  const commissioningId = commissioningReq.body.commissioning.id;
  const approve = await request('POST', `/projects/api/v1/cip-commissionings/${commissioningId}/approve`, { notes: 'Approved' }, approverCookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const commission = await request('POST', '/projects/api/v1/cip-commissionings/dispatch', {}, approverCookie);
  assert.equal(commission.status, 200, JSON.stringify(commission.body));
  assert.equal(commission.body.commissionedCount, 1);
  const assetId = commission.body.commissioned[0].assetId;
  const asset = (await request('GET', '/assets/api/v1/assets')).body.assets.find((item) => item.id === assetId);
  assert.equal(asset.sourceProjectId, projectId);
  assert.equal(asset.costCents, 120000);
  assert.equal(asset.acquisitionDate, '2026-12-31');
  assert.equal(asset.status, 'ACTIVE');

  const transferDispatch = await request('POST', '/projects/api/v1/outbox/dispatch', { erpBooksBaseUrl: base }, makerCookie);
  assert.equal(transferDispatch.status, 200, JSON.stringify(transferDispatch.body));
  assert.equal(transferDispatch.body.postedCount, 1);
  assert.equal(balanceFor(cipAccount.id), 0);
  assert.equal(balanceFor(ppeAccount.id), 120000);
  const transferEvents = ctx.db.prepare("SELECT id, source_system AS sourceSystem, journal_entry_id AS journalEntryId FROM ledger_events_inbox WHERE event_type = 'PROJECT_ASSET_CAPITALIZED'").all();
  assert.equal(transferEvents.length, 1);
  assert.equal(transferEvents[0].sourceSystem, 'entry.projects');
  assert.ok(Number(transferEvents[0].journalEntryId) > 0);
  const journal = ctx.db.prepare('SELECT id FROM journal_entries WHERE id = ?').get(Number(transferEvents[0].journalEntryId));
  assert.ok(journal);
  const lines = ctx.db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ?').all(Number(transferEvents[0].journalEntryId));
  assert.equal(lines.reduce((sum, line) => sum + Number(line.debitCents), 0), 120000);
  assert.equal(lines.reduce((sum, line) => sum + Number(line.creditCents), 0), 120000);

  const replayDispatch = await request('POST', '/projects/api/v1/outbox/dispatch', { erpBooksBaseUrl: base }, makerCookie);
  assert.equal(replayDispatch.status, 200);
  assert.equal(replayDispatch.body.postedCount, 0);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS count FROM ledger_events_inbox WHERE event_type = 'PROJECT_ASSET_CAPITALIZED'").get().count, 1);
  const assetsDbPath = path.join(tmpDir, 'apps', 'assets', `${sys.slug}.db`);
  assert.equal(withDb(assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM fixed_assets').get().count), 1);
  assert.equal(withDb(assetsDbPath, (db) => db.prepare('SELECT COUNT(*) AS count FROM asset_events_outbox').get().count), 0);
});
