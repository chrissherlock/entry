import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';
import { createTreasuryApp } from '../../../apps/treasury/app.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { openTreasuryDatabase } from '../../../apps/treasury/db.js';
import { signModuleDispatchHeader } from '../../../packages/shared-config/index.js';

async function reqJson(base, method, urlPath, { cookie = '', body = null, headers: extra = {} } = {}) {
  const headers = { 'X-Requested-With': 'fetch', ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function loginAs(base, systemSlug, username, password, duty = 'operator') {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, duty, systemSlug }),
  });
  assert.equal(res.status, 200, `login failed for ${username}`);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

function createUserWithGrants(ctx, { username, password, modules, allAppsAccess = true }) {
  const user = ctx.auth.createUser({
    username,
    givenName: username,
    familyName: 'Test',
    password,
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess,
  });
  ctx.erpStore.setUserGrants(
    user.id,
    { isErpAdmin: false, enforceSod: false, modules },
    { id: 'sys', username: 'sysadmin', role: 'admin', activeDuty: 'admin' }
  );
  return user;
}

const OWNER_ALL = { operationalRole: 'owner' };

async function createMountedFixture(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ap-tr-1111-'));
  let catalog = null;
  let srv = null;
  catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Payables Treasury 1111',
      slug: 'ap-tr-1111',
      environment: 'prod',
      enabledModules: ['payables', 'treasury'],
      adminUser: {
        username: 'admin.1111',
        givenName: 'Admin',
        familyName: '1111',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'books.admin',
    givenName: 'Books',
    familyName: 'Admin',
    password: 'BooksAdminPassword123!',
    role: 'admin',
    allSystemsAccess: true,
  });
  createUserWithGrants(ctx, {
    username: 'payables.maker',
    password: 'MakerPassword123!',
    modules: { books: OWNER_ALL, payables: OWNER_ALL },
  });
  createUserWithGrants(ctx, {
    username: 'payables.checker',
    password: 'CheckerPassword123!',
    modules: { books: OWNER_ALL, payables: OWNER_ALL, treasury: OWNER_ALL },
  });
  createUserWithGrants(ctx, {
    username: 'payables.viewer',
    password: 'ViewerPassword123!',
    modules: { payables: { operationalRole: 'viewer' }, treasury: { operationalRole: 'viewer' } },
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  srv = await startHttpServer(app);
  const base = srv.baseUrl;
  t.after(async () => {
    if (srv) await srv.close();
    if (catalog) await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const booksAdminCookie = await loginAs(base, sys.slug, 'books.admin', 'BooksAdminPassword123!', 'admin');
  const makerCookie = await loginAs(base, sys.slug, 'payables.maker', 'MakerPassword123!');
  const checkerCookie = await loginAs(base, sys.slug, 'payables.checker', 'CheckerPassword123!');
  const viewerCookie = await loginAs(base, sys.slug, 'payables.viewer', 'ViewerPassword123!');

  const payablesModule = catalog.getSystemBySlug(sys.slug).modules.find((m) => m.moduleType === 'payables');
  assert.ok(payablesModule?.moduleGuid);
  const payablesGuid = payablesModule.moduleGuid;

  const apExpense = await reqJson(base, 'POST', '/api/v1/accounts', {
    cookie: booksAdminCookie,
    body: { code: 'Z1111EXP', name: 'Payables 1111 Supplier Expense', type: 'expense' },
  });
  assert.equal(apExpense.status, 201, JSON.stringify(apExpense.data));
  const apControl = await reqJson(base, 'POST', '/api/v1/accounts', {
    cookie: booksAdminCookie,
    body: { code: 'Z1111AP', name: 'Payables 1111 Control', type: 'liability', isControlAccount: true, ownerModuleKey: 'entry.books.ap' },
  });
  assert.equal(apControl.status, 201, JSON.stringify(apControl.data));
  const apRule = await reqJson(base, 'POST', '/api/v1/posting-rules', {
    cookie: booksAdminCookie,
    body: {
      moduleKey: 'entry.books.ap',
      eventType: 'PAYABLES_INVOICE_POSTED',
      taxTreatment: 'NONE',
      debitAccountId: apExpense.data.account.id,
      creditAccountId: apControl.data.account.id,
    },
  });
  assert.equal(apRule.status, 201, JSON.stringify(apRule.data));

  const supplier = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
    cookie: makerCookie,
    body: { bookId: sys.slug, legalName: 'Southern Cross Components Pty Ltd' },
  });
  assert.equal(supplier.status, 201, JSON.stringify(supplier.data));
  const supplierId = supplier.data.supplier.id;

  let invoiceSequence = 0;
  async function createApprovedBatch() {
    invoiceSequence += 1;
    const po = await reqJson(base, 'POST', '/payables/api/v1/purchase-orders', {
      cookie: makerCookie,
      body: {
        bookId: sys.slug,
        supplierId,
        poNumber: `PO-1111-${invoiceSequence}`,
        subtotalCents: 50000,
        taxCents: 0,
      },
    });
    assert.equal(po.status, 201, JSON.stringify(po.data));
    const receipt = await reqJson(base, 'POST', '/payables/api/v1/receipts', {
      cookie: makerCookie,
      body: {
        bookId: sys.slug,
        purchaseOrderId: po.data.purchaseOrder.id,
        supplierId,
        receivedCents: 50000,
      },
    });
    assert.equal(receipt.status, 201, JSON.stringify(receipt.data));
    const invoice = await reqJson(base, 'POST', '/payables/api/v1/invoices', {
      cookie: makerCookie,
      body: {
        bookId: sys.slug,
        supplierId,
        purchaseOrderId: po.data.purchaseOrder.id,
        invoiceNumber: `INV-1111-${invoiceSequence}`,
        invoiceDate: `2027-01-0${invoiceSequence}`,
        dueDate: `2027-02-0${invoiceSequence}`,
        subtotalCents: 50000,
        taxCents: 0,
        taxTreatment: 'NONE',
        requireThreeWayMatch: true,
      },
    });
    assert.equal(invoice.status, 201, JSON.stringify(invoice.data));
    assert.equal(invoice.data.invoice.matchStatus, 'MATCHED');
    const outboxDispatch = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
      cookie: makerCookie,
      body: {},
    });
    assert.equal(outboxDispatch.status, 200, JSON.stringify(outboxDispatch.data));
    assert.ok(outboxDispatch.data.postedCount >= 1);

    const batch = await reqJson(base, 'POST', '/payables/api/v1/payment-batches', {
      cookie: makerCookie,
      body: { bookId: sys.slug, batchNumber: `PAY-1111-${invoiceSequence}`, paymentRail: 'ACH_EFT', paymentDate: '2027-01-15' },
    });
    assert.equal(batch.status, 201, JSON.stringify(batch.data));
    const batchId = batch.data.batch.id;
    const item = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${batchId}/items`, {
      cookie: makerCookie,
      body: { invoiceId: invoice.data.invoice.id },
    });
    assert.equal(item.status, 201, JSON.stringify(item.data));
    const submitted = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${batchId}/submit`, {
      cookie: makerCookie,
      body: {},
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    const approved = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${batchId}/approve`, {
      cookie: checkerCookie,
      body: {},
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.batch.status, 'APPROVED');
    return { ...approved.data.batch, invoiceId: invoice.data.invoice.id, supplierId };
  }

  return {
    tmpDir,
    sys,
    ctx,
    base,
    catalog,
    payablesGuid,
    cookies: { booksAdminCookie, makerCookie, checkerCookie, viewerCookie },
    userIds: {},
    createApprovedBatch,
    payablesDbPath: path.join(tmpDir, 'apps', 'payables', `${sys.slug}.db`),
    treasuryDbPath: path.join(tmpDir, 'apps', 'treasury', `${sys.slug}.db`),
  };
}

function signedHeaders({ idempotencyKey, moduleGuid, moduleKey = 'entry.books.ap', cookie }) {
  const auth = signModuleDispatchHeader({ moduleKey, moduleGuid, idempotencyKey });
  const headers = {
    'Content-Type': 'application/json',
    'X-Entry-Module-Key': moduleKey,
    'X-Module-Guid': moduleGuid,
    'X-Idempotency-Key': idempotencyKey,
    'X-Entry-Module-Auth': auth,
  };
  if (cookie) headers.Cookie = cookie;
  return headers;
}

function deliveryEnvelope(handoff) {
  return {
    idempotencyKey: handoff.idempotencyKey,
    handoffEventId: handoff.payload.handoffEventId,
    payloadSha256: handoff.payloadSha256,
    payload: handoff.payload,
  };
}

test('#1111 AC-03.1–AC-03.3 & AC-04.1: mounted Payables hand-off, authority, signed Treasury receiver, validation and lifecycle separation', async (t) => {
  const fx = await createMountedFixture(t);
  const { base, cookies, payablesGuid, sys } = fx;
  const batch1 = await fx.createApprovedBatch();
  const batch2 = await fx.createApprovedBatch();

  const handoffCreateUrl = `/payables/api/v1/payment-batches/${batch1.id}/treasury-handoffs`;
  const unauthCreate = await reqJson(base, 'POST', handoffCreateUrl, { body: {} });
  assert.equal(unauthCreate.status, 401);
  const viewerCreate = await reqJson(base, 'POST', handoffCreateUrl, { cookie: cookies.viewerCookie, body: {} });
  assert.equal(viewerCreate.status, 403);
  assert.ok(['MISSING_SUBROLE', 'MODULE_WRITE_FORBIDDEN'].includes(viewerCreate.data.code), viewerCreate.data.code);
  const selfRelease = await reqJson(base, 'POST', handoffCreateUrl, { cookie: cookies.makerCookie, body: {} });
  assert.equal(selfRelease.status, 403);
  assert.equal(selfRelease.data.code, 'SOD_SELF_RELEASE_FORBIDDEN');
  const wrongLedgerCreate = await reqJson(base, 'POST', handoffCreateUrl, {
    cookie: cookies.checkerCookie,
    body: { ledgerId: 9999 },
  });
  assert.equal(wrongLedgerCreate.status, 403);

  const handoffRes = await reqJson(base, 'POST', handoffCreateUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(handoffRes.status, 201, JSON.stringify(handoffRes.data));
  const handoff = handoffRes.data;
  assert.equal(handoff.status, 'pending');
  assert.equal(handoff.entityId, sys.slug);
  assert.equal(handoff.ledgerId, 1);
  const replayHandoff = await reqJson(base, 'POST', handoffCreateUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(replayHandoff.status, 200);
  assert.equal(replayHandoff.data.handoffId, handoff.handoffId);
  assert.equal(replayHandoff.data.idempotentReplay, true);

  // Receiver negatives on the mounted Treasury ingress.
  const envelope = deliveryEnvelope(handoff);
  const receiverUrl = '/treasury/api/v1/payables-handoffs';
  const noHmac = await reqJson(base, 'POST', receiverUrl, { cookie: cookies.checkerCookie, body: envelope });
  assert.equal(noHmac.status, 403);
  assert.equal(noHmac.data.code, 'UNTRUSTED_PAYABLES_PRODUCER');

  const wrongModuleHeaders = signedHeaders({
    idempotencyKey: handoff.idempotencyKey,
    moduleGuid: payablesGuid,
    moduleKey: 'entry.treasury',
    cookie: cookies.checkerCookie,
  });
  const wrongModule = await reqJson(base, 'POST', receiverUrl, { headers: wrongModuleHeaders, body: envelope });
  assert.equal(wrongModule.status, 403);
  assert.equal(wrongModule.data.code, 'UNTRUSTED_PAYABLES_PRODUCER');

  const wrongGuid = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      cookie: cookies.checkerCookie,
    }),
    body: envelope,
  });
  assert.equal(wrongGuid.status, 403);

  const idempotencyMismatch = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: 'signed-different-key',
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: envelope,
  });
  assert.equal(idempotencyMismatch.status, 400);
  assert.equal(idempotencyMismatch.data.code, 'PAYABLES_HANDOFF_IDEMPOTENCY_MISMATCH');

  const usdPayload = { ...handoff.payload, currency: 'USD' };
  const usdEnvelope = {
    ...envelope,
    payload: usdPayload,
    payloadSha256: crypto.createHash('sha256').update(JSON.stringify(usdPayload)).digest('hex'),
  };
  const missingAccount = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: usdEnvelope,
  });
  assert.equal(missingAccount.status, 422);
  assert.equal(missingAccount.data.code, 'PAYABLES_SOURCE_ACCOUNT_NOT_FOUND');

  const createAccount = (name) => reqJson(base, 'POST', '/treasury/api/v1/accounts', {
    cookie: cookies.checkerCookie,
    body: { name, accountType: 'OPERATING_TRANSACTION', currency: 'AUD' },
  });
  const audAccount = await createAccount('AP Operating AUD');
  assert.equal(audAccount.status, 201, JSON.stringify(audAccount.data));
  const secondAudAccount = await createAccount('AP Operating AUD Secondary');
  assert.equal(secondAudAccount.status, 201, JSON.stringify(secondAudAccount.data));

  const ambiguousAccount = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: envelope,
  });
  assert.equal(ambiguousAccount.status, 409);
  assert.equal(ambiguousAccount.data.code, 'PAYABLES_SOURCE_ACCOUNT_AMBIGUOUS');

  const treasuryDb = openTreasuryDatabase(fx.treasuryDbPath);
  try {
    treasuryDb.prepare("UPDATE treasury_accounts SET status = 'CLOSED' WHERE id = ?").run(secondAudAccount.data.account.id);
  } finally {
    treasuryDb.close();
  }

  const badDigest = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: { ...envelope, payloadSha256: '0'.repeat(64) },
  });
  assert.equal(badDigest.status, 400);
  assert.equal(badDigest.data.code, 'PAYABLES_HANDOFF_DIGEST_MISMATCH');

  const otherEntityPayload = { ...handoff.payload, entityId: 'other-entity' };
  const otherEntityResponse = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: {
      ...envelope,
      payload: otherEntityPayload,
      payloadSha256: crypto.createHash('sha256').update(JSON.stringify(otherEntityPayload)).digest('hex'),
    },
  });
  assert.equal(otherEntityResponse.status, 422);
  assert.equal(otherEntityResponse.data.code, 'PAYABLES_SOURCE_ACCOUNT_NOT_FOUND');

  const invalidLedgerPayload = { ...handoff.payload, ledgerId: 0 };
  const invalidLedgerResponse = await reqJson(base, 'POST', receiverUrl, {
    headers: signedHeaders({
      idempotencyKey: handoff.idempotencyKey,
      moduleGuid: payablesGuid,
      cookie: cookies.checkerCookie,
    }),
    body: {
      ...envelope,
      payload: invalidLedgerPayload,
      payloadSha256: crypto.createHash('sha256').update(JSON.stringify(invalidLedgerPayload)).digest('hex'),
    },
  });
  assert.equal(invalidLedgerResponse.status, 400);
  assert.equal(invalidLedgerResponse.data.code, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');

  // Payables dispatch authority and trusted URL checks.
  const dispatchUrl = '/payables/api/v1/treasury-handoffs/dispatch';
  const unauthDispatch = await reqJson(base, 'POST', dispatchUrl, { body: {} });
  assert.equal(unauthDispatch.status, 401);
  const viewerDispatch = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.viewerCookie, body: {} });
  assert.equal(viewerDispatch.status, 403);
  assert.ok(['MISSING_SUBROLE', 'MODULE_WRITE_FORBIDDEN'].includes(viewerDispatch.data.code), viewerDispatch.data.code);
  const untrustedUrl = await reqJson(base, 'POST', dispatchUrl, {
    cookie: cookies.checkerCookie,
    body: { treasuryBaseUrl: 'http://169.254.169.254/latest/meta-data' },
  });
  assert.equal(untrustedUrl.status, 400);
  assert.equal(untrustedUrl.data.error.code, 'UNTRUSTED_SERVICE_URL');
  const wrongLedgerDispatch = await reqJson(base, 'POST', dispatchUrl, {
    cookie: cookies.checkerCookie,
    body: { ledgerId: 9999 },
  });
  assert.equal(wrongLedgerDispatch.status, 403);

  const dispatchRes = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(dispatchRes.status, 200, JSON.stringify(dispatchRes.data));
  assert.equal(dispatchRes.data.dispatched, 1);
  assert.equal(dispatchRes.data.results[0].status, 'handed_off');
  const treasuryPaymentId = dispatchRes.data.results[0].treasuryPaymentId;
  assert.ok(treasuryPaymentId > 0);

  const handoffAfter = await reqJson(base, 'GET', '/payables/api/v1/treasury-handoffs', { cookie: cookies.checkerCookie });
  assert.equal(handoffAfter.status, 200, JSON.stringify(handoffAfter.data));
  const handedRow = handoffAfter.data.handoffs.find((h) => h.id === handoff.handoffId);
  assert.equal(handedRow.status, 'handed_off');
  assert.equal(handedRow.treasuryPaymentId, treasuryPaymentId);
  const batchAfter = await reqJson(base, 'GET', '/payables/api/v1/payment-batches', { cookie: cookies.checkerCookie });
  const handedBatch = batchAfter.data.batches.find((b) => b.id === batch1.id);
  assert.equal(handedBatch.status, 'HANDED_TO_TREASURY');

  const payablesDb = openPayablesDatabase(fx.payablesDbPath);
  const treasuryDb2 = openTreasuryDatabase(fx.treasuryDbPath);
  try {
    const paymentRow = treasuryDb2.prepare('SELECT id, status FROM treasury_payments WHERE id = ?').get(treasuryPaymentId);
    assert.equal(paymentRow.status, 'APPROVED');
    const linkRow = treasuryDb2.prepare('SELECT status, treasury_payment_id AS treasuryPaymentId FROM treasury_payables_handoffs WHERE treasury_payment_id = ?').get(treasuryPaymentId);
    assert.equal(linkRow.status, 'ACCEPTED');
    const paymentCountBefore = Number(treasuryDb2.prepare('SELECT COUNT(*) AS count FROM treasury_payments').get().count);
    const batchState = payablesDb.prepare('SELECT status FROM payables_payment_batches WHERE id = ?').get(batch1.id);
    assert.equal(batchState.status, 'HANDED_TO_TREASURY');
    const duplicateDispatch = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
    assert.equal(duplicateDispatch.status, 200);
    assert.equal(duplicateDispatch.data.dispatched, 0);
    assert.equal(Number(treasuryDb2.prepare('SELECT COUNT(*) AS count FROM treasury_payments').get().count), paymentCountBefore);
  } finally {
    payablesDb.close();
    treasuryDb2.close();
  }

  // Permanent receiver rejection (missing active source account) dead-letters and is not retried.
  const handoff2Res = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${batch2.id}/treasury-handoffs`, {
    cookie: cookies.checkerCookie,
    body: {},
  });
  assert.equal(handoff2Res.status, 201, JSON.stringify(handoff2Res.data));
  const activeAccount = audAccount.data.account;
  const td = openTreasuryDatabase(fx.treasuryDbPath);
  try {
    td.prepare("UPDATE treasury_accounts SET status = 'CLOSED' WHERE id = ?").run(activeAccount.id);
  } finally {
    td.close();
  }
  const deadLetterDispatch = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(deadLetterDispatch.status, 200, JSON.stringify(deadLetterDispatch.data));
  assert.equal(deadLetterDispatch.data.results[0].status, 'dead_letter');
  const retryDeadLetter = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(retryDeadLetter.status, 200);
  assert.equal(retryDeadLetter.data.dispatched, 0);
});

