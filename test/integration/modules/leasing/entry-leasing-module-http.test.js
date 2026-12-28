import test from 'node:test';
import assert from 'node:assert/strict';
import expressPkg from 'express';
import { createLeasingRouter, createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { createTrustedIdentityContext } from '../../../../packages/shared-identity/index.js';

function createLeasingAppWithPreAuth({ preAttach, ...options }) {
  const app = expressPkg();
  app.use(expressPkg.json({ limit: '1mb' }));
  const router = createLeasingRouter({
    ...options,
    express: {
      Router: () => {
        const mountedRouter = expressPkg.Router();
        mountedRouter.use(preAttach);
        return mountedRouter;
      },
      static: expressPkg.static,
    },
  });
  app.use(router);
  app.closeAll = router.closeAll;
  return app;
}


test('Entry Leasing Module: RBAC & Segregation of Duties (all 5 guardrails + BOOK_OWNER)', async () => {
  // Test-only auth stub simulating authenticated session users for the standalone router
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: (req) => String(req.headers['x-test-book'] || 'corp-book'),
    requireAuth: (req, _res, next) => {
      const username = String(req.headers['x-test-user'] || 'admin.user');
      req.user = {
        id: username === 'admin.user' ? 1 : 2,
        username,
        role: username === 'admin.user' ? 'admin' : 'bookkeeper',
        activeDuty: username === 'admin.user' ? 'admin' : 'operator',
      };
      next();
    },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  const post = (url, body, actor = 'admin.user', bookId = 'corp-book') =>
    fetch(`${base}${url}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-User': actor,
        'X-Test-Book': bookId,
      },
      body: JSON.stringify(body),
    });

  try {
    // Assign multi-user roles in 'corp-book'
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'orig.alice', roleKey: 'LEASING_ORIGINATOR' })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'orig.alice', roleKey: 'CREDIT_COMMITTEE_APPROVER', approvalLimitCents: 50000000 })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'cred.bob', roleKey: 'CREDIT_COMMITTEE_APPROVER', approvalLimitCents: 25000000 })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'ops.carol', roleKey: 'LEASE_ADMINISTRATOR' })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'acct.dave', roleKey: 'LEASE_ACCOUNTANT' })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'nov.eve', roleKey: 'NOVATED_PACKAGING_ADMIN' })).status, 201);
    assert.equal((await post('/api/v1/roles', { bookId: 'corp-book', userId: 'aud.frank', roleKey: 'LEASING_AUDITOR' })).status, 201);

    // Guardrail #4: Auditor cannot also be granted operational write role
    const badAud = await post('/api/v1/roles', { bookId: 'corp-book', userId: 'aud.frank', roleKey: 'LEASE_ADMINISTRATOR' });
    assert.equal(badAud.status, 409);
    assert.equal((await badAud.json()).error.code, 'SOD_AUDITOR_CONFLICT');

    // Create a commercial contract drafted by orig.alice
    const cRes = await post('/api/v1/contracts', {
      role: 'LESSOR',
      leaseType: 'finance',
      title: 'CNC Milling Machine Schedule #1',
      counterpartyName: 'Mazo Manufacturing Pty Ltd',
    }, 'orig.alice');
    assert.equal(cRes.status, 201);
    const contract = (await cRes.json()).contract;

    // Set metadata createdBy = orig.alice
    await fetch(`${base}/api/v1/contracts/${contract.id}/metadata`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'orig.alice', 'X-Test-Book': 'corp-book' },
      body: JSON.stringify({ arrangementType: 'STANDARD', structureType: 'TRUE_DIRECT', createdBy: 'orig.alice' }),
    });

    // Submit credit review for $300,000 (exceeds cred.bob's $250,000 limit)
    const revRes = await post(`/api/v1/contracts/${contract.id}/credit-reviews`, {
      creditGrade: 'GOOD',
      requestedAmountCents: 30000000,
    }, 'cred.bob');
    assert.equal(revRes.status, 201);
    const review = (await revRes.json()).review;

    // Guardrail #1: orig.alice CANNOT self-approve her own contract's credit
    const selfApp = await post(`/api/v1/credit-reviews/${review.id}/approve`, { decision: 'APPROVED' }, 'orig.alice');
    assert.equal(selfApp.status, 403);
    assert.equal((await selfApp.json()).error.code, 'SOD_SELF_APPROVAL_BLOCKED');

    // Guardrail #2: cred.bob CANNOT approve above his $250,000 limit
    const overLimit = await post(`/api/v1/credit-reviews/${review.id}/approve`, { decision: 'APPROVED' }, 'cred.bob');
    assert.equal(overLimit.status, 403);
    assert.equal((await overLimit.json()).error.code, 'APPROVAL_LIMIT_EXCEEDED');

    // Guardrail #3: LEASE_ADMINISTRATOR (ops.carol) CANNOT approve AASB 16 classification or dispatch outbox
    const opsClassify = await post(`/api/v1/contracts/${contract.id}/classify`, { accountingStandard: 'AASB16_IFRS16', termMonths: 36, monthlyPaymentCents: 200000 }, 'ops.carol');
    assert.equal(opsClassify.status, 403);
    const opsDispatch = await post('/api/v1/outbox/dispatch', {}, 'ops.carol');
    assert.equal(opsDispatch.status, 403);

    // LEASE_ACCOUNTANT (acct.dave) CAN approve AASB 16 classification
    const acctClassify = await post(`/api/v1/contracts/${contract.id}/classify`, { accountingStandard: 'AASB16_IFRS16', termMonths: 36, monthlyPaymentCents: 200000 }, 'acct.dave');
    assert.equal(acctClassify.status, 201);

    // Guardrail #4: LEASING_AUDITOR (aud.frank) is read-only on operational mutations, but CAN record independent audit review
    const audMut = await post(`/api/v1/contracts/${contract.id}/compliance-docs`, { docType: 'PPSR' }, 'aud.frank');
    assert.equal(audMut.status, 403);
    assert.equal((await audMut.json()).error.code, 'AUDITOR_READ_ONLY');
    const audRev = await post(`/api/v1/contracts/${contract.id}/audit-review`, { auditGrade: 'SATISFACTORY', notes: 'Clean file' }, 'aud.frank');
    assert.equal(audRev.status, 201);

    // Guardrail #5: NOVATED_PACKAGING_ADMIN (nov.eve) CANNOT access non-novated commercial lease
    const novOnComm = await post(`/api/v1/contracts/${contract.id}/compliance-docs`, { docType: 'INSURANCE_PD' }, 'nov.eve');
    assert.equal(novOnComm.status, 403);
    assert.equal((await novOnComm.json()).error.code, 'NOVATED_SCOPE_VIOLATION');
  } finally {
    server.close();
  }
});

test('Entry Leasing Module: AASB 16 vs ASC 842, CPI Reset, Pricing/Tax Guardrails, Novated Deed + Pool + Reversion, Compliance & Aging', async () => {
  const app = createStandaloneLeasingApp({ inMemory: true });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  const post = (url, body) =>
    fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  try {
    // 1. Create commercial lessee contract & verify AASB 16 vs ASC 842 measurement & exemptions
    const cRes = await post('/api/v1/contracts', {
      role: 'LESSEE',
      leaseType: 'operating',
      title: 'Warehouse Forklift Fleet',
    });
    const contract = (await cRes.json()).contract;

    // AASB 16 Low-Value Exemption (<= USD $5,000)
    const lvRes = await post(`/api/v1/contracts/${contract.id}/classify`, {
      accountingStandard: 'AASB16_IFRS16',
      termMonths: 36,
      monthlyPaymentCents: 15000,
      electLowValueExemption: true,
      newAssetValueUsdCents: 400000,
    });
    assert.equal(lvRes.status, 201);
    const lvBody = await lvRes.json();
    assert.equal(lvBody.classification, 'EXEMPT_LOW_VALUE');
    assert.equal(lvBody.initialLiabilityCents, 0);

    // AASB 16 Single Model (ROU_SINGLE) + CPI Remeasurement
    const aasbRes = await post(`/api/v1/contracts/${contract.id}/classify`, {
      accountingStandard: 'AASB16_IFRS16',
      termMonths: 24,
      monthlyPaymentCents: 100000,
      discountRateAnnual: 0.06,
      initialDirectCostsCents: 50000,
    });
    const aasb = await aasbRes.json();
    assert.equal(aasb.classification, 'ROU_SINGLE');
    assert.ok(aasb.initialRouAssetCents === aasb.initialLiabilityCents + 50000);
    assert.equal(aasb.schedule.length, 24);
    assert.equal(aasb.schedule[23].closingLiabilityCents, 0);

    const aasbCpi = await (await post(`/api/v1/contracts/${contract.id}/cpi-reset`, {
      accountingStandard: 'AASB16_IFRS16',
      currentLiabilityCents: aasb.schedule[11].closingLiabilityCents,
      currentRouAssetCents: aasb.schedule[11].closingRouAssetCents,
      remainingPeriods: 12,
      oldMonthlyPaymentCents: 100000,
      newMonthlyPaymentCents: 105000,
      discountRateAnnual: 0.06,
    })).json();
    assert.equal(aasbCpi.remeasured, true);
    assert.ok(aasbCpi.liabilityAdjustmentCents > 0);

    // ASC 842 Operating Lease (single straight-line expense with ROU plug) + CPI non-remeasurement
    const ascRes = await post(`/api/v1/contracts/${contract.id}/classify`, {
      accountingStandard: 'ASC842',
      termMonths: 24,
      economicLifeMonths: 120,
      fairMarketValueCents: 10000000,
      monthlyPaymentCents: 100000,
      discountRateAnnual: 0.06,
    });
    const asc = await ascRes.json();
    assert.equal(asc.classification, 'OPERATING');
    assert.equal(asc.schedule[0].straightLineExpenseCents, 100000);
    assert.equal(asc.schedule[0].rouAmortizationCents, 100000 - asc.schedule[0].interestExpenseCents);

    const ascCpi = await (await post(`/api/v1/contracts/${contract.id}/cpi-reset`, {
      accountingStandard: 'ASC842',
      currentLiabilityCents: asc.schedule[11].closingLiabilityCents,
      currentRouAssetCents: asc.schedule[11].closingRouAssetCents,
      remainingPeriods: 12,
      oldMonthlyPaymentCents: 100000,
      newMonthlyPaymentCents: 105000,
      discountRateAnnual: 0.06,
    })).json();
    assert.equal(ascCpi.remeasured, false);
    assert.equal(ascCpi.variableLeaseExpenseDeltaPerPeriodCents, 5000);

    // 2. Pricing, Lessor Yield/SLV & US True-Lease Guardrails
    const lvb = await (await post('/api/v1/analytics/lease-vs-buy', {
      equipmentCostCents: 10000000,
      monthlyLeasePaymentCents: 280000,
      termMonths: 36,
      borrowingRateAnnual: 0.08,
      marginalTaxRate: 0.3,
      debtDisplacementRate: 1.0,
    })).json();
    assert.equal(lvb.adjustedDiscountRateAnnual, 0.056);
    assert.equal(lvb.sensitivity.length, 3);

    const yieldRes = await (await post('/api/v1/analytics/lessor-yield', {
      equipmentCostCents: 10000000,
      monthlyLeasePaymentCents: 310000,
      termMonths: 36,
      residualValueCents: 2000000,
      taxRate: 0.3,
    })).json();
    assert.ok(yieldRes.preTaxIrrAnnual > 0);
    assert.equal(yieldRes.slvTable.length, 36);
    assert.ok(yieldRes.slvTable[0].slvPct > yieldRes.slvTable[35].slvPct);

    const taxFail = await (await post('/api/v1/analytics/true-lease-check', {
      lessorEquityPct: 15,
      projectedResidualPct: 25,
      remainingUsefulLifePct: 25,
      remainingUsefulLifeYears: 2,
      bargainPurchaseOption: true,
      annualRents: [10000, 15000, 10000],
    })).json();
    assert.equal(taxFail.trueLeasePass, false);
    assert.equal(taxFail.irc467UnevenRentFlag, true);

    // 3. Novated Lease Lifecycle (`NOVATED_PACKAGING`): Deed, ECM Schedule, Pool & Reversion
    const novContract = (await (await post('/api/v1/contracts', {
      role: 'LESSEE',
      leaseType: 'novated',
      title: 'Personal EV Novated Lease',
    })).json()).contract;

    const deed = (await (await post(`/api/v1/contracts/${novContract.id}/novated-deed`, {
      employerEntityId: 'EMP-ACME',
      packagingProviderEntityId: 'PKG-SG-FLEET',
      employeeRef: 'E-1042',
      deedStartDate: '2026-07-01',
      residualValueIncGstCents: 2200000,
    })).json()).deed;
    assert.equal(deed.status, 'ACTIVE');

    const scheduleResponse = await post(`/api/v1/novated-deeds/${deed.id}/schedules`, {
      effectiveFrom: '2026-07-01',
      payFrequency: 'FORTNIGHTLY',
      preTaxAmountCents: 55000,
      postTaxEcmAmountCents: 15000,
      fbtMethod: 'EV_FBT_EXEMPT',
    });
    assert.equal(scheduleResponse.status, 201, await scheduleResponse.clone().text());
    const sched = (await scheduleResponse.json()).schedule;
    assert.equal(sched.fbt_method, 'EV_FBT_EXEMPT');

    const inflow = await (await post(`/api/v1/novated-deeds/${deed.id}/pool`, {
      txDate: '2026-07-14',
      txType: 'DEDUCTION_INFLOW',
      grossAmountCents: 70000,
    })).json();
    assert.equal(inflow.runningPoolBalanceCents, 70000);
    assert.equal(inflow.outboxEvent, null,
      'profile-pool inflows remain operational until the versioned Books contract is implemented');

    const disb = await (await post(`/api/v1/novated-deeds/${deed.id}/pool`, {
      txDate: '2026-07-15',
      txType: 'FINANCE_PAYMENT',
      grossAmountCents: 52000,
      gstAmountCents: 4727,
    })).json();
    assert.equal(disb.runningPoolBalanceCents, 18000);
    assert.equal(disb.outboxEvent, null,
      'profile-pool disbursements must not be sent to Books without a defined posting contract');

    const contractRoleBeforeReversion = (await (await fetch(`${base}/api/v1/contracts/${deed.contract_id}`)).json()).contract.role;
    const rev = await (await post(`/api/v1/novated-deeds/${deed.id}/revert`, {
      reversionDate: '2026-09-30',
      reason: 'Employee departed',
    })).json();
    assert.equal(rev.deed.status, 'REVERTED');
    assert.equal(rev.contract.role, contractRoleBeforeReversion);
    assert.equal(rev.outboxEvent, null);
    assert.equal(rev.booksPostingDeferred, true);

    // 4. Compliance 30-day expiry suspense, Delinquency 90+ non-accrual, and Securitization pool
    await post(`/api/v1/contracts/${contract.id}/compliance-docs`, {
      docType: 'INSURANCE_PD',
      referenceNo: 'POL-8812',
      expiryDate: '2026-08-20',
    });
    const exp = await (await fetch(`${base}/api/v1/compliance/expiring?withinDays=30&asOfDate=2026-08-01`)).json();
    assert.equal(exp.docs.length, 1);

    await post(`/api/v1/contracts/${contract.id}/payment-lines`, {
      periodNo: 1,
      dueDate: '2026-04-01',
      amountDueCents: 100000,
      status: 'OVERDUE',
    });
    const aging = await (await fetch(`${base}/api/v1/collections/aging?asOfDate=2026-08-01`)).json();
    assert.equal(aging.buckets['90+'], 100000);
    assert.ok(aging.nonAccrualContractIds.includes(contract.id));

    const pool = (await (await post('/api/v1/securitization/pools', {
      poolCode: 'ENTRY-ABS-2026-1',
      poolType: 'TERM',
      cutoffDate: '2026-08-01',
      subordinationPct: 12.5,
    })).json()).pool;
    assert.equal(pool.pool_code, 'ENTRY-ABS-2026-1');
  } finally {
    server.close();
  }
});

test('#75: Leasing blocks X-Leasing-Actor spoofing, non-admin /roles self-assignment, and X-Entity-Id book bypass', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'corp-locked',
    requireAuth: (req, _res, next) => {
      const u = String(req.headers['x-test-user'] || 'viewer.bob');
      req.user = {
        id: u === 'admin.alice' ? 1 : 2,
        username: u,
        role: u === 'admin.alice' ? 'admin' : 'viewer',
        activeDuty: u === 'admin.alice' ? 'admin' : 'operator',
      };
      next();
    },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Non-admin viewer cannot call POST /api/v1/roles even when spoofing X-Leasing-Actor
    const selfAssign = await fetch(`${base}/api/v1/roles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-User': 'viewer.bob',
        'X-Leasing-Actor': 'admin.alice',
      },
      body: JSON.stringify({ userId: 'viewer.bob', roleKey: 'BOOK_OWNER' }),
    });
    assert.equal(selfAssign.status, 403);
    assert.equal((await selfAssign.json()).error.code, 'LEASING_ADMIN_REQUIRED');

    // 2. Admin assigns LEASING_AUDITOR to viewer.bob
    const assignAud = await fetch(`${base}/api/v1/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-User': 'admin.alice' },
      body: JSON.stringify({ userId: 'viewer.bob', roleKey: 'LEASING_AUDITOR' }),
    });
    assert.equal(assignAud.status, 201);

    // 3. viewer.bob spoofing X-Leasing-Actor: admin.alice AND X-Entity-Id: empty-fake-book cannot dispatch outbox
    const spoofDispatch = await fetch(`${base}/api/v1/outbox/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-User': 'viewer.bob',
        'X-Leasing-Actor': 'admin.alice',
        'X-Entity-Id': 'empty-fake-book',
      },
      body: JSON.stringify({}),
    });
    assert.equal(spoofDispatch.status, 403);
  } finally {
    server.close();
    app.closeAll?.();
  }
});


