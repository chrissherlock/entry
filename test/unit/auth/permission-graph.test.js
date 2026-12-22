import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_REGISTRY,
  validatePermissionGraph,
  computeTransitiveClosure,
  evaluateCapabilitySod,
  resolveActorCapabilities,
} from '../../../src/models/auth/permission-graph.js';

test('Permission Graph G_dep / G_sod passes schema, dangling-ref, and Kahn acyclicity checks', () => {
  const result = validatePermissionGraph();
  assert.deepEqual(result.errors, [], `Graph validation errors:\n${result.errors.join('\n')}`);
  assert.equal(result.ok, true);
  assert.ok(result.nodeCount >= 60, `Expected >= 60 canonical capability nodes, got ${result.nodeCount}`);
  assert.ok(result.sodEdgeCount >= 20, `Expected >= 20 SoD edges, got ${result.sodEdgeCount}`);
});

test('Structural inference auto-derives intra-resource read/lookup and foreign-key :lookup closure', () => {
  const closure = computeTransitiveClosure(['payables:bill:create']);
  assert.ok(closure.includes('payables:bill:read'), 'create must imply read');
  assert.ok(closure.includes('payables:bill:lookup'), 'read must imply lookup');
  assert.ok(closure.includes('payables:supplier:lookup'), 'bill:create must inherit supplier:lookup');
  assert.ok(closure.includes('books:tax_code:lookup'), 'bill:create must inherit tax_code:lookup');
  assert.ok(closure.includes('projects:project:lookup'), 'bill:create must inherit project:lookup');
  assert.equal(closure.includes('payables:supplier:read'), false, 'lookup must NOT imply full management read');
});

