import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { signModuleDispatchHeader } from '../../../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../../../apps/leasing/employee-vehicle-event-contracts.js';

test('signed Payroll deduction acknowledgements are immutable, scoped and never create pool or Books movements', async () => {
  const priorSecret = process.env.ENTRY_INTERNAL_DISPATCH_SECRET;
  process.env.ENTRY_INTERNAL_DISPATCH_SECRET = 'test-payroll-event-secret';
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
  const userHeaders = {
    'Content-Type': 'application/json', 'X-Test-User': 'nov.eve', 'X-Test-Book': 'corp-book',
    'X-Entity-Id': 'entity-1', 'X-Ledger-Id': '1',
  };
  const post = (url, body, actor = 'admin.user') => fetch(`${base}${url}`, {
    method: 'POST', headers: { ...userHeaders, 'X-Test-User': actor }, body: JSON.stringify(body),
  });
  const signedHeaders = (envelope) => ({
    'Content-Type': 'application/json',
    'Idempotency-Key': envelope.idempotencyKey,
    'X-Entry-Module-Auth': signModuleDispatchHeader({
      moduleKey: 'entry.pay', moduleGuid: '',
      idempotencyKey: employeeVehicleEventSignatureKey(envelope, { entityId: 'entity-1', ledgerId: 1 }),
      secret: 'test-payroll-event-secret',
    }),
    'X-Entity-Id': 'entity-1', 'X-Ledger-Id': '1', 'X-Test-Book': 'corp-book',
  });

  try {
    const role = await post('/api/v1/roles', {
      bookId: 'corp-book', userId: 'nov.eve', roleKey: 'NOVATED_PACKAGING_ADMIN',
    });
    assert.equal(role.status, 201);

    const profileResponse = await post('/api/v1/novated-packaging-profiles', {
      employeeName: 'Alex Employee', employerName: 'Example Employer Pty Ltd',
      providerName: 'Packaging Provider Pty Ltd', accountReference: 'PACK-001',
      payFrequency: 'FORTNIGHTLY',
    }, 'nov.eve');
    assert.equal(profileResponse.status, 201);
    const { profile } = await profileResponse.json();

    const deedResponse = await post(`/api/v1/novated-packaging-profiles/${profile.id}/deeds`, {
      vehicleLabel: 'Vehicle 1', financierName: 'Vehicle Financier', legacyContractRef: 'VEH-001',
      employeeRef: 'EMP-001', employerEntityId: 'Example Employer Pty Ltd',
      packagingProviderEntityId: 'Packaging Provider Pty Ltd',
      deedStartDate: '2026-01-01', deedEndDate: '2028-12-31',
      monthlyLeaseNetCents: 90000, fbtBaseCostCents: 4500000,
      legalWrapperType: 'FULL_NOVATION',
    }, 'nov.eve');
    assert.equal(deedResponse.status, 201, await deedResponse.clone().text());
    const deedId = (await deedResponse.json()).deed.id;
    const agreementResponse = await fetch(`${base}/api/v1/novated-deeds/${deedId}/employee-vehicle-agreement`, { headers: userHeaders });
    assert.equal(agreementResponse.status, 200);
    const agreement = (await agreementResponse.json()).agreement;

    const envelope = {
      eventType: 'PAYROLL_DEDUCTION_ACKNOWLEDGED', schemaVersion: 1, producerModule: 'entry.pay',
      eventId: 'payroll-deduction-event-001',
      idempotencyKey: 'entry.pay:run-001:line-001:agreement-001:pre-tax',
      payload: {
        payrollRunId: 'PAYRUN-001', payrollLineId: 'PAYLINE-001', payrollJournalEntryId: 901,
        agreementId: agreement.agreement_id, profileId: profile.id, deedId, employeeRef: 'EMP-001',
        componentType: 'NOVATED_PRE_TAX', amountCents: 55000, currency: 'AUD',
        effectiveDate: '2026-12-01', payDate: '2026-12-15',
        sourceReference: 'PAYRUN-001-PAYLINE-001-PRETAX',
        evidence: { payslip: 'DOC-PAYSLIP-001', salarySacrificeAuthority: 'DOC-AUTH-001' },
      },
    };

    const created = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: signedHeaders(envelope), body: JSON.stringify(envelope),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.replayed, false);
    assert.equal(createdBody.event.amount_cents, 55000);
    assert.equal(createdBody.event.payroll_journal_entry_id, 901);

    const replay = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: signedHeaders(envelope), body: JSON.stringify(envelope),
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).replayed, true);

    const tampered = { ...envelope, payload: { ...envelope.payload, amountCents: 99000 } };
    const tamperedResponse = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: signedHeaders(envelope), body: JSON.stringify(tampered),
    });
    assert.equal(tamperedResponse.status, 403);
    assert.equal((await tamperedResponse.json()).code, 'UNTRUSTED_EVENT_PRODUCER');

    const scopeTamperHeaders = { ...signedHeaders(envelope), 'X-Entity-Id': 'another-entity' };
    const scopeTamper = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: scopeTamperHeaders, body: JSON.stringify(envelope),
    });
    assert.equal(scopeTamper.status, 403,
      'the signed producer identity must cover entity and ledger scope as well as the event body');

    const conflicting = { ...envelope, payload: { ...envelope.payload, amountCents: 56000 } };
    const conflictResponse = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: signedHeaders(conflicting), body: JSON.stringify(conflicting),
    });
    assert.equal(conflictResponse.status, 409);
    assert.equal((await conflictResponse.json()).code, 'IDEMPOTENCY_CONFLICT');

    const wrongEmployee = {
      ...envelope, eventId: 'payroll-deduction-event-002',
      idempotencyKey: 'entry.pay:run-001:line-001:wrong-employee',
      payload: { ...envelope.payload, employeeRef: 'EMP-OTHER' },
    };
    const wrongEmployeeResponse = await fetch(`${base}/api/v1/employee-vehicle/payroll-deduction-events`, {
      method: 'POST', headers: signedHeaders(wrongEmployee), body: JSON.stringify(wrongEmployee),
    });
    assert.equal(wrongEmployeeResponse.status, 409);
    assert.equal((await wrongEmployeeResponse.json()).code, 'EMPLOYEE_VEHICLE_EMPLOYEE_MISMATCH');

    const history = await fetch(`${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/payroll-deduction-events`, {
      headers: userHeaders,
    });
    assert.equal(history.status, 200);
    const events = (await history.json()).events;
    assert.equal(events.length, 1);
    assert.equal(events[0].amount_cents, 55000);
    assert.equal(events[0].source_module, 'entry.pay');

    const pool = await fetch(`${base}/api/v1/novated-packaging-profiles/${profile.id}/pool`, { headers: userHeaders });
    assert.equal(pool.status, 200);
    assert.equal((await pool.json()).transactions.length, 0,
      'a Payroll deduction acknowledgement is not a profile-pool cash movement');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.closeAll?.();
    if (priorSecret === undefined) delete process.env.ENTRY_INTERNAL_DISPATCH_SECRET;
    else process.env.ENTRY_INTERNAL_DISPATCH_SECRET = priorSecret;
  }
});
