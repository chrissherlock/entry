import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { signModuleDispatchHeader } from '../../../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../../../apps/leasing/employee-vehicle-event-contracts.js';
import { openPayrollDatabase } from '../../../../apps/payroll/db.js';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { dispatchTreasuryProviderRemittanceOutbox } from '../../../../apps/treasury/provider-remittance-dispatcher.js';
import { dispatchPayrollAcknowledgementOutbox } from '../../../../apps/payroll/acknowledgement-dispatcher.js';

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

    const providerEnvelope = {
      eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED', schemaVersion: 1, producerModule: 'entry.treasury',
      eventId: 'provider-remittance-event-001',
      idempotencyKey: 'entry.treasury:payment-41:allocation-51:statement-61',
      payload: {
        paymentId: 41, allocationId: 51, booksLedgerEventId: 941, journalEntryId: 951,
        agreementId: agreement.agreement_id, profileId: profile.id, deedId,
        component: 'FINANCIER_REPAYMENT', amountCents: 65000, currency: 'AUD',
        effectiveDate: '2026-12-20', sourceReference: 'BANK-SETTLEMENT-001',
        providerReference: 'FINANCIER-001', invoiceReference: 'FIN-INV-2026-12',
        evidence: { statementImportId: 71, statementLineId: 72, treasuryTransactionId: 73, statementFileSha256: 'a'.repeat(64) },
      },
    };
    const providerSignedHeaders = (event) => ({
      'Content-Type': 'application/json',
      'Idempotency-Key': event.idempotencyKey,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.treasury', moduleGuid: '',
        idempotencyKey: employeeVehicleEventSignatureKey(event, { entityId: 'entity-1', ledgerId: 1 }),
        secret: 'test-payroll-event-secret',
      }),
      'X-Entity-Id': 'entity-1', 'X-Ledger-Id': '1', 'X-Test-Book': 'corp-book',
    });
    const providerCreated = await fetch(`${base}/api/v1/employee-vehicle/provider-remittance-events`, {
      method: 'POST', headers: providerSignedHeaders(providerEnvelope), body: JSON.stringify(providerEnvelope),
    });
    assert.equal(providerCreated.status, 201, await providerCreated.clone().text());
    const providerBody = await providerCreated.json();
    assert.equal(providerBody.replayed, false);
    assert.equal(providerBody.event.payment_id, 41);
    assert.equal(providerBody.event.books_ledger_event_id, 941);
    assert.equal(providerBody.event.journal_entry_id, 951);

    const providerReplay = await fetch(`${base}/api/v1/employee-vehicle/provider-remittance-events`, {
      method: 'POST', headers: providerSignedHeaders(providerEnvelope), body: JSON.stringify(providerEnvelope),
    });
    assert.equal(providerReplay.status, 200);
    assert.equal((await providerReplay.json()).replayed, true);

    const providerConflict = {
      ...providerEnvelope,
      payload: { ...providerEnvelope.payload, amountCents: 66000 },
    };
    const providerConflictResponse = await fetch(`${base}/api/v1/employee-vehicle/provider-remittance-events`, {
      method: 'POST', headers: providerSignedHeaders(providerConflict), body: JSON.stringify(providerConflict),
    });
    assert.equal(providerConflictResponse.status, 409);
    assert.equal((await providerConflictResponse.json()).code, 'IDEMPOTENCY_CONFLICT');

    const providerHistory = await fetch(`${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-events`, {
      headers: userHeaders,
    });
    assert.equal(providerHistory.status, 200);
    const providerEvents = (await providerHistory.json()).events;
    assert.equal(providerEvents.length, 1);
    assert.equal(providerEvents[0].amount_cents, 65000);
    assert.equal(providerEvents[0].source_module, 'entry.treasury');

    // Exercise the real Treasury dispatcher against the real Leasing receiver.
    // The first HTTP response is discarded after Leasing commits; retry must
    // return the same immutable inbox event and mark the Treasury outbox delivered.
    const treasuryDb = openTreasuryDatabase(':memory:');
    try {
      const dispatchedProviderEnvelope = {
        ...providerEnvelope,
        eventId: 'provider-remittance-event-timeout-replay',
        idempotencyKey: 'entry.treasury:payment-42:allocation-52:statement-62',
        payload: {
          ...providerEnvelope.payload,
          paymentId: 42, allocationId: 52, booksLedgerEventId: 942, journalEntryId: 952,
          amountCents: 12500, sourceReference: 'BANK-SETTLEMENT-002',
          evidence: { statementImportId: 81, statementLineId: 82, treasuryTransactionId: 83 },
        },
      };
      treasuryDb.prepare(`
        INSERT INTO treasury_provider_remittance_outbox
          (idempotency_key, event_type, aggregate_id, entity_id, ledger_id, effective_date, payload_json, status, created_at)
        VALUES (?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', 42, 'entity-1', 1, '2026-12-20', ?, 'pending', '2026-12-20T00:00:00.000Z')
      `).run(dispatchedProviderEnvelope.idempotencyKey, JSON.stringify(dispatchedProviderEnvelope));
      let discardProviderResponse = true;
      const forwardProviderToLeasing = async (url, options) => {
        const target = new URL(url);
        target.pathname = target.pathname.startsWith('/leasing/') ? target.pathname.slice('/leasing'.length) : target.pathname;
        const response = await globalThis.fetch(target, options);
        if (discardProviderResponse) {
          discardProviderResponse = false;
          await response.text();
          throw new Error('connection lost after Leasing committed provider remittance');
        }
        return response;
      };
      const fixedNow = Date.parse('2026-12-21T00:00:00.000Z');
      const firstProviderDelivery = await dispatchTreasuryProviderRemittanceOutbox(treasuryDb, {
        leasingBaseUrl: base, entityId: 'entity-1', ledgerId: 1, now: fixedNow, fetchImpl: forwardProviderToLeasing,
      });
      assert.equal(firstProviderDelivery.failed, 1);
      const replayProviderDelivery = await dispatchTreasuryProviderRemittanceOutbox(treasuryDb, {
        leasingBaseUrl: base, entityId: 'entity-1', ledgerId: 1, now: fixedNow + 31000, fetchImpl: forwardProviderToLeasing,
      });
      assert.equal(replayProviderDelivery.delivered, 1);
      const deliveredOutbox = treasuryDb.prepare('SELECT * FROM treasury_provider_remittance_outbox').get();
      assert.equal(deliveredOutbox.status, 'delivered');
      assert.equal(deliveredOutbox.attempts, 2);
      assert.equal(deliveredOutbox.leasing_inbox_event_id, dispatchedProviderEnvelope.eventId);
      const deliveredHistory = await fetch(`${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-events`, {
        headers: userHeaders,
      });
      assert.equal(deliveredHistory.status, 200);
      const deliveredProviderEvents = (await deliveredHistory.json()).events;
      assert.equal(deliveredProviderEvents.filter((event) => event.event_id === dispatchedProviderEnvelope.eventId).length, 1);
    } finally {
      treasuryDb.close();
    }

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

    // Exercise the real Payroll dispatcher against the real Leasing inbox. The
    // first HTTP response is deliberately discarded after Leasing commits, then
    // the same immutable event is retried and must be acknowledged as a replay.
    const payrollDb = openPayrollDatabase(':memory:');
    try {
      const dispatchedEnvelope = {
        eventType: 'PAYROLL_DEDUCTION_ACKNOWLEDGED', schemaVersion: 1, producerModule: 'entry.pay',
        eventId: 'payroll-deduction-event-timeout-replay',
        idempotencyKey: 'entry.pay:run-002:line-002:agreement-001:ecm',
        payload: {
          payrollRunId: 902, payrollLineId: 302, payrollJournalEntryId: 9021,
          agreementId: agreement.agreement_id, profileId: profile.id, deedId, employeeRef: 'EMP-001',
          componentType: 'NOVATED_ECM', amountCents: 25000, currency: 'AUD',
          effectiveDate: '2026-12-02', payDate: '2026-12-16',
          sourceReference: 'PAYRUN-002-PAYLINE-002-ECM',
          evidence: { payslip: 'DOC-PAYSLIP-002', salarySacrificeAuthority: 'DOC-AUTH-001' },
        },
      };
      payrollDb.prepare(`
        INSERT INTO payroll_acknowledgement_outbox
          (event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, status, created_at)
        VALUES (?, ?, ?, ?, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', ?, 'pending', ?)
      `).run(
        dispatchedEnvelope.eventId, dispatchedEnvelope.idempotencyKey, 'entity-1', 1,
        JSON.stringify(dispatchedEnvelope), '2026-12-16T00:00:00.000Z'
      );
      let discardFirstResponse = true;
      const forwardToStandaloneLeasing = async (url, options) => {
        const target = new URL(url);
        target.pathname = target.pathname.startsWith('/leasing/') ? target.pathname.slice('/leasing'.length) : target.pathname;
        const response = await globalThis.fetch(target, options);
        if (discardFirstResponse) {
          discardFirstResponse = false;
          await response.text(); // receiver has committed; producer never receives its response
          throw new Error('connection lost after Leasing committed the acknowledgement');
        }
        return response;
      };
      const fixedNow = Date.parse('2026-12-16T00:00:00.000Z');
      const firstDelivery = await dispatchPayrollAcknowledgementOutbox(payrollDb, {
        leasingBaseUrl: base, now: fixedNow, fetchImpl: forwardToStandaloneLeasing,
      });
      assert.equal(firstDelivery.failed, 1);
      assert.equal(payrollDb.prepare('SELECT status FROM payroll_acknowledgement_outbox').get().status, 'failed');

      const replayDelivery = await dispatchPayrollAcknowledgementOutbox(payrollDb, {
        leasingBaseUrl: base, now: fixedNow + 31000, fetchImpl: forwardToStandaloneLeasing,
      });
      assert.equal(replayDelivery.posted, 1);
      const deliveredRow = payrollDb.prepare('SELECT * FROM payroll_acknowledgement_outbox').get();
      assert.equal(deliveredRow.status, 'posted');
      assert.equal(deliveredRow.attempts, 2);
      const deliveredHistory = await fetch(`${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/payroll-deduction-events`, {
        headers: userHeaders,
      });
      assert.equal(deliveredHistory.status, 200);
      const deliveredEvents = (await deliveredHistory.json()).events;
      assert.equal(deliveredEvents.filter((event) => event.event_id === dispatchedEnvelope.eventId).length, 1,
        'timeout-after-commit replay must leave exactly one Leasing inbox event');
    } finally {
      payrollDb.close();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.closeAll?.();
    if (priorSecret === undefined) delete process.env.ENTRY_INTERNAL_DISPATCH_SECRET;
    else process.env.ENTRY_INTERNAL_DISPATCH_SECRET = priorSecret;
  }
});