test('Transitive SoD catches both direct and indirect conflicts under DUAL_DUTY_MAKER_CHECKER', () => {
  const direct = evaluateCapabilitySod(['payables:bill:create', 'payables:bill:approve'], {
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(direct.isValid, false);
  assert.ok(direct.conflicts.some((c) => c.severity === 'BLOCKING'));

  const crossModule = evaluateCapabilitySod(['payables:bill:create', 'treasury:statement:manage'], {
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(crossModule.isValid, false);
  assert.ok(crossModule.conflicts.length >= 1);
});

test('SINGLE_OWNER governance mode surfaces SoD overlaps as non-blocking INFORMATIONAL notices and enables direct_post', () => {
  const resolved = resolveActorCapabilities({
    moduleGrants: {
      payables: { operationalRole: 'owner', domainRole: '' },
    },
    governanceMode: 'SINGLE_OWNER',
    uiProfile: 'SIMPLIFIED_PERSONAL',
  });
  assert.ok(resolved.sodConflicts.every((c) => c.severity === 'INFORMATIONAL'));
  assert.equal(resolved.ui.workbenches.payables.handoffMode, 'direct_post');
  assert.equal(resolved.ui.zeroPermissionFallback, false);
});

test('Dedicated AP payment releaser sees batches but not supplier or bill tabs', () => {
  const closure = computeTransitiveClosure(['payables:batch:release']);
  assert.ok(closure.includes('payables:batch:read'));
  assert.ok(closure.includes('treasury:account:lookup'));
  assert.equal(closure.includes('payables:bill:read'), false);

  const resolved = resolveActorCapabilities({
    moduleGrants: {
      payables: { operationalRole: 'approver', domainRole: 'ap_payment_releaser' },
    },
  });
  assert.ok(resolved.capabilities.includes('payables:batch:release'));
  assert.ok(resolved.ui.workbenches.payables.tabs.includes('payables.tab.orders'));
  assert.equal(resolved.capabilities.includes('payables:bill:approve'), false);
  assert.equal(resolved.ui.workbenches.payables.visible, true);
  assert.equal(resolved.ui.workbenches.payables.defaultLandingTab, 'payables.tab.batches');
  assert.ok(resolved.ui.workbenches.payables.tabs.includes('payables.tab.batches'));
  assert.equal(resolved.ui.workbenches.payables.tabs.includes('payables.tab.bills'), false);
  assert.equal(resolved.ui.workbenches.payables.tabs.includes('payables.tab.suppliers'), false);
});

test('Payment batch read includes invoice and supplier visibility for payment review', () => {
  const closure = computeTransitiveClosure(['payables:batch:read']);
  assert.ok(closure.includes('payables:bill:lookup'));
  assert.ok(closure.includes('payables:supplier:lookup'));
  assert.equal(closure.includes('payables:bill:read'), false);
  assert.equal(closure.includes('payables:supplier:read'), false);
});

test('AP Bill Approver can approve bills but cannot release payment batches', () => {
  const resolved = resolveActorCapabilities({
    moduleGrants: {
      payables: { operationalRole: 'approver', domainRole: 'ap_approver' },
    },
  });
  assert.ok(resolved.capabilities.includes('payables:bill:approve'));
  assert.equal(resolved.capabilities.includes('payables:batch:release'), false);
});

test('AP Clerk capability set covers supplier, PO, receipt, bill, batch preparation and outbox dispatch only', () => {
  const resolved = resolveActorCapabilities({
    moduleGrants: {
      payables: { operationalRole: 'operator', domainRole: 'ap_clerk' },
    },
  });
  for (const capability of [
    'payables:supplier:manage',
    'payables:purchase_order:create',
    'payables:receipt:create',
    'payables:bill:create',
    'payables:batch:draft',
    'payables:outbox:dispatch',
  ]) assert.ok(resolved.capabilities.includes(capability), `AP Clerk missing ${capability}`);
  assert.equal(resolved.capabilities.includes('payables:batch:release'), false);
  assert.equal(resolved.capabilities.includes('payables:bill:approve'), false);
});

test('Purchase-order, receipt and outbox dispatch actions inherit their resource reads and lookups', () => {
  const po = computeTransitiveClosure(['payables:purchase_order:create']);
  assert.ok(po.includes('payables:purchase_order:read'));
  assert.ok(po.includes('payables:supplier:lookup'));
  const receipt = computeTransitiveClosure(['payables:receipt:create']);
  assert.ok(receipt.includes('payables:receipt:read'));
  assert.ok(receipt.includes('payables:purchase_order:lookup'));
  assert.ok(receipt.includes('payables:supplier:lookup'));
  const outbox = computeTransitiveClosure(['payables:outbox:dispatch']);
  assert.ok(outbox.includes('payables:outbox:read'));
});

test('Zero-permission authenticated user triggers zeroPermissionFallback with zero sidebar groups', () => {
  const resolved = resolveActorCapabilities({ moduleGrants: {} });
  assert.equal(resolved.ui.zeroPermissionFallback, true);
  assert.deepEqual(resolved.ui.sidebarGroups, []);
});

test('All 12 ERP modules are represented in CAPABILITY_REGISTRY', () => {
  const modules = new Set(Object.values(CAPABILITY_REGISTRY).map((c) => c.module));
  for (const expected of ['books', 'treasury', 'payables', 'receivables', 'stock', 'payroll', 'assets', 'leases', 'loans', 'tax', 'projects', 'investments']) {
    assert.ok(modules.has(expected), `Missing module "${expected}" in CAPABILITY_REGISTRY`);
  }
});

test('Admin Duty session enforces Three-Tier SoD: zero operational capabilities or operational sidebar groups', () => {
  const resolved = resolveActorCapabilities({
    moduleGrants: {
      books: { operationalRole: 'owner', domainRole: '' },
      treasury: { operationalRole: 'owner', domainRole: '' },
      payables: { operationalRole: 'owner', domainRole: '' },
    },
    isErpAdmin: true,
    activeDuty: 'admin',
  });
  assert.equal(resolved.activeDuty, 'admin');
  assert.equal(resolved.ui.zeroPermissionFallback, false);
  assert.deepEqual(resolved.ui.sidebarGroups, []);
  assert.equal(resolved.ui.workbenches.books.visible, false);
  assert.equal(resolved.ui.workbenches.treasury.visible, false);
  assert.equal(resolved.ui.workbenches.payables.visible, false);
  assert.ok(resolved.capabilities.includes('settings:iam:read'));
  assert.ok(resolved.capabilities.includes('settings:iam:manage'));
  assert.equal(
    resolved.capabilities.some((cap) => cap.startsWith('books:') || cap.startsWith('treasury:') || cap.startsWith('payables:')),
    false
  );
});
