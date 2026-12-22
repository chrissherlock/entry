import test from 'node:test';
import assert from 'node:assert/strict';
import { createPayablesCapabilityMiddleware } from '../../../../apps/payables/authorization.js';

function invoke(middleware, { modules = {}, activeWaivers = [], governanceMode = 'DUAL_DUTY_MAKER_CHECKER', user = { id: 7 } } = {}) {
  let statusCode = 200;
  let body = null;
  let nextCalled = false;
  const req = {
    user,
    ctx: {
      erpStore: {
        getUserGrants: () => ({ modules, activeWaivers }),
        getEntityContext: () => ({ governanceMode }),
      },
    },
  };
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
  };
  middleware(req, res, () => { nextCalled = true; });
  return { statusCode, body, nextCalled };
}

test('Payables batch release requires the resolved release capability', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:batch:release');

  const releaser = invoke(middleware, {
    modules: { payables: { operationalRole: 'approver', domainRole: 'ap_payment_releaser' } },
  });
  assert.equal(releaser.nextCalled, true);
  assert.equal(releaser.statusCode, 200);

  const apApprover = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_approver' } },
  });
  assert.equal(apApprover.nextCalled, false);
  assert.equal(apApprover.statusCode, 403);
  assert.equal(apApprover.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');

  const apClerk = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  });
  assert.equal(apClerk.nextCalled, false);
  assert.equal(apClerk.statusCode, 403);
});

test('Payables batch release fails closed without authoritative grant context', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:batch:release');
  let statusCode = 200;
  let body = null;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
  };
  middleware({ user: { id: 7 }, ctx: {} }, res, () => {
    assert.fail('next must not be called when grant context is unavailable');
  });
  assert.equal(statusCode, 403);
  assert.equal(body.code, 'PAYABLES_CAPABILITY_CONTEXT_REQUIRED');
});

test('Payables capability middleware honours a valid waiver but not an expired or revoked waiver', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:bill:approve');
  const modules = { payables: { operationalRole: 'owner', domainRole: '' } };
  const validWaiver = {
    ruleCode: 'SOD-HIGH-05',
    mitigatingControl: 'Independent bill approval review recorded by the controller.',
    expiresAt: '2027-12-22T00:00:00.000Z',
  };

  const approved = invoke(middleware, {
    modules,
    activeWaivers: [validWaiver],
  });
  assert.equal(approved.nextCalled, true);
  assert.equal(approved.statusCode, 200);

  const expired = invoke(middleware, {
    modules,
    activeWaivers: [{ ...validWaiver, expiresAt: '2026-12-21T00:00:00.000Z' }],
  });
  assert.equal(expired.nextCalled, false);
  assert.equal(expired.statusCode, 403);

  const revoked = invoke(middleware, {
    modules,
    activeWaivers: [{ ...validWaiver, revokedAt: '2026-12-21T00:00:00.000Z' }],
  });
  assert.equal(revoked.nextCalled, false);
  assert.equal(revoked.statusCode, 403);
});

test('Payables batch release is denied when the release capability has a blocking SoD conflict', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:batch:release');
  const result = invoke(middleware, {
    modules: {
      payables: { operationalRole: 'owner', domainRole: '' },
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');
});

test('Payables supplier management requires its explicit capability and respects release SoD', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:supplier:manage');

  const operator = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: '' } },
  });
  assert.equal(operator.nextCalled, true);
  assert.equal(operator.statusCode, 200);

  const apClerk = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  });
  assert.equal(apClerk.nextCalled, true);
  assert.equal(apClerk.statusCode, 200);

  const viewer = invoke(middleware, {
    modules: { payables: { operationalRole: 'viewer', domainRole: '' } },
  });
  assert.equal(viewer.nextCalled, false);
  assert.equal(viewer.statusCode, 403);
  assert.equal(viewer.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');

  const ownerWithConflictingRelease = invoke(middleware, {
    modules: { payables: { operationalRole: 'owner', domainRole: '' } },
  });
  assert.equal(ownerWithConflictingRelease.nextCalled, false);
  assert.equal(ownerWithConflictingRelease.statusCode, 403);
  assert.equal(ownerWithConflictingRelease.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');
});

