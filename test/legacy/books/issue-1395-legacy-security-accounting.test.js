import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createPayables } from '../../../src/models/operations/payables.js';
import { createReceivables } from '../../../src/models/operations/receivables.js';
import { createAssets } from '../../../src/models/operations/assets.js';
import { createApprovals } from '../../../src/models/operations/approvals.js';
import { createCommercialLifecycleService } from '../../../src/models/commercial/lifecycle.js';
import {
  parsePositiveCents,
  parsePositiveDecimalToCents,
  parseNonNegativeCents,
  parseNonNegativeDecimalToCents,
  formatCentsToDecimal,
} from '../../../src/models/ledger/accounting-helpers.js';

function setupLedger() {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const admin = auth.listUsers().find((u) => u.role === 'admin');
  const active = ledger.getLedger();
  const accounts = ledger.listAccounts(active.id);
  const cash = accounts.find((a) => a.code === '1100') || accounts.find((a) => a.code === '1000');
  const revenue = accounts.find((a) => a.code === '4000');
  const expense = accounts.find((a) => a.code === '5000');
  const ap = accounts.find((a) => a.code === '2100');
  return { db, ledger, auth, admin, active, cash, revenue, expense, ap };
}

test('#1395 AC-01.2: explicit cents and decimal helpers reject ambiguous/unsafe amounts and format by currency', () => {
  assert.equal(parsePositiveCents(100, 'committed cents'), 100);
  assert.equal(parsePositiveCents('100', 'committed cents'), 100);
  assert.equal(parsePositiveDecimalToCents(100, 'numeric dollars'), 10000);
  assert.equal(parsePositiveDecimalToCents('100.01', 'decimal dollars'), 10001);
  assert.equal(parseNonNegativeCents(0, 'zero cents'), 0);
  assert.equal(parseNonNegativeDecimalToCents(100, 'numeric decimal'), 10000);
  assert.throws(() => parsePositiveCents(100.01, 'ambiguous'), (err) => err.code === 'INVALID_CENTS_AMOUNT');
  assert.throws(() => parsePositiveCents('100.00', 'ambiguous string'), (err) => err.code === 'INVALID_CENTS_AMOUNT');
  assert.throws(() => parsePositiveCents(Number.MAX_SAFE_INTEGER + 1, 'overflow'), (err) => err.code === 'INVALID_CENTS_AMOUNT');
  assert.throws(() => parsePositiveDecimalToCents(1e21, 'overflow decimal'), (err) => err.status === 400);
  assert.throws(() => parseNonNegativeCents(-1, 'negative'), (err) => err.status === 400);

  assert.equal(formatCentsToDecimal(12345), '123.45');
  assert.equal(formatCentsToDecimal(1000, 'JPY'), '1000');
  assert.equal(formatCentsToDecimal(1234, 'KWD'), '1.234');
  assert.throws(() => formatCentsToDecimal(1.5), (err) => err.code === 'INVALID_CENTS_AMOUNT');

  const { db, ledger, admin, active } = setupLedger();
  try {
    const assetAcc = ledger.createAccount({ code: '1510', name: 'Equipment', type: 'asset', subtype: 'ppe' }, active.id);
    const accumAcc = ledger.createAccount({ code: '1592', name: 'Accumulated Depreciation', type: 'asset', subtype: 'ppe', isContra: true }, active.id);
    const deprAcc = ledger.createAccount({ code: '5410', name: 'Depreciation Expense', type: 'expense', subtype: 'operating_expense' }, active.id);
    const assets = createAssets(db, ledger);
    const asset = assets.createFixedAsset(
      { name: 'Numeric Cost Asset', assetAccountId: assetAcc.id, accumDeprAccountId: accumAcc.id, deprExpenseAccountId: deprAcc.id, purchaseDate: '2026-01-01', cost: 100, salvageValue: 0, usefulLifeMonths: 10 },
      active.id,
      admin
    );
    assert.equal(asset.costCents, 10000, 'numeric dollar cost 100 must post $100.00, not $1.00');
  } finally {
    db.close();
  }
});

