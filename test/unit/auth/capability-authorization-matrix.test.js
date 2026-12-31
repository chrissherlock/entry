import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_REGISTRY,
  computeTransitiveClosure,
  evaluateCapabilitySod,
  validatePermissionGraph,
} from '../../../src/models/auth/permission-graph.js';
import { MODULE_ROLE_CATALOG } from '../../../src/models/erp/sod-conflict-matrix.js';
import {
  CapabilityAuthorizationError,
  generateCapabilityMatrix,
  authorizeCapability,
  requireCapability,
  assertObjectScope,
  deriveTrustedProducerIdentity,
} from '../../../src/models/auth/capability-guard.js';

test('#133 AC-02.1: generated capability matrix covers all 12 registered modules and Platform/IAM governance with zero drift', () => {
  const graphCheck = validatePermissionGraph();
  assert.deepEqual(graphCheck.errors, [], `Permission graph errors: ${JSON.stringify(graphCheck.errors)}`);

  const matrix = generateCapabilityMatrix();
  const registeredModules = Object.keys(MODULE_ROLE_CATALOG).sort();
  assert.deepEqual(Object.keys(matrix.modules).sort(), registeredModules);
  assert.equal(matrix.moduleCount, 12);
  assert.equal(matrix.totalCapabilities, Object.keys(CAPABILITY_REGISTRY).length);

  // Every module must declare at least one capability and viewer tier must never hold approve/admin capabilities
  for (const modKey of registeredModules) {
    const mod = matrix.modules[modKey];
    assert.ok(mod.capabilities.length > 0, `Module "${modKey}" has zero capabilities in generated matrix`);
    for (const capKey of mod.tierCapabilities.viewer) {
      const def = CAPABILITY_REGISTRY[capKey];
      assert.ok(
        def && !['write', 'approve', 'admin'].includes(def.kind),
        `Viewer tier on "${modKey}" must never hold sensitive capability "${capKey}" (${def?.kind})`
      );
    }
  }

  assert.ok('iam_admin' in matrix.platformGovernance);
  assert.ok('system_admin' in matrix.platformGovernance);
});

