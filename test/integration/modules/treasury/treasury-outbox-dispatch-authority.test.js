import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTreasuryApp } from '../../../../apps/treasury/app.js';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../../apps/treasury/service.js';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { employeeVehicleEventSignatureKey } from '../../../../apps/leasing/employee-vehicle-event-contracts.js';
import { CAPABILITY_REGISTRY } from '../../../../src/models/auth/permission-graph.js';
import { SUBROLE_REGISTRY } from '../../../../src/models/auth/subrole-registry.js';
import {
  createOutboxAuthorityHarness,
  postJson,
  AUTHORITATIVE_MODULE_GUID,
  SPOOFED_MODULE_GUID,
  TENANT_ERP_GUID,
} from '../../../helpers/outbox-dispatch-authority.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signModuleDispatchHeader,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
} from '../../../../packages/shared-config/index.js';

test('#1107 AC-02.1: Treasury owns separate backend-only outbox and remittance release capabilities and subroles', () => {
  for (const [capability, subroleKey] of [
    ['treasury:outbox:release', 'treasury:outbox:releaser'],
    ['treasury:remittance:release', 'treasury:remittance:releaser'],
  ]) {
    const node = CAPABILITY_REGISTRY[capability];
    assert.ok(node, `${capability} must be registered`);
    assert.equal(node.kind, 'approve');
    assert.equal(node.controlRole, 'releaser');
    assert.equal(node.backendOnly, true);
    assert.deepEqual(node.sodConflicts, []);
    const resource = capability.split(':')[1];
    const subrole = SUBROLE_REGISTRY[subroleKey];
    assert.ok(subrole, `${subroleKey} must be generated`);
    assert.deepEqual(
      [...subrole.capabilities].sort(),
      [`treasury:${resource}:lookup`, `treasury:${resource}:read`, capability].sort()
    );
    const otherOwners = Object.entries(SUBROLE_REGISTRY)
      .filter(([key, value]) => key !== subroleKey && value.capabilities.includes(capability))
      .map(([key]) => key);
    assert.deepEqual(otherOwners, []);
    assert.equal(subrole.capabilities.includes('treasury:transfer:release'), false);
  }
  assert.equal(
    SUBROLE_REGISTRY['treasury:outbox:releaser'].capabilities.includes('treasury:remittance:release'),
    false
  );
  assert.equal(
    SUBROLE_REGISTRY['treasury:remittance:releaser'].capabilities.includes('treasury:outbox:release'),
    false
  );
});

