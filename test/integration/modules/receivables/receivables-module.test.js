import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { openReceivablesDatabase } from '../../../../apps/receivables/db.js';
import {
  createReceivablesService,
  ReceivablesError,
  calculateInvoiceLineTotalCents,
  normalizeCustomerName,
} from '../../../../apps/receivables/service.js';

function waitForTestSignal(signal, label, timeoutMs = 5000) {
  let timeout;
  return Promise.race([
    signal,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}.`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
}

test('Receivables credit exception schema enforces policy history, ledger ownership and one-way decisions', () => {
  const db = openReceivablesDatabase(':memory:');
  try {
    const insertCustomer = db.prepare(
      'INSERT INTO ar_customers (ledger_id, customer_code, legal_name, normalized_name) VALUES (?, ?, ?, ?)'
    );
    const customerOne = Number(insertCustomer.run(1, 'CREDIT-ONE', 'Credit One', 'CREDIT ONE').lastInsertRowid);
    const customerTwo = Number(insertCustomer.run(2, 'CREDIT-TWO', 'Credit Two', 'CREDIT TWO').lastInsertRowid);

    const insertPolicy = db.prepare(
      'INSERT INTO ar_credit_limit_policies (ledger_id, version, mode, effective_from, changed_by, change_reason) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const policyOne = Number(insertPolicy.run(
      1, 1, 'APPROVAL_REQUIRED', '2026-12-22', 'credit.admin', 'Initial approval policy'
    ).lastInsertRowid);
    const policyTwo = Number(insertPolicy.run(
      2, 1, 'APPROVAL_REQUIRED', '2026-12-22', 'credit.admin.two', 'Tenant two policy'
    ).lastInsertRowid);

    assert.throws(() => db.prepare(
      "UPDATE ar_credit_limit_policies SET mode = 'HARD_STOP' WHERE id = ?"
    ).run(policyOne), /immutable/);
    assert.throws(() => db.prepare(
      'DELETE FROM ar_credit_limit_policies WHERE id = ?'
    ).run(policyOne), /cannot be deleted/);

    db.prepare(
      "UPDATE ar_credit_limit_policies SET effective_to = '2026-12-23', closed_by = 'credit.admin', close_reason = 'Superseded by version 2' WHERE id = ?"
    ).run(policyOne);
    const policyOneV2 = Number(insertPolicy.run(
      1, 2, 'HARD_STOP', '2026-12-23', 'credit.admin', 'Return to hard stop'
    ).lastInsertRowid);
    assert.ok(policyOneV2 > policyOne);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_limit_policies SET effective_to = '2026-12-24' WHERE id = ?"
    ).run(policyOne), /immutable/);
    assert.throws(() => insertPolicy.run(
      1, 4, 'HARD_STOP', '2026-12-24', 'credit.admin', 'Skipped version'
    ), /monotonically/);

    db.prepare(
      "UPDATE ar_credit_limit_policies SET effective_to = '2026-12-27', closed_by = 'credit.admin', close_reason = 'End test policy interval' WHERE id = ?"
    ).run(policyOneV2);
    assert.throws(() => insertPolicy.run(
      1, 3, 'APPROVAL_REQUIRED', '2026-12-26', 'credit.admin', 'Overlapping policy interval'
    ), /effective periods cannot overlap/);
    const insertRequest = {
      run(ledgerId, customerId, invoiceNumber, policyId, policyVersion, invoiceSnapshot, breachSnapshot, reason, preparedBy, preparedAt) {
        return db.prepare(`
          INSERT INTO ar_credit_exception_requests (
            ledger_id, customer_id, invoice_number, policy_id, policy_version,
            policy_effective_from, policy_effective_to, invoice_snapshot_json,
            breach_snapshot_json, request_reason, prepared_by, prepared_at
          )
          SELECT ?, ?, ?, p.id, ?, p.effective_from, p.effective_to, ?, ?, ?, ?, ?
          FROM ar_credit_limit_policies p WHERE p.id = ?
        `).run(
          ledgerId, customerId, invoiceNumber, policyVersion, invoiceSnapshot,
          breachSnapshot, reason, preparedBy, preparedAt, policyId
        );
      },
    };
    const snapshot = JSON.stringify({ totalCents: 12500, lines: [{ amountCents: 12500 }] });
    const breach = JSON.stringify([{ limitCents: 10000, projectedExposureCents: 12500, excessCents: 2500 }]);

    assert.throws(() => insertRequest.run(
      1, customerOne, 'EX-INVALID-SNAPSHOT', policyOne, 1, '[]', '[]',
      'Invalid snapshot shape', 'maker.one', '2026-12-22T00:00:00Z'
    ), /CHECK constraint failed/);
    assert.throws(() => insertRequest.run(
      1, customerOne, 'EX-CROSS-LEDGER', policyTwo, 1, snapshot, breach,
      'Cross-ledger policy', 'maker.one', '2026-12-22T00:00:00Z'
    ), /request ledger and version/);
    assert.throws(() => insertRequest.run(
      1, customerTwo, 'EX-CROSS-CUSTOMER', policyOne, 1, snapshot, breach,
      'Cross-ledger customer', 'maker.one', '2026-12-22T00:00:00Z'
    ), /customer must belong/);

    assert.throws(() => insertRequest.run(
      1, customerOne, 'EX-WRONG-POLICY-VERSION', policyOne, 2, snapshot, breach,
      'Mismatched policy version', 'maker.one', '2026-12-22T00:00:00Z'
    ), /request ledger and version/);
    assert.throws(() => insertRequest.run(
      1, customerOne, 'EX-WRONG-POLICY-MODE', policyOneV2, 2, snapshot, breach,
      'Hard-stop policy cannot create exception', 'maker.one', '2026-12-22T00:00:00Z'
    ), /active, approval-required/);
    assert.throws(() => insertRequest.run(
      1, customerOne, 'EX-EXPIRED-POLICY', policyOne, 1, snapshot, breach,
      'Policy no longer effective', 'maker.one', '2026-12-23T00:00:00Z'
    ), /active, approval-required/);
    assert.throws(() => insertRequest.run(
      1, customerOne, '', policyOne, 1, snapshot, breach,
      'Missing invoice number', 'maker.one', '2026-12-22T00:00:00Z'
    ), /CHECK constraint failed/);

    const requestOne = Number(insertRequest.run(
      1, customerOne, 'EX-001', policyOne, 1, snapshot, breach,
      'Contract-backed exception', 'maker.one', '2026-12-22T00:00:00Z'
    ).lastInsertRowid);
    const insertDecision = db.prepare(`
      INSERT INTO ar_credit_exception_decisions (
        ledger_id, request_id, decision, actor_type, actor_id, reason, decided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    assert.throws(() => insertDecision.run(
      2, requestOne, 'APPROVE', 'human', 'checker.cross-ledger',
      'Cross-ledger decision must fail', '2026-12-22T01:00:00Z'
    ), /same-ledger request/);
    assert.throws(() => insertDecision.run(
      1, requestOne, 'APPROVE', 'human', 'maker.one',
      'Maker cannot decide own request', '2026-12-22T01:00:00Z'
    ), /independent checker/);
    assert.throws(() => insertDecision.run(
      1, requestOne, 'APPROVE', 'service_token', 'service.exception',
      'Service token cannot decide requests', '2026-12-22T01:00:00Z'
    ), /CHECK constraint failed/);
    assert.throws(() => insertDecision.run(
      1, requestOne, 'APPROVE', 'human', 'checker.one',
      'short', '2026-12-22T01:00:00Z'
    ), /CHECK constraint failed/);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'REJECTED', decided_by = 'checker.one', decided_at = '2026-12-22T01:00:00Z', decision_reason = 'No decision row exists' WHERE id = ?"
    ).run(requestOne), /one-way independent decision/);
    insertDecision.run(
      1, requestOne, 'APPROVE', 'human', 'checker.one',
      'Approved after independent review', '2026-12-22T01:00:00Z'
    );
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_decisions SET reason = 'Rewritten checker decision' WHERE request_id = ?"
    ).run(requestOne), /immutable/);
    assert.throws(() => db.prepare(
      "DELETE FROM ar_credit_exception_decisions WHERE request_id = ?"
    ).run(requestOne), /cannot be deleted/);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET invoice_snapshot_json = '{}' WHERE id = ?"
    ).run(requestOne), /immutable/);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET policy_effective_to = '2026-12-24' WHERE id = ?"
    ).run(requestOne), /effectivity snapshot is immutable/);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'APPROVED', decided_by = 'maker.one', decided_at = '2026-12-22T01:00:00Z', decision_reason = 'Self approval', invoice_id = 1 WHERE id = ?"
    ).run(requestOne), /one-way independent decision/);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'APPROVED', decided_by = 'checker.one', decided_at = '2026-12-22T01:00:00Z', decision_reason = 'Approved without invoice', invoice_id = 1 WHERE id = ?"
    ).run(requestOne), /one-way independent decision/);

    const insertInvoice = db.prepare(
      "INSERT INTO ar_invoices (ledger_id, customer_id, invoice_number, issue_date, due_date, subtotal_cents, tax_cents, total_cents, balance_cents, status, posting_status) VALUES (?, ?, ?, '2026-12-22', '2027-01-21', 12500, 0, 12500, 12500, 'PENDING_POSTING', 'PENDING')"
    );
    const wrongLedgerInvoice = Number(insertInvoice.run(2, customerTwo, 'EX-001').lastInsertRowid);
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'APPROVED', decided_by = 'checker.one', decided_at = '2026-12-22T01:00:00Z', decision_reason = 'Wrong tenant invoice', invoice_id = ? WHERE id = ?"
    ).run(wrongLedgerInvoice, requestOne), /one-way independent decision/);

    const invoiceOne = Number(insertInvoice.run(1, customerOne, 'EX-001').lastInsertRowid);
    db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'APPROVED', decided_by = 'checker.one', decided_at = '2026-12-22T01:00:00Z', decision_reason = 'Approved after independent review', invoice_id = ? WHERE id = ?"
    ).run(invoiceOne, requestOne);
    assert.equal(db.prepare('SELECT status FROM ar_credit_exception_requests WHERE id = ?').get(requestOne).status, 'APPROVED');
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_exception_requests SET decision_reason = 'Rewritten decision' WHERE id = ?"
    ).run(requestOne), /one-way independent decision/);
    assert.throws(() => db.prepare(
      'UPDATE ar_invoices SET invoice_number = ? WHERE id = ?'
    ).run('RENAMED-AFTER-APPROVAL', invoiceOne), /identity is immutable/);
    assert.throws(() => db.prepare(
      'UPDATE ar_customers SET ledger_id = 3 WHERE id = ?'
    ).run(customerOne), /ledger cannot change/);
    assert.throws(() => db.prepare(
      'DELETE FROM ar_credit_exception_requests WHERE id = ?'
    ).run(requestOne), /cannot be deleted/);

    const rejectedRequest = Number(insertRequest.run(
      1, customerOne, 'EX-002', policyOne, 1, snapshot, breach,
      'Request should be rejected', 'maker.two', '2026-12-22T00:00:00Z'
    ).lastInsertRowid);
    insertDecision.run(
      1, rejectedRequest, 'REJECT', 'human', 'checker.two',
      'Insufficient supporting evidence', '2026-12-22T02:00:00Z'
    );
    db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'REJECTED', decided_by = 'checker.two', decided_at = '2026-12-22T02:00:00Z', decision_reason = 'Insufficient supporting evidence' WHERE id = ?"
    ).run(rejectedRequest);
    assert.equal(db.prepare('SELECT status FROM ar_credit_exception_requests WHERE id = ?').get(rejectedRequest).status, 'REJECTED');

    const staleRequest = Number(insertRequest.run(
      1, customerOne, 'EX-003', policyOne, 1, snapshot, breach,
      'Request should become stale', 'maker.three', '2026-12-22T00:00:00Z'
    ).lastInsertRowid);
    insertDecision.run(
      1, staleRequest, 'APPROVE', 'human', 'checker.three',
      'Checker approved before policy changed', '2026-12-23T00:00:00Z'
    );
    db.prepare(
      "UPDATE ar_credit_exception_requests SET status = 'STALE', decided_by = 'checker.three', decided_at = '2026-12-23T00:00:00Z', decision_reason = 'Checker approved before policy changed; execution became stale' WHERE id = ?"
    ).run(staleRequest);
    assert.equal(db.prepare('SELECT status FROM ar_credit_exception_requests WHERE id = ?').get(staleRequest).status, 'STALE');

    const customerThree = Number(insertCustomer.run(3, 'CREDIT-THREE', 'Credit Three', 'CREDIT THREE').lastInsertRowid);
    const policyThree = Number(insertPolicy.run(
      3, 1, 'APPROVAL_REQUIRED', '2026-12-22', 'credit.admin.three', 'Third ledger policy'
    ).lastInsertRowid);
    insertRequest.run(
      3, customerThree, 'EX-RETROACTIVE-CLOSE', policyThree, 1, snapshot, breach,
      'Request already relies on this policy period', 'maker.four', '2026-12-23T00:00:00Z'
    );
    assert.throws(() => db.prepare(
      "UPDATE ar_credit_limit_policies SET effective_to = '2026-12-23', closed_by = 'credit.admin.three', close_reason = 'Attempt retroactive close' WHERE id = ?"
    ).run(policyThree), /immutable/);
  } finally {
    db.close();
  }
});