test('Leasing shared-identity receiver compares signed tenant with independently resolved tenant', async () => {
  const tenantA = '11111111-1111-4111-8111-111111111111';
  const tenantB = '22222222-2222-4222-8222-222222222222';
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveTenantErpGuid: () => tenantA,
    verifyContextToken: (token) => token === 'valid-token'
      ? { tenantErpGuid: tenantA, principalType: 'human', principalId: '7', roles: ['owner'] }
      : token === 'cross-tenant-token'
        ? { tenantErpGuid: tenantB, principalType: 'human', principalId: '7', roles: ['owner'] }
        : null,
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const matching = await fetch(`${base}/api/v1/contracts`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    assert.equal(matching.status, 200);

    const mismatching = await fetch(`${base}/api/v1/contracts`, {
      headers: { Authorization: 'Bearer cross-tenant-token' },
    });
    assert.equal(mismatching.status, 401);
    assert.equal((await mismatching.json()).code, 'TENANT_IDENTITY_MISMATCH');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing shared-identity receiver fails closed when its tenant cannot be resolved', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    verifyContextToken: () => ({
      tenantErpGuid: '11111111-1111-4111-8111-111111111111',
      principalType: 'human',
      principalId: '7',
    }),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'RECEIVER_TENANT_UNAVAILABLE');
  } finally {
    server.close();
    app.closeAll?.();
  }
});



