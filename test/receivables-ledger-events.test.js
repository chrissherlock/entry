import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORTED_LEDGER_EVENT_TYPES,
  resolveEventNamespaceOwner,
  assertTrustedEventProducer,
} from '../src/models/accounting/ledger-events.js';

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
      actor: { username: 'receivables.worker' },
    }));
  }

  assert.throws(
    () => assertTrustedEventProducer({
      sourceSystem: 'entry.books.ap',
      eventType: 'AR_INVOICE_POSTED',
      actor: { username: 'payables.worker' },
    }),
    (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER'
  );
});
