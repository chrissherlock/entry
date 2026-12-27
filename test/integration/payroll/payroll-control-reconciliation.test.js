import test from 'node:test';
import assert from 'node:assert/strict';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { buildPayrollControlBalanceReconciliation } from '../../../apps/payroll/app.js';

function insertRun(db, {
  ledgerId = 1,
  payDate = '2026-12-01',
  grossCents = 100000,
  journalEntryId = 101,
} = {}) {
  db.prepare(`
    INSERT INTO payroll_runs (
      ledger_id, pay_period_start, pay_period_end, pay_date, description,
      total_gross_cents, total_net_pay_cents, cash_account_id, wages_expense_account_id,
      journal_entry_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    ledgerId, '2026-11-16', '2026-11-30', payDate, 'Test payroll run',
    grossCents, grossCents, 1, 2, journalEntryId, '2026-12-01T00:00:00.000Z'
  );
}

test('Payroll reconciliation reports unavailable rather than fabricating a control-account balance', () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const result = buildPayrollControlBalanceReconciliation(db, {
      ledgerId: 1,
      asOfDate: '2026-12-22',
    });

    assert.equal(result.reconciliationStatus, 'UNAVAILABLE');
    assert.deepEqual(result.balances, []);
    assert.equal(Object.hasOwn(result, 'moduleGuid'), false);
    assert.equal(Object.hasOwn(result, 'controlAccountRole'), false);
    assert.equal(result.operationalSummary.persistedRunCount, 0);
    assert.equal(result.operationalSummary.journalLinkedRunCount, 0);
    assert.equal(result.operationalSummary.missingJournalIdentityRunCount, 0);
    assert.equal(result.operationalSummary.grossPayrollCents, 0);
    assert.equal(result.operationalSummary.pendingBooksPostingOperationCount, 0);
    assert.equal(result.operationalSummary.unresolvedLeasingAcknowledgementCount, 0);
    assert.equal(result.scope.currency, null);
    assert.equal(result.scope.entityId, null);
  } finally {
    db.close();
  }
});

test('Payroll operational summary counts only persisted runs in the requested ledger and as-of date', () => {
  const db = openPayrollDatabase(':memory:');
  try {
    insertRun(db, { ledgerId: 1, payDate: '2026-12-01', grossCents: 120000, journalEntryId: 101 });
    insertRun(db, { ledgerId: 1, payDate: '2026-12-10', grossCents: 80000, journalEntryId: null });
    insertRun(db, { ledgerId: 1, payDate: '2026-12-23', grossCents: 50000, journalEntryId: 103 });
    insertRun(db, { ledgerId: 2, payDate: '2026-12-01', grossCents: 90000, journalEntryId: 104 });

    db.prepare(`
      INSERT INTO payroll_posting_operations (
        ledger_id, idempotency_key, payload_hash, payload_json, status, created_at, updated_at
      ) VALUES (1, 'pending-1', 'hash', '{}', 'PENDING_BOOKS', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    `).run();

    const insertAcknowledgement = db.prepare(`
      INSERT INTO payroll_acknowledgement_outbox (
        event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json,
        status, created_at
      ) VALUES (?, ?, 'entity-1', 1, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', '{}', ?, '2026-12-01T00:00:00.000Z')
    `);
    insertAcknowledgement.run('event-pending', 'ack-pending', 'pending');
    insertAcknowledgement.run('event-failed', 'ack-failed', 'failed');
    insertAcknowledgement.run('event-dead-letter', 'ack-dead-letter', 'dead_letter');
    insertAcknowledgement.run('event-posted', 'ack-posted', 'posted');

    const result = buildPayrollControlBalanceReconciliation(db, {
      ledgerId: 1,
      asOfDate: '2026-12-22',
    });

    assert.equal(result.reconciliationStatus, 'UNAVAILABLE');
    assert.deepEqual(result.balances, []);
    assert.equal(result.operationalSummary.persistedRunCount, 2);
    assert.equal(result.operationalSummary.journalLinkedRunCount, 1);
    assert.equal(result.operationalSummary.missingJournalIdentityRunCount, 1);
    assert.equal(result.operationalSummary.grossPayrollCents, 200000);
    assert.equal(result.operationalSummary.pendingBooksPostingOperationCount, 1);
    assert.equal(result.operationalSummary.unresolvedLeasingAcknowledgementCount, 3);
    assert.equal(result.scope.ledgerId, 1);
    assert.equal(result.scope.asOfDate, '2026-12-22');
    assert.equal(result.scope.currency, null);
    assert.equal(result.scope.entityId, null);
  } finally {
    db.close();
  }
});

test('Payroll reconciliation rejects invalid as-of dates', () => {
  const db = openPayrollDatabase(':memory:');
  try {
    assert.throws(
      () => buildPayrollControlBalanceReconciliation(db, { ledgerId: 1, asOfDate: '2026-02-30' }),
      (error) => error.status === 400 && error.code === 'INVALID_RECONCILIATION_DATE'
    );
  } finally {
    db.close();
  }
});

test('Payroll reconciliation rejects invalid ledger identifiers', () => {
  const db = openPayrollDatabase(':memory:');
  try {
    for (const ledgerId of [0, -1, 1.5, Number.NaN]) {
      assert.throws(
        () => buildPayrollControlBalanceReconciliation(db, { ledgerId, asOfDate: '2026-12-22' }),
        (error) => error.status === 400 && error.code === 'INVALID_RECONCILIATION_LEDGER'
      );
    }
  } finally {
    db.close();
  }
});

test('Payroll operational backlog metrics remain null when their optional source tables are absent', () => {
  const db = openPayrollDatabase(':memory:');
  try {
    db.exec('DROP TABLE payroll_posting_operations; DROP TABLE payroll_acknowledgement_outbox;');
    const result = buildPayrollControlBalanceReconciliation(db, {
      ledgerId: 1,
      asOfDate: '2026-12-22',
    });
    assert.equal(result.operationalSummary.pendingBooksPostingOperationCount, null);
    assert.equal(result.operationalSummary.unresolvedLeasingAcknowledgementCount, null);
    assert.equal(result.reconciliationStatus, 'UNAVAILABLE');
    assert.deepEqual(result.balances, []);
  } finally {
    db.close();
  }
});
