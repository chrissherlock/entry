import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createAccountingCommands } from '../../../src/models/accounting/commands.js';

function setupBooks(t) {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.test', password: 'AdminPassword123!' },
  });
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    db.close();
  };
  t.after(cleanup);
  const ledger = createLedger(db);
  const eventsSvc = createLedgerEventsService(db, ledger);
  const commandsSvc = createAccountingCommands(db, { ledger });
  return { db, ledger, eventsSvc, commandsSvc, cleanup };
}

test('#67: Arbitrary raw posting lines are rejected on both ledger-events and ordinary accounting commands', (t) => {
  const { db, commandsSvc, cleanup } = setupBooks(t);
  try {
    assert.throws(
      () =>
        commandsSvc.executeCommand(
          {
            commandType: 'invoice.issue',
            sourceSystem: 'ext:crm',
            externalReference: 'INV-RAW-1',
            payload: {
              customerId: 1,
              invoiceNumber: 'INV-RAW-1',
              invoiceDate: '2026-07-10',
              dueDate: '2026-07-24',
              journalLines: [{ accountId: 1, debit: '100', credit: '0' }],
              lines: [{ description: 'Item', quantity: 1, unitPrice: '100' }],
            },
          },
          1,
          { id: 1, username: 'int:crm', permissions: ['journal.create'] }
        ),
      /does not accept arbitrary posting lines/i
    );

    // Stock operations now enter through Entry.Stock; Books no longer accepts the old operational command.
    assert.throws(
      () =>
        commandsSvc.executeCommand(
          { commandType: 'inventory.event', payload: { eventType: 'purchase', itemId: 1 } },
          1,
          { id: 1, username: 'int:stock', permissions: ['journal.create'] }
        ),
      (err) => err.status === 400 && /Unsupported accounting command/.test(err.message)
    );
  } finally {
    cleanup();
  }
});

test('#67: Trusted event posting converges on Books validation, idempotency, period locks, and durable rejections', (t) => {
  const { db, ledger, eventsSvc, cleanup } = setupBooks(t);
  try {
    // 1. Rejected untrusted event is durably recorded in ledger_events_rejections
    assert.throws(
      () =>
        eventsSvc.processLedgerEvent({
          idempotencyKey: 'evt-untrusted-1',
          eventType: 'lease.commenced',
          sourceSystem: 'external',
          effectiveDate: '2026-07-15',
          externalRef: 'EXT-1',
          payload: { amountCents: 50000 },
          requestId: 'req-untrusted-1',
          actor: { id: 1, username: 'int:external-app' },
        }),
      (err) => err.status === 403 && err.code === 'UNTRUSTED_EVENT_PRODUCER'
    );

    const rejections = eventsSvc.listLedgerEventRejections({ requestId: 'req-untrusted-1' });
    assert.equal(rejections.length, 1);
    assert.equal(rejections[0].errorCode, 'UNTRUSTED_EVENT_PRODUCER');
    assert.equal(rejections[0].httpStatus, 403);

    const trustedActor = { id: 1, username: 'int:crm', isIntegration: true, permissions: [] };

    // 2. Trusted first-party producer posts cleanly & idempotency prevents duplicate journals
    const first = eventsSvc.processLedgerEvent({
      idempotencyKey: 'evt-lease-ok-1',
      eventType: 'lease.commenced',
      sourceSystem: 'erp.leasing',
      verifiedModuleProducer: true,
      effectiveDate: '2026-07-15',
      externalRef: 'LEASE-1',
      payload: { amountCents: 100000, role: 'LESSEE' },
      requestId: 'req-lease-ok-1',
      actor: trustedActor,
    });
    assert.equal(first.status, 'posted');
    assert.equal(first.idempotentReplay, false);

    const replay = eventsSvc.processLedgerEvent({
      idempotencyKey: 'evt-lease-ok-1',
      eventType: 'lease.commenced',
      sourceSystem: 'erp.leasing',
      verifiedModuleProducer: true,
      effectiveDate: '2026-07-15',
      externalRef: 'LEASE-1',
      payload: { amountCents: 100000, role: 'LESSEE' },
      requestId: 'req-lease-ok-2',
      actor: trustedActor,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, first.journalEntryId);

    // 3. Period lock convergence: locked period returns 423 PERIOD_LOCKED and records durable rejection
    ledger.setPeriodLock(1, { lockThroughDate: '2026-07-31' });
    assert.throws(
      () =>
        eventsSvc.processLedgerEvent({
          idempotencyKey: 'evt-lease-locked-1',
          eventType: 'lease.commenced',
          sourceSystem: 'erp.leasing',
          verifiedModuleProducer: true,
          effectiveDate: '2026-07-20',
          externalRef: 'LEASE-LOCKED',
          payload: { amountCents: 50000, role: 'LESSEE' },
          requestId: 'req-lease-locked-1',
          actor: trustedActor,
        }),
      (err) => err.status === 423 && err.code === 'PERIOD_LOCKED'
    );

    const lockedRejections = eventsSvc.listLedgerEventRejections({ requestId: 'req-lease-locked-1' });
    assert.equal(lockedRejections.length, 1);
    assert.equal(lockedRejections[0].errorCode, 'PERIOD_LOCKED');
    assert.equal(lockedRejections[0].httpStatus, 423);
  } finally {
    cleanup();
  }
});