test('Leasing receiver rejects an absent upstream actor and identity envelope', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (_req, _res, next) => next(),
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'TRUSTED_IDENTITY_CONTEXT_REQUIRED');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver revalidates a pre-attached forged actor and rejects it without a trusted envelope', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  let upstreamAuthCalls = 0;
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = { id: 7, username: 'forged.user', role: 'owner' };
      next();
    },
    requireAuth: (_req, _res, next) => {
      upstreamAuthCalls += 1;
      next();
    },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(upstreamAuthCalls, 1, 'pre-attached actors must pass through upstream authentication');
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'TRUSTED_IDENTITY_CONTEXT_REQUIRED');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver rejects a pre-attached frozen but untrusted partial identity context', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = { id: 7, username: 'partial.user', role: 'owner' };
      Object.defineProperty(req, 'identityContext', {
        value: Object.freeze({ tenantErpGuid: tenant }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'TRUSTED_IDENTITY_CONTEXT_REQUIRED');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver rejects a pre-attached stale trusted tenant context', async () => {
  const tenantA = '11111111-1111-4111-8111-111111111111';
  const tenantB = '22222222-2222-4222-8222-222222222222';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenantA,
    preAttach: (req, _res, next) => {
      req.user = { id: 7, username: 'stale.user', role: 'owner' };
      Object.defineProperty(req, 'identityContext', {
        value: createTrustedIdentityContext({
          tenantErpGuid: tenantB,
          principalType: 'human',
          principalId: '7',
        }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'TENANT_IDENTITY_MISMATCH');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver rejects a partially populated pre-attached actor even with a trusted envelope', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = { username: 'partial.user', role: 'owner' };
      Object.defineProperty(req, 'identityContext', {
        value: createTrustedIdentityContext({
          tenantErpGuid: tenant,
          principalType: 'human',
          principalId: '7',
        }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'PRINCIPAL_CONTEXT_MISMATCH');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver rejects a pre-attached actor that conflicts with the trusted principal', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = { id: 8, username: 'conflicting.user', role: 'owner' };
      Object.defineProperty(req, 'identityContext', {
        value: createTrustedIdentityContext({
          tenantErpGuid: tenant,
          principalType: 'human',
          principalId: '7',
        }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'PRINCIPAL_CONTEXT_MISMATCH');
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver accepts a pre-attached human actor only with a trusted matching envelope', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = { id: 7, username: 'trusted.user', role: 'owner' };
      Object.defineProperty(req, 'identityContext', {
        value: createTrustedIdentityContext({
          tenantErpGuid: tenant,
          principalType: 'human',
          principalId: '7',
        }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 200);
  } finally {
    server.close();
    app.closeAll?.();
  }
});

test('Leasing receiver validates a pre-attached integration actor against the integration principal ID', async () => {
  const tenant = '11111111-1111-4111-8111-111111111111';
  const app = createLeasingAppWithPreAuth({
    inMemory: true,
    verifyContextToken: () => null,
    resolveTenantErpGuid: () => tenant,
    preAttach: (req, _res, next) => {
      req.user = {
        id: 99,
        integrationId: 7,
        principalType: 'integration',
        isIntegration: true,
        integrationIsDisabled: false,
        username: 'trusted.integration',
        role: 'owner',
      };
      Object.defineProperty(req, 'identityContext', {
        value: createTrustedIdentityContext({
          tenantErpGuid: tenant,
          principalType: 'integration',
          principalId: '7',
        }),
        enumerable: true,
        configurable: false,
        writable: false,
      });
      next();
    },
    requireAuth: (_req, _res, next) => next(),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/v1/contracts`);
    assert.equal(response.status, 200);
  } finally {
    server.close();
    app.closeAll?.();
  }
});
