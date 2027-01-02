import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createPayablesApp } from '../../../../apps/payables/app.js';
import { mapModuleGrantToCapabilities } from '../../../../src/models/auth/permission-graph.js';

const GRANTS = {
  clerk: { operationalRole: 'operator', domainRole: 'ap_clerk' },
  approver: { operationalRole: 'approver', domainRole: 'ap_approver' },
  owner: { operationalRole: 'owner', domainRole: '' },
};

async function startServer(t) {
  const router = createPayablesApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: String(req.headers['x-test-user'] || 'ap.user'), role: 'owner' };
      next();
    },
    getLedgerId: (req) => Number(req.headers['x-test-ledger'] || 1),
    requireSubrole: () => (_req, _res, next) => next(),
    requireCapabilityNode: (node) => (req, res, next) => {
      const role = String(req.headers['x-test-role'] || '');
      const caps = mapModuleGrantToCapabilities('payables', GRANTS[role] || {});
      if (caps.includes(node)) return next();
      return res.status(403).json({
        error: 'Insufficient authority.',
        code: 'CAPABILITY_DENIED',
        requiredCapabilities: [node],
      });
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/payables', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Payables error', code: err?.code || 'PAYABLES_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll?.();
  });
  const base = `http://127.0.0.1:${server.address().port}/payables/api/v1`;
  const request = async (method, urlPath, { role = 'clerk', actor = 'clerk.user', ledger = 1, body = null } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-Role': role,
        'X-Test-User': actor,
        'X-Test-Ledger': String(ledger),
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const service = router.getServiceForRequest({ headers: {} });
  return { request, service };
}

async function seedPostedInvoice(service, { name, invoiceNumber, amountCents = 100000 }) {
  const supplier = service.createSupplier({ bookId: 'default', legalName: name });
  const po = service.createPurchaseOrder({ bookId: 'default', supplierId: supplier.id, poNumber: `PO-${invoiceNumber}`, subtotalCents: amountCents, taxCents: 0 });
  service.recordReceipt({ bookId: 'default', purchaseOrderId: po.id, supplierId: supplier.id, receiptNumber: `GRN-${invoiceNumber}`, receivedCents: amountCents });
  const captured = service.captureAndMatchInvoice({
    bookId: 'default', supplierId: supplier.id, purchaseOrderId: po.id, invoiceNumber,
    invoiceDate: '2026-12-10', dueDate: '2027-01-10', subtotalCents: amountCents, taxCents: 0,
    taxTreatment: 'NONE', requireThreeWayMatch: true, actor: { username: 'clerk.user' },
  });
  assert.equal(captured.invoice.matchStatus, 'MATCHED');
  const dispatched = await service.dispatchPayablesOutbox({
    erpBooksBaseUrl: 'https://books.example.test',
    moduleGuid: 'payables-test-module',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 80001 + captured.invoice.id, journalEntryId: 90001 + captured.invoice.id }) }),
  });
  assert.equal(dispatched.posted, 1);
  return captured.invoice.id;
}

test('#1030 AC-05.2: AP Clerk drafts/submits while AP Approver approves/releases/voids; self-approval and wrong-ledger fail', async (t) => {
  const { request, service } = await startServer(t);
  const invoiceId = await seedPostedInvoice(service, { name: 'Authority Supplier 1', invoiceNumber: 'INV-AUTH-1' });

  const draft = await request('POST', '/payment-batches', { role: 'clerk', actor: 'clerk.user', body: {} });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const batchId = draft.body.batch.id;
  const item = await request('POST', `/payment-batches/${batchId}/items`, { role: 'clerk', actor: 'clerk.user', body: { invoiceId } });
  assert.equal(item.status, 201, JSON.stringify(item.body));
  const submitted = await request('POST', `/payment-batches/${batchId}/submit`, { role: 'clerk', actor: 'clerk.user', body: {} });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.batch.status, 'PENDING_APPROVAL');

  const clerkApprove = await request('POST', `/payment-batches/${batchId}/approve`, { role: 'clerk', actor: 'clerk.user', body: {} });
  assert.equal(clerkApprove.status, 403);
  assert.deepEqual(clerkApprove.body.requiredCapabilities, ['payables:batch:release']);
  const clerkHandoff = await request('POST', `/payment-batches/${batchId}/treasury-handoffs`, { role: 'clerk', actor: 'clerk.user', body: {} });
  assert.equal(clerkHandoff.status, 403);
  assert.deepEqual(clerkHandoff.body.requiredCapabilities, ['payables:batch:release']);

  const approverApprove = await request('POST', `/payment-batches/${batchId}/approve`, { role: 'approver', actor: 'approver.user', body: {} });
  assert.equal(approverApprove.status, 200, JSON.stringify(approverApprove.body));
  assert.equal(approverApprove.body.batch.status, 'APPROVED');
  const approverHandoff = await request('POST', `/payment-batches/${batchId}/treasury-handoffs`, { role: 'approver', actor: 'approver.user', body: {} });
  assert.equal(approverHandoff.status, 201, JSON.stringify(approverHandoff.body));

  const draftToVoid = await request('POST', '/payment-batches', { role: 'clerk', actor: 'clerk.user', body: {} });
  assert.equal(draftToVoid.status, 201);
  const clerkVoid = await request('POST', `/payment-batches/${draftToVoid.body.batch.id}/void`, { role: 'clerk', actor: 'clerk.user', body: { reason: 'Duplicate batch' } });
  assert.equal(clerkVoid.status, 403);
  assert.deepEqual(clerkVoid.body.requiredCapabilities, ['payables:batch:release']);
  const approverVoid = await request('POST', `/payment-batches/${draftToVoid.body.batch.id}/void`, { role: 'approver', actor: 'approver.user', body: { reason: 'Duplicate batch' } });
  assert.equal(approverVoid.status, 200, JSON.stringify(approverVoid.body));
  assert.equal(approverVoid.body.batch.status, 'VOIDED');

  const invoice2 = await seedPostedInvoice(service, { name: 'Authority Supplier 2', invoiceNumber: 'INV-AUTH-2' });
  const ownerDraft = await request('POST', '/payment-batches', { role: 'owner', actor: 'owner.user', body: {} });
  assert.equal(ownerDraft.status, 201);
  const ownerBatchId = ownerDraft.body.batch.id;
  assert.equal((await request('POST', `/payment-batches/${ownerBatchId}/items`, { role: 'owner', actor: 'owner.user', body: { invoiceId: invoice2 } })).status, 201);
  assert.equal((await request('POST', `/payment-batches/${ownerBatchId}/submit`, { role: 'owner', actor: 'owner.user', body: {} })).status, 200);
  const selfApprove = await request('POST', `/payment-batches/${ownerBatchId}/approve`, { role: 'owner', actor: 'owner.user', body: {} });
  assert.equal(selfApprove.status, 403);
  assert.equal(selfApprove.body.code, 'SOD_SELF_APPROVAL_FORBIDDEN');
  const wrongLedger = await request('POST', `/payment-batches/${ownerBatchId}/approve`, { role: 'approver', actor: 'approver.user', ledger: 2, body: {} });
  assert.ok([403, 409].includes(wrongLedger.status), JSON.stringify(wrongLedger.body));
  assert.equal(wrongLedger.body.code, 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH');
});