test('#1395 AC-02.1 & AC-02.2: commercial endpoints scope ledger_id, validate dates/PR state, audit, resolve AR/GST and post exact cumulative GST', () => {
  const { db, ledger, admin, active, cash, revenue, expense } = setupLedger();
  try {
    const ar = ledger.createAccount({ code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' }, active.id);
    const gst = ledger.createAccount({ code: '2199', name: 'GST Collected', type: 'liability', subtype: 'current_liability' }, active.id);
    const ledger2 = ledger.createLedgerSystem({ name: 'Second Ledger', currency: 'AUD' });
    const audits = [];
    const svc = createCommercialLifecycleService(db, ledger, { record: (entry) => audits.push(entry) });

    const quote = svc.createQuote({ ledgerId: active.id, quoteNumber: 'QT-IDOR', customerName: 'Customer', quantity: 3, unitPriceCents: 333, taxCents: 100, actor: admin });
    assert.throws(
      () => svc.acceptQuote(quote.id, { ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404 && err.code === 'QUOTE_NOT_FOUND'
    );
    const { salesOrder } = svc.acceptQuote(quote.id, { ledgerId: active.id, actor: admin });
    assert.throws(
      () => svc.recordDelivery(salesOrder.id, { deliveredQty: 1, deliveryDate: '2026-07-01', ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    assert.throws(
      () => svc.recordDelivery(salesOrder.id, { deliveredQty: 1, deliveryDate: '2026-02-30', ledgerId: active.id, actor: admin }),
      (err) => err.status === 400 && err.code === 'INVALID_DATE'
    );
    for (let i = 0; i < 3; i += 1) {
      svc.recordDelivery(salesOrder.id, { deliveredQty: 1, deliveryDate: `2026-07-0${i + 1}`, ledgerId: active.id, actor: admin });
      assert.throws(
        () => svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-05', ledgerId: ledger2.id, actor: admin }),
        (err) => err.status === 404
      );
      svc.invoiceSalesOrder(salesOrder.id, { entryDate: `2026-07-0${i + 2}`, ledgerId: active.id, actor: admin });
    }
    const arBalance = ledger.listAccounts(active.id).find((a) => a.id === ar.id).balanceCents;
    const gstBalance = ledger.listAccounts(active.id).find((a) => a.id === gst.id).balanceCents;
    const cashBalance = ledger.listAccounts(active.id).find((a) => a.id === cash.id).balanceCents;
    const revenueBalance = ledger.listAccounts(active.id).find((a) => a.id === revenue.id).balanceCents;
    assert.equal(arBalance, 1099);
    assert.equal(gstBalance, 100);
    assert.equal(cashBalance, 0);
    assert.equal(revenueBalance, 999);
    assert.throws(
      () => svc.issueCreditNote(salesOrder.id, { creditCents: 100, entryDate: '2026-07-10', ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    const cn = svc.issueCreditNote(salesOrder.id, { creditCents: 367, entryDate: '2026-07-10', ledgerId: active.id, actor: admin });
    assert.equal(cn.creditTaxCents, 33);
    assert.throws(
      () => svc.issueCreditNote(salesOrder.id, { creditCents: 10, entryDate: 'bad-date', ledgerId: active.id, actor: admin }),
      (err) => err.status === 400 && err.code === 'INVALID_DATE'
    );

    const pr = svc.createPurchaseRequest({ ledgerId: active.id, requester: 'alice', supplierName: 'Supplier', quantity: 2, unitCostCents: 500, actor: admin });
    assert.throws(
      () => svc.approvePurchaseRequest(pr.id, { approver: 'bob', ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    svc.approvePurchaseRequest(pr.id, { approver: 'bob', ledgerId: active.id, actor: admin });
    assert.throws(
      () => svc.approvePurchaseRequest(pr.id, { approver: 'carol', ledgerId: active.id, actor: admin }),
      (err) => err.status === 409 && err.code === 'INVALID_PR_STATE'
    );
    assert.throws(
      () => svc.convertPurchaseRequestToPo(pr.id, { ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    const po = svc.convertPurchaseRequestToPo(pr.id, { ledgerId: active.id, actor: admin });
    assert.throws(
      () => svc.receiveGoods(po.id, { receivedQty: 1, receiptDate: '2026-07-12', ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    assert.throws(
      () => svc.receiveGoods(po.id, { receivedQty: 1, receiptDate: 'not-a-date', ledgerId: active.id, actor: admin }),
      (err) => err.status === 400 && err.code === 'INVALID_DATE'
    );
    svc.receiveGoods(po.id, { receivedQty: 1, receiptDate: '2026-07-12', ledgerId: active.id, actor: admin });
    assert.throws(
      () => svc.performThreeWayMatch(po.id, { invoiceNumber: 'INV', invoiceTotalCents: 500, ledgerId: ledger2.id, actor: admin }),
      (err) => err.status === 404
    );
    const matched = svc.performThreeWayMatch(po.id, { invoiceNumber: 'INV', invoiceTotalCents: 500, ledgerId: active.id, actor: admin });
    assert.equal(matched.matchStatus, 'MATCHED');
    assert.ok(audits.length >= 10, 'all commercial mutations must emit audit records');
    assert.ok(audits.some((a) => a.action === 'commercial.quote.created' && a.actor?.id === admin.id));

    const rejected = svc.createPurchaseRequest({ ledgerId: active.id, requester: 'alice', supplierName: 'Rejected Co', quantity: 1, unitCostCents: 100, actor: admin });
    db.prepare("UPDATE commercial_purchase_requests SET status = 'REJECTED' WHERE id = ?").run(rejected.id);
    assert.throws(
      () => svc.approvePurchaseRequest(rejected.id, { approver: 'bob', ledgerId: active.id, actor: admin }),
      (err) => err.status === 409 && err.code === 'INVALID_PR_STATE'
    );
    assert.ok(expense);
  } finally {
    db.close();
  }
});

test('#1395 AC-02.2: commercial postings fail closed without AR/GST/ledger and never silently book tax to revenue', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const active = ledger.listLedgers()[0];
    const svc = createCommercialLifecycleService(db, ledger);
    const quote = svc.createQuote({ ledgerId: active.id, customerName: 'Customer', quantity: 1, unitPriceCents: 1000, taxCents: 100 });
    const { salesOrder } = svc.acceptQuote(quote.id, { ledgerId: active.id });
    svc.recordDelivery(salesOrder.id, { deliveredQty: 1, deliveryDate: '2026-07-01', ledgerId: active.id });
    assert.throws(
      () => svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-02', ledgerId: active.id }),
      (err) => err.status === 422 && err.code === 'GL_ACCOUNT_MISSING'
    );
    ledger.createAccount({ code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' }, active.id);
    assert.throws(
      () => svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-02', ledgerId: active.id }),
      (err) => err.status === 422 && err.code === 'GL_ACCOUNT_MISSING'
    );
    const noLedgerSvc = createCommercialLifecycleService(db, null);
    const q2 = noLedgerSvc.createQuote({ ledgerId: active.id, customerName: 'Customer 2', quantity: 1, unitPriceCents: 1000, taxCents: 0 });
    const so2 = noLedgerSvc.acceptQuote(q2.id, { ledgerId: active.id }).salesOrder;
    noLedgerSvc.recordDelivery(so2.id, { deliveredQty: 1, deliveryDate: '2026-07-01', ledgerId: active.id });
    assert.throws(
      () => noLedgerSvc.invoiceSalesOrder(so2.id, { entryDate: '2026-07-02', ledgerId: active.id }),
      (err) => err.status === 503 && err.code === 'GL_POSTING_UNAVAILABLE'
    );
  } finally {
    db.close();
  }
});

test('#1395 AC-03.1: legacy AP/AR duplicate allocations, transactions, account checks, asset contra/order/disposal and rollback', () => {
  const { db, ledger, admin, active, cash, expense, ap, revenue } = setupLedger();
  try {
    const payables = createPayables(db, ledger);
    const receivables = createReceivables(db, ledger, payables);
    const assets = createAssets(db, ledger);
    const vendor = payables.createContact({ contactType: 'vendor', name: 'Vendor' }, active.id, admin);
    const customer = payables.createContact({ contactType: 'customer', name: 'Customer' }, active.id, admin);
    const bill = payables.createBill({ vendorId: vendor.id, billDate: '2026-01-01', lines: [{ accountId: expense.id, amount: '100.00' }] }, active.id, admin).bill;
    const invoice = receivables.createInvoice({ customerId: customer.id, invoiceDate: '2026-01-01', lines: [{ accountId: revenue.id, amount: '100.00' }] }, active.id, admin).invoice;
    const journalCountBefore = db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c;

    assert.throws(
      () => payables.payBills({ paymentDate: '2026-01-02', paymentAccountId: cash.id, allocations: [{ billId: bill.id, amount: '10.00' }, { billId: bill.id, amount: '10.00' }] }, active.id, admin),
      (err) => err.status === 422 && err.code === 'DUPLICATE_ALLOCATION'
    );
    assert.throws(
      () => receivables.receivePayment({ paymentDate: '2026-01-02', depositAccountId: cash.id, allocations: [{ invoiceId: invoice.id, amount: '10.00' }, { invoiceId: invoice.id, amount: '10.00' }] }, active.id, admin),
      (err) => err.status === 422 && err.code === 'DUPLICATE_ALLOCATION'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, journalCountBefore);
    assert.equal(payables.listBills(active.id).find((b) => b.id === bill.id).balanceDueCents, 10000);

    assert.throws(
      () => payables.payBills({ paymentDate: '2026-01-02', paymentAccountId: expense.id, allocations: [{ billId: bill.id, amount: '10.00' }] }, active.id, admin),
      (err) => err.status === 400
    );
    assert.throws(
      () => receivables.receivePayment({ paymentDate: '2026-01-02', depositAccountId: ap.id, allocations: [{ invoiceId: invoice.id, amount: '10.00' }] }, active.id, admin),
      (err) => err.status === 400
    );
    const prepaid = ledger.createAccount({ code: '1310', name: 'Prepaid Expense', type: 'asset', subtype: 'current_asset' }, active.id);
    assert.throws(
      () => receivables.postBadDebtAdjustment(active.id, { entryDate: '2026-06-01', badDebtExpenseAccountId: expense.id, allowanceAccountId: prepaid.id }, admin),
      (err) => err.status === 400
    );

    db.exec("CREATE TRIGGER fail_invoice_line BEFORE INSERT ON invoice_lines BEGIN SELECT RAISE(ABORT, 'forced invoice line failure'); END;");
    const jeBeforeTrigger = db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c;
    assert.throws(
      () => receivables.createInvoice({ customerId: customer.id, invoiceDate: '2026-02-01', lines: [{ accountId: revenue.id, amount: '50.00' }] }, active.id, admin),
      /forced invoice line failure/
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, jeBeforeTrigger);
    db.exec('DROP TRIGGER fail_invoice_line;');

    const assetAcc = ledger.createAccount({ code: '1510', name: 'Equipment', type: 'asset', subtype: 'ppe' }, active.id);
    const nonContra = ledger.createAccount({ code: '1311', name: 'Ordinary Prepaid Asset', type: 'asset', subtype: 'current_asset' }, active.id);
    const accumAcc = ledger.createAccount({ code: '1592', name: 'Accumulated Depreciation', type: 'asset', subtype: 'ppe', isContra: true }, active.id);
    const deprAcc = ledger.createAccount({ code: '5410', name: 'Depreciation Expense', type: 'expense', subtype: 'operating_expense' }, active.id);
    const gainAcc = ledger.createAccount({ code: '4910', name: 'Gain on Disposal', type: 'income' }, active.id);
    assert.throws(
      () => assets.createFixedAsset({ name: 'Bad Contra', assetAccountId: assetAcc.id, accumDeprAccountId: nonContra.id, deprExpenseAccountId: deprAcc.id, purchaseDate: '2026-01-01', cost: '100.00', usefulLifeMonths: 2 }, active.id, admin),
      (err) => err.status === 400
    );
    const asset = assets.createFixedAsset(
      { name: 'Equipment', assetAccountId: assetAcc.id, accumDeprAccountId: accumAcc.id, deprExpenseAccountId: deprAcc.id, purchaseDate: '2026-01-01', cost: '1000.00', salvageValue: '0.00', usefulLifeMonths: 1 },
      active.id,
      admin
    );
    assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-01' }, admin);
    assert.throws(
      () => assets.disposeFixedAsset(asset.id, { disposalDate: '2026-01-15', proceeds: '100.00', proceedsAccountId: cash.id, gainLossAccountId: gainAcc.id }, active.id, admin),
      (err) => err.status === 409 && err.code === 'ASSET_DISPOSAL_ORDER_INVALID'
    );
    assert.throws(
      () => assets.disposeFixedAsset(asset.id, { disposalDate: '2026-02-15', proceeds: '100.00', proceedsAccountId: assetAcc.id, gainLossAccountId: gainAcc.id }, active.id, admin),
      (err) => err.status === 400
    );
    db.exec("CREATE TRIGGER fail_disposal BEFORE UPDATE ON fixed_assets BEGIN SELECT RAISE(ABORT, 'forced disposal failure'); END;");
    const jeBeforeDisposal = db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c;
    assert.throws(
      () => assets.disposeFixedAsset(asset.id, { disposalDate: '2026-02-15', proceeds: '100.00', proceedsAccountId: cash.id, gainLossAccountId: gainAcc.id }, active.id, admin),
      /forced disposal failure/
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, jeBeforeDisposal);
  } finally {
    db.close();
  }
});

test('#1395 AC-03.2: approvals enforce null-ID SoD, payload amount verification and fail closed when subledger unavailable', () => {
  const { db, ledger, admin, active, cash, expense } = setupLedger();
  try {
    const payables = createPayables(db, ledger);
    const receivables = createReceivables(db, ledger, payables);
    const approvals = createApprovals(db, ledger, payables, receivables);
    const auth = createAuth(db);
    const controller = auth.listUsers().find((u) => u.role === 'controller')
      || auth.createUser({ username: 'approver1', givenName: 'A', familyName: 'One', password: 'Ledger-Pass-91!', role: 'controller' });
    const journalPayload = (amount) => ({
      entryDate: '2026-06-01',
      description: 'Approval payload test',
      lines: [
        { accountId: expense.id, debit: amount },
        { accountId: cash.id, credit: amount },
      ],
    });

    assert.throws(
      () => approvals.submitApprovalRequest({
        entityType: 'journal_entry',
        amountCents: 5000,
        summary: 'Mismatch',
        payload: journalPayload('60.00'),
      }, active.id, admin),
      (err) => err.status === 422 && err.code === 'APPROVAL_AMOUNT_MISMATCH'
    );

    const creator = { ...admin, id: null, username: 'service.creator' };
    const nullIdReq = approvals.submitApprovalRequest({
      entityType: 'journal_entry',
      amountCents: 5000,
      summary: 'Null ID principal',
      payload: journalPayload('50.00'),
    }, active.id, creator);
    assert.throws(
      () => approvals.approveRequest(nullIdReq.id, active.id, { ...creator, id: null, username: 'service.creator' }),
      (err) => err.status === 403 && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );

    const tampered = approvals.submitApprovalRequest({
      entityType: 'journal_entry',
      amountCents: 75000,
      summary: 'Tamper check',
      payload: journalPayload('750.00'),
    }, active.id, admin);
    db.prepare('UPDATE approval_requests SET payload_json = ? WHERE id = ?').run(JSON.stringify(journalPayload('600.00')), tampered.id);
    assert.throws(
      () => approvals.approveRequest(tampered.id, active.id, controller),
      (err) => err.status === 422 && err.code === 'APPROVAL_AMOUNT_MISMATCH'
    );
    assert.equal(approvals.listApprovalRequests(active.id).find((r) => r.id === tampered.id).status, 'pending_approval');

    const noSubledger = createApprovals(db, ledger, null, null);
    const prReq = noSubledger.submitApprovalRequest({
      entityType: 'purchase_order',
      amountCents: 5000,
      summary: 'PO without Payables',
      payload: { lines: [{ accountId: expense.id, amount: '50.00' }] },
    }, active.id, admin);
    assert.throws(
      () => noSubledger.approveRequest(prReq.id, active.id, controller),
      (err) => err.status === 503 && err.code === 'APPROVAL_SUBLEDGER_UNAVAILABLE'
    );
    assert.equal(noSubledger.listApprovalRequests(active.id).find((r) => r.id === prReq.id).status, 'pending_approval');
  } finally {
    db.close();
  }
});