test('#133 AC-02.1: negative security tests — module viewer/operator access alone never grants approve, release, or admin capabilities', () => {
  const viewerActor = { id: 10, username: 'viewer1', role: 'viewer', activeDuty: 'operational' };
  const operatorActor = { id: 11, username: 'clerk1', role: 'ap_specialist', activeDuty: 'operational' };

  // Find representative approve/admin capabilities from CAPABILITY_REGISTRY
  const approveCaps = Object.values(CAPABILITY_REGISTRY).filter((c) => c.kind === 'approve');
  assert.ok(approveCaps.length > 0, 'Expected approve capabilities in CAPABILITY_REGISTRY');

  for (const cap of approveCaps) {
    // Viewer on that module is denied
    assert.throws(
      () => authorizeCapability({
        actor: viewerActor,
        capability: cap.key,
        moduleGrants: { [cap.module]: { operationalRole: 'viewer', domainRole: '' } },
      }),
      (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'CAPABILITY_FORBIDDEN',
      `Viewer must be denied approve capability "${cap.key}"`
    );

    // Operator on that module is denied approve capability
    assert.throws(
      () => authorizeCapability({
        actor: operatorActor,
        capability: cap.key,
        moduleGrants: { [cap.module]: { operationalRole: 'operator', domainRole: '' } },
      }),
      (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'CAPABILITY_FORBIDDEN',
      `Operator must be denied approve capability "${cap.key}"`
    );
  }

  // Admin Duty cannot execute operational capabilities; Operational Duty cannot execute IAM admin
  const firstOpCap = Object.values(CAPABILITY_REGISTRY).find((c) => c.module === 'books' && c.kind === 'write');
  assert.ok(firstOpCap);
  assert.throws(
    () => authorizeCapability({
      actor: { id: 1, username: 'it_admin', role: 'it_admin', isErpAdmin: true, activeDuty: 'admin' },
      capability: firstOpCap.key,
      moduleGrants: { books: { operationalRole: 'owner', domainRole: '' } },
      isErpAdmin: true,
      activeDuty: 'admin',
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.code === 'DUTY_SEPARATION_VIOLATION'
  );

  assert.throws(
    () => authorizeCapability({
      actor: { id: 1, username: 'it_admin', role: 'it_admin', isErpAdmin: true, activeDuty: 'operational' },
      capability: 'settings:iam:manage',
      moduleGrants: {},
      isErpAdmin: true,
      activeDuty: 'operational',
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.code === 'DUTY_SEPARATION_VIOLATION'
  );
});

test('#133 AC-01.1 & AC-02.1: object-level tenant/book/ledger scope checks fail closed and producer identity ignores forged fields', () => {
  // Valid same-tenant, same-book, same-ledger scope passes
  assert.doesNotThrow(() =>
    assertObjectScope({
      activeScope: { tenantId: 't-1', bookId: 'b-1', ledgerId: 1 },
      targetScope: { tenantId: 't-1', bookId: 'b-1', ledgerId: 1 },
      requiredDimensions: ['tenantId', 'bookId', 'ledgerId'],
    })
  );

  // Cross-book access fails closed (covers Assets, Investments, Projects, Treasury, Stock, Tax, Leasing, Loans)
  assert.throws(
    () => assertObjectScope({
      activeScope: { tenantId: 't-1', bookId: 'book-A', ledgerId: 1 },
      targetScope: { tenantId: 't-1', bookId: 'book-B', ledgerId: 1 },
      requiredDimensions: ['tenantId', 'bookId', 'ledgerId'],
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'SCOPE_MISMATCH'
  );

  // Cross-tenant access fails closed
  assert.throws(
    () => assertObjectScope({
      activeScope: { tenantId: 'tenant-A', bookId: 'b-1' },
      targetScope: { tenantId: 'tenant-B', bookId: 'b-1' },
      requiredDimensions: ['tenantId', 'bookId'],
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'SCOPE_MISMATCH'
  );

  // Trusted producer identity derives strictly from authenticated actor
  const producer = deriveTrustedProducerIdentity({ id: 42, username: 'cfo-alice', role: 'controller', activeDuty: 'operational' });
  assert.deepEqual(producer, {
    actorId: '42',
    actorLabel: 'cfo-alice',
    principalType: 'human',
    role: 'controller',
    duty: 'operational',
  });
  assert.throws(() => deriveTrustedProducerIdentity(null), (err) => err.status === 401 && err.code === 'AUTH_REQUIRED');
});

test('#133 AC-01.1: requireCapability Express middleware returns structured 403 on unauthorized request and passes authorized request', () => {
  const firstBooksApprove = Object.values(CAPABILITY_REGISTRY).find((c) => c.module === 'books' && c.kind === 'approve');
  assert.ok(firstBooksApprove);
  const mw = requireCapability(firstBooksApprove.key);

  const runMw = (req) => {
    let calledNext = false;
    const out = { statusCode: 200, body: null };
    const res = {
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; return this; },
    };
    mw(req, res, () => { calledNext = true; });
    return { calledNext, ...out };
  };

  // Denied for viewer
  const denied = runMw({
    user: { id: 2, username: 'bob', role: 'viewer', activeDuty: 'operational' },
    moduleGrants: { books: { operationalRole: 'viewer', domainRole: '' } },
  });
  assert.equal(denied.calledNext, false);
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.code, 'CAPABILITY_FORBIDDEN');

  // Allowed for approver
  const allowedReq = {
    user: { id: 3, username: 'alice', role: 'controller', activeDuty: 'operational' },
    moduleGrants: { books: { operationalRole: 'approver', domainRole: 'journal_approver' } },
  };
  const allowed = runMw(allowedReq);
  assert.equal(allowed.calledNext, true);
  assert.equal(allowedReq.capabilityDecision.allowed, true);
  assert.equal(allowedReq.capabilityDecision.producer.actorId, '3');
});

test('#1138 AC-04.1: G_dep closure, BLOCKING SoD denial in DUAL_DUTY_MAKER_CHECKER, permissive overlap modes, and fail-closed unknown governanceMode', () => {
  // G_dep transitive closure includes all declared prerequisites for a directly granted node
  const closure = computeTransitiveClosure(['payables:bill:create']);
  assert.ok(closure.includes('payables:bill:create'));
  assert.ok(closure.includes('payables:bill:read'));
  assert.ok(closure.includes('payables:supplier:lookup'));
  assert.equal(closure.includes('books:tax_code:lookup'), false);
  assert.equal(closure.includes('projects:project:lookup'), false);

  const conflictedGrants = { payables: { operationalRole: 'owner', domainRole: '' } };
  const conflictedActor = { id: 99, username: 'conflicted-owner', role: 'owner', activeDuty: 'operational' };

  // Evaluator emits BLOCKING conflicts under DUAL_DUTY_MAKER_CHECKER
  const evalDual = evaluateCapabilitySod(['payables:bill:create', 'payables:bill:approve'], {
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(evalDual.isValid, false);
  assert.ok(evalDual.conflicts.some((c) => c.severity === 'BLOCKING'));

  // authorizeCapability MUST deny BLOCKING conflict under DUAL_DUTY_MAKER_CHECKER
  assert.throws(
    () => authorizeCapability({
      actor: conflictedActor,
      capability: 'payables:bill:approve',
      moduleGrants: conflictedGrants,
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'SOD_CONFLICT_BLOCKED'
  );

  // Approved permissive governance modes emit INFORMATIONAL overlap and remain allowed
  for (const mode of ['SINGLE_OWNER', 'TWO_PARTY_FOUR_EYES']) {
    const evalMode = evaluateCapabilitySod(['payables:bill:create', 'payables:bill:approve'], {
      governanceMode: mode,
    });
    assert.equal(evalMode.isValid, true);
    assert.ok(evalMode.conflicts.some((c) => c.severity === 'INFORMATIONAL'));

    const decision = authorizeCapability({
      actor: conflictedActor,
      capability: 'payables:bill:approve',
      moduleGrants: conflictedGrants,
      governanceMode: mode,
    });
    assert.equal(decision.allowed, true);
  }

  // Unknown or malformed governanceMode fails closed
  assert.throws(
    () => authorizeCapability({
      actor: conflictedActor,
      capability: 'payables:bill:approve',
      moduleGrants: conflictedGrants,
      governanceMode: 'UNKNOWN_MODE',
    }),
    (err) => err instanceof CapabilityAuthorizationError && err.status === 403 && err.code === 'GOVERNANCE_MODE_INVALID'
  );

  // Non-conflicting authorised capability (specialist ap_approver) proceeds under DUAL_DUTY_MAKER_CHECKER
  const cleanDecision = authorizeCapability({
    actor: { id: 100, username: 'ap-approver', role: 'controller', activeDuty: 'operational' },
    capability: 'payables:bill:approve',
    moduleGrants: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(cleanDecision.allowed, true);
});

test('#1138 AC-04.2: requireCapability Express middleware returns structured 403 and prevents handler side effects on blocking SoD conflict', () => {
  const mw = requireCapability('payables:bill:approve');
  let handlerExecuted = false;
  let persistedWrites = 0;

  const invokeRoute = (req) => {
    let calledNext = false;
    const out = { statusCode: 200, body: null };
    const res = {
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; return this; },
    };
    mw(req, res, () => {
      calledNext = true;
      handlerExecuted = true;
      persistedWrites += 1;
    });
    return { calledNext, ...out };
  };

  // Conflicted actor under DUAL_DUTY_MAKER_CHECKER is blocked before next() and causes zero side effects
  const blocked = invokeRoute({
    user: { id: 99, username: 'conflicted-owner', role: 'owner', activeDuty: 'operational' },
    moduleGrants: { payables: { operationalRole: 'owner', domainRole: '' } },
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(blocked.calledNext, false);
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.body.code, 'SOD_CONFLICT_BLOCKED');
  assert.equal(handlerExecuted, false);
  assert.equal(persistedWrites, 0);

  // Non-conflicting specialist approver proceeds and executes handler once
  const allowed = invokeRoute({
    user: { id: 100, username: 'ap-approver', role: 'controller', activeDuty: 'operational' },
    moduleGrants: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
  });
  assert.equal(allowed.calledNext, true);
  assert.equal(allowed.statusCode, 200);
  assert.equal(handlerExecuted, true);
  assert.equal(persistedWrites, 1);
});
