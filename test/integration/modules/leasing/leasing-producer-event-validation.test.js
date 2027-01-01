import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import {
  ALLOWED_LEASING_PRODUCER_EVENT_TYPES,
  assertValidLeasingProducerEvent,
} from '../../../../apps/leasing/event-contract.js';

test('#1118 AC-03.1/AC-04.1: mounted Leasing route rejects unknown/malformed/protected events before outbox persistence and accepts canonical legacy events', async (t) => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'corp-book',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'admin.user', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    app.closeAll?.();
  });
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Book': 'corp-book' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  const created = await post('/api/v1/contracts', {
    role: 'LESSOR', leaseType: 'finance', title: 'Validation Contract', counterpartyName: 'Validation Counterparty',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const contractId = created.body.contract.id;
  const outboxCount = async () => {
    const res = await fetch(`${base}/api/v1/contracts/${contractId}/events`, { headers: { 'X-Test-Book': 'corp-book' } });
    const body = await res.json();
    return body.events.length;
  };
  const before = await outboxCount();

  const unknown = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'lease.unknown', amountCents: 1000, effectiveDate: '2026-12-15' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, 'LEASING_EVENT_TYPE_UNKNOWN');

  const receiverOnly = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'LEASE_RENT_BILLED', amountCents: 1000, effectiveDate: '2026-12-15' });
  assert.equal(receiverOnly.status, 400);
  assert.equal(receiverOnly.body.error.code, 'LEASING_EVENT_TYPE_UNKNOWN');

  const missingAmount = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'lease.schedule_posted', effectiveDate: '2026-12-15' });
  assert.equal(missingAmount.status, 400);

  const badDate = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-02-30' });
  assert.equal(badDate.status, 400);
  assert.equal(badDate.body.error.code, 'LEASING_EVENT_DATE_INVALID');

  const protectedEntity = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-12-15', payload: { entityId: 'other-entity' },
  });
  assert.equal(protectedEntity.status, 400);
  assert.equal(protectedEntity.body.error.code, 'LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN');

  const protectedRole = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-12-15', payload: { role: 'LESSEE' },
  });
  assert.equal(protectedRole.status, 400);
  assert.equal(protectedRole.body.error.code, 'LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN');

  const unknownField = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-12-15', payload: { unexpectedField: 1 },
  });
  assert.equal(unknownField.status, 400);
  assert.equal(unknownField.body.error.code, 'LEASING_EVENT_SCHEMA_INVALID');

  const journalLines = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-12-15', payload: { journalLines: [{ debit: 1000 }] },
  });
  assert.equal(journalLines.status, 400);
  assert.equal(journalLines.body.error.code, 'LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN');

  const invalidAccount = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 1000, effectiveDate: '2026-12-15', debitAccountId: 0,
  });
  assert.equal(invalidAccount.status, 400);

  // No rejected attempt persisted an outbox row.
  assert.equal(await outboxCount(), before);

  const accepted = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'lease.accepted', amountCents: 1000, effectiveDate: '2026-12-15' });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  const duplicateAccepted = await post(`/api/v1/contracts/${contractId}/events`, { eventType: 'lease.accepted', amountCents: 1000, effectiveDate: '2026-12-15' });
  assert.equal(duplicateAccepted.status, 409);
  assert.equal(duplicateAccepted.body.error.code, 'LEASING_EVENT_STATUS_TRANSITION_INVALID');

  const valid = await post(`/api/v1/contracts/${contractId}/events`, {
    eventType: 'lease.schedule_posted', amountCents: 250000, effectiveDate: '2026-12-16', description: 'Validated Lease schedule',
  });
  assert.equal(valid.status, 201, JSON.stringify(valid.body));
  assert.ok(valid.body.outboxEventId > 0);
  assert.equal(await outboxCount(), before + 2, 'only the accepted and valid canonical events persist');

  // Fixed uppercase/Novated contracts are also subject to the same canonical producer schema gate.
  assert.ok(ALLOWED_LEASING_PRODUCER_EVENT_TYPES.includes('LEASE_NOVATED_OPENING_RECORDED'));
  assert.throws(() => assertValidLeasingProducerEvent({
    eventType: 'LEASE_NOVATED_OPENING_REVERSED', effectiveDate: '2026-12-16', payload: { profileId: 1, openingVersion: 1 }, reason: 'missing',
  }), (err) => err.code === 'LEASING_EVENT_SCHEMA_INVALID');
  assert.throws(() => assertValidLeasingProducerEvent({
    eventType: 'LEASE_LIABILITY_RECLASSIFIED', effectiveDate: '2026-12-16',
    payload: { asOfDate: '2026-12-16', autoReverseDate: '2026-12-17', amountCents: 1000, totalCarryingCents: 2000, totalCurrentCents: 1000, totalNonCurrentCents: 1000, contractCount: 1 },
  }), (err) => err.code === 'LEASING_EVENT_SCHEMA_INVALID');
  // Correct shape is accepted (positive control).
  const validUpper = assertValidLeasingProducerEvent({
    eventType: 'LEASE_LIABILITY_RECLASSIFIED', effectiveDate: '2026-12-16',
    payload: { asOfDate: '2026-12-16', autoReverseDate: '2026-12-17', amountCents: 1000, totalCarryingCents: 2000, totalCurrentCents: 1000, totalNonCurrentCents: 1000, contractCount: 1, journalLinesSpec: [{ role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: 1000 }, { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: 1000 }] },
  });
  assert.equal(validUpper.eventType, 'LEASE_LIABILITY_RECLASSIFIED');
});
