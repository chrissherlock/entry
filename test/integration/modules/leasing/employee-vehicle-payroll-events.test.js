import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { signModuleDispatchHeader } from '../../../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../../../apps/leasing/employee-vehicle-event-contracts.js';
import { openPayrollDatabase } from '../../../../apps/payroll/db.js';
import { dispatchPayrollAcknowledgementOutbox, dispatchPayrollAcknowledgementOutboxShared } from '../../../../apps/payroll/acknowledgement-dispatcher.js';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../../apps/treasury/service.js';
import { dispatchTreasuryRemittanceOutbox } from '../../../../apps/treasury/remittance-outbox-dispatcher.js';
import { dispatchTreasuryOutbox } from '../../../../apps/treasury/outbox-dispatcher.js';
import { createRequestTracing } from '../../../../src/middleware/request-tracing.js';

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
      vehicleLabel: 'Vehicle 1', financierName: 'Vehicle Financier', financierReference: 'FIN-VEH-001', legacyContractRef: 'VEH-001',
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
      let payrollTraceHeader = null;
      const capturePayrollFetch = async (url, options) => {
        payrollTraceHeader = options?.headers?.['x-trace-id'] || null;
        return forwardToStandaloneLeasing(url, options);
      };
      const firstDelivery = await dispatchPayrollAcknowledgementOutbox(payrollDb, {
        leasingBaseUrl: base, now: fixedNow, fetchImpl: capturePayrollFetch,
        requestTracing: createRequestTracing(),
        traceContext: { traceId: 'a'.repeat(32), tenantSlug: 'default', module: 'entry.pay' },
      });
      assert.equal(payrollTraceHeader, 'a'.repeat(32));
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

      // Exercise the opt-in shared lifecycle against the same real Leasing inbox,
      // not merely a mocked destination response.
      const sharedEnvelope = {
        ...dispatchedEnvelope,
        eventId: 'payroll-deduction-event-shared-lifecycle',
        idempotencyKey: 'entry.pay:run-003:line-003:agreement-001:pre-tax',
        payload: {
          ...dispatchedEnvelope.payload,
          payrollRunId: 903,
          payrollLineId: 303,
          payrollJournalEntryId: 9031,
          componentType: 'NOVATED_PRE_TAX',
          amountCents: 17500,
          effectiveDate: '2026-12-03',
          payDate: '2026-12-17',
          sourceReference: 'PAYRUN-003-PAYLINE-003-PRETAX',
        },
      };
      payrollDb.prepare(`
        INSERT INTO payroll_acknowledgement_outbox
          (event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, status, created_at)
        VALUES (?, ?, ?, ?, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', ?, 'pending', ?)
      `).run(
        sharedEnvelope.eventId, sharedEnvelope.idempotencyKey, 'entity-1', 1,
        JSON.stringify(sharedEnvelope), '2026-12-17T00:00:00.000Z'
      );
      const sharedDelivery = await dispatchPayrollAcknowledgementOutboxShared(payrollDb, {
        leasingBaseUrl: base,
        now: fixedNow + 60000,
        fetchImpl: async (url, options) => {
          const target = new URL(url);
          target.pathname = target.pathname.startsWith('/leasing/') ? target.pathname.slice('/leasing'.length) : target.pathname;
          return globalThis.fetch(target, options);
        },
      });
      assert.equal(sharedDelivery.posted, 1);
      const sharedRow = payrollDb.prepare(
        'SELECT status, attempts, response_json, request_id FROM payroll_acknowledgement_outbox WHERE event_id = ?'
      ).get(sharedEnvelope.eventId);
      assert.equal(sharedRow.status, 'posted');
      assert.equal(sharedRow.attempts, 1);
      assert.match(sharedRow.request_id, /^req_pay_/);
      assert.equal(JSON.parse(sharedRow.response_json).event.event_id, sharedEnvelope.eventId);
      const finalHistory = await fetch(`${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/payroll-deduction-events`, {
        headers: userHeaders,
      });
      const finalEvents = (await finalHistory.json()).events;
      assert.equal(finalEvents.filter((event) => event.event_id === sharedEnvelope.eventId).length, 1);

      // Treasury's bank-evidenced provider remittance uses its own operational
      // outbox and the real Leasing inbox. It is not sent to the Books endpoint.
      const treasuryDb = openTreasuryDatabase(':memory:');
      try {
        const treasury = createTreasuryService(treasuryDb);
        const account = treasury.createAccount({ name: 'Provider Settlement Account', currency: 'AUD', glAccountId: 66 });
        const payment = treasury.initiatePayment({
          sourceAccountId: account.id,
          beneficiaryName: 'Vehicle Financier',
          beneficiaryRef: 'FIN-VEH-001',
          amountCents: 12500,
          currency: 'AUD',
          requestedValueDate: '2026-12-18',
          initiatedBy: 'treasury.maker',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        treasury.allocatePayment({
          paymentId: payment.id,
          allocationId: 'treasury-allocation-integration-001',
          entityId: 'entity-1',
          ledgerId: 1,
          agreementId: agreement.agreement_id,
          profileId: profile.id,
          deedId,
          componentType: 'LEASE_PAYMENT',
          amountCents: 12500,
          currency: 'AUD',
          providerName: 'Vehicle Financier',
          providerReference: 'FIN-VEH-001',
          invoiceReference: 'FIN-INV-2026-12-001',
          effectiveDate: '2026-12-15',
          sourceReference: 'FIN-INV-2026-12-001',
          evidence: { invoiceDocument: 'FIN-INV-DOC-001', invoiceDigest: 'b'.repeat(64) },
          createdBy: 'treasury.maker',
        });
        treasury.approvePayment({
          paymentId: payment.id, approverId: 'treasury.checker',
          entityId: 'entity-1', ledgerId: 1,
        });
        treasury.releasePayment({
          paymentId: payment.id,
          releasedBy: 'treasury.releaser',
          releaseReference: 'BANK-REMIT-001',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        const pendingPayment = treasury.recordTransaction({
          accountId: account.id,
          txnType: 'PAYMENT',
          amountCents: -12500,
          postedDate: '2026-12-18',
          valueDate: '2026-12-18',
          clearingStatus: 'PENDING',
          externalRef: 'BANK-REMIT-001',
          counterpartyName: 'Vehicle Financier',
          description: 'Verified provider remittance',
        });
        const bankImport = treasury.importStatementCsv({
          accountId: account.id,
          importedBy: 'treasury.bank.reconciler',
          entityId: 'entity-1',
          ledgerId: 1,
          csvText: [
            'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
            'BANK-REMIT-001,2026-12-18,2026-12-18,-12500,AUD,PAYMENT,"Vehicle Financier","Verified provider remittance"',
          ].join('\n'),
        });
        const bankLine = treasury.listStatementLines({ importId: bankImport.importId })[0];
        assert.equal(bankLine.status, 'MATCHED');
        const paymentOutbox = await dispatchTreasuryOutbox(treasuryDb, {
          erpBooksBaseUrl: 'http://books.test',
          moduleGuid: '11111111-1111-4111-8111-111111111111',
          entityId: 'entity-1',
          ledgerId: 1,
          fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 1701, journalEntryId: 1801 }) }),
        });
        assert.equal(paymentOutbox.postedCount ?? paymentOutbox.posted, 1);
        const postedPaymentTx = treasuryDb.prepare('SELECT reconciliation_status AS status, books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_transactions WHERE id = ?').get(pendingPayment.transactionId);
        assert.equal(postedPaymentTx.status, 'POSTED');
        assert.equal(postedPaymentTx.booksLedgerEventId, 1701);
        assert.equal(postedPaymentTx.journalEntryId, 1801);
        const settlement = treasury.settleProviderRemittance({
          paymentId: payment.id,
          statementLineId: bankLine.statementLineId,
          settledBy: 'treasury.bank.reconciler',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        assert.equal(settlement.allocations.length, 1);

        const forwardToLeasing = async (url, options) => {
          const target = new URL(url);
          target.pathname = target.pathname.startsWith('/leasing/') ? target.pathname.slice('/leasing'.length) : target.pathname;
          return globalThis.fetch(target, options);
        };
        let discardResponse = true;
        const loseFirstResponse = async (url, options) => {
          const response = await forwardToLeasing(url, options);
          if (discardResponse) {
            discardResponse = false;
            await response.text();
            throw new Error('connection lost after Leasing committed provider remittance');
          }
          return response;
        };
        let remittanceTraceHeader = null;
        const captureRemittanceFetch = async (url, options) => {
          remittanceTraceHeader = options?.headers?.['x-trace-id'] || null;
          return loseFirstResponse(url, options);
        };
        const firstRemittanceDelivery = await dispatchTreasuryRemittanceOutbox(treasuryDb, {
          leasingBaseUrl: base,
          nowProvider: () => new Date('2026-12-18T12:00:00.000Z'),
          fetchImpl: captureRemittanceFetch,
          requestTracing: createRequestTracing(),
          traceContext: { traceId: 'b'.repeat(32), tenantSlug: 'default', module: 'entry.treasury' },
        });
        assert.equal(remittanceTraceHeader, 'b'.repeat(32));
        assert.equal(firstRemittanceDelivery.failed, 1);
        assert.equal(treasuryDb.prepare('SELECT status FROM treasury_remittance_outbox').get().status, 'failed');

        const remittanceReplay = await dispatchTreasuryRemittanceOutbox(treasuryDb, {
          leasingBaseUrl: base,
          nowProvider: () => new Date('2026-12-18T12:00:31.000Z'),
          fetchImpl: forwardToLeasing,
        });
        assert.equal(remittanceReplay.posted, 1);
        const outboxRow = treasuryDb.prepare('SELECT status, source_event_id, leasing_event_id, response_json FROM treasury_remittance_outbox WHERE event_type = \'PROVIDER_REMITTANCE_ACKNOWLEDGED\'').get();
        assert.equal(outboxRow.status, 'posted');
        assert.ok(outboxRow.leasing_event_id);
        assert.equal(outboxRow.source_event_id, settlement.allocations[0].eventId);
        assert.equal(JSON.parse(outboxRow.response_json).replayed, true);
        const allocationRow = treasuryDb.prepare('SELECT status, leasing_event_id FROM treasury_payment_allocations').get();
        assert.equal(allocationRow.status, 'ACKNOWLEDGED');
        assert.equal(allocationRow.leasing_event_id, outboxRow.leasing_event_id);

        const remittanceHistory = await fetch(
          `${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-events`,
          { headers: userHeaders }
        );
        assert.equal(remittanceHistory.status, 200);
        const remittanceEvents = (await remittanceHistory.json()).events;
        const matching = remittanceEvents.filter((event) => event.event_id === outboxRow.leasing_event_id);
        assert.equal(matching.length, 1, 'timeout-after-commit replay must leave exactly one Leasing remittance inbox row');
        assert.equal(matching[0].amount_cents, 12500);
        assert.equal(matching[0].books_ledger_event_id, 1701);
        assert.equal(matching[0].journal_entry_id, 1801);
        assert.equal(matching[0].treasury_transaction_id, pendingPayment.transactionId);
        const poolAfterRemittance = await fetch(`${base}/api/v1/novated-packaging-profiles/${profile.id}/pool`, { headers: userHeaders });
        assert.equal((await poolAfterRemittance.json()).transactions.length, 0,
          'provider remittance acknowledgement is evidence only and must not mutate the packaging pool');

        // A provider return is a separate bank-evidenced reversal event. It
        // never edits the original acknowledgement and supports partial returns.
        const returned = treasury.recordTransaction({
          accountId: account.id, txnType: 'RECEIPT', amountCents: 5000,
          postedDate: '2026-12-20', valueDate: '2026-12-20',
          clearingStatus: 'PENDING', externalRef: 'BANK-RETURN-001',
          counterpartyName: 'Vehicle Financier', description: 'Partial provider return',
        });
        const returnImport = treasury.importStatementCsv({
          accountId: account.id,
          importedBy: 'treasury.bank.reconciler',
          csvText: [
            'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
            'BANK-RETURN-001,2026-12-20,2026-12-20,5000,AUD,RECEIPT,"Vehicle Financier","Partial provider return"',
          ].join('\n'),
        });
        const returnLine = treasury.listStatementLines({ importId: returnImport.importId })[0];
        treasuryDb.prepare(`
          UPDATE treasury_transactions
          SET reconciliation_status = 'POSTED', books_ledger_event_id = 1702, journal_entry_id = 1802
          WHERE id = ?
        `).run(returned.transactionId);
        const reversal = treasury.reverseProviderRemittance({
          allocationId: 'treasury-allocation-integration-001',
          statementLineId: returnLine.statementLineId,
          amountCents: 5000,
          reason: 'Financier returned a partial remittance.',
          reversedBy: 'treasury.bank.reconciler',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        assert.equal(reversal.remainingUnreversedCents, 7500);
        const reversalReplayRequest = treasury.reverseProviderRemittance({
          allocationId: 'treasury-allocation-integration-001',
          statementLineId: returnLine.statementLineId,
          amountCents: 5000,
          reason: 'Financier returned a partial remittance.',
          reversedBy: 'treasury.bank.reconciler',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        assert.equal(reversalReplayRequest.idempotentReplay, true);
        assert.equal(treasuryDb.prepare('SELECT COUNT(*) AS n FROM treasury_payment_reversals').get().n, 1);
        const reversalDelivery = await dispatchTreasuryRemittanceOutbox(treasuryDb, {
          leasingBaseUrl: base,
          nowProvider: () => new Date('2026-12-20T12:00:00.000Z'),
          fetchImpl: forwardToLeasing,
        });
        assert.equal(reversalDelivery.posted, 1);
        const reversalHistoryResponse = await fetch(
          `${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-reversal-events`,
          { headers: userHeaders }
        );
        assert.equal(reversalHistoryResponse.status, 200);
        const reversalHistory = (await reversalHistoryResponse.json()).events;
        assert.equal(reversalHistory.length, 1);
        assert.equal(reversalHistory[0].original_event_id, outboxRow.leasing_event_id);
        assert.equal(reversalHistory[0].amount_cents, 5000);
        assert.equal(reversalHistory[0].books_ledger_event_id, 1702);
        assert.equal(reversalHistory[0].journal_entry_id, 1802);

        const returnedAgain = treasury.recordTransaction({
          accountId: account.id, txnType: 'RECEIPT', amountCents: 7500,
          postedDate: '2026-12-21', valueDate: '2026-12-21',
          clearingStatus: 'PENDING', externalRef: 'BANK-RETURN-002',
          counterpartyName: 'Vehicle Financier', description: 'Final provider return',
        });
        const finalReturnImport = treasury.importStatementCsv({
          accountId: account.id,
          importedBy: 'treasury.bank.reconciler',
          csvText: [
            'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
            'BANK-RETURN-002,2026-12-21,2026-12-21,7500,AUD,RECEIPT,"Vehicle Financier","Final provider return"',
          ].join('\n'),
        });
        const finalReturnLine = treasury.listStatementLines({ importId: finalReturnImport.importId })[0];
        assert.throws(
          () => treasury.reverseProviderRemittance({
            allocationId: 'treasury-allocation-integration-001',
            statementLineId: finalReturnLine.statementLineId,
            amountCents: 8000,
            reason: 'Attempted over-reversal.',
            reversedBy: 'treasury.bank.reconciler',
            entityId: 'entity-1',
            ledgerId: 1,
          }),
          (err) => err.code === 'REMITTANCE_REVERSAL_OVER_ALLOCATED'
        );
        treasuryDb.prepare(`
          UPDATE treasury_transactions
          SET reconciliation_status = 'POSTED', books_ledger_event_id = 1703, journal_entry_id = 1803
          WHERE id = ?
        `).run(returnedAgain.transactionId);
        const finalReversal = treasury.reverseProviderRemittance({
          allocationId: 'treasury-allocation-integration-001',
          statementLineId: finalReturnLine.statementLineId,
          amountCents: 7500,
          reason: 'Financier returned the remaining remittance.',
          reversedBy: 'treasury.bank.reconciler',
          entityId: 'entity-1',
          ledgerId: 1,
        });
        assert.equal(finalReversal.remainingUnreversedCents, 0);
        const finalReversalDelivery = await dispatchTreasuryRemittanceOutbox(treasuryDb, {
          leasingBaseUrl: base,
          nowProvider: () => new Date('2026-12-21T12:00:00.000Z'),
          fetchImpl: forwardToLeasing,
        });
        assert.equal(finalReversalDelivery.posted, 1);
        assert.equal(treasuryDb.prepare('SELECT status FROM treasury_payment_allocations').get().status, 'REVERSED');
        const finalReversalReplay = treasury.reverseProviderRemittance({
          allocationId: 'treasury-allocation-integration-001',
          statementLineId: finalReturnLine.statementLineId,
          amountCents: 7500,
          reason: 'Financier returned the remaining remittance.',
          reversedBy: 'treasury.bank.reconciler', entityId: 'entity-1', ledgerId: 1,
        });
        assert.equal(finalReversalReplay.idempotentReplay, true);
        const allReversals = await fetch(
          `${base}/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-reversal-events`,
          { headers: userHeaders }
        );
        assert.equal((await allReversals.json()).events.reduce((sum, event) => sum + Number(event.amount_cents), 0), 12500);
        assert.equal(treasuryDb.prepare('SELECT COUNT(*) AS n FROM treasury_payment_reversals').get().n, 2);
        const reversalBooksIds = treasuryDb.prepare('SELECT books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_payment_reversals ORDER BY id').all()
          .map((row) => ({ ...row }));
        assert.deepEqual(reversalBooksIds, [{ booksLedgerEventId: 1702, journalEntryId: 1802 }, { booksLedgerEventId: 1703, journalEntryId: 1803 }]);
      } finally {
        treasuryDb.close();
      }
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
