import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNoArbitraryEventLines, assertTrustedEventProducer } from '../../../src/models/accounting/ledger-events.js';

test('#219: a signed module producer, not the initiating actor, authorises privileged events', () => {
  assert.throws(
    () => assertTrustedEventProducer({
      sourceSystem: 'entry.lease',
      eventType: 'LEASE_COMMENCED',
      verifiedModuleProducer: false,
    }),
    (err) => err.status === 403 && err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );

  // An integration identity may initiate an authorised module workflow. It is
  // the signed first-party module, not the initiating actor, that publishes.
  assert.doesNotThrow(() => assertTrustedEventProducer({
    sourceSystem: 'entry.lease',
    eventType: 'LEASE_COMMENCED',
    verifiedModuleProducer: true,
  }));
});

test('#67: Cross-module producer spoofing and unknown external sourceSystem are blocked on privileged events', () => {
  assert.throws(
    () =>
      assertTrustedEventProducer({
        sourceSystem: 'entry.loan',
        eventType: 'LEASE_COMMENCED',
        verifiedModuleProducer: true,
      }),
    (err) => err.status === 403 && err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );

  assert.throws(
    () =>
      assertTrustedEventProducer({
        sourceSystem: 'external',
        eventType: 'lease.commenced',
        verifiedModuleProducer: true,
      }),
    (err) => err.status === 403 && err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );

  // Trusted first-party producer passes
  assert.doesNotThrow(() =>
    assertTrustedEventProducer({
      sourceSystem: 'erp.leasing',
      eventType: 'LEASE_COMMENCED',
      verifiedModuleProducer: true,
    })
  );
});

test('Caller-supplied event payloads cannot contain arbitrary journal lines', () => {
  assert.throws(
    () => assertNoArbitraryEventLines('LEASE_COMMENCED', {
      amountCents: 10000,
      journalLines: [{ accountId: 1, debit: 100, credit: 0 }],
    }),
    (err) => err.status === 400 && err.code === 'ARBITRARY_POSTING_LINES_FORBIDDEN'
  );
});
