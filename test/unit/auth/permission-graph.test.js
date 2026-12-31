import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_REGISTRY,
  validatePermissionGraph,
  computeTransitiveClosure,
  evaluateCapabilitySod,
  resolveActorCapabilities,
  resolveEffectiveCustomRoleScopes,
  buildPermissionTree,
  hasFullDagPermission,
} from '../../../src/models/auth/permission-graph.js';
import { SUBROLE_REGISTRY } from '../../../src/models/auth/subrole-registry.js';

test('Permission Graph G_dep / G_sod passes schema, dangling-ref, and Kahn acyclicity checks', () => {
  const result = validatePermissionGraph();
  assert.deepEqual(result.errors, [], `Graph validation errors:\n${result.errors.join('\n')}`);
  assert.equal(result.ok, true);
  assert.ok(result.nodeCount >= 60, `Expected >= 60 canonical capability nodes, got ${result.nodeCount}`);
  assert.ok(result.sodEdgeCount >= 20, `Expected >= 20 SoD edges, got ${result.sodEdgeCount}`);
});

test('Structural inference auto-derives strictly intra-module read/lookup closure with zero cross-module coupling (ADR-0036)', () => {
  const closure = computeTransitiveClosure(['payables:bill:create']);
  assert.ok(closure.includes('payables:bill:read'), 'create must imply read');
  assert.ok(closure.includes('payables:bill:lookup'), 'read must imply lookup');
  assert.ok(closure.includes('payables:supplier:lookup'), 'bill:create must inherit intra-module supplier:lookup');
  assert.equal(closure.includes('books:tax_code:lookup'), false, 'bill:create must NOT couple to Books tax_code:lookup (ADR-0036)');
  assert.equal(closure.includes('projects:project:lookup'), false, 'bill:create must NOT couple to Projects project:lookup (ADR-0036)');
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

test('Sparse Releaser role hides Bills tab, lands on Payment Batches, and stays isolated from Treasury permissions (ADR-0036)', () => {
  const closure = computeTransitiveClosure(['payables:batch:release']);
  assert.ok(closure.includes('payables:batch:read'));
  assert.ok(closure.includes('payables:bill:lookup'));
  assert.equal(closure.includes('treasury:account:lookup'), false, 'payables:batch:release must NOT couple to Treasury (ADR-0036)');
  assert.equal(closure.includes('payables:bill:read'), false);

  const resolved = resolveActorCapabilities({
    moduleGrants: {
      payables: { operationalRole: 'approver', domainRole: 'ap_approver' },
    },
  });
  assert.equal(resolved.ui.workbenches.payables.visible, true);
  assert.equal(resolved.ui.workbenches.payables.defaultLandingTab, 'payables.tab.bills');
  assert.equal(resolved.ui.workbenches.payables.tabs.includes('payables.tab.suppliers'), false);
});

test('Receivables credit-limit capabilities require explicit least-privilege domain roles', () => {
  const sensitive = [
    'receivables:credit_limit:read_policy',
    'receivables:credit_limit:manage_policy',
    'receivables:credit_limit:acknowledge_warning',
    'receivables:credit_limit:prepare_exception',
    'receivables:credit_limit:approve_override',
  ];
  for (const operationalRole of ['viewer', 'operator', 'approver', 'owner']) {
    const resolved = resolveActorCapabilities({
      moduleGrants: { receivables: { operationalRole, domainRole: '' } },
    });
    for (const key of sensitive) {
      assert.equal(resolved.capabilities.includes(key), false,
        `${operationalRole} tier must not inherit ${key}`);
    }
  }

  const manager = resolveActorCapabilities({
    moduleGrants: { receivables: { operationalRole: 'operator', domainRole: 'credit_analyst' } },
  });
  assert.ok(manager.capabilities.includes('receivables:credit_limit:manage_policy'));
  assert.ok(manager.capabilities.includes('receivables:credit_limit:read_policy'));
  assert.equal(manager.capabilities.includes('receivables:credit_limit:approve_override'), false);
  assert.equal(manager.capabilities.includes('receivables:credit_limit:acknowledge_warning'), false);

  const warningActor = resolveActorCapabilities({
    moduleGrants: { receivables: { operationalRole: 'operator', domainRole: 'credit_warning_acknowledger' } },
  });
  assert.ok(warningActor.capabilities.includes('receivables:invoice:create'));
  assert.ok(warningActor.capabilities.includes('receivables:credit_limit:acknowledge_warning'));
  assert.equal(warningActor.capabilities.includes('receivables:credit_limit:manage_policy'), false);
  assert.equal(warningActor.capabilities.includes('receivables:credit_limit:approve_override'), false);

  const maker = resolveActorCapabilities({
    moduleGrants: { receivables: { operationalRole: 'operator', domainRole: 'credit_exception_preparer' } },
  });
  assert.ok(maker.capabilities.includes('receivables:credit_limit:prepare_exception'));
  assert.ok(maker.capabilities.includes('receivables:invoice:create'));
  assert.equal(maker.capabilities.includes('receivables:credit_limit:approve_override'), false);

  const checker = resolveActorCapabilities({
    moduleGrants: { receivables: { operationalRole: 'approver', domainRole: 'credit_exception_approver' } },
  });
  assert.ok(checker.capabilities.includes('receivables:credit_limit:approve_override'));
  assert.ok(checker.capabilities.includes('receivables:invoice:read'));
  assert.equal(checker.capabilities.includes('receivables:invoice:create'), false);
  assert.equal(checker.capabilities.includes('receivables:credit_limit:prepare_exception'), false);

  const makerChecker = evaluateCapabilitySod([
    'receivables:credit_limit:prepare_exception',
    'receivables:credit_limit:approve_override',
  ]);
  assert.equal(makerChecker.isValid, false);
  assert.ok(makerChecker.conflicts.some((conflict) =>
    conflict.a === 'receivables:credit_limit:approve_override' ||
    conflict.b === 'receivables:credit_limit:approve_override'));

  const policySeparation = evaluateCapabilitySod([
    'receivables:credit_limit:manage_policy',
    'receivables:credit_limit:approve_override',
  ]);
  assert.equal(policySeparation.isValid, false);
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

test('buildPermissionTree projects Module -> Resource -> Capability with G_dep inheritance and G_sod jump links', () => {
  const tree = buildPermissionTree({
    moduleGrants: {
      payables: { operationalRole: 'operator', domainRole: '' },
    },
    isErpAdmin: false,
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });

  const payablesMod = tree.modules.find((m) => m.key === 'payables');
  assert.ok(payablesMod, 'Payables module branch must exist');
  const billRes = payablesMod.resources.find((r) => r.resource === 'bill');
  assert.ok(billRes, 'Payables bill resource branch must exist');
  const createBill = billRes.capabilities.find((c) => c.key === 'payables:bill:create');
  assert.ok(createBill);
  assert.equal(createBill.grantState, 'direct');
  assert.ok(createBill.uiSlots.length > 0, 'payables:bill:create should surface unlocked UI slots');

  // Verify strictly intra-module G_dep prerequisite inheritance (payables:supplier:lookup)
  // and zero cross-module prerequisite coupling (ADR-0036)
  const supplierLookupPrereq = createBill.prerequisites.find((p) => p.key === 'payables:supplier:lookup');
  assert.ok(supplierLookupPrereq, 'payables:bill:create must list intra-module payables:supplier:lookup prerequisite');
  assert.equal(supplierLookupPrereq.crossModule, false);
  assert.equal(supplierLookupPrereq.granted, true);
  assert.equal(
    createBill.prerequisites.some((p) => p.crossModule),
    false,
    'payables:bill:create must have zero cross-module prerequisites under ADR-0036',
  );

  const booksMod = tree.modules.find((m) => m.key === 'books');
  const taxCodeLookupNode = booksMod.resources
    .flatMap((r) => r.capabilities)
    .find((c) => c.key === 'books:tax_code:lookup');
  assert.equal(taxCodeLookupNode.grantState, 'none');

  // Verify G_sod conflict jump links when Maker + Checker coexist under Business mode
  const conflictTree = buildPermissionTree({
    moduleGrants: {
      books: { operationalRole: 'owner', domainRole: '' },
    },
    isErpAdmin: false,
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  const booksOwnerMod = conflictTree.modules.find((m) => m.key === 'books');
  const journalCreate = booksOwnerMod.resources
    .flatMap((r) => r.capabilities)
    .find((c) => c.key === 'books:journal:create');
  assert.ok(journalCreate.conflicts.length > 0, 'Maker + Checker should produce inline SoD conflicts');
  assert.ok(
    journalCreate.conflicts.some((c) => c.withKey === 'books:journal:approve' && c.severity === 'BLOCKING'),
    'Conflict entry should include jump target books:journal:approve'
  );
});

test('settings:dag:read is automatically enabled for Business Owners and Super Admins, and withheld from regular operators', () => {
  assert.equal(hasFullDagPermission({ isErpAdmin: true, moduleGrants: {} }), true);
  assert.equal(
    hasFullDagPermission({ isErpAdmin: false, moduleGrants: { books: { operationalRole: 'owner' } } }),
    true
  );
  assert.equal(
    hasFullDagPermission({ isErpAdmin: false, moduleGrants: { books: { operationalRole: 'operator' } } }),
    false
  );

  const ownerResolved = resolveActorCapabilities({
    moduleGrants: { books: { operationalRole: 'owner', domainRole: '' } },
    isErpAdmin: false,
    activeDuty: 'operational',
  });
  assert.ok(ownerResolved.capabilities.includes('settings:dag:read'));

  const operatorResolved = resolveActorCapabilities({
    moduleGrants: { books: { operationalRole: 'operator', domainRole: '' } },
    isErpAdmin: false,
    activeDuty: 'operational',
  });
  assert.equal(operatorResolved.capabilities.includes('settings:dag:read'), false);
});


test('Stock correction and delivery recovery are separate capabilities without Books journal authority', () => {
  const reverser = resolveActorCapabilities({ moduleGrants: {}, customCapabilities: ['stock:movement:void'], activeDuty: 'operational' });
  const releaser = resolveActorCapabilities({ moduleGrants: {}, customCapabilities: ['stock:outbox:release'], activeDuty: 'operational' });
  assert.ok(reverser.capabilities.includes('stock:movement:void'));
  assert.ok(SUBROLE_REGISTRY['stock:movement:reverser']);
  assert.ok(SUBROLE_REGISTRY['stock:movement:reverser'].capabilities.includes('stock:movement:void'));
  assert.ok(SUBROLE_REGISTRY['stock:movement:reverser'].requiresSubroles.includes('stock:item:viewer'));
  assert.ok(reverser.capabilities.includes('stock:item:read'));
  assert.ok(SUBROLE_REGISTRY['stock:item:viewer']);
  assert.ok(SUBROLE_REGISTRY['stock:movement:viewer']);
  assert.ok(SUBROLE_REGISTRY['stock:movement:reverser'].capabilities.every((key) => !key.startsWith('books:journal:')));
  assert.ok(releaser.capabilities.includes('stock:outbox:release'));
  assert.ok(SUBROLE_REGISTRY['stock:outbox:viewer']);
  assert.ok(SUBROLE_REGISTRY['stock:outbox:viewer'].capabilities.includes('stock:outbox:read'));
  assert.ok(SUBROLE_REGISTRY['stock:outbox:viewer'].capabilities.every((key) => !key.startsWith('books:journal:')));
  assert.ok(SUBROLE_REGISTRY['stock:outbox:releaser']);
  assert.ok(SUBROLE_REGISTRY['stock:outbox:releaser'].capabilities.includes('stock:outbox:release'));
  assert.ok(SUBROLE_REGISTRY['stock:outbox:releaser'].capabilities.every((key) => !key.startsWith('books:journal:')));
  for (const capabilities of [reverser.capabilities, releaser.capabilities]) {
    assert.ok(!capabilities.includes('books:journal:create'));
    assert.ok(!capabilities.includes('books:journal:void'));
    assert.ok(!capabilities.includes('books:journal:approve'));
  }
});

test('custom-role access tiers and field scopes are unioned and normalised', () => {
  assert.deepEqual(resolveEffectiveCustomRoleScopes({
    userAccessTiers: ['general', 'payroll'],
    customAccessTiers: ['general', 'banking'],
    userFieldScopes: ['employee.personal_pii'],
    customFieldScopes: ['counterparty.bank_details'],
  }), {
    accessTiers: ['general', 'payroll', 'banking'],
    fieldScopes: ['employee.personal_pii', 'counterparty.bank_details'],
  });
  assert.deepEqual(resolveEffectiveCustomRoleScopes({
    userAccessTiers: ['general'],
    customAccessTiers: ['unknown'],
    userFieldScopes: [],
    customFieldScopes: ['unknown.scope'],
  }), { accessTiers: ['general'], fieldScopes: [] });
});


test('Admin Duty never inherits operational custom-role access tiers or sensitive field scopes', () => {
  assert.deepEqual(resolveEffectiveCustomRoleScopes({
    userAccessTiers: ['general', 'banking'],
    customAccessTiers: ['payroll'],
    userFieldScopes: ['counterparty.bank_details'],
    customFieldScopes: ['employee.personal_pii'],
    activeDuty: 'admin',
  }), { accessTiers: ['general'], fieldScopes: [] });
});


test('Stock movement and outbox subroles retain maker/checker/releaser SoD boundaries', () => {
  const combinations = [
    ['stock:movement:create', 'stock:movement:void'],
    ['stock:movement:create', 'stock:outbox:release'],
    ['stock:movement:approve', 'stock:outbox:release'],
    ['stock:movement:void', 'stock:outbox:release'],
  ];
  for (const pair of combinations) {
    const result = evaluateCapabilitySod(pair);
    assert.equal(result.isValid, false, pair.join(' + '));
    assert.ok(result.conflicts.some((conflict) => pair.includes(conflict.a) && pair.includes(conflict.b)));
  }
});