test('Receivables credit policy management versions, audits and rolls back atomically', () => {
  const db = openReceivablesDatabase(':memory:');
  let clock = '2026-12-24T12:00:00.000Z';
  const service = createReceivablesService(db, { now: () => clock });
  const actor = {
    type: 'human', id: 'user:credit.manager', label: 'Credit Policy Manager',
    role: 'credit_analyst', duty: 'operational',
  };
  const today = clock.slice(0, 10);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
  const dayAfter = new Date(Date.parse(`${today}T00:00:00.000Z`) + 2 * 86400000).toISOString().slice(0, 10);
  try {
    assert.deepEqual(service.listCreditLimitPolicies(1), []);
    assert.equal(service.getEffectiveCreditLimitPolicy(1).mode, 'HARD_STOP');
    assert.equal(service.getEffectiveCreditLimitPolicy(1).isFallback, true);

    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'UNKNOWN', effectiveFrom: today, reason: 'Invalid policy mode',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'INVALID_CREDIT_LIMIT_POLICY_MODE');
    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'APPROVAL_REQUIRED', effectiveFrom: today,
      reason: 'Approval mode is not released yet',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_MODE_NOT_AVAILABLE');
    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: today, reason: 'short',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_REASON_REQUIRED');
    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: '2026-12-23', reason: 'Retroactive policy change',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_RETROACTIVE');
    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: today, reason: 'System actor must not change policy',
    }, { type: 'system', id: 'system.policy' }),
    (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_HUMAN_REQUIRED');

    const first = service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: today,
      reason: 'Keep hard stop active pending exception workflow release',
    }, actor, { requestId: 'policy-create-1', traceId: 'trace-policy-1' });
    assert.equal(first.policy.version, 1);
    assert.equal(first.policy.mode, 'HARD_STOP');
    assert.equal(first.policy.changedBy, actor.id);
    assert.equal(first.closedPreviousVersion, null);
    assert.equal(service.getEffectiveCreditLimitPolicy(1, today).id, first.policy.id);

    db.exec(`
      CREATE TRIGGER fail_credit_policy_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit_policy.created'
      BEGIN SELECT RAISE(ABORT, 'forced credit policy audit failure'); END;
    `);
    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: tomorrow,
      reason: 'Attempt hard-stop version two while audit storage is unavailable',
    }, actor), /forced credit policy audit failure/);
    const afterRollback = service.listCreditLimitPolicies(1);
    assert.equal(afterRollback.length, 1);
    assert.equal(afterRollback[0].effectiveTo, null,
      'failed audit must roll back the previous policy closure');
    assert.equal(service.listOperationalAudit(1, { subjectType: 'credit_limit_policy' }).length, 1,
      'failed audit must roll back policy-change evidence as well');
    db.exec('DROP TRIGGER fail_credit_policy_audit');

    const second = service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: tomorrow,
      reason: 'Keep hard-stop policy active until approval workflow is released',
    }, actor, { requestId: 'policy-create-2', traceId: 'trace-policy-2' });
    assert.equal(second.policy.version, 2);
    assert.equal(second.closedPreviousVersion, first.policy.id);
    assert.equal(service.listCreditLimitPolicies(1).length, 2);
    assert.equal(service.listCreditLimitPolicies(1).find((row) => row.id === first.policy.id).effectiveTo, tomorrow);
    assert.equal(service.getEffectiveCreditLimitPolicy(1, today).mode, 'HARD_STOP');
    assert.equal(service.getEffectiveCreditLimitPolicy(1, tomorrow).mode, 'HARD_STOP');

    assert.throws(() => service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: tomorrow,
      reason: 'Stale policy version must not be accepted',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_EFFECTIVE_ORDER');
    assert.throws(() => service.closeCreditLimitPolicy(1, second.policy.id, {
      effectiveTo: today, reason: 'Retroactive policy closure is not permitted',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_RETROACTIVE');

    const closed = service.closeCreditLimitPolicy(1, second.policy.id, {
      effectiveTo: dayAfter, reason: 'Credit committee has withdrawn exception approval authority',
    }, actor, { requestId: 'policy-close-2', traceId: 'trace-policy-close-2' });
    assert.equal(closed.policy.effectiveTo, dayAfter);
    assert.equal(closed.policy.closedBy, actor.id);
    assert.equal(service.getEffectiveCreditLimitPolicy(1, dayAfter).mode, 'HARD_STOP');
    assert.throws(() => service.closeCreditLimitPolicy(1, second.policy.id, {
      effectiveTo: dayAfter, reason: 'A closed policy version cannot be closed again',
    }, actor), (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_POLICY_ALREADY_CLOSED');
    assert.equal(service.listCreditLimitPolicies(2).length, 0);

    const audit = service.listOperationalAudit(1, { subjectType: 'credit_limit_policy', limit: 20 });
    assert.equal(audit.length, 4);
    assert.ok(audit.every((row) => row.actorId === actor.id));
    assert.ok(audit.some((row) => row.action === 'credit_limit_policy.created' && row.requestId === 'policy-create-2'));
    assert.ok(audit.some((row) => row.action === 'credit_limit_policy.closed' && row.subjectId === first.policy.id));
    assert.throws(() => db.prepare('DELETE FROM ar_operational_audit WHERE subject_type = ?').run('credit_limit_policy'));
  } finally {
    service.close();
  }
});

test('Receivables outbox schema exposes a durable Books ledger event acknowledgement ID', () => {
  const db = openReceivablesDatabase(':memory:');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(ar_events_outbox)').all().map((column) => column.name));
    assert.ok(columns.has('ledger_event_id'));
    assert.ok(columns.has('journal_entry_id'));
  } finally {
    db.close();
  }
});

function creditAllocations(db, invoiceId, amountCents) {
  const source = db.prepare(
    'SELECT id FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id LIMIT 1'
  ).get(Number(invoiceId));
  assert.ok(source, `Expected a persisted source line for invoice ${invoiceId}`);
  return [{ originalLineId: Number(source.id), amountCents }];
}

test('Receivables rejects invoices outside the ledger functional currency before writing records', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db, { getLedgerCurrency: () => 'AUD' });
  try {
    const customer = service.createCustomer({ customerCode: 'FX-BLOCK', legalName: 'Foreign Currency Block Customer' });
    assert.throws(
      () => service.createInvoice({
        customerId: customer.id,
        invoiceNumber: 'USD-INV-BLOCKED',
        issueDate: '2026-12-19',
        currency: 'USD',
        lines: [{ description: 'Foreign service', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError &&
        err.code === 'FOREIGN_CURRENCY_NOT_SUPPORTED' &&
        err.status === 409 &&
        err.details?.functionalCurrency === 'AUD'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_invoices').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);

    const accepted = service.createInvoice({
      customerId: customer.id,
      invoiceNumber: 'AUD-INV-ALLOWED',
      issueDate: '2026-12-19',
      currency: 'AUD',
      lines: [{ description: 'Domestic service', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    assert.equal(accepted.invoice.currency, 'AUD');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_invoices').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 1);
  } finally {
    service.close();
  }
});

test('Receivables customer master normalizes names, validates credit terms and isolates ledger records', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    assert.equal(normalizeCustomerName('The Example Pty Ltd'), 'EXAMPLE');
    const parent = service.createCustomer({
      ledgerId: 1, customerCode: 'GROUP', legalName: 'Example Group Pty Ltd',
      paymentTermsDays: 45, creditLimitCents: 250000, creditReviewDueDate: '2027-06-30',
    });
    const child = service.createCustomer({
      ledgerId: 1, customerCode: 'CHILD', legalName: 'Example Trading Pty Ltd',
      parentCustomerId: parent.id, creditLimitCents: 100000,
    });
    const otherLedger = service.createCustomer({
      ledgerId: 2, customerCode: 'GROUP', legalName: 'Other Ledger Customer',
    });

    assert.equal(service.getCustomer(1, child.id).parentCustomerId, parent.id);
    assert.equal(service.getCustomer(2, parent.id), null);
    assert.equal(otherLedger.ledgerId, 2);
    assert.throws(
      () => service.createCustomer({ ledgerId: 1, customerCode: 'BAD', legalName: 'Bad Terms', paymentTermsDays: -1 }),
      (err) => err instanceof ReceivablesError && err.code === 'INVALID_VALUE'
    );
  } finally {
    service.close();
  }
});

test('Receivables invoices calculate integer-cent totals and queue Books events atomically', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    assert.equal(calculateInvoiceLineTotalCents(1250, 2000), 2500);
    assert.equal(calculateInvoiceLineTotalCents(1500, 1), 2);

    const customer = service.createCustomer({
      customerCode: 'C001', legalName: 'Acme Pty Ltd', paymentTermsDays: 30,
      discountDays: 10, discountBps: 200, creditLimitCents: 500000,
    });
    const created = service.createInvoice({
      customerId: customer.id,
      invoiceNumber: 'INV-1001',
      issueDate: '2026-12-01',
      lines: [
        { description: 'Consulting services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST' },
        { description: 'Support services', quantityMilli: 2000, unitPriceCents: 2500, taxCode: 'GST' },
      ],
      taxCents: 1500,
      requestId: 'req-test-1',
    });

    assert.equal(created.invoice.status, 'PENDING_POSTING');
    assert.equal(created.invoice.postingStatus, 'PENDING');
    assert.equal(created.invoice.subtotalCents, 15000);
    assert.equal(created.invoice.taxCents, 1500);
    assert.equal(created.invoice.totalCents, 16500);
    assert.equal(created.invoice.dueDate, '2026-12-31');
    assert.equal(created.invoice.discountDueDate, '2026-12-11');

    const outbox = db.prepare('SELECT * FROM ar_events_outbox').all();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].event_type, 'AR_INVOICE_POSTED');
    assert.equal(outbox[0].idempotency_key, 'ar-invoice:1:INV-1001:posted:v1');
    const payload = JSON.parse(outbox[0].payload_json);
    assert.equal(payload.amountCents, 16500);
    assert.equal(payload.subtotalCents + payload.taxCents, payload.amountCents);
    const sourceLineIds = db.prepare('SELECT id FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number').all(created.invoice.id).map((line) => Number(line.id));
    assert.deepEqual(payload.lines, [
      { sourceLineId: sourceLineIds[0], lineNumber: 1, amountCents: 10000, taxCode: 'GST' },
      { sourceLineId: sourceLineIds[1], lineNumber: 2, amountCents: 5000, taxCode: 'GST' },
    ]);
    assert.throws(
      () => service.createInvoice({
        customerId: customer.id, invoiceNumber: 'MISSING-TAX-CODE', issueDate: '2026-12-01',
        lines: [{ description: 'Unclassified', quantityMilli: 1000, unitPriceCents: 100 }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'INVOICE_LINE_TAX_CODE_REQUIRED'
    );

    assert.throws(
      () => service.createInvoice({
        customerId: customer.id, invoiceNumber: 'INV-1001', issueDate: '2026-12-01',
        lines: [{ description: 'Duplicate', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'DUPLICATE_INVOICE'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 1);
  } finally {
    service.close();
  }
});

test('Receivables mixed-tax invoices and credit memos preserve persisted line tax classifications', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const customer = service.createCustomer({ customerCode: 'MIXED-TAX', legalName: 'Mixed Tax Customer' });
    const created = service.createInvoice({
      customerId: customer.id,
      invoiceNumber: 'MIXED-TAX-INV-1',
      issueDate: '2026-12-10',
      lines: [
        { description: 'Taxable goods', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST' },
        { description: 'GST-free goods', quantityMilli: 1000, unitPriceCents: 5000, taxCode: 'GST_FREE' },
      ],
      taxCents: 1000,
    });
    const invoiceEvent = JSON.parse(db.prepare(
      "SELECT payload_json FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED' AND aggregate_id = ?"
    ).get(created.invoice.id).payload_json);
    assert.equal(invoiceEvent.subtotalCents, 15000);
    assert.equal(invoiceEvent.taxCents, 1000);
    assert.equal(invoiceEvent.amountCents, 16000);
    assert.equal(invoiceEvent.taxTreatment, 'TAX_EXCLUSIVE');
    assert.deepEqual(invoiceEvent.lines, [
      { sourceLineId: Number(db.prepare('SELECT id FROM ar_invoice_lines WHERE invoice_id = ? AND line_number = 1').get(created.invoice.id).id), lineNumber: 1, amountCents: 10000, taxCode: 'GST' },
      { sourceLineId: Number(db.prepare('SELECT id FROM ar_invoice_lines WHERE invoice_id = ? AND line_number = 2').get(created.invoice.id).id), lineNumber: 2, amountCents: 5000, taxCode: 'GST_FREE' },
    ]);

    db.prepare("UPDATE ar_invoices SET status = 'OPEN', posting_status = 'POSTED' WHERE id = ?")
      .run(created.invoice.id);
    const originalLines = db.prepare(
      'SELECT id, tax_code AS taxCode FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number'
    ).all(created.invoice.id);
    db.prepare('UPDATE ar_invoice_lines SET tax_code_id = ?, tax_rate_bps = ?, tax_amount_cents = ? WHERE id = ?')
      .run(1, 1000, 1000, Number(originalLines[0].id));
    db.prepare('UPDATE ar_invoice_lines SET tax_code_id = ?, tax_rate_bps = ?, tax_amount_cents = ? WHERE id = ?')
      .run(2, 0, 0, Number(originalLines[1].id));
    const creditMemo = service.createCreditMemo({
      invoiceId: created.invoice.id,
      creditMemoNumber: 'MIXED-TAX-CM-1',
      memoDate: '2026-12-12',
      reason: 'Partial return of both items',
      subtotalCents: 7500,
      taxCents: 500,
      lines: [
        { originalLineId: originalLines[0].id, amountCents: 5000, taxCode: 'GST_FREE' },
        { originalLineId: originalLines[1].id, amountCents: 2500 },
      ],
      actor: 'billing.preparer',
    });
    service.approveCreditMemo(1, creditMemo.creditMemo.id, 'finance.approver');
    const creditEvent = JSON.parse(db.prepare(
      "SELECT payload_json FROM ar_events_outbox WHERE event_type = 'AR_CREDIT_MEMO_POSTED' AND aggregate_id = ?"
    ).get(creditMemo.creditMemo.id).payload_json);
    assert.equal(creditEvent.subtotalCents, 7500);
    assert.equal(creditEvent.taxCents, 500);
    assert.equal(creditEvent.amountCents, 8000);
    assert.equal(creditEvent.taxTreatment, 'TAX_EXCLUSIVE');
    assert.deepEqual(creditEvent.lines, [
      { sourceLineId: Number(originalLines[0].id), lineNumber: 1, amountCents: 5000, taxCode: 'GST' },
      { sourceLineId: Number(originalLines[1].id), lineNumber: 2, amountCents: 2500, taxCode: 'GST_FREE' },
    ]);
    db.prepare("UPDATE ar_invoices SET posting_status = 'POSTED', status = 'PAID' WHERE id = ?").run(creditMemo.creditMemo.id);
    assert.throws(
      () => service.createCreditMemo({
        invoiceId: created.invoice.id,
        creditMemoNumber: 'MIXED-TAX-CM-2',
        reason: 'Attempt to over-credit taxable line',
        subtotalCents: 6000,
        taxCents: 600,
        lines: [{ originalLineId: originalLines[0].id, amountCents: 6000 }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_MEMO_LINE_EXCEEDS_REMAINING'
    );
    db.prepare("UPDATE ar_invoice_lines SET tax_code = '' WHERE id = ?").run(originalLines[0].id);
    assert.throws(
      () => service.createCreditMemo({
        invoiceId: created.invoice.id,
        creditMemoNumber: 'MIXED-TAX-CM-UNCLASSIFIED',
        reason: 'Reject an unclassified source line',
        subtotalCents: 1000,
        lines: [{ originalLineId: originalLines[0].id, amountCents: 1000 }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'ORIGINAL_INVOICE_TAX_CODES_INCOMPLETE'
    );
  } finally {
    service.close();
  }
});

test('Receivables control balances reconstruct genuine historical as-of amounts', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 200;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'HIST-1', legalName: 'Historical Balance Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'HIST-INV-1', issueDate: '2026-10-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    assert.throws(
      () => service.getControlBalances({ asOfDate: '2026-09-30' }),
      (err) => err instanceof ReceivablesError && err.code === 'AR_CONTROL_ACCOUNT_UNRESOLVED'
    );
    assert.equal(service.getControlBalances({ asOfDate: '2026-09-30', controlAccountCode: '1200' }).balanceCents, 0);
    assert.equal(service.getControlBalances({ asOfDate: '2026-10-01', controlAccountCode: '1200' }).balanceCents, 10000);

    const creditMemo = service.createCreditMemo({
      invoiceId: invoice.invoice.id, creditMemoNumber: 'HIST-CM-1',
      memoDate: '2026-11-01', reason: 'Service adjustment', subtotalCents: 2000,
      lines: creditAllocations(db, invoice.invoice.id, 2000), actor: 'billing.preparer',
    });
    assert.equal(creditMemo.approvalStatus, 'PENDING_APPROVAL');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_CREDIT_MEMO_POSTED'").get().n, 0);
    assert.throws(() => service.approveCreditMemo(1, creditMemo.creditMemo.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN');
    service.approveCreditMemo(1, creditMemo.creditMemo.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(creditMemo.creditMemo.postingStatus, 'PENDING');
    assert.equal(service.getControlBalances({ asOfDate: '2026-10-31', controlAccountCode: '1200' }).balanceCents, 10000);
    assert.equal(service.getControlBalances({ asOfDate: '2026-11-01', controlAccountCode: '1200' }).balanceCents, 8000);

    const receipt = service.recordReceipt({
      ledgerId: 1, customerId: customer.id, receiptDate: '2026-12-01',
      method: 'EFT', reference: 'HIST-INV-1', totalCents: 3000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    service.applyReceipt({
      ledgerId: 1, receiptId: receipt.receipt.id, applicationDate: '2026-12-01',
      allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 3000 }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    assert.equal(service.getControlBalances({ asOfDate: '2026-11-30', controlAccountCode: '1200' }).balanceCents, 8000);
    assert.equal(service.getControlBalances({ asOfDate: '2026-12-01', controlAccountCode: '1200' }).balanceCents, 5000);
    assert.equal(service.getControlBalances({ asOfDate: '2026-12-01', controlAccountCode: '1200' }).recordCount, 1);
  } finally {
    service.close();
  }
});

test('Receivables operational audit durably attributes receipts, applications and credit-hold changes', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 1200;
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({
      customerCode: 'AUDIT-AR-1', legalName: 'Audit Attribution Customer',
    });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'AUDIT-INV-1', issueDate: '2026-12-19',
      lines: [{ description: 'Audit services', quantityMilli: 1000, unitPriceCents: 12000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-19', method: 'EFT',
      reference: 'AUDIT-INV-1', totalCents: 12000, requestId: 'audit-receipt-1',
      entityId: 'entity-au', traceId: 'trace-receipt-1',
      actor: { type: 'service_token', id: 'svc:bank-feed', label: 'Bank feed integration', role: 'service_token', duty: 'operator' },
    });
    assert.throws(() => service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-19',
      actor: { type: 'human', id: 'cash.operator' },
    }), (err) => err instanceof ReceivablesError && err.code === 'RECEIPT_NOT_POSTED');
    assert.equal(service.listOperationalAudit(1, { customerId: customer.id }).length, 1);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-19',
      requestId: 'audit-application-1', entityId: 'entity-au', traceId: 'trace-application-1',
      actor: { type: 'human', id: 'cash.operator', label: 'Cash Operator', role: 'ar_cash_applier', duty: 'operator' },
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    service.setCreditHold(1, customer.id, { held: true, reason: 'Overdue account review' },
      { type: 'human', id: 'credit.analyst', label: 'Credit Analyst', role: 'credit_analyst', duty: 'operator' },
      { entityId: 'entity-au', requestId: 'audit-hold-1', traceId: 'trace-hold-1' });
    service.setCreditHold(1, customer.id, { held: false, reason: 'Payment received' },
      { type: 'human', id: 'credit.analyst', label: 'Credit Analyst', role: 'credit_analyst', duty: 'operator' },
      { entityId: 'entity-au', requestId: 'audit-release-1', traceId: 'trace-release-1' });

    const audit = service.listOperationalAudit(1, { customerId: customer.id, limit: 20 });
    assert.deepEqual(audit.map((row) => row.action).sort(), [
      'customer.credit_hold.placed',
      'customer.credit_hold.released',
      'receipt.application.created',
      'receipt.created',
    ]);
    const receiptAudit = audit.find((row) => row.action === 'receipt.created');
    assert.equal(receiptAudit.actorType, 'service_token');
    assert.equal(receiptAudit.actorId, 'svc:bank-feed');
    assert.equal(receiptAudit.requestId, 'audit-receipt-1');
    assert.equal(receiptAudit.traceId, 'trace-receipt-1');
    assert.equal(receiptAudit.entityId, 'entity-au');
    assert.equal(receiptAudit.after.totalCents, 12000);
    assert.ok(receiptAudit.outboxId > 0);

    const applicationAudit = audit.find((row) => row.action === 'receipt.application.created');
    assert.equal(applicationAudit.actorType, 'human');
    assert.equal(applicationAudit.actorId, 'cash.operator');
    assert.equal(applicationAudit.after.appliedCents, 12000);
    assert.equal(applicationAudit.after.postingStatus, 'PENDING');
    assert.ok(applicationAudit.outboxId > 0);

    const holdAudit = audit.find((row) => row.action === 'customer.credit_hold.placed');
    const releaseAudit = audit.find((row) => row.action === 'customer.credit_hold.released');
    assert.equal(holdAudit.actorId, 'credit.analyst');
    assert.equal(holdAudit.before.creditHoldFlag, 0);
    assert.equal(holdAudit.after.creditHoldFlag, 1);
    assert.equal(holdAudit.reason, 'Overdue account review');
    assert.equal(releaseAudit.before.creditHoldFlag, 1);
    assert.equal(releaseAudit.after.creditHoldFlag, 0);
    assert.equal(releaseAudit.reason, 'Payment received');

    assert.equal(service.listOperationalAudit(2, { customerId: customer.id }).length, 0);
    const countBeforeFailures = audit.length;
    assert.throws(() => service.setCreditHold(1, customer.id, { held: 'yes' }, 'credit.analyst'),
      (err) => err instanceof ReceivablesError && err.code === 'INVALID_HOLD_STATE');
    assert.throws(() => service.recordReceipt({ customerId: customer.id, totalCents: 0 }),
      (err) => err instanceof ReceivablesError && err.code === 'INVALID_RECEIPT_AMOUNT');
    assert.equal(service.listOperationalAudit(1, { customerId: customer.id }).length, countBeforeFailures);

    assert.throws(() => db.prepare('UPDATE ar_operational_audit SET reason = ? WHERE id = ?').run('tampered', receiptAudit.id));
    assert.throws(() => db.prepare('DELETE FROM ar_operational_audit WHERE id = ?').run(receiptAudit.id));
  } finally {
    service.close();
  }
});

test('Receivables group credit exposure includes child accounts and credit holds are auditable state', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const parent = service.createCustomer({
      customerCode: 'PARENT', legalName: 'Parent Group', creditLimitCents: 100000,
    });
    const child = service.createCustomer({
      customerCode: 'CHILD', legalName: 'Child Trading', parentCustomerId: parent.id,
      creditLimitCents: 80000,
    });
    service.createInvoice({
      customerId: child.id, invoiceNumber: 'CH-001', issueDate: '2026-12-01',
      lines: [{ description: 'Goods delivered', quantityMilli: 1000, unitPriceCents: 75000, taxCode: 'GST_FREE' }],
    });
    const exposure = service.getCreditExposure(1, parent.id);
    assert.equal(exposure.exposureCents, 75000);
    assert.equal(exposure.availableCreditCents, 25000);
    assert.equal(exposure.openInvoiceCount, 1);

    const held = service.setCreditHold(1, child.id, { held: true, reason: 'Past due review' }, 'credit.analyst');
    assert.equal(held.customer.creditHoldFlag, 1);
    assert.equal(held.customer.holdReason, 'Past due review');
    const released = service.setCreditHold(1, child.id, { held: false }, 'credit.analyst');
    assert.equal(released.customer.creditHoldFlag, 0);
  } finally {
    service.close();
  }
});

test('Receivables enforces each configured customer and ancestor group limit before invoice commitment', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const parent = service.createCustomer({
      customerCode: 'LIMIT-PARENT', legalName: 'Limited Group', creditLimitCents: 100000,
    });
    const childOne = service.createCustomer({
      customerCode: 'LIMIT-CHILD-1', legalName: 'Group Trading One', parentCustomerId: parent.id,
    });
    const childTwo = service.createCustomer({
      customerCode: 'LIMIT-CHILD-2', legalName: 'Group Trading Two', parentCustomerId: parent.id,
    });
    service.createInvoice({
      customerId: childOne.id, invoiceNumber: 'LIMIT-GROUP-001',
      lines: [{ description: 'First group sale', quantityMilli: 1000, unitPriceCents: 60000, taxCode: 'GST_FREE' }],
    });

    assert.throws(
      () => service.createInvoice({
        customerId: childTwo.id, invoiceNumber: 'LIMIT-GROUP-002',
        lines: [{ description: 'Second group sale', quantityMilli: 1000, unitPriceCents: 45000, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError &&
        err.status === 409 && err.code === 'CREDIT_LIMIT_EXCEEDED' &&
        err.details.creditLimitBreaches.some((breach) =>
          breach.customerId === parent.id &&
          breach.currentExposureCents === 60000 &&
          breach.projectedExposureCents === 105000 &&
          breach.excessCents === 5000)
    );
    assert.equal(service.listInvoices(1).filter((invoice) => invoice.invoiceNumber.startsWith('LIMIT-GROUP-')).length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().n, 1);

    const capped = service.createCustomer({
      customerCode: 'LIMIT-OWN', legalName: 'Own Limit Customer', creditLimitCents: 50000,
    });
    service.createInvoice({
      customerId: capped.id, invoiceNumber: 'LIMIT-OWN-001',
      lines: [{ description: 'At limit', quantityMilli: 1000, unitPriceCents: 50000, taxCode: 'GST_FREE' }],
    });
    assert.throws(
      () => service.createInvoice({
        customerId: capped.id, invoiceNumber: 'LIMIT-OWN-002',
        lines: [{ description: 'Over limit', quantityMilli: 1000, unitPriceCents: 1, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_EXCEEDED'
    );

    const unlimited = service.createCustomer({ customerCode: 'LIMIT-NONE', legalName: 'No Limit Customer' });
    const unlimitedExposure = service.getCreditExposure(1, unlimited.id);
    assert.equal(unlimitedExposure.creditLimitConfigured, false);
    assert.equal(unlimitedExposure.availableCreditCents, null);
  } finally {
    service.close();
  }
});

test('Receivables credit exposure includes pending and disputed invoices until Books posts a reducing event', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const customer = service.createCustomer({
      customerCode: 'LIMIT-DISPUTE', legalName: 'Disputed Balance Customer', creditLimitCents: 100000,
    });
    const pending = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'LIMIT-DISPUTE-001',
      lines: [{ description: 'Pending invoice', quantityMilli: 1000, unitPriceCents: 60000, taxCode: 'GST_FREE' }],
    });
    db.prepare('UPDATE ar_invoices SET is_disputed = 1 WHERE id = ?').run(pending.invoice.id);
    const exposure = service.getCreditExposure(1, customer.id);
    assert.equal(exposure.exposureCents, 60000);
    assert.equal(exposure.openInvoiceCount, 1);

    assert.throws(
      () => service.createInvoice({
        customerId: customer.id, invoiceNumber: 'LIMIT-DISPUTE-002',
        lines: [{ description: 'Would exceed limit', quantityMilli: 1000, unitPriceCents: 40001, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_EXCEEDED'
    );
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 1);
  } finally {
    service.close();
  }
});

test('Receivables credit memos require a posted invoice and reduce the open subledger only after Books acknowledgement', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: 17, journalEntryId: 901 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'CM-1', legalName: 'Credit Memo Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'INV-CM-1', issueDate: '2026-12-01',
      lines: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    assert.throws(
      () => service.createCreditMemo({
        invoiceId: created.invoice.id, creditMemoNumber: 'CM-1',
        reason: 'Price adjustment', subtotalCents: 1000,
      }),
      (err) => err instanceof ReceivablesError && err.code === 'ORIGINAL_INVOICE_NOT_POSTED'
    );

    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const postedInvoice = service.listInvoices(1, { customerId: customer.id })[0];
    assert.equal(postedInvoice.postingStatus, 'POSTED');
    assert.equal(postedInvoice.status, 'OPEN');

    const memo = service.createCreditMemo({
      invoiceId: created.invoice.id, creditMemoNumber: 'CM-1',
      memoDate: '2026-12-10', reason: 'Price adjustment',
      subtotalCents: 1000, taxCents: 0, lines: creditAllocations(db, created.invoice.id, 1000), actor: 'billing.preparer',
    });
    assert.equal(memo.creditMemo.invoiceType, 'CREDIT_MEMO');
    assert.equal(memo.creditMemo.postingStatus, 'PENDING');
    assert.equal(memo.creditMemo.approvalStatus, 'PENDING_APPROVAL');
    assert.equal(service.listPendingApprovals(1).creditMemos.length, 1);
    assert.equal(service.listPendingApprovals(1).writeOffs.length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_CREDIT_MEMO_POSTED'").get().n, 0);
    assert.throws(() => service.approveCreditMemo(1, memo.creditMemo.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN');
    const approvedMemo = service.approveCreditMemo(1, memo.creditMemo.id, 'finance.approver');
    assert.equal(approvedMemo.approval_status, 'APPROVED');
    assert.equal(approvedMemo.approved_by, 'finance.approver');
    assert.ok(approvedMemo.approved_at);
    service.approveCreditMemo(1, memo.creditMemo.id, 'finance.approver');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_CREDIT_MEMO_POSTED'").get().n, 1);
    assert.throws(() => service.approveCreditMemo(1, memo.creditMemo.id, 'second.approver'),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_MEMO_NOT_PENDING');

    // The shared outbox claim must permit only one dispatcher to deliver
    // this credit-memo event while the Books acknowledgement is outstanding.
    let concurrentFetches = 0;
    let releaseFetch;
    let signalFetch;
    const fetchStarted = new Promise((resolve) => { signalFetch = resolve; });
    const heldResponse = new Promise((resolve) => { releaseFetch = resolve; });
    const concurrentFetchImpl = async () => {
      concurrentFetches += 1;
      signalFetch();
      return heldResponse;
    };
    const firstDispatch = service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local', fetchImpl: concurrentFetchImpl,
    });
    await waitForTestSignal(fetchStarted, 'credit-memo dispatcher to enter fetchImpl');
    const secondDispatch = await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => { concurrentFetches += 1; return { ok: true, status: 200, json: async () => ({ eventId: 17, journalEntryId: 901 }) }; },
    });
    assert.equal(secondDispatch.processed, 0, 'the second dispatcher must not acquire the active credit-memo claim');
    assert.equal(concurrentFetches, 1, 'only the claim owner may call Books');
    releaseFetch({
      ok: true,
      status: 200,
      json: async () => ({ eventId: 17, journalEntryId: 901 }),
    });
    const firstResult = await firstDispatch;
    assert.equal(firstResult.posted, 1);
    assert.equal(firstResult.results[0].journalEntryId, 901);

    const invoices = service.listInvoices(1, { customerId: customer.id });
    const original = invoices.find((row) => row.id === created.invoice.id);
    const creditMemo = invoices.find((row) => row.id === memo.creditMemo.id);
    assert.equal(original.balanceCents, 9000);
    assert.equal(original.status, 'PARTIAL');
    assert.equal(creditMemo.status, 'PAID');
    assert.equal(creditMemo.balanceCents, 0);
  } finally {
    service.close();
  }
});

test('concurrent Receivables dispatchers cannot duplicate invoice delivery or reopen a settled invoice', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let fetchCalls = 0;
  let releaseDelayedFetch;
  let signalDelayedFetch;
  const delayedFetchStarted = new Promise((resolve) => { signalDelayedFetch = resolve; });
  const delayedFetch = async () => {
    fetchCalls += 1;
    signalDelayedFetch();
    await new Promise((resolve) => { releaseDelayedFetch = resolve; });
    return {
      ok: true, status: 200,
      json: async () => ({ eventId: 400 + fetchCalls, journalEntryId: 900 + fetchCalls }),
    };
  };
  try {
    const customer = service.createCustomer({ customerCode: 'DUP-ACK', legalName: 'Duplicate Ack Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'DUP-ACK-INV',
      issueDate: '2026-12-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });

    const firstDispatch = service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local', fetchImpl: delayedFetch,
    });
    await waitForTestSignal(delayedFetchStarted, 'invoice dispatcher to enter fetchImpl');
    const secondDispatch = await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: true, status: 200, json: async () => ({ eventId: 499, journalEntryId: 999 }) };
      },
    });
    assert.equal(secondDispatch.processed, 0, 'a second dispatcher must not redeliver the actively claimed invoice');
    assert.equal(fetchCalls, 1);

    releaseDelayedFetch();
    const firstResult = await firstDispatch;
    assert.equal(firstResult.posted, 1);

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-02',
      method: 'EFT', totalCents: 10000,
    });
    await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 501, journalEntryId: 1001 }) }),
    });
    service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-02',
      allocations: [{ invoiceId: created.invoice.id, appliedCents: 10000 }],
    });
    await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 502, journalEntryId: 1002 }) }),
    });
    const settled = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === created.invoice.id);
    assert.equal(settled.status, 'PAID');
    assert.equal(settled.balanceCents, 0);
    assert.equal(fetchCalls, 1, 'the stale second dispatcher must never deliver a duplicate invoice event');
  } finally {
    service.close();
  }
});

