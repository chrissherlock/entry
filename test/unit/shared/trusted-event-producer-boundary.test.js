import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_LEDGER_EVENT_TYPES, resolveEventNamespaceOwner, assertNoArbitraryEventLines, assertTrustedEventProducer } from '../../../src/models/accounting/ledger-events.js';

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

test('Books recognizes the Receivables event namespace as a privileged first-party producer', () => {
  for (const eventType of [
    'AR_INVOICE_POSTED',
    'AR_CREDIT_MEMO_POSTED',
    'AR_CASH_RECEIVED',
    'AR_CASH_APPLIED',
    'AR_BAD_DEBT_PROVISION',
    'AR_WRITE_OFF',
  ]) {
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(eventType), `Missing supported event ${eventType}`);
    assert.equal(resolveEventNamespaceOwner(eventType), 'entry.books.ar');
    assert.doesNotThrow(() => assertTrustedEventProducer({
      sourceSystem: 'entry.books.ar',
      eventType,
      verifiedModuleProducer: true,
    }));
  }

  assert.throws(
    () => assertTrustedEventProducer({
      sourceSystem: 'entry.books.ar',
      eventType: 'AR_INVOICE_POSTED',
      verifiedModuleProducer: false,
    }),
    (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );

  assert.throws(
    () => assertTrustedEventProducer({
      sourceSystem: 'entry.books.ap',
      eventType: 'AR_INVOICE_POSTED',
      verifiedModuleProducer: true,
    }),
    (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );
});