test('#1107 AC-03.1: mounted Treasury Books outbox dispatch enforces subrole, scope and server-derived producer identity', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-treasury-1107-books-'));
  const harness = await createOutboxAuthorityHarness({
    createApp: createTreasuryApp,
    moduleType: 'treasury',
    dataDir,
  });
  t.after(() => harness.close());

  const dbPath = path.join(dataDir, 'apps', 'treasury', 'default.db');
  const db = openTreasuryDatabase(dbPath);
  try {
    const service = createTreasuryService(db);
    const account = service.createAccount({
      bookId: TENANT_ERP_GUID,
      name: 'Treasury Books Authority Account',
      accountType: 'OPERATING_TRANSACTION',
      currency: 'AUD',
    });
    service.recordTransaction({
      accountId: account.id,
      txnType: 'FEE',
      amountCents: -2500,
      postedDate: '2027-01-02',
      valueDate: '2027-01-02',
      clearingStatus: 'CLEARED',
      allowCleared: true,
      emitOutboxEvent: true,
      entityId: TENANT_ERP_GUID,
      ledgerId: 1,
      description: 'Treasury authority test fee',
    });
  } finally {
    db.close();
  }

  const releaser = ['treasury:outbox:release'];
  harness.setState({ authenticated: false, capabilities: [], ledgerId: 1 });
  assert.equal((await postJson(harness.dispatchUrl)).status, 401);

  harness.setState({ authenticated: true, capabilities: ['treasury:transfer:release'], ledgerId: 1 });
  const businessOnly = await postJson(harness.dispatchUrl);
  assert.equal(businessOnly.status, 403);
  assert.equal(businessOnly.data.code, 'MISSING_SUBROLE');

  harness.setState({ capabilities: releaser, ledgerId: null });
  const missingLedger = await postJson(harness.dispatchUrl);
  assert.equal(missingLedger.status, 403);
  assert.equal(missingLedger.data.code, 'TREASURY_LEDGER_CONTEXT_REQUIRED');

  harness.setState({ capabilities: [], ledgerId: 1 });
  assert.equal((await postJson(harness.dispatchUrl)).status, 403);

  harness.setState({ capabilities: releaser, ledgerId: 1 });
  const headerSpoof = await postJson(harness.dispatchUrl, {
    headers: { 'X-Module-Guid': SPOOFED_MODULE_GUID },
  });
  assert.equal(headerSpoof.status, 403);
  assert.equal(headerSpoof.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');

  const bodySpoof = await postJson(harness.dispatchUrl, {
    body: { moduleGuid: SPOOFED_MODULE_GUID },
  });
  assert.equal(bodySpoof.status, 403);
  assert.equal(bodySpoof.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');

  const untrustedUrl = await postJson(harness.dispatchUrl, {
    body: { erpBooksBaseUrl: 'http://169.254.169.254/latest/meta-data' },
  });
  assert.equal(untrustedUrl.status, 400);
  assert.equal(untrustedUrl.data.error.code, 'UNTRUSTED_SERVICE_URL');

  const wrongEntity = await postJson(harness.dispatchUrl, {
    headers: { 'X-Entity-Id': 'other-entity' },
  });
  assert.equal(wrongEntity.status, 200);
  assert.equal(wrongEntity.data.postedCount, 0);
  assert.equal(harness.booksRequests.length, 0);

  const dispatched = await postJson(harness.dispatchUrl, {
    headers: { Authorization: 'Bearer treasury-releaser-token' },
  });
  assert.equal(dispatched.status, 200, JSON.stringify(dispatched.data));
  assert.equal(dispatched.data.postedCount, 1);
  assert.equal(harness.booksRequests.length, 1);

  const delivery = harness.booksRequests[0];
  assert.equal(delivery.headers['x-module-guid'], AUTHORITATIVE_MODULE_GUID);
  assert.equal(delivery.body.sourceModuleGuid, AUTHORITATIVE_MODULE_GUID);
  assert.equal(delivery.body.sourceSystem, 'entry.treasury');
  assert.equal(delivery.headers.authorization, 'Bearer treasury-releaser-token');
  assert.equal(verifyModuleDispatchHeader(delivery.headers['x-entry-module-auth'], {
    moduleKey: 'entry.treasury',
    moduleGuid: AUTHORITATIVE_MODULE_GUID,
    idempotencyKey: delivery.headers['idempotency-key'],
  }), true);
  const envelopeCheck = verifyCrossModuleEnvelope(delivery.headers[CROSS_MODULE_ENVELOPE_HEADER.toLowerCase()], {
    expectedProducerModule: 'entry.treasury',
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedLedgerId: 1,
    expectedIdempotencyKey: delivery.headers['idempotency-key'],
  });
  assert.equal(envelopeCheck.valid, true, envelopeCheck.reason);
  assert.equal(envelopeCheck.envelope.producerGuid, AUTHORITATIVE_MODULE_GUID);
});

test('#1107 AC-03.2–AC-03.4: mounted Treasury remittance dispatch/replay authority and real Leasing receiver validation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-treasury-1107-remit-'));
  const priorLeasingUrl = process.env.ENTRY_LEASING_BASE_URL;
  let leasingExpectedGuid = AUTHORITATIVE_MODULE_GUID;

  const leasingApp = createStandaloneLeasingApp({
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
    resolveModuleGuid: () => leasingExpectedGuid,
  });
  const leasingHost = express();
  leasingHost.use('/leasing', leasingApp);
  const leasingServer = leasingHost.listen(0);
  await new Promise((resolve) => leasingServer.once('listening', resolve));
  const leasingOrigin = `http://127.0.0.1:${leasingServer.address().port}`;
  process.env.ENTRY_LEASING_BASE_URL = leasingOrigin;
  t.after(async () => {
    if (priorLeasingUrl === undefined) delete process.env.ENTRY_LEASING_BASE_URL;
    else process.env.ENTRY_LEASING_BASE_URL = priorLeasingUrl;
    leasingServer.closeAllConnections?.();
    await new Promise((resolve) => leasingServer.close(resolve));
  });

  const leasingHeaders = {
    'Content-Type': 'application/json',
    'X-Test-User': 'nov.eve',
    'X-Test-Book': 'corp-book',
    'X-Entity-Id': 'entity-1',
    'X-Ledger-Id': '1',
  };
  const leasingPost = (urlPath, body, actor = 'nov.eve') => fetch(`${leasingOrigin}/leasing${urlPath}`, {
    method: 'POST',
    headers: { ...leasingHeaders, 'X-Test-User': actor },
    body: JSON.stringify(body),
  });
  const roleRes = await leasingPost('/api/v1/roles', {
    bookId: 'corp-book', userId: 'nov.eve', roleKey: 'NOVATED_PACKAGING_ADMIN',
  }, 'admin.user');
  assert.equal(roleRes.status, 201);
  const profileRes = await leasingPost('/api/v1/novated-packaging-profiles', {
    employeeName: 'Alex Employee',
    employerName: 'Example Employer Pty Ltd',
    providerName: 'Packaging Provider Pty Ltd',
    accountReference: 'PACK-1107',
    payFrequency: 'FORTNIGHTLY',
  });
  assert.equal(profileRes.status, 201);
  const { profile } = await profileRes.json();
  const deedRes = await leasingPost(`/api/v1/novated-packaging-profiles/${profile.id}/deeds`, {
    vehicleLabel: 'Vehicle 1107',
    financierName: 'Vehicle Financier',
    financierReference: 'FIN-VEH-1107',
    legacyContractRef: 'VEH-1107',
    employeeRef: 'EMP-1107',
    employerEntityId: 'Example Employer Pty Ltd',
    packagingProviderEntityId: 'Packaging Provider Pty Ltd',
    deedStartDate: '2026-01-01',
    deedEndDate: '2028-12-31',
    monthlyLeaseNetCents: 90000,
    fbtBaseCostCents: 4500000,
    legalWrapperType: 'FULL_NOVATION',
  });
  assert.equal(deedRes.status, 201);
  const { deed } = await deedRes.json();
  const agreementRes = await fetch(
    `${leasingOrigin}/leasing/api/v1/novated-deeds/${deed.id}/employee-vehicle-agreement`,
    { headers: leasingHeaders }
  );
  assert.equal(agreementRes.status, 200);
  const { agreement } = await agreementRes.json();

  const dataDir = path.join(tmpDir, 'treasury-data');
  const treasuryDbPath = path.join(dataDir, 'apps', 'treasury', 'default.db');
  fs.mkdirSync(path.dirname(treasuryDbPath), { recursive: true });
  const seededDb = openTreasuryDatabase(treasuryDbPath);
  try {
    const svc = createTreasuryService(seededDb);
    const account = svc.createAccount({ name: 'Provider Settlement Account', currency: 'AUD' });
    const payment = svc.initiatePayment({
      sourceAccountId: account.id,
      beneficiaryName: 'Vehicle Financier',
      beneficiaryRef: 'FIN-VEH-1107',
      amountCents: 12500,
      currency: 'AUD',
      requestedValueDate: '2027-01-02',
      initiatedBy: 'treasury.maker',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    svc.allocatePayment({
      paymentId: payment.id,
      allocationId: 'treasury-allocation-1107',
      entityId: 'entity-1',
      ledgerId: 1,
      agreementId: agreement.agreement_id,
      profileId: profile.id,
      deedId: deed.id,
      componentType: 'LEASE_PAYMENT',
      amountCents: 12500,
      currency: 'AUD',
      providerName: 'Vehicle Financier',
      providerReference: 'FIN-VEH-1107',
      invoiceReference: 'FIN-INV-1107',
      effectiveDate: '2027-01-02',
      sourceReference: 'FIN-INV-1107',
      evidence: { invoiceDocument: 'FIN-INV-DOC-1107', invoiceDigest: 'b'.repeat(64) },
      createdBy: 'treasury.maker',
    });
    svc.approvePayment({
      paymentId: payment.id,
      approverId: 'treasury.checker',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    svc.releasePayment({
      paymentId: payment.id,
      releasedBy: 'treasury.releaser',
      releaseReference: 'BANK-REMIT-1107',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    const pendingPayment = svc.recordTransaction({
      accountId: account.id,
      txnType: 'PAYMENT',
      amountCents: -12500,
      postedDate: '2027-01-02',
      valueDate: '2027-01-02',
      clearingStatus: 'PENDING',
      externalRef: 'BANK-REMIT-1107',
      counterpartyName: 'Vehicle Financier',
      description: 'Verified provider remittance',
    });
    const bankImport = svc.importStatementCsv({
      accountId: account.id,
      importedBy: 'treasury.bank.reconciler',
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        'BANK-REMIT-1107,2027-01-02,2027-01-02,-12500,AUD,PAYMENT,"Vehicle Financier","Verified provider remittance"',
      ].join('\n'),
    });
    const bankLine = svc.listStatementLines({ importId: bankImport.importId })[0];
    seededDb.prepare(`
      UPDATE treasury_transactions
      SET reconciliation_status = 'POSTED', books_ledger_event_id = 1701, journal_entry_id = 1801
      WHERE id = ?
    `).run(pendingPayment.transactionId);
    const settlement = svc.settleProviderRemittance({
      paymentId: payment.id,
      statementLineId: bankLine.statementLineId,
      settledBy: 'treasury.bank.reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    assert.equal(settlement.allocations.length, 1);
  } finally {
    seededDb.close();
  }

  const harness = await createOutboxAuthorityHarness({
    createApp: createTreasuryApp,
    moduleType: 'treasury',
    dataDir,
    initial: { capabilities: ['treasury:remittance:release'], ledgerId: 1 },
  });
  t.after(() => harness.close());

  const dispatchUrl = `${harness.origin}/api/v1/remittance-outbox/dispatch`;
  const searchDb = openTreasuryDatabase(treasuryDbPath);
  let envelope;
  try {
    const row = searchDb.prepare(
      "SELECT id, idempotency_key, source_event_id, entity_id, payload_json FROM treasury_remittance_outbox WHERE event_type = 'PROVIDER_REMITTANCE_ACKNOWLEDGED'"
    ).get();
    assert.ok(row);
    envelope = JSON.parse(row.payload_json);
  } finally {
    searchDb.close();
  }
  const signatureKey = employeeVehicleEventSignatureKey(envelope, { entityId: 'entity-1', ledgerId: 1 });
  const receiverUrl = `${leasingOrigin}/leasing/api/v1/employee-vehicle/provider-remittance-events`;
  const signedEnvelopeHeaders = (overrides = {}) => ({
    'Content-Type': 'application/json',
    'Idempotency-Key': overrides.idempotencyKey || envelope.idempotencyKey,
    'X-Entity-Id': overrides.entityId || 'entity-1',
    'X-Ledger-Id': overrides.ledgerId || '1',
    'X-Module-Guid': overrides.moduleGuid ?? AUTHORITATIVE_MODULE_GUID,
    'X-Entry-Module-Auth': overrides.auth || signModuleDispatchHeader({
      moduleKey: 'entry.treasury',
      moduleGuid: overrides.moduleGuid ?? AUTHORITATIVE_MODULE_GUID,
      idempotencyKey: signatureKey,
    }),
  });

  const noSignature = await fetch(receiverUrl, {
    method: 'POST',
    headers: { ...signedEnvelopeHeaders(), 'X-Entry-Module-Auth': '' },
    body: JSON.stringify(envelope),
  });
  assert.equal(noSignature.status, 403);

  const wrongGuid = await fetch(receiverUrl, {
    method: 'POST',
    headers: signedEnvelopeHeaders({ moduleGuid: SPOOFED_MODULE_GUID }),
    body: JSON.stringify(envelope),
  });
  assert.equal(wrongGuid.status, 403);
  assert.equal((await wrongGuid.json()).code, 'UNTRUSTED_EVENT_PRODUCER');

  const tamperedPayload = { ...envelope, payload: { ...envelope.payload, amountCents: 99999 } };
  const tampered = await fetch(receiverUrl, {
    method: 'POST',
    headers: signedEnvelopeHeaders(),
    body: JSON.stringify(tamperedPayload),
  });
  assert.equal(tampered.status, 403);

  const scopeTamper = await fetch(receiverUrl, {
    method: 'POST',
    headers: signedEnvelopeHeaders({ entityId: 'other-entity' }),
    body: JSON.stringify(envelope),
  });
  assert.equal(scopeTamper.status, 403);

  // Treasury remittance route authority negatives.
  harness.setState({ authenticated: false, capabilities: [], ledgerId: 1 });
  assert.equal((await postJson(dispatchUrl, { headers: { 'X-Entity-Id': 'entity-1' } })).status, 401);

  harness.setState({ authenticated: true, capabilities: ['treasury:transfer:release'], ledgerId: 1 });
  const businessOnly = await postJson(dispatchUrl, { headers: { 'X-Entity-Id': 'entity-1' } });
  assert.equal(businessOnly.status, 403);
  assert.equal(businessOnly.data.code, 'MISSING_SUBROLE');

  harness.setState({ capabilities: ['treasury:remittance:release'], ledgerId: null });
  const missingLedger = await postJson(dispatchUrl, { headers: { 'X-Entity-Id': 'entity-1' } });
  assert.equal(missingLedger.status, 403);
  assert.equal(missingLedger.data.code, 'TREASURY_LEDGER_CONTEXT_REQUIRED');

  harness.setState({ capabilities: ['treasury:remittance:release'], ledgerId: 1 });
  const spoofedGuid = await postJson(dispatchUrl, {
    headers: { 'X-Entity-Id': 'entity-1', 'X-Module-Guid': SPOOFED_MODULE_GUID },
  });
  assert.equal(spoofedGuid.status, 403);
  assert.equal(spoofedGuid.data.code, 'PRODUCER_MODULE_GUID_SPOOFING_REJECTED');

  const untrustedLeasing = await postJson(dispatchUrl, {
    headers: { 'X-Entity-Id': 'entity-1' },
    body: { leasingBaseUrl: 'http://169.254.169.254/latest/meta-data' },
  });
  assert.equal(untrustedLeasing.status, 400);
  assert.equal(untrustedLeasing.data.error.code, 'UNTRUSTED_SERVICE_URL');

  const wrongScope = await postJson(dispatchUrl, { headers: { 'X-Entity-Id': 'other-entity' } });
  assert.equal(wrongScope.status, 200);
  assert.equal(wrongScope.data.posted, 0);

  // Replay route requires the dedicated remittance release capability.
  const replayUrl = `${harness.origin}/api/v1/remittance-outbox/1/replay`;
  harness.setState({ authenticated: true, capabilities: ['treasury:outbox:release'], ledgerId: 1 });
  const replayWrongCapability = await postJson(replayUrl, {
    headers: { 'X-Entity-Id': 'entity-1' },
    body: { reason: 'Wrong capability replay attempt' },
  });
  assert.equal(replayWrongCapability.status, 403);

  harness.setState({ capabilities: ['treasury:remittance:release'], ledgerId: 1 });
  const dispatched = await postJson(dispatchUrl, {
    headers: { 'X-Entity-Id': 'entity-1', Authorization: 'Bearer treasury-remittance-releaser' },
  });
  assert.equal(dispatched.status, 200, JSON.stringify(dispatched.data));
  assert.equal(dispatched.data.posted, 1);
  assert.equal(harness.booksRequests.length, 0, 'remittance delivery must not use the Books receiver');

  const outboxDb = openTreasuryDatabase(treasuryDbPath);
  try {
    const firstRow = outboxDb.prepare(
      "SELECT status, leasing_event_id, response_json FROM treasury_remittance_outbox WHERE event_type = 'PROVIDER_REMITTANCE_ACKNOWLEDGED'"
    ).get();
    assert.equal(firstRow.status, 'posted');
    assert.ok(firstRow.leasing_event_id);
    const allocation = outboxDb.prepare('SELECT status, leasing_event_id FROM treasury_payment_allocations').get();
    assert.equal(allocation.status, 'ACKNOWLEDGED');
    assert.equal(allocation.leasing_event_id, firstRow.leasing_event_id);

    // Idempotent receiver replay leaves one Leasing inbox event.
    const replayReceiver = await fetch(receiverUrl, {
      method: 'POST',
      headers: signedEnvelopeHeaders(),
      body: JSON.stringify(envelope),
    });
    assert.equal(replayReceiver.status, 200);
    assert.equal((await replayReceiver.json()).replayed, true);
    const eventsRes = await fetch(
      `${leasingOrigin}/leasing/api/v1/employee-vehicle-agreements/${agreement.agreement_id}/provider-remittance-events`,
      { headers: leasingHeaders }
    );
    const eventsBody = await eventsRes.json();
    assert.equal(eventsBody.events.filter((e) => e.event_id === firstRow.leasing_event_id).length, 1);

    // Permanent receiver rejection dead-letters, and manual replay restores pending.
    const envelope2 = {
      ...envelope,
      eventId: 'provider-remittance-event-1107-002',
      idempotencyKey: 'entry.treasury:provider-remittance:1107-002',
      payload: { ...envelope.payload },
    };
    outboxDb.prepare(`
      INSERT INTO treasury_remittance_outbox
        (idempotency_key, source_event_id, event_type, aggregate_id, entity_id, ledger_id,
         effective_date, external_ref, description, payload_json, status)
      VALUES (?, ?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', 1, 'entity-1', 1, '2027-01-02', 'FIN-INV-1107', ?, ?, 'pending')
    `).run(
      envelope2.idempotencyKey,
      envelope2.eventId,
      'Permanent rejection authority test',
      JSON.stringify(envelope2)
    );
    const secondId = Number(outboxDb.prepare(
      "SELECT id FROM treasury_remittance_outbox WHERE source_event_id = 'provider-remittance-event-1107-002'"
    ).get().id);
    leasingExpectedGuid = SPOOFED_MODULE_GUID;
    const permanent = await postJson(dispatchUrl, { headers: { 'X-Entity-Id': 'entity-1' } });
    assert.equal(permanent.status, 200, JSON.stringify(permanent.data));
    const secondRow = outboxDb.prepare('SELECT status FROM treasury_remittance_outbox WHERE id = ?').get(secondId);
    assert.equal(secondRow.status, 'dead_letter');
    leasingExpectedGuid = AUTHORITATIVE_MODULE_GUID;

    const replayResponse = await postJson(`${harness.origin}/api/v1/remittance-outbox/${secondId}/replay`, {
      headers: { 'X-Entity-Id': 'entity-1' },
      body: { reason: 'Restore delivery after module registration repair' },
    });
    assert.equal(replayResponse.status, 202, JSON.stringify(replayResponse.data));
    assert.equal(replayResponse.data.replay.status, 'pending');
    const replayedRow = outboxDb.prepare('SELECT status, replay_count FROM treasury_remittance_outbox WHERE id = ?').get(secondId);
    assert.equal(replayedRow.status, 'pending');
    assert.equal(Number(replayedRow.replay_count), 1);
  } finally {
    outboxDb.close();
  }
});