test('voided posted invoices are excluded from AR control balances', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const customer = service.createCustomer({ customerCode: 'VOID-AR', legalName: 'Voided AR Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'VOID-AR-INV',
      issueDate: '2026-12-01',
      lines: [{ description: 'Voided services', quantityMilli: 1000, unitPriceCents: 3000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 980, journalEntryId: 1980 }) }),
    });
    db.prepare("UPDATE ar_invoices SET status = 'VOID' WHERE id = ?").run(invoice.invoice.id);
    const balances = service.getControlBalances({
      asOfDate: '2026-12-31', ledgerId: 1, controlAccountCode: '1200',
    });
    assert.equal(balances.balanceCents, 0);
    assert.equal(balances.recordCount, 0);
  } finally {
    service.close();
  }
});

test('historical receivables aging reconstructs balances as of the requested date', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 700;
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'AGING-HIST', legalName: 'Historical Aging Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'AGING-HIST-INV', issueDate: '2026-10-01',
      dueDate: '2026-10-31',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-05', method: 'EFT', totalCents: 10000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-05',
      allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 10000 }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const aging = service.getAging(1, { asOfDate: '2026-11-30' });
    const control = service.getControlBalances({
      asOfDate: '2026-11-30', ledgerId: 1, controlAccountCode: '1200',
    });
    assert.equal(aging.totals.totalCents, 10000);
    assert.equal(aging.invoices.length, 1);
    assert.equal(aging.invoices[0].id, invoice.invoice.id);
    assert.equal(control.balanceCents, 10000);
  } finally {
    service.close();
  }
});

test('dead-lettered cash applications release their invoice and receipt reservations', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 800;
  const successfulFetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'DEAD-LETTER', legalName: 'Dead Letter Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'DEAD-LETTER-INV', issueDate: '2026-12-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: successfulFetch });
    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-10', method: 'EFT', totalCents: 10000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: successfulFetch });
    const failedApplication = service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-10',
      allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 10000 }],
    }).applications[0];
    const failedApplicationId = failedApplication.applicationId;

    const rejected = await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({
        ok: false, status: 423,
        json: async () => ({ error: 'Period is locked', code: 'PERIOD_LOCKED' }),
      }),
    });
    assert.equal(rejected.deadLettered, 1);
    assert.equal(db.prepare('SELECT posting_status FROM ar_receipt_applications WHERE id = ?').get(failedApplicationId).posting_status, 'FAILED');
    assert.equal(db.prepare('SELECT status FROM ar_events_outbox WHERE event_type = ' + "'AR_CASH_APPLIED'" + ' ORDER BY id DESC LIMIT 1').get().status, 'dead_letter');

    const retryApplication = service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-11',
      allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 10000 }],
    });
    assert.equal(retryApplication.applications.length, 1);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: successfulFetch });
    const settled = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === invoice.invoice.id);
    assert.equal(settled.balanceCents, 0);
    assert.equal(settled.status, 'PAID');
  } finally {
    service.close();
  }
});

test('credit holds block invoicing and dispute flags track open disputes', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: 950, journalEntryId: 1950 }),
  });
  try {
    const heldCustomer = service.createCustomer({ customerCode: 'HOLD-CUST', legalName: 'Held Customer' });
    service.setCreditHold(1, heldCustomer.id, { held: true, reason: 'Credit review' });
    assert.throws(() => service.createInvoice({
      customerId: heldCustomer.id, invoiceNumber: 'HELD-INV',
      lines: [{ description: 'Blocked work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' }],
    }), (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_ON_CREDIT_HOLD');

    const customer = service.createCustomer({
      customerCode: 'DISPUTE-CUST', legalName: 'Dispute Customer', creditLimitCents: 50000,
    });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'DISPUTE-INV',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 10000);

    const dispute = service.createDispute({
      customerId: customer.id, invoiceId: invoice.invoice.id,
      disputeType: 'DISPUTE', reasonCode: 'PRICE_ERROR', amountCents: 2000,
    });
    assert.equal(service.listInvoices(1, { customerId: customer.id })[0].isDisputed, 1);
    // Disputing an invoice does not extinguish the receivable or release credit.
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 10000);

    service.resolveDispute(1, dispute.id, { resolutionType: 'NO_ACTION' });
    assert.equal(service.listInvoices(1, { customerId: customer.id })[0].isDisputed, 0);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 10000);
  } finally {
    service.close();
  }
});

test('credit memos and receipt applications cannot predate their source transactions', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: 970, journalEntryId: 1970 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'DATE-CHECK', legalName: 'Date Check Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'DATE-CHECK-INV', issueDate: '2026-12-10',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.throws(() => service.createCreditMemo({
      invoiceId: invoice.invoice.id, creditMemoNumber: 'DATE-CHECK-CM',
      memoDate: '2026-12-09', reason: 'Date test', subtotalCents: 1000,
      lines: creditAllocations(db, invoice.invoice.id, 1000), actor: 'preparer',
    }), (err) => err instanceof ReceivablesError && err.code === 'INVALID_MEMO_DATE');

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-11', method: 'EFT', totalCents: 10000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.throws(() => service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-09',
      allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 1000 }],
    }), (err) => err instanceof ReceivablesError && err.code === 'INVALID_APPLICATION_DATE');
  } finally {
    service.close();
  }
});

test('Receivables reserves invoice balance across pending credit memos, write-offs and cash applications', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 1200;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({
      customerCode: 'RESERVE-1', legalName: 'Invoice Reservation Customer',
    });
    const makeInvoice = async (invoiceNumber) => {
      const created = service.createInvoice({
        customerId: customer.id, invoiceNumber, issueDate: '2026-12-01',
        lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
      });
      await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
      return created.invoice;
    };

    // A pending credit memo reserves its amount before approval/posting, so a
    // receipt cannot consume the same invoice balance.
    const creditReservedInvoice = await makeInvoice('RESERVE-CM-1');
    service.createCreditMemo({
      invoiceId: creditReservedInvoice.id, creditMemoNumber: 'RESERVE-CM-1-CREDIT',
      reason: 'Pending credit adjustment', subtotalCents: 6000,
      lines: creditAllocations(db, creditReservedInvoice.id, 6000), actor: 'billing.preparer',
    });
    const firstReceipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-02', method: 'EFT',
      reference: 'RESERVE-CM-1', totalCents: 5000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.throws(
      () => service.applyReceipt({
        receiptId: firstReceipt.receipt.id,
        allocations: [{ invoiceId: creditReservedInvoice.id, appliedCents: 5000 }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'APPLICATION_EXCEEDS_INVOICE'
    );
    const acceptedApplication = service.applyReceipt({
      receiptId: firstReceipt.receipt.id,
      allocations: [{ invoiceId: creditReservedInvoice.id, appliedCents: 4000 }],
    });
    assert.equal(acceptedApplication.applications[0].appliedCents, 4000);

    // A pending write-off also reserves the same balance against a later
    // credit memo request.
    const writeOffReservedInvoice = await makeInvoice('RESERVE-WO-1');
    service.createWriteOff({
      invoiceId: writeOffReservedInvoice.id, amountCents: 6000,
      reason: 'Pending write-off', actor: 'billing.preparer',
    });
    assert.throws(
      () => service.createCreditMemo({
        invoiceId: writeOffReservedInvoice.id, creditMemoNumber: 'RESERVE-WO-CM-1',
        reason: 'Would exceed remaining invoice balance', subtotalCents: 5000,
        lines: creditAllocations(db, writeOffReservedInvoice.id, 5000), actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_MEMO_EXCEEDS_BALANCE'
    );

    // A pending cash application reserves invoice balance against a later
    // write-off request.
    const applicationReservedInvoice = await makeInvoice('RESERVE-APP-1');
    const secondReceipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-03', method: 'EFT',
      reference: 'RESERVE-APP-1', totalCents: 6000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    service.applyReceipt({
      receiptId: secondReceipt.receipt.id,
      allocations: [{ invoiceId: applicationReservedInvoice.id, appliedCents: 6000 }],
    });
    assert.throws(
      () => service.createWriteOff({
        invoiceId: applicationReservedInvoice.id, amountCents: 5000,
        reason: 'Would exceed remaining invoice balance', actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'INVALID_WRITE_OFF'
    );
  } finally {
    service.close();
  }
});

test('Receivables ages by due date and applies only exact-remittance receipts after Books acknowledgement', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 100;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'CASH-1', legalName: 'Cash Application Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'INV-CASH-1',
      issueDate: '2026-10-01', dueDate: '2026-11-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 20000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const aging = service.getAging(1, { asOfDate: '2026-12-17' });
    assert.equal(aging.totals.days31to60Cents, 20000);
    assert.equal(aging.invoices[0].daysPastDue, 46);

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-17',
      method: 'EFT', reference: 'INV-CASH-1', totalCents: 20000,
    });
    assert.equal(receipt.receipt.unappliedCents, 20000);
    assert.throws(
      () => service.applyReceipt({ receiptId: receipt.receipt.id }),
      (err) => err instanceof ReceivablesError && err.code === 'RECEIPT_NOT_POSTED'
    );

    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 20000);
    const applied = service.applyReceipt({ receiptId: receipt.receipt.id });
    assert.equal(applied.applications.length, 1);
    // A pending allocation is not yet an accounting reduction.
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 20000);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    // Exposure falls only after Books acknowledges the application and the
    // operational invoice balance is reduced.
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 0);

    const invoice = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === created.invoice.id);
    const finalReceipt = service.listReceipts(1).find((row) => row.id === receipt.receipt.id);
    assert.equal(invoice.balanceCents, 0);
    assert.equal(invoice.status, 'PAID');
    assert.equal(finalReceipt.unappliedCents, 0);
    assert.equal(finalReceipt.status, 'APPLIED');
  } finally {
    service.close();
  }
});