test('Payables batch drafting requires the explicit draft capability', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:batch:draft');

  const operator = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: '' } },
  });
  assert.equal(operator.nextCalled, true);
  assert.equal(operator.statusCode, 200);

  const apClerk = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  });
  assert.equal(apClerk.nextCalled, true);
  assert.equal(apClerk.statusCode, 200);

  const apApprover = invoke(middleware, {
    modules: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
  });
  assert.equal(apApprover.nextCalled, false);
  assert.equal(apApprover.statusCode, 403);
  assert.equal(apApprover.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');
});

test('Payables bill creation requires its explicit capability', () => {
  const middleware = createPayablesCapabilityMiddleware('payables:bill:create');

  const operator = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: '' } },
  });
  assert.equal(operator.nextCalled, true);

  const apClerk = invoke(middleware, {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  });
  assert.equal(apClerk.nextCalled, true);

  const apApprover = invoke(middleware, {
    modules: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
  });
  assert.equal(apApprover.nextCalled, false);
  assert.equal(apApprover.statusCode, 403);
  assert.equal(apApprover.body.code, 'PAYABLES_CAPABILITY_FORBIDDEN');
});

test('Payables AP Clerk can perform procurement, receiving and outbox dispatch, but not payment release', () => {
  for (const capability of [
    'payables:purchase_order:create',
    'payables:receipt:create',
    'payables:outbox:dispatch',
  ]) {
    const apClerk = invoke(createPayablesCapabilityMiddleware(capability), {
      modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
    });
    assert.equal(apClerk.nextCalled, true, `AP Clerk should hold ${capability}`);

    const apApprover = invoke(createPayablesCapabilityMiddleware(capability), {
      modules: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
    });
    assert.equal(apApprover.nextCalled, false, `AP Bill Approver must not hold ${capability}`);
    assert.equal(apApprover.statusCode, 403);

    const paymentReleaser = invoke(createPayablesCapabilityMiddleware(capability), {
      modules: { payables: { operationalRole: 'approver', domainRole: 'ap_payment_releaser' } },
    });
    assert.equal(paymentReleaser.nextCalled, false, `AP Payment Releaser must not hold ${capability}`);
    assert.equal(paymentReleaser.statusCode, 403);
  }
});

test('Payables read capabilities expose only the data needed by each specialist role', () => {
  const billApprover = {
    modules: { payables: { operationalRole: 'approver', domainRole: 'ap_approver' } },
  };
  const paymentReleaser = {
    modules: { payables: { operationalRole: 'approver', domainRole: 'ap_payment_releaser' } },
  };
  const apClerk = {
    modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
  };

  for (const actor of [billApprover, paymentReleaser, apClerk]) {
    const result = invoke(createPayablesCapabilityMiddleware('payables:batch:read'), actor);
    assert.equal(result.nextCalled, true, 'each AP specialist can read payment batches');
  }

  for (const capability of ['payables:bill:read', 'payables:supplier:read']) {
    for (const actor of [billApprover, apClerk]) {
      const result = invoke(createPayablesCapabilityMiddleware(capability), actor);
      assert.equal(result.nextCalled, true, `expected role to hold ${capability}`);
    }
    const releaserResult = invoke(createPayablesCapabilityMiddleware(capability), paymentReleaser);
    assert.equal(releaserResult.nextCalled, false);
    assert.equal(releaserResult.statusCode, 403);
  }

  for (const capability of [
    'payables:purchase_order:read',
    'payables:receipt:read',
    'payables:outbox:read',
  ]) {
    const clerkResult = invoke(createPayablesCapabilityMiddleware(capability), apClerk);
    assert.equal(clerkResult.nextCalled, true, `AP Clerk should hold ${capability}`);

    for (const actor of [billApprover, paymentReleaser]) {
      const result = invoke(createPayablesCapabilityMiddleware(capability), actor);
      assert.equal(result.nextCalled, false, `approval/release roles must not hold ${capability}`);
      assert.equal(result.statusCode, 403);
    }
  }
});