test('#1111 AC-03.4 & AC-04.2: mounted timeout-after-commit retry preserves one Treasury payment, one link and no new Books journal', async (t) => {
  const fx = await createMountedFixture(t);
  const { base, cookies, sys } = fx;
  const batch = await fx.createApprovedBatch();
  const accountRes = await reqJson(base, 'POST', '/treasury/api/v1/accounts', {
    cookie: cookies.checkerCookie,
    body: { name: 'AP Operating AUD', accountType: 'OPERATING_TRANSACTION', currency: 'AUD' },
  });
  assert.equal(accountRes.status, 201, JSON.stringify(accountRes.data));

  const handoffRes = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${batch.id}/treasury-handoffs`, {
    cookie: cookies.checkerCookie,
    body: {},
  });
  assert.equal(handoffRes.status, 201, JSON.stringify(handoffRes.data));
  const handoff = handoffRes.data;

  let mode = 'commitThenTimeout';
  const forwardingHeaders = (headers) => {
    const out = {};
    for (const [key, value] of Object.entries(headers)) {
      if (['host', 'content-length', 'connection'].includes(key.toLowerCase())) continue;
      out[key] = value;
    }
    return out;
  };
  const realProxy = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const upstream = await fetch(`${base}${req.url}`, {
      method: req.method,
      headers: forwardingHeaders(req.headers),
      body: req.method === 'GET' ? undefined : body,
    });
    const text = await upstream.text();
    if (mode === 'commitThenTimeout') {
      res.statusCode = 504;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'Simulated gateway timeout after Treasury commit', code: 'GATEWAY_TIMEOUT' }));
      return;
    }
    res.statusCode = upstream.status;
    res.setHeader('content-type', upstream.headers.get('content-type') || 'application/json');
    res.end(text);
  });
  await new Promise((resolve) => realProxy.listen(0, '127.0.0.1', resolve));
  const proxyOrigin = `http://127.0.0.1:${realProxy.address().port}`;
  const originalTreasuryUrl = process.env.ENTRY_TREASURY_BASE_URL;
  process.env.ENTRY_TREASURY_BASE_URL = proxyOrigin;
  t.after(async () => {
    if (originalTreasuryUrl === undefined) delete process.env.ENTRY_TREASURY_BASE_URL;
    else process.env.ENTRY_TREASURY_BASE_URL = originalTreasuryUrl;
    realProxy.closeAllConnections?.();
    await new Promise((resolve) => realProxy.close(resolve));
  });

  const dispatchUrl = '/payables/api/v1/treasury-handoffs/dispatch';
  const first = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.results[0].status, 'failed');

  const treasuryDb = openTreasuryDatabase(fx.treasuryDbPath);
  const payablesDb = openPayablesDatabase(fx.payablesDbPath);
  try {
    const treasuryPaymentsAfterTimeout = treasuryDb.prepare('SELECT id, status FROM treasury_payments').all();
    assert.equal(treasuryPaymentsAfterTimeout.length, 1);
    const treasuryPaymentId = Number(treasuryPaymentsAfterTimeout[0].id);
    assert.equal(treasuryPaymentsAfterTimeout[0].status, 'APPROVED');
    const failedHandoff = payablesDb.prepare('SELECT status, attempts, treasury_payment_id FROM payables_treasury_handoffs WHERE id = ?').get(handoff.handoffId);
    assert.equal(failedHandoff.status, 'failed');
    assert.equal(Number(failedHandoff.attempts), 1);
    assert.equal(failedHandoff.treasury_payment_id, null);
    const booksJournalCountBeforeRetry = Number(fx.ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);

    mode = 'pass';
    const second = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.results[0].status, 'handed_off');
    assert.equal(second.data.results[0].treasuryPaymentId, treasuryPaymentId);

    assert.equal(Number(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payments').get().count), 1);
    assert.equal(Number(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payables_handoffs').get().count), 1);
    const link = treasuryDb.prepare('SELECT treasury_payment_id AS treasuryPaymentId, status FROM treasury_payables_handoffs').get();
    assert.equal(Number(link.treasuryPaymentId), treasuryPaymentId);
    assert.equal(link.status, 'ACCEPTED');
    const handed = payablesDb.prepare('SELECT status, attempts, treasury_payment_id, batch_id AS batchId FROM payables_treasury_handoffs WHERE id = ?').get(handoff.handoffId);
    assert.equal(handed.status, 'handed_off');
    assert.equal(Number(handed.attempts), 2);
    assert.equal(Number(handed.treasury_payment_id), treasuryPaymentId);
    const batchRow = payablesDb.prepare('SELECT status FROM payables_payment_batches WHERE id = ?').get(handed.batchId);
    assert.equal(batchRow.status, 'HANDED_TO_TREASURY');
    assert.equal(Number(fx.ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), booksJournalCountBeforeRetry);

    const third = await reqJson(base, 'POST', dispatchUrl, { cookie: cookies.checkerCookie, body: {} });
    assert.equal(third.status, 200);
    assert.equal(third.data.dispatched, 0);
    assert.equal(Number(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payments').get().count), 1);
    assert.equal(Number(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payables_handoffs').get().count), 1);
    assert.equal(Number(fx.ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), booksJournalCountBeforeRetry);
  } finally {
    treasuryDb.close();
    payablesDb.close();
  }
});

test('#1111 AC-03.3: signed Treasury receiver does not require foreign Treasury app permission', async (t) => {
  const app = express();
  app.use(express.json());
  const payload = {
    contractVersion: 1,
    eventType: 'PAYABLES_PAYMENT_BATCH_HANDED_OFF',
    handoffEventId: 'ap-handoff-b1-i1',
    entityId: 'default',
    ledgerId: 1,
    paymentBatchId: 1,
    batchNumber: 'PAY-1',
    paymentItemId: 1,
    paymentItemIdempotencyKey: 'ap-payment-item-1',
    invoiceId: 1,
    invoiceNumber: 'INV-1',
    supplierId: 1,
    supplierName: 'Supplier One',
    beneficiaryRef: 'SUP-1',
    amountCents: 10000,
    currency: 'AUD',
    paymentDate: '2027-01-15',
    paymentRail: 'ACH_EFT',
    booksInvoiceEventId: 10,
    booksInvoiceJournalEntryId: 20,
    preparedBy: 'maker',
    approvedBy: 'checker',
    releasedBy: 'releaser',
  };
  const payloadSha256 = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const idempotencyKey = 'ap_treasury_handoff_1';
  const envelope = {
    idempotencyKey,
    handoffEventId: payload.handoffEventId,
    payloadSha256,
    payload,
  };
  const router = createTreasuryApp({
    express,
    dataDir: os.tmpdir(),
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 2, username: 'payables.operator', capabilities: [] };
      req.identityContext = { tenantErpGuid: '11111111-1111-4111-8111-111111111111' };
      next();
    },
    requireAppAccess: () => (_req, res) => res.status(403).json({ error: 'Treasury app permission missing', code: 'APP_ACCESS_DENIED' }),
    requireSubrole: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveModuleGuid: () => '',
  });
  // This test asserts the receiver route bypasses the foreign app-access middleware and reaches
  // receiver validation (422 missing source account) instead of returning APP_ACCESS_DENIED.
  app.use('/treasury', router);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    router.closeAll?.();
    await new Promise((resolve) => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${baseUrl}/treasury/api/v1/payables-handoffs`, {
    method: 'POST',
    headers: signedHeaders({ idempotencyKey, moduleGuid: '', cookie: '' }),
    body: JSON.stringify(envelope),
  });
  const data = await res.json();
  assert.equal(res.status, 422, JSON.stringify(data));
  assert.equal(data.code, 'PAYABLES_SOURCE_ACCOUNT_NOT_FOUND');
});