test('Receivables dispute resolution requires posted financial correction and payment plans enforce four-eyes approval', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 500;
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'DSP-1', legalName: 'Dispute Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'DSP-INV-1', issueDate: '2026-12-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 50000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const dispute = service.createDispute({
      customerId: customer.id, invoiceId: invoice.invoice.id,
      disputeType: 'DISPUTE', reasonCode: 'PRICE_ERROR', amountCents: 5000,
    });
    assert.equal(dispute.status, 'OPEN');
    assert.throws(
      () => service.resolveDispute(1, dispute.id, { resolutionType: 'CREDIT_MEMO', creditMemoId: 999 }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_MEMO_NOT_POSTED'
    );
    const memo = service.createCreditMemo({
      invoiceId: invoice.invoice.id, creditMemoNumber: 'DSP-CM-1',
      reason: 'Agreed price correction', subtotalCents: 5000,
      lines: creditAllocations(db, invoice.invoice.id, 5000), actor: 'billing.preparer',
    });
    service.approveCreditMemo(1, memo.creditMemo.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const resolved = service.resolveDispute(1, dispute.id, {
      resolutionType: 'CREDIT_MEMO', creditMemoId: memo.creditMemo.id,
    });
    assert.equal(resolved.status, 'RESOLVED');
    assert.equal(resolved.resolutionType, 'CREDIT_MEMO');

    const plan = service.createPaymentPlan({
      customerId: customer.id, totalCents: 30000, preparedBy: 'collections.one',
      installments: [
        { dueDate: '2027-01-01', amountCents: 10000 },
        { dueDate: '2027-02-01', amountCents: 10000 },
        { dueDate: '2027-03-01', amountCents: 10000 },
      ],
    });
    assert.throws(
      () => service.approvePaymentPlan(1, plan.id, 'collections.one'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    assert.equal(service.approvePaymentPlan(1, plan.id, 'controller.one').status, 'ACTIVE');
  } finally {
    service.close();
  }
});

test('Receivables write-offs and bad-debt provisions update only after Books acknowledges their events', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 900;
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'WO-1', legalName: 'Write Off Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'WO-INV-1', issueDate: '2026-12-01',
      lines: [{ description: 'Unpaid services', quantityMilli: 1000, unitPriceCents: 20000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const writeOff = service.createWriteOff({
      invoiceId: invoice.invoice.id, amountCents: 20000, reason: 'Irrecoverable debt',
      actor: 'billing.preparer',
    });
    assert.equal(writeOff.status, 'PENDING_POSTING');
    assert.equal(writeOff.approval_status, 'PENDING_APPROVAL');
    assert.equal(service.listPendingApprovals(1).writeOffs.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_WRITE_OFF'").get().n, 0);
    assert.throws(() => service.approveWriteOff(1, writeOff.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN');
    const approvedWriteOff = service.approveWriteOff(1, writeOff.id, 'finance.approver');
    assert.equal(approvedWriteOff.approval_status, 'APPROVED');
    assert.equal(approvedWriteOff.approved_by, 'finance.approver');
    assert.ok(approvedWriteOff.approved_at);
    service.approveWriteOff(1, writeOff.id, 'finance.approver');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_WRITE_OFF'").get().n, 1);
    assert.throws(() => service.approveWriteOff(1, writeOff.id, 'second.approver'),
      (err) => err instanceof ReceivablesError && err.code === 'WRITE_OFF_NOT_PENDING');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const settled = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === invoice.invoice.id);
    assert.equal(settled.balanceCents, 0);
    assert.equal(settled.status, 'PAID');
    assert.equal(db.prepare('SELECT status FROM ar_write_offs WHERE id = ?').get(writeOff.id).status, 'POSTED');

    const provision = service.createBadDebtProvision({
      period: '2026-12', riskClass: 'HIGH', reserveCents: 15000,
    });
    assert.equal(provision.posted_at, null);
    assert.equal(db.prepare("SELECT effective_date FROM ar_events_outbox WHERE event_type = 'AR_BAD_DEBT_PROVISION' AND aggregate_id = ?").get(provision.id).effective_date, '2026-12-31');
    assert.throws(() => service.createBadDebtProvision({
      period: '2026-12', riskClass: 'HIGH', reserveCents: 15000,
    }), (err) => err instanceof ReceivablesError && err.status === 409 && err.code === 'DUPLICATE_BAD_DEBT_PROVISION');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const posted = db.prepare('SELECT gl_event_id, journal_entry_id FROM ar_bad_debt_provisions WHERE id = ?').get(provision.id);
    assert.ok(posted.gl_event_id);
    assert.ok(posted.journal_entry_id);
  } finally {
    service.close();
  }
});


test('Receivables credit adjustment rejection is audited and never reaches the Books outbox', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ eventId: 71, journalEntryId: 971 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'SOD-REJECT', legalName: 'SoD Rejection Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'SOD-INV-1',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 15000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const memo = service.createCreditMemo({
      invoiceId: invoice.invoice.id, creditMemoNumber: 'SOD-CM-1',
      reason: 'Proposed adjustment', subtotalCents: 2000,
      lines: creditAllocations(db, invoice.invoice.id, 2000), actor: 'preparer.one',
    });
    const rejectedMemo = service.rejectCreditMemo(1, memo.creditMemo.id, 'approver.one', 'Insufficient supporting evidence');
    assert.equal(rejectedMemo.approval_status, 'REJECTED');
    assert.equal(rejectedMemo.rejected_by, 'approver.one');
    assert.ok(rejectedMemo.rejected_at);
    assert.equal(rejectedMemo.rejection_reason, 'Insufficient supporting evidence');

    const writeOff = service.createWriteOff({
      invoiceId: invoice.invoice.id, amountCents: 3000,
      reason: 'Proposed write-off', actor: 'preparer.two',
    });
    const rejectedWriteOff = service.rejectWriteOff(1, writeOff.id, 'approver.two', 'Recovery action still available');
    assert.equal(rejectedWriteOff.approval_status, 'REJECTED');
    assert.equal(rejectedWriteOff.status, 'REJECTED');
    assert.equal(rejectedWriteOff.rejected_by, 'approver.two');
    assert.ok(rejectedWriteOff.rejected_at);
    assert.equal(rejectedWriteOff.rejection_reason, 'Recovery action still available');

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type IN ('AR_CREDIT_MEMO_POSTED', 'AR_WRITE_OFF')").get().n, 0);
    const unchanged = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === invoice.invoice.id);
    assert.equal(unchanged.balanceCents, 15000);
    assert.equal(unchanged.status, 'OPEN');
    assert.throws(() => service.approveCreditMemo(1, memo.creditMemo.id, 'approver.one'),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_MEMO_NOT_PENDING');
    assert.throws(() => service.approveWriteOff(1, writeOff.id, 'approver.two'),
      (err) => err instanceof ReceivablesError && err.code === 'WRITE_OFF_NOT_PENDING');
  } finally {
    service.close();
  }
});

test('Receivables outbox dispatch is scoped to the authorized ledger', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let dispatched = 0;
  const fetchImpl = async (_url, options) => {
    dispatched += 1;
    const body = JSON.parse(options.body);
    assert.equal(body.ledgerId, 1);
    return { ok: true, status: 200, json: async () => ({ eventId: dispatched, journalEntryId: 2000 + dispatched }) };
  };
  try {
    const one = service.createCustomer({ ledgerId: 1, customerCode: 'L1', legalName: 'Ledger One' });
    const two = service.createCustomer({ ledgerId: 2, customerCode: 'L2', legalName: 'Ledger Two' });
    service.createInvoice({
      ledgerId: 1, customerId: one.id, invoiceNumber: 'L1-INV', issueDate: '2026-12-01',
      lines: [{ description: 'L1 work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' }],
    });
    service.createInvoice({
      ledgerId: 2, customerId: two.id, invoiceNumber: 'L2-INV', issueDate: '2026-12-01',
      lines: [{ description: 'L2 work', quantityMilli: 1000, unitPriceCents: 2000, taxCode: 'GST_FREE' }],
    });

    const result = await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local', ledgerId: 1, fetchImpl,
    });
    assert.equal(result.processed, 1);
    assert.equal(dispatched, 1);
    const states = db.prepare('SELECT ledger_id, status FROM ar_events_outbox ORDER BY ledger_id')
      .all().map((row) => ({ ledger_id: row.ledger_id, status: row.status }));
    assert.deepEqual(states, [
      { ledger_id: 1, status: 'posted' },
      { ledger_id: 2, status: 'pending' },
    ]);
  } finally {
    service.close();
  }
});


test('credit memo source exposes eligibility, per-line remaining amounts and pending reservations', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const customer = service.createCustomer({ customerCode: 'CM-SOURCE', legalName: 'Credit Memo Source Customer' });
    const created = service.createInvoice({
      customerId: customer.id,
      invoiceNumber: 'CM-SOURCE-INV-1',
      issueDate: '2026-12-01',
      lines: [
        { description: 'Taxable line', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST' },
        { description: 'GST-free line', quantityMilli: 1000, unitPriceCents: 5000, taxCode: 'GST_FREE' },
      ],
      taxCents: 1000,
    });
    const unposted = service.getCreditMemoSource(1, created.invoice.id);
    assert.equal(unposted.eligible, false);
    assert.match(unposted.unavailableReason, /not been posted/i);
    assert.equal(unposted.invoice.invoiceNumber, 'CM-SOURCE-INV-1');

    db.prepare("UPDATE ar_invoices SET status = 'OPEN', posting_status = 'POSTED' WHERE id = ?")
      .run(created.invoice.id);
    const sourceTaxLines = db.prepare('SELECT id FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number').all(created.invoice.id);
    db.prepare('UPDATE ar_invoice_lines SET tax_code_id = 1, tax_rate_bps = 1000, tax_amount_cents = 1000 WHERE id = ?').run(sourceTaxLines[0].id);
    db.prepare('UPDATE ar_invoice_lines SET tax_code_id = 2, tax_rate_bps = 0, tax_amount_cents = 0 WHERE id = ?').run(sourceTaxLines[1].id);
    const source = service.getCreditMemoSource(1, created.invoice.id);
    assert.equal(source.eligible, true);
    assert.equal(source.availableToCreditCents, 16000);
    assert.deepEqual(source.lines.map((line) => ({
      description: line.description, taxCode: line.taxCode,
      creditedCents: line.creditedCents, remainingCents: line.remainingCents,
    })), [
      { description: 'Taxable line', taxCode: 'GST', creditedCents: 0, remainingCents: 10000 },
      { description: 'GST-free line', taxCode: 'GST_FREE', creditedCents: 0, remainingCents: 5000 },
    ]);

    service.createCreditMemo({
      invoiceId: created.invoice.id,
      creditMemoNumber: 'CM-SOURCE-CM-1',
      memoDate: '2026-12-10',
      reason: 'Partial mixed-tax return',
      subtotalCents: 6500,
      taxCents: 400,
      lines: [
        { originalLineId: source.lines[0].id, amountCents: 4000 },
        { originalLineId: source.lines[1].id, amountCents: 2500 },
      ],
      actor: 'billing.operator',
    });
    const refreshed = service.getCreditMemoSource(1, created.invoice.id);
    assert.equal(refreshed.availableToCreditCents, 9100);
    assert.deepEqual(refreshed.lines.map((line) => [line.creditedCents, line.remainingCents]), [
      [4000, 6000], [2500, 2500],
    ]);
    const memoLines = db.prepare(
      "SELECT tax_code AS taxCode FROM ar_invoice_lines WHERE invoice_id = (SELECT id FROM ar_invoices WHERE invoice_number = 'CM-SOURCE-CM-1') ORDER BY line_number"
    ).all();
    assert.deepEqual(memoLines.map((line) => line.taxCode), ['GST', 'GST_FREE']);
  } finally {
    service.close();
  }
});


test('debit memos and late fees remain adjustment documents on one source-invoice balance', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db, {
    getTaxCodeVersion: (_ledgerId, code) => ({
      taxCodeId: code === 'GST' ? 3 : 4,
      versionId: 7,
      rateBps: 0,
      appliesTo: 'sales',
      isActive: true,
      isRecoverable: true,
      reportCategory: 'standard',
    }),
  });
  let eventId = 3000;
  const fetchImpl = async (_url, options) => {
    const event = JSON.parse(options.body);
    assert.equal(event.sourceSystem, 'entry.books.ar');
    return {
      ok: true,
      status: 200,
      json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
    };
  };
  try {
    const customer = service.createCustomer({ customerCode: 'ADJ-1', legalName: 'Adjustment Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'ADJ-INV-1',
      issueDate: '2026-11-01', dueDate: '2026-12-01',
      lines: [{ description: 'Consulting', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
      taxCents: 0,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const sourceInvoiceId = created.invoice.id;
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-INV-1' })[0].balanceCents, 10000);

    const debitMemo = service.createDebitMemo({
      invoiceId: sourceInvoiceId, debitMemoNumber: 'DM-ADJ-1',
      memoDate: '2026-12-05', reason: 'Additional agreed services',
      lines: [{ description: 'Additional consulting', quantityMilli: 1500, unitPriceCents: 2000, taxCode: 'GST_FREE' }],
      taxCents: 0, actor: 'billing.preparer',
    });
    assert.equal(debitMemo.adjustment.invoiceType, 'DEBIT_MEMO');
    assert.equal(debitMemo.adjustment.relatedInvoiceId, sourceInvoiceId);
    assert.equal(debitMemo.adjustment.balanceCents, 0);
    const persistedAdjustmentLine = db.prepare(
      'SELECT quantity_milli AS quantityMilli, unit_price_cents AS unitPriceCents, line_total_cents AS lineTotalCents FROM ar_invoice_lines WHERE invoice_id = ?'
    ).get(debitMemo.adjustment.id);
    assert.deepEqual({ ...persistedAdjustmentLine }, { quantityMilli: 1500, unitPriceCents: 2000, lineTotalCents: 3000 });
    assert.equal(debitMemo.adjustment.totalCents, 3000);
    assert.equal(service.listAdjustments(1, { sourceInvoiceId }).length, 1);
    assert.equal(service.getAdjustment(1, debitMemo.adjustment.id).sourceInvoiceNumber, 'ADJ-INV-1');
    assert.throws(() => service.createDispute({
      customerId: customer.id, invoiceId: debitMemo.adjustment.id,
      reasonCode: 'PRICE_ERROR', amountCents: 100,
    }), (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_MISMATCH');
    assert.throws(() => service.recordCollectionActivity({
      customerId: customer.id, invoiceId: debitMemo.adjustment.id,
      activityType: 'NOTE', notes: 'Adjustment documents are not collection accounts',
    }), (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_MISMATCH');
    assert.throws(() => service.createDebitMemo({
      invoiceId: debitMemo.adjustment.id, debitMemoNumber: 'DM-CHAIN-INVALID',
      reason: 'Adjustment chain must be rejected',
      lines: [{ description: 'Invalid chain', amountCents: 100, taxCode: 'GST_FREE' }],
      actor: 'billing.preparer',
    }), (err) => err instanceof ReceivablesError && err.code === 'SOURCE_INVOICE_NOT_FOUND');
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-INV-1' })[0].balanceCents, 10000);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 10000);

    assert.throws(() => service.approveAdjustment(1, debitMemo.adjustment.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN');
    service.approveAdjustment(1, debitMemo.adjustment.id, 'finance.approver');
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 13000);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-INV-1' })[0].balanceCents, 13000);
    assert.equal(service.listInvoices(1, { invoiceNumber: 'DM-ADJ-1' })[0].balanceCents, 0);

    const policy = service.createLateFeePolicy(1, {
      policyCode: 'STANDARD-OVERDUE', recurrence: 'MONTHLY', overdueDays: 10,
      calculationType: 'FIXED', fixedFeeCents: 500, taxCode: 'GST_FREE',
    }, 'finance.approver');
    assert.equal(policy.version, 1);
    const fee = service.createLateFee({
      invoiceId: sourceInvoiceId, policyCode: 'STANDARD-OVERDUE',
      assessmentDate: '2026-12-15', documentNumber: 'LF-ADJ-ORIGINAL',
      actor: 'billing.preparer',
    });
    assert.equal(fee.adjustment.invoiceType, 'LATE_FEE');
    assert.equal(fee.adjustment.relatedInvoiceId, sourceInvoiceId);
    assert.equal(fee.adjustment.balanceCents, 0);
    assert.equal(fee.adjustment.totalCents, 500);
    const repeatedFee = service.createLateFee({
      invoiceId: sourceInvoiceId, policyCode: 'STANDARD-OVERDUE',
      assessmentDate: '2026-12-20', documentNumber: 'LF-ADJ-DUPLICATE',
      actor: 'billing.preparer',
    });
    assert.equal(repeatedFee.outboxStatus, 'existing_assessment');
    assert.equal(repeatedFee.adjustment.id, fee.adjustment.id);
    assert.equal(repeatedFee.adjustment.invoiceNumber, 'LF-ADJ-ORIGINAL');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_invoices WHERE related_invoice_id = ? AND invoice_type = 'LATE_FEE'").get(sourceInvoiceId).n, 1);
    const revisedPolicy = service.createLateFeePolicy(1, {
      policyCode: 'STANDARD-OVERDUE', recurrence: 'MONTHLY', overdueDays: 10,
      calculationType: 'FIXED', fixedFeeCents: 700, taxCode: 'GST_FREE',
    }, 'finance.approver');
    assert.equal(revisedPolicy.version, 2);
    const afterPolicyRevision = service.createLateFee({
      invoiceId: sourceInvoiceId, policyCode: 'STANDARD-OVERDUE',
      assessmentDate: '2026-12-22', actor: 'billing.preparer',
    });
    assert.equal(afterPolicyRevision.adjustment.id, fee.adjustment.id);
    assert.equal(afterPolicyRevision.adjustment.totalCents, 500);
    service.approveAdjustment(1, fee.adjustment.id, 'finance.approver');
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 13500);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const source = service.listInvoices(1, { invoiceNumber: 'ADJ-INV-1' })[0];
    assert.equal(source.balanceCents, 13500);
    assert.equal(service.listInvoices(1, { invoiceNumber: 'DM-ADJ-1' })[0].balanceCents, 0);
    assert.equal(service.listInvoices(1, { invoiceNumber: fee.adjustment.invoiceNumber })[0].balanceCents, 0);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 13500);
    assert.equal(service.getAging(1, { asOfDate: '2026-12-20' }).totals.totalCents, 13500);
    assert.equal(service.getControlBalances({
      asOfDate: '2026-12-20', controlAccountCode: '1200',
    }).balanceCents, 13500);
    assert.equal(service.getControlBalances({
      asOfDate: '2026-12-04', controlAccountCode: '1200',
    }).balanceCents, 10000);
    assert.equal(service.listPendingApprovals(1).adjustments.length, 0);
  } finally {
    service.close();
  }
});

test('multiple source-invoice adjustments reconcile with partial credits, cash applications, write-offs, aging and Books control', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db, {
    getTaxCodeVersion: (_ledgerId, code, effectiveDate) => ({
      taxCodeId: code === 'GST' ? 3 : 4, versionId: 7, code, effectiveFrom: effectiveDate,
      rateBps: code === 'GST' ? 1000 : 0, appliesTo: 'sales', isActive: true, isRecoverable: true, reportCategory: 'standard',
    }),
    // Freeze approval date so historical aging assertions do not depend on the CI runner's calendar day.
    now: () => '2026-12-21T12:00:00.000Z',
  });
  let eventId = 5000;
  const fetchImpl = async (_url, options) => {
    const event = JSON.parse(options.body);
    assert.equal(event.sourceSystem, 'entry.books.ar');
    return { ok: true, status: 200, json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }) };
  };
  try {
    const customer = service.createCustomer({ customerCode: 'ADJ-RECON-1', legalName: 'Adjustment Reconciliation Customer' });
    const invoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'ADJ-RECON-INV-1',
      issueDate: '2026-09-01', dueDate: '2026-10-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
      taxCents: 0,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const sourceId = invoice.invoice.id;
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 10000);
    assert.throws(
      () => service.createDebitMemo({
        ledgerId: 2, invoiceId: sourceId, debitMemoNumber: 'ADJ-RECON-WRONG-LEDGER',
        memoDate: '2026-11-05', reason: 'Wrong ledger must be rejected',
        lines: [{ description: 'Invalid', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'SOURCE_INVOICE_NOT_FOUND'
    );
    const otherCustomer = service.createCustomer({ customerCode: 'ADJ-RECON-OTHER', legalName: 'Other Customer' });
    const unpostedInvoice = service.createInvoice({
      customerId: otherCustomer.id, invoiceNumber: 'ADJ-RECON-UNPOSTED',
      issueDate: '2026-11-01', dueDate: '2026-12-01',
      lines: [{ description: 'Unposted service', quantityMilli: 1000, unitPriceCents: 500, taxCode: 'GST_FREE' }],
    });
    assert.throws(
      () => service.createDebitMemo({
        invoiceId: unpostedInvoice.invoice.id, debitMemoNumber: 'ADJ-RECON-UNPOSTED-DM',
        memoDate: '2026-11-05', reason: 'Unposted source must be rejected',
        lines: [{ description: 'Invalid', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'SOURCE_INVOICE_NOT_ADJUSTABLE'
    );

    const debitMemoOne = service.createDebitMemo({
      invoiceId: sourceId, debitMemoNumber: 'ADJ-RECON-DM-1',
      memoDate: '2026-11-05', reason: 'Additional work, first adjustment',
      lines: [
        { description: 'Taxable additional work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST' },
        { description: 'GST-free additional work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' },
      ],
      taxCents: 100, actor: 'billing.preparer',
    });
    const debitMemoTwo = service.createDebitMemo({
      invoiceId: sourceId, debitMemoNumber: 'ADJ-RECON-DM-2',
      memoDate: '2026-12-05', reason: 'Additional work, second adjustment',
      lines: [{ description: 'Further work', quantityMilli: 333, unitPriceCents: 101, taxCode: 'GST_FREE' }],
      actor: 'billing.preparer',
    });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 10000);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 10000);

    const policy = service.createLateFeePolicy(1, {
      policyCode: 'ADJ-RECON-MONTHLY', recurrence: 'MONTHLY', overdueDays: 10,
      calculationType: 'FIXED', fixedFeeCents: 500, taxCode: 'GST_FREE',
    }, 'finance.approver');
    assert.equal(policy.version, 1);
    const lateFeeOne = service.createLateFee({
      invoiceId: sourceId, policyCode: 'ADJ-RECON-MONTHLY',
      assessmentDate: '2026-11-15', documentNumber: 'ADJ-RECON-LF-1', actor: 'billing.preparer',
    });
    const lateFeeTwo = service.createLateFee({
      invoiceId: sourceId, policyCode: 'ADJ-RECON-MONTHLY',
      assessmentDate: '2026-12-15', documentNumber: 'ADJ-RECON-LF-2', actor: 'billing.preparer',
    });
    assert.equal(lateFeeOne.adjustment.totalCents, 500);
    assert.equal(lateFeeTwo.adjustment.totalCents, 500);
    assert.equal(debitMemoOne.adjustment.subtotalCents, 2000);
    assert.equal(debitMemoOne.adjustment.taxCents, 100);
    assert.equal(debitMemoTwo.adjustment.subtotalCents, 34, 'quantity and unit price use integer-cent half-up rounding');

    const rejectedAdjustment = service.createDebitMemo({
      invoiceId: sourceId, debitMemoNumber: 'ADJ-RECON-DM-REJECT',
      memoDate: '2026-12-06', reason: 'Rejected additional work',
      lines: [{ description: 'Rejected work', quantityMilli: 1000, unitPriceCents: 300, taxCode: 'GST_FREE' }],
      actor: 'billing.preparer',
    });
    assert.throws(
      () => service.rejectAdjustment(1, rejectedAdjustment.adjustment.id, 'billing.preparer', 'Self rejection is forbidden'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    const rejected = service.rejectAdjustment(1, rejectedAdjustment.adjustment.id, 'finance.approver', 'Work was not authorised');
    assert.equal(rejected.approval_status, 'REJECTED');

    for (const adjustment of [debitMemoOne, debitMemoTwo, lateFeeOne, lateFeeTwo]) {
      assert.throws(
        () => service.approveAdjustment(1, adjustment.adjustment.id, 'billing.preparer'),
        (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
      );
      service.approveAdjustment(1, adjustment.adjustment.id, 'finance.approver');
    }
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 10000);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 13134);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 13134);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type IN ('AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED')").get().n, 4,
      'the rejected adjustment must not enqueue a Books posting event');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 13134,
      'a replay with no pending events must not change the source invoice balance');

    const creditMemo = service.createCreditMemo({
      invoiceId: sourceId, creditMemoNumber: 'ADJ-RECON-CM-1',
      memoDate: '2026-12-16', reason: 'Partial service credit',
      subtotalCents: 2000, taxCents: 0,
      lines: creditAllocations(db, sourceId, 2000), actor: 'billing.preparer',
    });
    assert.throws(
      () => service.approveCreditMemo(1, creditMemo.creditMemo.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    service.approveCreditMemo(1, creditMemo.creditMemo.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 11134);
    const secondCreditMemo = service.createCreditMemo({
      invoiceId: sourceId, creditMemoNumber: 'ADJ-RECON-CM-2',
      memoDate: '2026-12-17', reason: 'Second partial service credit',
      subtotalCents: 1000, taxCents: 0,
      lines: creditAllocations(db, sourceId, 1000), actor: 'billing.preparer',
    });
    service.approveCreditMemo(1, secondCreditMemo.creditMemo.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 10134);

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-17', method: 'EFT',
      reference: 'ADJ-RECON-RECEIPT-1', totalCents: 4000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const application = service.applyReceipt({
      receiptId: receipt.receipt.id, applicationDate: '2026-12-18',
      allocations: [{ invoiceId: sourceId, appliedCents: 3000 }], actor: 'cash.applier',
    });
    assert.equal(application.applications[0].appliedCents, 3000);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const secondReceipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-19', method: 'EFT',
      reference: 'ADJ-RECON-RECEIPT-2', totalCents: 2000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const secondApplication = service.applyReceipt({
      receiptId: secondReceipt.receipt.id, applicationDate: '2026-12-19',
      allocations: [{ invoiceId: sourceId, appliedCents: 1000 }], actor: 'cash.applier',
    });
    assert.equal(secondApplication.applications[0].appliedCents, 1000);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 6134);

    const writeOff = service.createWriteOff({
      invoiceId: sourceId, amountCents: 1000,
      reason: 'Approved residual balance adjustment', actor: 'billing.preparer',
    });
    assert.throws(
      () => service.approveWriteOff(1, writeOff.id, 'billing.preparer'),
      (err) => err instanceof ReceivablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    service.approveWriteOff(1, writeOff.id, 'finance.approver');
    const secondWriteOff = service.createWriteOff({
      invoiceId: sourceId, amountCents: 500,
      reason: 'Second approved residual adjustment', actor: 'billing.preparer',
    });
    service.approveWriteOff(1, secondWriteOff.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const fullCreditInvoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'ADJ-RECON-FULL-CREDIT',
      issueDate: '2026-12-19', dueDate: '2026-12-20',
      lines: [{ description: 'Fully credited service', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const fullCreditMemo = service.createCreditMemo({
      invoiceId: fullCreditInvoice.invoice.id, creditMemoNumber: 'ADJ-RECON-FULL-CM',
      memoDate: '2026-12-20', reason: 'Full reversal',
      subtotalCents: 1000, taxCents: 0,
      lines: creditAllocations(db, fullCreditInvoice.invoice.id, 1000), actor: 'billing.preparer',
    });
    service.approveCreditMemo(1, fullCreditMemo.creditMemo.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-FULL-CREDIT' })[0].balanceCents, 0);
    assert.throws(
      () => service.createDebitMemo({
        invoiceId: fullCreditInvoice.invoice.id, debitMemoNumber: 'ADJ-RECON-PAID-DM',
        memoDate: '2026-12-20', reason: 'Paid source must be rejected',
        lines: [{ description: 'Invalid', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'SOURCE_INVOICE_NOT_ADJUSTABLE'
    );
    assert.throws(
      () => service.createDebitMemo({
        invoiceId: fullCreditMemo.creditMemo.id, debitMemoNumber: 'ADJ-RECON-CM-DM',
        memoDate: '2026-12-20', reason: 'Credit memo cannot be an adjustment source',
        lines: [{ description: 'Invalid', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
        actor: 'billing.preparer',
      }),
      (err) => err instanceof ReceivablesError && err.code === 'SOURCE_INVOICE_NOT_FOUND'
    );

    const fullCashInvoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'ADJ-RECON-FULL-CASH',
      issueDate: '2026-12-19', dueDate: '2026-12-20',
      lines: [{ description: 'Fully settled service', quantityMilli: 1000, unitPriceCents: 2000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const fullCashReceipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-19', method: 'EFT',
      reference: 'ADJ-RECON-FULL-CASH-RECEIPT', totalCents: 2000,
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    service.applyReceipt({
      receiptId: fullCashReceipt.receipt.id, applicationDate: '2026-12-20',
      allocations: [{ invoiceId: fullCashInvoice.invoice.id, appliedCents: 2000 }], actor: 'cash.applier',
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-FULL-CASH' })[0].balanceCents, 0);

    const fullWriteOffInvoice = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'ADJ-RECON-FULL-WRITEOFF',
      issueDate: '2026-12-19', dueDate: '2026-12-20',
      lines: [{ description: 'Fully written-off service', quantityMilli: 1000, unitPriceCents: 3000, taxCode: 'GST_FREE' }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const fullWriteOff = service.createWriteOff({
      invoiceId: fullWriteOffInvoice.invoice.id, amountCents: 3000,
      reason: 'Full approved write-off', actor: 'billing.preparer',
    });
    service.approveWriteOff(1, fullWriteOff.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-FULL-WRITEOFF' })[0].balanceCents, 0);

    const failedAdjustment = service.createDebitMemo({
      invoiceId: sourceId, debitMemoNumber: 'ADJ-RECON-DM-FAILED',
      memoDate: '2026-12-20', reason: 'Posting must fail without changing source balance',
      lines: [{ description: 'Failed posting', quantityMilli: 1000, unitPriceCents: 300, taxCode: 'GST_FREE' }],
      actor: 'billing.preparer',
    });
    service.approveAdjustment(1, failedAdjustment.adjustment.id, 'finance.approver');
    await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({ error: 'Books rejected test event' }) }),
    });
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-DM-FAILED' })[0].postingStatus, 'FAILED');
    assert.equal(service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0].balanceCents, 4634);

    const source = service.listInvoices(1, { invoiceNumber: 'ADJ-RECON-INV-1' })[0];
    assert.equal(source.balanceCents, 4634);
    assert.equal(source.status, 'PARTIAL');
    for (const number of ['ADJ-RECON-DM-1', 'ADJ-RECON-DM-2', 'ADJ-RECON-LF-1', 'ADJ-RECON-LF-2', 'ADJ-RECON-DM-REJECT']) {
      assert.equal(service.listInvoices(1, { invoiceNumber: number })[0].balanceCents, 0);
    }
    // The unallocated $10 receipt remainder is a separate unapplied-cash liability.
    assert.equal(service.listReceipts(1).find((row) => row.id === receipt.receipt.id).unappliedCents, 1000);
    assert.equal(service.listReceipts(1).find((row) => row.id === secondReceipt.receipt.id).unappliedCents, 1000);
    assert.equal(service.getCreditExposure(1, customer.id).exposureCents, 4634);
    // Aging and Books control balances are ledger-wide, unlike the
    // customer-scoped credit exposure assertion above. The separate $5
    // invoice was deliberately left pending for the source-validation check,
    // then posted by the subsequent shared outbox dispatches.
    // Write-offs are effective on approval (21 Dec in this fixture), so the
    // 20 Dec historical view must retain the $45 not yet written off.
    const preWriteOffAging = service.getAging(1, { asOfDate: '2026-12-20' });
    assert.equal(preWriteOffAging.totals.totalCents, 9634);
    assert.equal(preWriteOffAging.invoices.find((row) => row.invoiceNumber === 'ADJ-RECON-UNPOSTED')?.balanceCents, 500);
    assert.equal(service.getControlBalances({ asOfDate: '2026-12-20', controlAccountCode: '1200' }).balanceCents, 9634);
    // On the approval date, all three posted write-offs reduce receivables by
    // $45, bringing the ledger-wide aging and Books control balance to $51.34.
    assert.equal(service.getAging(1, { asOfDate: '2026-12-21' }).totals.totalCents, 5134);
    assert.equal(service.getControlBalances({ asOfDate: '2026-12-21', controlAccountCode: '1200' }).balanceCents, 5134);
    // Its 1 Nov effective date places the separately posted invoice in the
    // 14 Dec historical projection as well.
    assert.equal(service.getControlBalances({ asOfDate: '2026-12-14', controlAccountCode: '1200' }).balanceCents, 13134);
    assert.equal(service.getAging(1, { asOfDate: '2026-12-14' }).totals.totalCents, 13134);
    assert.equal(service.listPendingApprovals(1).adjustments.length, 0);
  } finally {
    service.close();
  }
});

test('Receivables warning acknowledgement atomically commits invoice, Books outbox and immutable actor evidence', () => {
  const db = openReceivablesDatabase(':memory:');
  let clock = '2026-12-24T12:00:00.000Z';
  const service = createReceivablesService(db, { now: () => clock });
  const manager = { type: 'human', id: 'user:credit.manager', label: 'Credit Manager', role: 'credit_analyst', duty: 'operational' };
  const warningActor = { type: 'human', id: 'user:warning.actor', label: 'Warning Actor', role: 'credit_warning_acknowledger', duty: 'operational' };
  const today = clock.slice(0, 10);
  let customer;
  const invoiceInput = (invoiceNumber, extra = {}) => ({
    customerId: customer.id, invoiceNumber, issueDate: today,
    lines: [{ description: 'Acknowledged credit sale', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
    actor: warningActor, canAcknowledgeCreditLimitWarning: true,
    creditLimitWarningAcknowledgement: { reason: 'Credit committee reviewed current group exposure and accepted this invoice risk.' },
    ...extra,
  });
  try {
    service.createCreditLimitPolicy(1, {
      mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today,
      reason: 'Enable warning acknowledgement after the atomic runtime has shipped',
    }, manager);
    const parentGroup = service.createCustomer({
      customerCode: 'WARN-GROUP', legalName: 'Warning Acknowledgement Parent Group', creditLimitCents: 1000,
    });
    customer = service.createCustomer({
      customerCode: 'WARN-ACK', legalName: 'Warning Acknowledgement Child', parentCustomerId: parentGroup.id,
    });

    assert.throws(
      () => service.createInvoice(invoiceInput('WARN-NO-CAPABILITY', { canAcknowledgeCreditLimitWarning: false })),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'CREDIT_LIMIT_WARNING_CAPABILITY_REQUIRED'
    );
    assert.throws(
      () => service.createInvoice(invoiceInput('WARN-NO-REASON', { creditLimitWarningAcknowledgement: { reason: 'too short' } })),
      (err) => err instanceof ReceivablesError && err.status === 400 &&
        err.code === 'CREDIT_LIMIT_WARNING_REASON_REQUIRED'
    );
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);

    db.exec(`
      CREATE TRIGGER fail_credit_warning_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit.warning_acknowledged'
      BEGIN SELECT RAISE(ABORT, 'forced credit warning audit failure'); END;
    `);
    assert.throws(() => service.createInvoice(invoiceInput('WARN-AUDIT-FAILURE')), /forced credit warning audit failure/);
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0,
      'audit failure must roll back invoice and invoice lines');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0,
      'audit failure must roll back the Books outbox event');
    assert.equal(service.listOperationalAudit(1, { subjectType: 'invoice' }).length, 0);
    db.exec('DROP TRIGGER fail_credit_warning_audit');

    db.exec(`
      CREATE TRIGGER fail_credit_warning_outbox
      BEFORE INSERT ON ar_events_outbox
      WHEN NEW.event_type = 'AR_INVOICE_POSTED'
      BEGIN SELECT RAISE(ABORT, 'forced credit warning outbox failure'); END;
    `);
    assert.throws(
      () => service.createInvoice(invoiceInput('WARN-OUTBOX-FAILURE')),
      /forced credit warning outbox failure/
    );
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0,
      'outbox failure must roll back invoice and invoice lines');
    assert.equal(service.listOperationalAudit(1, { subjectType: 'invoice' }).length, 0,
      'outbox failure must not leave warning audit evidence');
    db.exec('DROP TRIGGER fail_credit_warning_outbox');

    const created = service.createInvoice(invoiceInput('WARN-ACK-001'));
    assert.equal(created.invoice.totalCents, 1500);
    assert.equal(created.invoice.status, 'PENDING_POSTING');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().n, 1);
    assert.equal(db.prepare('SELECT created_by AS createdBy FROM ar_invoices WHERE id = ?').get(created.invoice.id).createdBy, warningActor.id);

    const audit = service.listOperationalAudit(1, { subjectType: 'invoice', subjectId: created.invoice.id });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'credit_limit.warning_acknowledged');
    assert.equal(audit[0].actorType, 'human');
    assert.equal(audit[0].actorId, warningActor.id);
    assert.equal(audit[0].reason, 'Credit committee reviewed current group exposure and accepted this invoice risk.');
    assert.equal(audit[0].outboxId, Number(db.prepare("SELECT id FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().id));
    assert.equal(audit[0].after.policy.mode, 'WARN_AND_ACKNOWLEDGE');
    assert.equal(audit[0].after.policy.version, 1);
    assert.equal(audit[0].after.invoiceIntent.totalCents, 1500);
    assert.equal(audit[0].after.invoiceIntent.customerId, customer.id);
    assert.equal(audit[0].after.creditLimitBreaches.length, 1);
    assert.equal(audit[0].after.creditLimitBreaches[0].customerId, parentGroup.id,
      'warning evidence must identify the breached ancestor group, not just the invoiced child');
    assert.equal(audit[0].after.creditLimitBreaches[0].creditLimitCents, 1000);
    assert.equal(audit[0].after.creditLimitBreaches[0].projectedExposureCents, 1500);
    assert.equal(audit[0].after.acknowledgedAt, clock);

    const otherLedgerCustomer = service.createCustomer({
      ledgerId: 2, customerCode: 'WARN-CROSS-LEDGER',
      legalName: 'Other Ledger Warning Customer', creditLimitCents: 1000,
    });
    assert.throws(
      () => service.createInvoice(invoiceInput('WARN-CROSS-LEDGER-001', {
        ledgerId: 2, customerId: otherLedgerCustomer.id,
      })),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_EXCEEDED'
    );
    assert.equal(service.listInvoices(2, { customerId: otherLedgerCustomer.id }).length, 0);

    const held = service.createCustomer({
      customerCode: 'WARN-HOLD', legalName: 'Held Warning Customer', creditLimitCents: 1,
    });
    service.setCreditHold(1, held.id, { held: true, reason: 'Manual review required' }, warningActor);
    assert.throws(
      () => service.createInvoice({ ...invoiceInput('WARN-HOLD-BLOCKED'), customerId: held.id }),
      (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_ON_CREDIT_HOLD'
    );
    assert.equal(service.listInvoices(1, { customerId: held.id }).length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().n, 1);

    const blocked = service.createCustomer({
      customerCode: 'WARN-BLOCKED', legalName: 'Blocked Warning Customer', creditLimitCents: 1,
    });
    db.prepare("UPDATE ar_customers SET status = 'BLOCKED' WHERE ledger_id = 1 AND id = ?").run(blocked.id);
    assert.throws(
      () => service.createInvoice({ ...invoiceInput('WARN-BLOCKED-001'), customerId: blocked.id }),
      (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_NOT_BILLABLE'
    );
    const inactive = service.createCustomer({
      customerCode: 'WARN-INACTIVE', legalName: 'Inactive Warning Customer', creditLimitCents: 1,
    });
    db.prepare("UPDATE ar_customers SET status = 'INACTIVE' WHERE ledger_id = 1 AND id = ?").run(inactive.id);
    assert.throws(
      () => service.createInvoice({ ...invoiceInput('WARN-INACTIVE-001'), customerId: inactive.id }),
      (err) => err instanceof ReceivablesError && err.code === 'CUSTOMER_NOT_BILLABLE'
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().n, 1);

    // The invoice issue date is not authority to select an obsolete, weaker
    // policy. A policy change effective today governs every invoice committed
    // today, including one carrying an earlier document issue date.
    const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
    clock = `${tomorrow}T12:00:00.000Z`;
    service.createCreditLimitPolicy(1, {
      mode: 'HARD_STOP', effectiveFrom: tomorrow,
      reason: 'Return to hard-stop while the committee reviews warning authority',
    }, manager);
    assert.throws(
      () => service.createInvoice(invoiceInput('WARN-STALE-POLICY-BACKDATE', { issueDate: today })),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_EXCEEDED'
    );
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ar_events_outbox WHERE event_type = 'AR_INVOICE_POSTED'").get().n, 1);
  } finally {
    service.close();
  }
});



test('Receivables warning acknowledgement rejects non-string reasons and non-human actors', () => {
  const db = openReceivablesDatabase(':memory:');
  const today = '2026-12-24';
  const service = createReceivablesService(db, { now: () => `${today}T12:00:00.000Z` });
  const manager = {
    type: 'human', id: 'user:warning.policy.manager',
    label: 'Warning Policy Manager', role: 'credit_analyst', duty: 'operational',
  };
  const actor = {
    type: 'human', id: 'user:warning.actor',
    label: 'Warning Actor', role: 'credit_warning_acknowledger', duty: 'operational',
  };
  try {
    service.createCreditLimitPolicy(1, {
      mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today,
      reason: 'Enable warning mode for reason-type validation',
    }, manager);
    const customer = service.createCustomer({
      customerCode: 'WARN-REASON-TYPE', legalName: 'Warning Reason Type Customer',
      creditLimitCents: 1000,
    });
    const create = (invoiceNumber, reason, invoiceActor = actor) => service.createInvoice({
      customerId: customer.id,
      invoiceNumber,
      issueDate: today,
      lines: [{
        description: 'Reason validation invoice',
        quantityMilli: 1000,
        unitPriceCents: 1500,
        taxCode: 'GST_FREE',
      }],
      actor: invoiceActor,
      canAcknowledgeCreditLimitWarning: true,
      creditLimitWarningAcknowledgement: { reason },
    });

    for (const [invoiceNumber, reason] of [
      ['WARN-REASON-OBJECT', { text: 'An object is not an acknowledgement reason' }],
      ['WARN-REASON-NUMBER', 1234567890],
      ['WARN-REASON-ARRAY', ['A', 'long', 'array', 'is', 'not', 'a', 'reason']],
      ['WARN-REASON-NULL', null],
    ]) {
      assert.throws(
        () => create(invoiceNumber, reason),
        (err) => err instanceof ReceivablesError && err.status === 400 &&
          err.code === 'CREDIT_LIMIT_WARNING_REASON_REQUIRED'
      );
    }

    assert.throws(
      () => create('WARN-NON-HUMAN-ACTOR', 'A sufficiently long decision reason.', {
        type: 'service_token', id: 'token:warning.actor', label: 'Service Token',
      }),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'CREDIT_LIMIT_WARNING_HUMAN_REQUIRED'
    );
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);
    assert.equal(service.listOperationalAudit(1, { subjectType: 'invoice' }).length, 0);

    const accepted = create(
      'WARN-STRING-REASON',
      'Credit committee reviewed the exact invoice and accepted the documented exposure.'
    );
    assert.equal(accepted.invoice.status, 'PENDING_POSTING');
    const audit = service.listOperationalAudit(1, {
      subjectType: 'invoice', subjectId: accepted.invoice.id,
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].reason, 'Credit committee reviewed the exact invoice and accepted the documented exposure.');
  } finally {
    service.close();
  }
});


test('Receivables warning acknowledgement snapshots pending and partially paid disputed ancestor exposure', () => {
  const db = openReceivablesDatabase(':memory:');
  const today = '2026-12-24';
  const service = createReceivablesService(db, { now: () => `${today}T12:00:00.000Z` });
  const actor = {
    type: 'human', id: 'user:warning.group.actor', label: 'Group Warning Actor',
    role: 'credit_warning_acknowledger', duty: 'operational',
  };
  const manager = {
    type: 'human', id: 'user:warning.group.manager', label: 'Group Policy Manager',
    role: 'credit_analyst', duty: 'operational',
  };
  try {
    const group = service.createCustomer({
      ledgerId: 7, customerCode: 'WARN-EXPOSURE-GROUP',
      legalName: 'Warning Exposure Group', creditLimitCents: 18000,
    });
    const existingChild = service.createCustomer({
      ledgerId: 7, customerCode: 'WARN-EXPOSURE-EXISTING',
      legalName: 'Existing Exposure Child', parentCustomerId: group.id,
    });
    const targetChild = service.createCustomer({
      ledgerId: 7, customerCode: 'WARN-EXPOSURE-TARGET',
      legalName: 'Target Exposure Child', parentCustomerId: group.id,
    });
    service.createCreditLimitPolicy(7, {
      mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today,
      reason: 'Enable warning acknowledgement for exposure snapshot regression',
    }, manager);

    const pending = service.createInvoice({
      ledgerId: 7, customerId: existingChild.id, invoiceNumber: 'WARN-EXPOSURE-PENDING',
      issueDate: today, actor,
      lines: [{
        description: 'Existing pending group exposure',
        quantityMilli: 1000, unitPriceCents: 3000, taxCode: 'GST_FREE',
      }],
    });
    const partialDisputed = service.createInvoice({
      ledgerId: 7, customerId: existingChild.id, invoiceNumber: 'WARN-EXPOSURE-PARTIAL',
      issueDate: today, actor,
      lines: [{
        description: 'Partially paid disputed group exposure',
        quantityMilli: 1000, unitPriceCents: 5000, taxCode: 'GST_FREE',
      }],
    });
    assert.equal(pending.invoice.totalCents, 3000);
    assert.equal(partialDisputed.invoice.totalCents, 5000);
    db.prepare(`
      UPDATE ar_invoices
      SET balance_cents = 1000, status = 'PARTIAL',
          posting_status = 'POSTED', is_disputed = 1
      WHERE ledger_id = 7 AND id = ?
    `).run(partialDisputed.invoice.id);
    assert.equal(service.getCreditExposure(7, group.id).exposureCents, 4000);

    const accepted = service.createInvoice({
      ledgerId: 7, customerId: targetChild.id, invoiceNumber: 'WARN-EXPOSURE-ACK',
      issueDate: today, actor, canAcknowledgeCreditLimitWarning: true,
      creditLimitWarningAcknowledgement: {
        reason: 'Customer contract and purchase order reviewed against group exposure',
      },
      lines: [{
        description: 'Invoice exceeding parent group limit',
        quantityMilli: 1000, unitPriceCents: 15000, taxCode: 'GST_FREE',
      }],
    });
    assert.equal(accepted.invoice.totalCents, 15000);
    const audit = service.listOperationalAudit(7, {
      subjectType: 'invoice', subjectId: accepted.invoice.id,
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].after.policy.mode, 'WARN_AND_ACKNOWLEDGE');
    assert.equal(audit[0].after.invoiceIntent.invoiceNumber, 'WARN-EXPOSURE-ACK');
    assert.equal(audit[0].after.creditLimitBreaches.length, 1);
    assert.equal(audit[0].after.creditLimitBreaches[0].customerId, group.id);
    assert.equal(audit[0].after.creditLimitBreaches[0].creditLimitCents, 18000);
    assert.equal(audit[0].after.creditLimitBreaches[0].currentExposureCents, 4000);
    assert.equal(audit[0].after.creditLimitBreaches[0].projectedExposureCents, 19000);
    assert.equal(audit[0].after.creditLimitBreaches[0].excessCents, 1000);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 7').get().n, 3);
  } finally {
    service.close();
  }
});


test('Receivables approval-required preparation persists immutable request without invoice or Books event', () => {
  const db = openReceivablesDatabase(':memory:');
  const today = '2026-12-24';
  const service = createReceivablesService(db, { now: () => `${today}T12:00:00.000Z` });
  const manager = {
    type: 'human', id: 'user:exception.policy.manager', label: 'Credit Policy Manager',
    role: 'credit_analyst', duty: 'operational',
  };
  const preparer = {
    type: 'human', id: 'user:exception.preparer', label: 'Credit Exception Preparer',
    role: 'credit_exception_preparer', duty: 'operational',
  };
  try {
    // Seed the policy row directly for this service-level fixture. The
    // production policy-management API intentionally keeps APPROVAL_REQUIRED
    // disabled until the complete independent-checker lifecycle ships.
    db.prepare(`
      INSERT INTO ar_credit_limit_policies (
        ledger_id, version, mode, effective_from, changed_by, change_reason
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      1, 1, 'APPROVAL_REQUIRED', today, manager.id,
      'Service test fixture for the maker-side preparation path'
    );
    const customer = service.createCustomer({
      customerCode: 'EXCEPTION-PREPARE', legalName: 'Exception Preparation Customer',
      creditLimitCents: 1000,
    });
    const input = {
      ledgerId: 1, customerId: customer.id, invoiceNumber: 'EXCEPTION-PREPARE-001',
      issueDate: today, dueDate: '2027-01-23', currency: 'AUD',
      lines: [{
        description: 'Service requiring independent credit approval',
        quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE',
      }],
      actor: preparer, reason: 'Purchase order and customer exposure reviewed by preparer.',
      canPrepareCreditLimitException: true,
      requestId: 'request-exception-prepare-001', traceId: 'trace-exception-prepare-001',
    };

    const result = service.prepareCreditLimitException(input);
    assert.equal(result.request.status, 'PENDING_APPROVAL');
    assert.equal(result.request.preparedBy, preparer.id);
    assert.throws(
      () => service.createInvoice({
        ...input, invoiceNumber: 'EXCEPTION-SPOOFED-PREPARE',
        creditLimitExceptionPreparation: { reason: input.reason, canPrepare: true },
        canPrepareCreditLimitException: true,
      }),
      (err) => err instanceof ReceivablesError && err.status === 409 &&
        err.code === 'CREDIT_LIMIT_EXCEEDED',
      'caller-supplied service flags must not mint the internal preparation context'
    );
    assert.throws(
      () => service.createInvoice({ ...input, creditLimitExceptionPreparation: null }),
      (err) => err instanceof ReceivablesError && err.status === 409 &&
        err.code === 'CREDIT_EXCEPTION_INVOICE_RESERVED'
    );
    assert.equal(result.request.policyVersion, 1);
    assert.equal(result.request.invoiceSnapshot.totalCents, 1500);
    assert.equal(result.request.invoiceSnapshot.lines[0].taxCode, 'GST_FREE');
    assert.equal(result.request.breachSnapshot.length, 1);
    assert.equal(result.request.reason, input.reason);
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);

    assert.throws(
      () => service.prepareCreditLimitException({ ...input, invoiceNumber: 'EXCEPTION-NO-CAPABILITY', canPrepareCreditLimitException: false }),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'CREDIT_EXCEPTION_PREPARATION_CAPABILITY_REQUIRED'
    );
    assert.throws(
      () => service.prepareCreditLimitException({
        ...input, invoiceNumber: 'EXCEPTION-NON-HUMAN',
        actor: { type: 'service_token', id: 'token:exception.preparer' },
      }),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'CREDIT_EXCEPTION_HUMAN_REQUIRED'
    );
    assert.throws(
      () => service.prepareCreditLimitException({
        ...input, invoiceNumber: 'EXCEPTION-NO-BREACH',
        lines: [{ description: 'Within limit', quantityMilli: 1000, unitPriceCents: 500, taxCode: 'GST_FREE' }],
      }),
      (err) => err instanceof ReceivablesError && err.status === 409 &&
        err.code === 'CREDIT_EXCEPTION_NOT_REQUIRED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_credit_exception_requests').get().n, 1);

    db.exec(`
      CREATE TRIGGER fail_credit_exception_prepare_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit.exception.prepared'
      BEGIN SELECT RAISE(ABORT, 'forced credit exception preparation audit failure'); END;
    `);
    assert.throws(
      () => service.prepareCreditLimitException({ ...input, invoiceNumber: 'EXCEPTION-AUDIT-FAILURE' }),
      /forced credit exception preparation audit failure/
    );
    db.exec('DROP TRIGGER fail_credit_exception_prepare_audit');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_credit_exception_requests').get().n, 1,
      'request insert must roll back if its audit evidence cannot be committed');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);

    const audit = service.listOperationalAudit(1, {
      subjectType: 'credit_limit_exception_request', subjectId: result.request.id,
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'credit_limit.exception.prepared');
    assert.equal(audit[0].actorId, preparer.id);

    assert.throws(
      () => service.prepareCreditLimitException(input),
      (err) => err instanceof ReceivablesError && err.status === 409 &&
        err.code === 'CREDIT_EXCEPTION_ALREADY_EXISTS'
    );
    const stored = db.prepare(
      'SELECT status, invoice_snapshot_json AS invoiceSnapshot, breach_snapshot_json AS breachSnapshot FROM ar_credit_exception_requests WHERE id = ?'
    ).get(result.request.id);
    assert.equal(stored.status, 'PENDING_APPROVAL');
    assert.equal(JSON.parse(stored.invoiceSnapshot).invoiceNumber, 'EXCEPTION-PREPARE-001');
    assert.equal(JSON.parse(stored.breachSnapshot).length, 1);
    assert.equal(service.listInvoices(1, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);
  } finally {
    service.close();
  }
});


test('Receivables credit exception review is ledger-scoped, read-only and keyset-paginated', () => {
  const db = openReceivablesDatabase(':memory:');
  const today = '2026-12-24';
  const service = createReceivablesService(db, { now: () => `${today}T12:00:00.000Z` });
  const manager = {
    type: 'human', id: 'user:review.policy.manager', label: 'Credit Policy Manager',
    role: 'credit_analyst', duty: 'operational',
  };
  const maker = {
    type: 'human', id: 'user:review.maker', label: 'Credit Exception Maker',
    role: 'credit_exception_preparer', duty: 'operational',
  };
  try {
    for (const ledgerId of [7, 8]) {
      db.prepare(`
        INSERT INTO ar_credit_limit_policies (
          ledger_id, version, mode, effective_from, changed_by, change_reason
        ) VALUES (?, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
      `).run(
        ledgerId, today, manager.id,
        'Isolated review API service fixture policy'
      );
    }
    const customer = service.createCustomer({
      ledgerId: 7, customerCode: 'REVIEW-CUSTOMER', legalName: 'Review Queue Customer',
      creditLimitCents: 1000,
    });
    const otherLedgerCustomer = service.createCustomer({
      ledgerId: 8, customerCode: 'REVIEW-CUSTOMER', legalName: 'Other Ledger Review Customer',
      creditLimitCents: 1000,
    });
    const prepare = (invoiceNumber, ledgerId = 7, customerId = customer.id) =>
      service.prepareCreditLimitException({
        ledgerId, customerId, invoiceNumber, issueDate: today,
        lines: [{
          description: 'Proposed invoice for checker review',
          quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE',
        }],
        actor: maker, reason: 'Customer exposure and purchase order reviewed before checker decision.',
        canPrepareCreditLimitException: true,
      }).request;

    const first = prepare('REVIEW-001');
    const second = prepare('REVIEW-002');
    const third = prepare('REVIEW-003');
    const otherLedger = prepare('REVIEW-OTHER-001', 8, otherLedgerCustomer.id);

    const insertReviewDecision = db.prepare(`
      INSERT INTO ar_credit_exception_decisions (
        ledger_id, request_id, decision, actor_type, actor_id, reason, decided_at
      ) VALUES (?, ?, ?, 'human', 'user:review.checker', ?, ?)
    `);
    insertReviewDecision.run(
      7, second.id, 'REJECT', 'Rejected after reviewing customer risk.',
      `${today}T13:00:00.000Z`
    );
    insertReviewDecision.run(
      7, third.id, 'APPROVE', 'Request became stale before a decision.',
      `${today}T13:01:00.000Z`
    );
    db.prepare(`
      UPDATE ar_credit_exception_requests
      SET status = 'REJECTED', decided_by = 'user:review.checker',
          decided_at = ?, decision_reason = 'Rejected after reviewing customer risk.'
      WHERE id = ?
    `).run(`${today}T13:00:00.000Z`, second.id);
    db.prepare(`
      UPDATE ar_credit_exception_requests
      SET status = 'STALE', decided_by = 'user:review.checker',
          decided_at = ?, decision_reason = 'Request became stale before a decision.'
      WHERE id = ?
    `).run(`${today}T13:01:00.000Z`, third.id);

    const pending = service.listCreditLimitExceptionRequests(7);
    assert.deepEqual(pending.requests.map((row) => row.id), [first.id]);
    assert.equal(pending.hasMore, false);
    assert.equal(pending.nextCursor, null);

    const firstPage = service.listCreditLimitExceptionRequests(7, { status: 'ALL', limit: 2 });
    assert.deepEqual(firstPage.requests.map((row) => row.id), [third.id, second.id]);
    assert.equal(firstPage.hasMore, true);
    assert.equal(firstPage.nextCursor, String(second.id));
    const secondPage = service.listCreditLimitExceptionRequests(7, {
      status: 'ALL', limit: 2, beforeId: firstPage.nextCursor,
    });
    assert.deepEqual(secondPage.requests.map((row) => row.id), [first.id]);
    assert.equal(secondPage.hasMore, false);

    const rejected = service.listCreditLimitExceptionRequests(7, { status: 'REJECTED' });
    assert.deepEqual(rejected.requests.map((row) => row.id), [second.id]);
    const stale = service.listCreditLimitExceptionRequests(7, { status: 'STALE' });
    assert.deepEqual(stale.requests.map((row) => row.id), [third.id]);
    assert.deepEqual(service.listCreditLimitExceptionRequests(8).requests.map((row) => row.id), [otherLedger.id]);
    assert.deepEqual(service.listCreditLimitExceptionRequests(9).requests, []);

    const detail = service.getCreditLimitExceptionRequest(7, first.id);
    assert.equal(detail.status, 'PENDING_APPROVAL');
    assert.equal(detail.policy.mode, 'APPROVAL_REQUIRED');
    assert.equal(detail.policy.version, 1);
    assert.equal(detail.invoiceSnapshot.invoiceNumber, 'REVIEW-001');
    assert.equal(detail.breachSnapshot.length, 1);
    assert.equal(detail.preparedBy, maker.id);
    assert.equal(detail.reason, 'Customer exposure and purchase order reviewed before checker decision.');
    assert.equal(detail.decidedBy, '');
    assert.throws(
      () => service.getCreditLimitExceptionRequest(8, first.id),
      (err) => err instanceof ReceivablesError && err.status === 404 &&
        err.code === 'CREDIT_EXCEPTION_REQUEST_NOT_FOUND'
    );
    assert.throws(
      () => service.listCreditLimitExceptionRequests(7, { status: 'INVALID' }),
      (err) => err instanceof ReceivablesError && err.status === 400 &&
        err.code === 'INVALID_CREDIT_EXCEPTION_STATUS'
    );
    assert.throws(
      () => service.listCreditLimitExceptionRequests(7, { limit: 101 }),
      (err) => err instanceof ReceivablesError && err.status === 400
    );

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_credit_exception_requests').get().n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_invoices').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);
    assert.equal(service.listOperationalAudit(7, { subjectType: 'credit_limit_exception_request' }).length, 3);
    assert.equal(service.listOperationalAudit(8, { subjectType: 'credit_limit_exception_request' }).length, 1);
  } finally {
    service.close();
  }
});


test('Receivables independent checker decisions are immutable, idempotent and non-posting', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const today = new Date().toISOString().slice(0, 10);
  const manager = { type: 'human', id: 'user:decision.policy.manager', label: 'Policy Manager' };
  const maker = { type: 'human', id: 'user:decision.maker', label: 'Request Maker' };
  const checker = { type: 'human', id: 'user:decision.checker', label: 'Independent Checker' };
  const prepare = (customerId, invoiceNumber) => service.prepareCreditLimitException({
    ledgerId: 7,
    customerId,
    invoiceNumber,
    issueDate: today,
    lines: [{
      description: 'Credit exception decision test invoice',
      quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE',
    }],
    reason: 'Customer order requires an independently reviewed exception to the current credit ceiling.',
    actor: maker,
    canPrepareCreditLimitException: true,
    requestId: `prepare-${invoiceNumber}`,
  });
  try {
    db.prepare(`
      INSERT INTO ar_credit_limit_policies (
        ledger_id, version, mode, effective_from, changed_by, change_reason
      ) VALUES (7, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
    `).run(today, manager.id, 'Enable the isolated checker decision service test');

    const customer = service.createCustomer({
      ledgerId: 7, customerCode: 'DECISION-APPROVE-1',
      legalName: 'Decision Approval Customer', creditLimitCents: 1000,
    });
    assert.equal(customer.creditLimitCents, 1000);
    assert.equal(service.getEffectiveCreditLimitPolicy(7).mode, 'APPROVAL_REQUIRED');
    assert.equal(service.getCreditExposure(7, customer.id).exposureCents, 0);
    const prepareResult = prepare(customer.id, 'DECISION-APPROVE-001');
    assert.ok(prepareResult.request, `Unexpected preparation result: ${JSON.stringify(prepareResult)}`);
    const prepared = prepareResult.request;
    assert.equal(prepared.status, 'PENDING_APPROVAL');
    assert.equal(prepared.decisionStatus, 'PENDING_APPROVAL');
    assert.equal(service.listCreditLimitExceptionRequests(7).requests.length, 1);
    assert.equal(service.listInvoices(7, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 7').get().n, 0);

    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'APPROVE',
        'The maker cannot approve their own exception.', maker),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'APPROVE',
        { text: 'An object is not a decision reason.' }, checker),
      (err) => err instanceof ReceivablesError && err.status === 400 &&
        err.code === 'CREDIT_EXCEPTION_DECISION_REASON_REQUIRED'
    );
    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'APPROVE',
        'A service actor cannot decide this request.', {
          type: 'service_token', id: 'token:decision.checker',
        }),
      (err) => err instanceof ReceivablesError && err.status === 403 &&
        err.code === 'CREDIT_EXCEPTION_CHECKER_HUMAN_REQUIRED'
    );

    db.exec(`
      CREATE TRIGGER fail_credit_exception_decision_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit.exception.approval_decided'
      BEGIN SELECT RAISE(ABORT, 'forced credit exception decision audit failure'); END;
    `);
    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'APPROVE',
        'Independent checker reviewed the exact invoice and current exposure.', checker),
      /forced credit exception decision audit failure/
    );
    assert.equal(service.getCreditLimitExceptionRequest(7, prepared.id).decision, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_credit_exception_decisions WHERE request_id = ?').get(prepared.id).n, 0);
    assert.equal(service.listInvoices(7, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 7').get().n, 0);
    db.exec('DROP TRIGGER fail_credit_exception_decision_audit');

    const approvalReason = 'Independent checker reviewed the exact invoice and current exposure.';
    const approved = service.decideCreditLimitException(7, prepared.id, 'APPROVE', approvalReason, checker, {
      requestId: 'decision-approve-001', traceId: 'trace-decision-001',
    });
    assert.equal(approved.request.status, 'PENDING_APPROVAL',
      'decision-only approval must not finalize the request or create an invoice');
    assert.equal(approved.decisionStatus, 'APPROVED_PENDING_EXECUTION');
    assert.equal(approved.request.decisionStatus, 'APPROVED_PENDING_EXECUTION');
    assert.equal(approved.decision.value, 'APPROVE');
    assert.equal(approved.decision.actor.id, checker.id);
    assert.equal(approved.request.invoiceId, null);
    assert.equal(service.listCreditLimitExceptionRequests(7).requests.length, 0,
      'an approved-for-execution request is no longer in the undecided checker queue');
    assert.equal(service.listCreditLimitExceptionRequests(7, { status: 'APPROVED_PENDING_EXECUTION' }).requests.length, 1);
    assert.equal(service.listCreditLimitExceptionRequests(7, { status: 'ALL' }).requests.length, 1);
    assert.equal(service.listInvoices(7, { customerId: customer.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 7').get().n, 0);

    const auditBeforeReplay = service.listOperationalAudit(7, {
      subjectType: 'credit_limit_exception_request', subjectId: prepared.id,
    }).length;
    const exactReplay = service.decideCreditLimitException(7, prepared.id, 'APPROVE', approvalReason, checker, {
      requestId: 'decision-approve-replay', traceId: 'trace-decision-replay',
    });
    assert.equal(exactReplay.replayed, true);
    assert.equal(exactReplay.decision.id, approved.decision.id);
    assert.equal(service.listOperationalAudit(7, {
      subjectType: 'credit_limit_exception_request', subjectId: prepared.id,
    }).length, auditBeforeReplay);
    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'APPROVE',
        'Changed reason cannot replace the immutable checker decision.', checker),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_EXCEPTION_DECISION_CONFLICT'
    );
    assert.throws(
      () => service.decideCreditLimitException(7, prepared.id, 'REJECT',
        'A conflicting rejection cannot replace the approval decision.', checker),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_EXCEPTION_DECISION_CONFLICT'
    );

    const concurrentCustomer = service.createCustomer({
      ledgerId: 7, customerCode: 'DECISION-CONCURRENT-1',
      legalName: 'Concurrent Decision Customer', creditLimitCents: 1000,
    });
    const concurrentRequest = prepare(concurrentCustomer.id, 'DECISION-CONCURRENT-001').request;
    const concurrentResults = await Promise.allSettled([
      Promise.resolve().then(() => service.decideCreditLimitException(7, concurrentRequest.id, 'APPROVE',
        'First checker records the immutable approval decision.', checker)),
      Promise.resolve().then(() => service.decideCreditLimitException(7, concurrentRequest.id, 'APPROVE',
        'Second checker cannot create a second decision for the same request.', {
          ...checker, id: 'user:decision.checker.two',
        })),
    ]);
    assert.equal(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(concurrentResults.filter((result) => result.status === 'rejected').length, 1);
    assert.equal(service.getCreditLimitExceptionRequest(7, concurrentRequest.id).decisionStatus, 'APPROVED_PENDING_EXECUTION');

    const rejectCustomer = service.createCustomer({
      ledgerId: 7, customerCode: 'DECISION-REJECT-1',
      legalName: 'Decision Rejection Customer', creditLimitCents: 1000,
    });
    const rejectRequest = prepare(rejectCustomer.id, 'DECISION-REJECT-001').request;
    const rejectReason = 'Credit committee declines the proposed order based on current customer risk.';
    db.exec(`
      CREATE TRIGGER fail_credit_exception_rejection_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit.exception.rejected'
      BEGIN SELECT RAISE(ABORT, 'forced credit exception rejection audit failure'); END;
    `);
    assert.throws(
      () => service.decideCreditLimitException(7, rejectRequest.id, 'REJECT', rejectReason, checker),
      /forced credit exception rejection audit failure/
    );
    assert.equal(service.getCreditLimitExceptionRequest(7, rejectRequest.id).status, 'PENDING_APPROVAL');
    assert.equal(service.getCreditLimitExceptionRequest(7, rejectRequest.id).decision, null);
    db.exec('DROP TRIGGER fail_credit_exception_rejection_audit');

    const rejected = service.decideCreditLimitException(7, rejectRequest.id, 'REJECT', rejectReason, checker);
    assert.equal(rejected.request.status, 'REJECTED');
    assert.equal(rejected.decisionStatus, 'REJECTED');
    assert.equal(rejected.request.decidedBy, checker.id);
    assert.equal(rejected.request.invoiceId, null);
    assert.equal(service.listCreditLimitExceptionRequests(7, { status: 'REJECTED' }).requests.length, 1);
    assert.equal(service.listInvoices(7).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 7').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_credit_exception_decisions WHERE ledger_id = 7').get().n, 3);
    assert.throws(
      () => service.decideCreditLimitException(8, prepared.id, 'APPROVE', approvalReason, checker),
      (err) => err instanceof ReceivablesError && err.status === 404 &&
        err.code === 'CREDIT_EXCEPTION_REQUEST_NOT_FOUND'
    );
  } finally {
    service.close();
  }
});



test('Receivables approved credit exceptions revalidate and execute atomically', () => {
  let today = '2026-12-24';
  let taxVersion = 1;
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db, {
    now: () => `${today}T14:00:00.000Z`,
    getTaxCodeVersion: () => ({
      isActive: true, appliesTo: 'sales', taxCodeId: 1,
      versionId: taxVersion, rateBps: 0, isRecoverable: false,
      reportCategory: 'standard',
    }),
  });
  const maker = { type: 'human', id: 'user:execution.maker', label: 'Request Maker' };
  const checker = { type: 'human', id: 'user:execution.checker', label: 'Independent Checker' };
  const executor = { type: 'human', id: 'user:execution.operator', label: 'Execution Operator' };
  const policyManager = { type: 'human', id: 'user:execution.policy', label: 'Policy Manager' };
  const seedPolicy = (ledgerId) => db.prepare(`
    INSERT INTO ar_credit_limit_policies (
      ledger_id, version, mode, effective_from, changed_by, change_reason
    ) VALUES (?, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
  `).run(ledgerId, today, policyManager.id, 'Seed approval-required policy for execution tests');
  const createCustomer = (ledgerId, code) => service.createCustomer({
    ledgerId, customerCode: code, legalName: `Execution Customer ${code}`,
    creditLimitCents: 1000,
  });
  const prepare = (ledgerId, customerId, invoiceNumber, amountCents = 1500) => service.prepareCreditLimitException({
    ledgerId, customerId, invoiceNumber, issueDate: today,
    lines: [{
      description: 'Approved exception invoice line',
      quantityMilli: 1000, unitPriceCents: amountCents, taxCode: 'GST_FREE',
    }],
    reason: 'Maker documented the customer order and reviewed the current credit exposure.',
    actor: maker, canPrepareCreditLimitException: true,
    requestId: `prepare-${invoiceNumber}`,
  }).request;
  const approve = (ledgerId, request) => service.decideCreditLimitException(
    ledgerId, request.id, 'APPROVE',
    'Independent checker reviewed the exact invoice intent and current exposure.',
    checker, { requestId: `approve-${request.invoiceNumber}` }
  );
  const outboxCount = (ledgerId) => db.prepare(
    'SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = ?'
  ).get(ledgerId).n;
  const invoiceCount = (ledgerId) => db.prepare(
    "SELECT COUNT(*) AS n FROM ar_invoices WHERE ledger_id = ? AND invoice_type = 'INVOICE'"
  ).get(ledgerId).n;
  const invoiceLineCount = (ledgerId) => db.prepare(
    "SELECT COUNT(*) AS n FROM ar_invoice_lines l JOIN ar_invoices i ON i.id = l.invoice_id WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE'"
  ).get(ledgerId).n;
  try {
    seedPolicy(7);
    const customer = createCustomer(7, 'EXECUTION-SUCCESS');
    const request = prepare(7, customer.id, 'EXECUTION-SUCCESS-001');
    assert.equal(request.policyEffectiveFrom, today);
    assert.equal(request.policyEffectiveTo, null);
    approve(7, request);
    assert.throws(
      () => service.executeApprovedCreditLimitException(7, request.id, { type: 'service_token', id: 'token:executor' }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_EXCEPTION_EXECUTOR_HUMAN_REQUIRED'
    );
    assert.throws(
      () => service.executeApprovedCreditLimitException(99, request.id, executor),
      (err) => err instanceof ReceivablesError && err.status === 404
    );

    db.exec(`
      CREATE TRIGGER fail_credit_exception_invoice_insert
      BEFORE INSERT ON ar_invoices
      WHEN NEW.invoice_number = 'EXECUTION-SUCCESS-001'
      BEGIN SELECT RAISE(ABORT, 'forced exception invoice failure'); END;
    `);
    assert.throws(
      () => service.executeApprovedCreditLimitException(7, request.id, executor),
      /forced exception invoice failure/
    );
    assert.equal(service.getCreditLimitExceptionRequest(7, request.id).status, 'PENDING_APPROVAL');
    assert.equal(invoiceCount(7), 0);
    assert.equal(invoiceLineCount(7), 0);
    assert.equal(outboxCount(7), 0);
    db.exec('DROP TRIGGER fail_credit_exception_invoice_insert');

    db.exec(`
      CREATE TRIGGER fail_credit_exception_outbox_insert
      BEFORE INSERT ON ar_events_outbox
      WHEN NEW.external_ref = 'EXECUTION-SUCCESS-001'
      BEGIN SELECT RAISE(ABORT, 'forced exception outbox failure'); END;
    `);
    assert.throws(
      () => service.executeApprovedCreditLimitException(7, request.id, executor),
      /forced exception outbox failure/
    );
    assert.equal(service.getCreditLimitExceptionRequest(7, request.id).status, 'PENDING_APPROVAL');
    assert.equal(invoiceCount(7), 0);
    assert.equal(outboxCount(7), 0);
    db.exec('DROP TRIGGER fail_credit_exception_outbox_insert');

    db.exec(`
      CREATE TRIGGER fail_credit_exception_execution_audit
      BEFORE INSERT ON ar_operational_audit
      WHEN NEW.action = 'credit_limit.exception.executed'
      BEGIN SELECT RAISE(ABORT, 'forced exception execution audit failure'); END;
    `);
    assert.throws(
      () => service.executeApprovedCreditLimitException(7, request.id, executor),
      /forced exception execution audit failure/
    );
    assert.equal(service.getCreditLimitExceptionRequest(7, request.id).status, 'PENDING_APPROVAL');
    assert.equal(invoiceCount(7), 0);
    assert.equal(outboxCount(7), 0);
    db.exec('DROP TRIGGER fail_credit_exception_execution_audit');

    const executed = service.executeApprovedCreditLimitException(7, request.id, executor, {
      requestId: 'execute-success-001', traceId: 'trace-execute-success-001',
    });
    assert.equal(executed.stale, undefined);
    assert.equal(executed.replayed, false);
    assert.equal(executed.request.status, 'APPROVED');
    assert.equal(executed.request.decidedBy, checker.id);
    assert.equal(executed.request.invoiceId, executed.invoice.id);
    assert.equal(executed.invoice.invoiceNumber, request.invoiceNumber);
    assert.equal(executed.invoice.customerId, customer.id);
    assert.equal(executed.invoice.totalCents, request.invoiceSnapshot.totalCents);
    assert.equal(executed.invoice.status, 'PENDING_POSTING');
    assert.equal(executed.invoice.postingStatus, 'PENDING');
    assert.equal(db.prepare('SELECT created_by AS createdBy FROM ar_invoices WHERE id = ?').get(executed.invoice.id).createdBy, executor.id);
    const postedLine = db.prepare(
      'SELECT description, quantity_milli AS quantityMilli, unit_price_cents AS unitPriceCents, line_total_cents AS lineTotalCents, tax_code AS taxCode, tax_code_version_id AS taxCodeVersionId FROM ar_invoice_lines WHERE invoice_id = ?'
    ).get(executed.invoice.id);
    assert.deepEqual({ ...postedLine }, {
      description: request.invoiceSnapshot.lines[0].description,
      quantityMilli: request.invoiceSnapshot.lines[0].quantityMilli,
      unitPriceCents: request.invoiceSnapshot.lines[0].unitPriceCents,
      lineTotalCents: request.invoiceSnapshot.lines[0].lineTotalCents,
      taxCode: request.invoiceSnapshot.lines[0].taxCode,
      taxCodeVersionId: request.invoiceSnapshot.lines[0].taxCodeVersionId,
    });
    assert.equal(outboxCount(7), 1);
    const outboxRow = db.prepare(
      "SELECT payload_json, status FROM ar_events_outbox WHERE ledger_id = 7 AND aggregate_id = ? AND event_type = 'AR_INVOICE_POSTED'"
    ).get(executed.invoice.id);
    const outboxPayload = JSON.parse(outboxRow.payload_json);
    assert.equal(outboxRow.status, 'pending');
    assert.equal(outboxPayload.amountCents, request.invoiceSnapshot.totalCents);
    assert.equal(outboxPayload.lines[0].taxCodeVersionId, request.invoiceSnapshot.lines[0].taxCodeVersionId);
    assert.equal(db.prepare(
      "SELECT COUNT(*) AS n FROM ar_operational_audit WHERE ledger_id = 7 AND subject_type = 'credit_limit_exception_request' AND subject_id = ? AND action = 'credit_limit.exception.executed'"
    ).get(request.id).n, 1);

    const replay = service.executeApprovedCreditLimitException(7, request.id, executor, {
      requestId: 'execute-success-replay', traceId: 'trace-execute-success-replay',
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.invoice.id, executed.invoice.id);
    assert.equal(outboxCount(7), 1);
    assert.equal(invoiceCount(7), 1);

    const concurrentCustomer = createCustomer(7, 'EXECUTION-CONCURRENT');
    const concurrentRequest = prepare(7, concurrentCustomer.id, 'EXECUTION-CONCURRENT-001');
    approve(7, concurrentRequest);
    const concurrent = [
      service.executeApprovedCreditLimitException(7, concurrentRequest.id, executor),
      service.executeApprovedCreditLimitException(7, concurrentRequest.id, { ...executor, id: 'user:execution.operator.two' }),
    ];
    assert.equal(concurrent[0].invoice.id, concurrent[1].invoice.id);
    assert.equal(concurrent.filter((result) => result.replayed === false).length, 1);
    assert.equal(concurrent.filter((result) => result.replayed === true).length, 1);
    assert.equal(invoiceCount(7), 2);
    assert.equal(invoiceLineCount(7), 2);
    assert.equal(outboxCount(7), 2);

    seedPolicy(8);
    const policyCustomer = createCustomer(8, 'EXECUTION-POLICY-STALE');
    const policyRequest = prepare(8, policyCustomer.id, 'EXECUTION-POLICY-STALE-001');
    const policyApproval = approve(8, policyRequest);
    service.createCreditLimitPolicy(8, {
      mode: 'HARD_STOP', effectiveFrom: '2026-12-25',
      reason: 'Credit policy changed after checker approval.',
    }, policyManager);
    assert.equal(
      service.getCreditLimitExceptionRequest(8, policyRequest.id).policy.effectiveTo,
      null,
      'the request must retain the originally reviewed open-ended policy interval'
    );
    const policyStale = service.executeApprovedCreditLimitException(8, policyRequest.id, executor);
    assert.equal(policyStale.stale, true);
    assert.equal(policyStale.request.status, 'STALE');
    assert.equal(policyStale.request.decidedBy, checker.id);
    assert.equal(policyStale.request.decisionReason, policyApproval.decision.reason);
    assert.equal(invoiceCount(8), 0);
    assert.equal(outboxCount(8), 0);

    seedPolicy(9);
    const exposureCustomer = createCustomer(9, 'EXECUTION-EXPOSURE-STALE');
    const existingInvoice = service.createInvoice({
      ledgerId: 9, customerId: exposureCustomer.id,
      invoiceNumber: 'EXECUTION-EXISTING-001', issueDate: today,
      lines: [{ description: 'Existing open exposure', quantityMilli: 1000, unitPriceCents: 400, taxCode: 'GST_FREE' }],
      actor: policyManager,
    }).invoice;
    const exposureRequest = prepare(9, exposureCustomer.id, 'EXECUTION-EXPOSURE-STALE-001', 700);
    approve(9, exposureRequest);
    db.prepare('UPDATE ar_invoices SET balance_cents = 500 WHERE ledger_id = 9 AND id = ?').run(existingInvoice.id);
    const exposureStale = service.executeApprovedCreditLimitException(9, exposureRequest.id, executor);
    assert.equal(exposureStale.stale, true);
    assert.equal(exposureStale.request.status, 'STALE');
    assert.equal(invoiceCount(9), 1);
    assert.equal(outboxCount(9), 1);

    seedPolicy(10);
    const holdCustomer = createCustomer(10, 'EXECUTION-HOLD-STALE');
    const holdRequest = prepare(10, holdCustomer.id, 'EXECUTION-HOLD-STALE-001');
    approve(10, holdRequest);
    service.setCreditHold(10, holdCustomer.id, {
      held: true, reason: 'Manual credit hold placed after checker approval.',
    }, policyManager);
    const holdStale = service.executeApprovedCreditLimitException(10, holdRequest.id, executor);
    assert.equal(holdStale.stale, true);
    assert.equal(holdStale.request.status, 'STALE');
    assert.equal(invoiceCount(10), 0);
    assert.equal(outboxCount(10), 0);

    seedPolicy(11);
    const blockedCustomer = createCustomer(11, 'EXECUTION-BLOCKED-STALE');
    const blockedRequest = prepare(11, blockedCustomer.id, 'EXECUTION-BLOCKED-STALE-001');
    approve(11, blockedRequest);
    db.prepare("UPDATE ar_customers SET status = 'BLOCKED' WHERE ledger_id = 11 AND id = ?").run(blockedCustomer.id);
    const blockedStale = service.executeApprovedCreditLimitException(11, blockedRequest.id, executor);
    assert.equal(blockedStale.stale, true);
    assert.equal(blockedStale.request.status, 'STALE');
    assert.equal(invoiceCount(11), 0);
    assert.equal(outboxCount(11), 0);

    seedPolicy(13);
    const inactiveCustomer = createCustomer(13, 'EXECUTION-INACTIVE-STALE');
    const inactiveRequest = prepare(13, inactiveCustomer.id, 'EXECUTION-INACTIVE-STALE-001');
    approve(13, inactiveRequest);
    db.prepare("UPDATE ar_customers SET status = 'INACTIVE' WHERE ledger_id = 13 AND id = ?").run(inactiveCustomer.id);
    const inactiveStale = service.executeApprovedCreditLimitException(13, inactiveRequest.id, executor);
    assert.equal(inactiveStale.stale, true);
    assert.equal(inactiveStale.request.status, 'STALE');
    assert.equal(invoiceCount(13), 0);
    assert.equal(outboxCount(13), 0);

    seedPolicy(12);
    const taxCustomer = createCustomer(12, 'EXECUTION-TAX-STALE');
    const taxRequest = prepare(12, taxCustomer.id, 'EXECUTION-TAX-STALE-001');
    approve(12, taxRequest);
    taxVersion = 2;
    const taxStale = service.executeApprovedCreditLimitException(12, taxRequest.id, executor);
    assert.equal(taxStale.stale, true);
    assert.equal(taxStale.request.status, 'STALE');
    assert.equal(invoiceCount(12), 0);
    assert.equal(outboxCount(12), 0);
    taxVersion = 1;

    const rejectedCustomer = createCustomer(7, 'EXECUTION-REJECTED');
    const rejectedRequest = prepare(7, rejectedCustomer.id, 'EXECUTION-REJECTED-001');
    service.decideCreditLimitException(7, rejectedRequest.id, 'REJECT',
      'Rejected because the supporting purchase order was insufficient.', checker);
    assert.throws(
      () => service.executeApprovedCreditLimitException(7, rejectedRequest.id, executor),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_EXCEPTION_APPROVAL_GRANT_REQUIRED'
    );
    assert.equal(invoiceCount(7), 2);
    assert.equal(outboxCount(7), 2);
  } finally {
    service.close();
  }
});


test('Receivables approved credit exception execution serializes competing worker connections', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'entry-credit-exception-race-'));
  const databasePath = path.join(dataDir, 'receivables.db');
  const db = openReceivablesDatabase(databasePath);
  const service = createReceivablesService(db);
  const today = new Date().toISOString().slice(0, 10);
  const maker = { type: 'human', id: 'user:race.maker', label: 'Race Maker' };
  const checker = { type: 'human', id: 'user:race.checker', label: 'Race Checker' };
  let workers = [];
  let mainServiceClosed = false;
  try {
    db.prepare(`
      INSERT INTO ar_credit_limit_policies (
        ledger_id, version, mode, effective_from, changed_by, change_reason
      ) VALUES (17, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
    `).run(today, 'user:race.policy', 'Seed worker concurrency policy');
    const customer = service.createCustomer({
      ledgerId: 17, customerCode: 'EXECUTION-WORKER-RACE',
      legalName: 'Execution Worker Race Customer', creditLimitCents: 1000,
    });
    const request = service.prepareCreditLimitException({
      ledgerId: 17, customerId: customer.id, invoiceNumber: 'EXECUTION-WORKER-RACE-001',
      issueDate: today,
      lines: [{ description: 'Worker race invoice', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
      reason: 'Maker documented the customer order and reviewed current credit exposure.',
      actor: maker, canPrepareCreditLimitException: true,
    }).request;
    service.decideCreditLimitException(17, request.id, 'APPROVE',
      'Independent checker reviewed the exact invoice intent and current exposure.', checker);
    service.close();
    mainServiceClosed = true;

    const workerSource = `
      const { parentPort, workerData } = require('node:worker_threads');
      (async () => {
        const { openReceivablesDatabase } = await import(workerData.dbModule);
        const { createReceivablesService } = await import(workerData.serviceModule);
        const db = openReceivablesDatabase(workerData.databasePath);
        const service = createReceivablesService(db);
        parentPort.on('message', (message) => {
          if (message !== 'execute') return;
          try {
            const result = service.executeApprovedCreditLimitException(
              workerData.ledgerId, workerData.requestId, workerData.actor
            );
            parentPort.postMessage({
              ok: true, invoiceId: result.invoice.id, replayed: result.replayed,
            });
          } catch (error) {
            parentPort.postMessage({
              ok: false, error: { name: error.name, message: error.message, code: error.code },
            });
          } finally {
            service.close();
          }
        });
        parentPort.postMessage({ ready: true });
      })().catch((error) => parentPort.postMessage({
        ready: false, error: { name: error.name, message: error.message },
      }));
    `;
    const dbModule = new URL('../../../../apps/receivables/db.js', import.meta.url).href;
    const serviceModule = new URL('../../../../apps/receivables/service.js', import.meta.url).href;
    workers = [0, 1].map((index) => new Worker(workerSource, {
      eval: true,
      workerData: {
        databasePath, dbModule, serviceModule, ledgerId: 17, requestId: request.id,
        actor: { type: 'human', id: `user:race.executor.${index + 1}`, label: `Race Executor ${index + 1}` },
      },
    }));
    const waitForWorkerMessage = (worker, predicate) => new Promise((resolve, reject) => {
      const onMessage = (message) => {
        if (!predicate(message)) return;
        worker.off('message', onMessage);
        worker.off('error', onError);
        resolve(message);
      };
      const onError = (error) => {
        worker.off('message', onMessage);
        reject(error);
      };
      worker.on('message', onMessage);
      worker.once('error', onError);
    });
    const ready = await Promise.all(workers.map((worker) =>
      waitForWorkerMessage(worker, (message) => message.ready === true || message.ready === false)
    ));
    assert.deepEqual(ready, [{ ready: true }, { ready: true }]);
    const resultsPromise = Promise.all(workers.map((worker) =>
      waitForWorkerMessage(worker, (message) => message.ok === true || message.ok === false)
    ));
    workers.forEach((worker) => worker.postMessage('execute'));
    const results = await resultsPromise;
    assert.equal(results.every((result) => result.ok), true, JSON.stringify(results));
    assert.equal(results[0].invoiceId, results[1].invoiceId);
    assert.equal(results.filter((result) => result.replayed === false).length, 1);
    assert.equal(results.filter((result) => result.replayed === true).length, 1);

    const verifyDb = openReceivablesDatabase(databasePath);
    try {
      assert.equal(verifyDb.prepare(
        "SELECT COUNT(*) AS n FROM ar_invoices WHERE ledger_id = 17 AND invoice_type = 'INVOICE'"
      ).get().n, 1);
      assert.equal(verifyDb.prepare(
        "SELECT COUNT(*) AS n FROM ar_invoice_lines l JOIN ar_invoices i ON i.id = l.invoice_id WHERE i.ledger_id = 17 AND i.invoice_type = 'INVOICE'"
      ).get().n, 1);
      assert.equal(verifyDb.prepare(
        "SELECT COUNT(*) AS n FROM ar_events_outbox WHERE ledger_id = 17 AND event_type = 'AR_INVOICE_POSTED'"
      ).get().n, 1);
      assert.equal(verifyDb.prepare('SELECT status FROM ar_credit_exception_requests WHERE ledger_id = 17 AND id = ?').get(request.id).status, 'APPROVED');
    } finally {
      verifyDb.close();
    }
  } finally {
    if (!mainServiceClosed) service.close();
    await Promise.all(workers.map((worker) => worker.terminate()));
    rmSync(dataDir, { recursive: true, force: true });
  }
});
