import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';

test('Layer 2 Slice 1: Three-tier balances (Ledger, Cleared, Float) and value-dated daily offset feed', () => {
  const db = openTreasuryDatabase(':memory:');
  const svc = createTreasuryService(db);
  try {
    const offsetAcct = svc.createAccount({
      bookId: 'book_home',
      name: '100% Mortgage Offset',
      profileType: 'PERSONAL',
      accountType: 'OFFSET_MORTGAGE',
      openingBalanceCents: 5000000, // $50,000.00
      openingDate: '2026-11-01',
    });
    assert.equal(offsetAcct.ledgerBalanceCents, 5000000);
    assert.equal(offsetAcct.clearedBalanceCents, 5000000);
    assert.equal(offsetAcct.floatCents, 0);

    // Cheque deposit posted Nov 3 but PENDING clearance -> increases Ledger & Float, NOT Cleared
    const pendingRes = svc.recordTransaction({
      accountId: offsetAcct.id,
      txnType: 'RECEIPT',
      amountCents: 500000, // +$5,000
      postedDate: '2026-11-03',
      valueDate: '2026-11-05',
      clearingStatus: 'PENDING',
      description: 'Uncleared cheque',
    });
    assert.equal(pendingRes.account.ledgerBalanceCents, 5500000);
    assert.equal(pendingRes.account.clearedBalanceCents, 5000000);
    assert.equal(pendingRes.account.floatCents, 500000);

    // Imported bank evidence is the only path that moves a transaction into cleared funds.
    const statement = svc.importStatementCsv({
      accountId: offsetAcct.id,
      importedBy: 'user:treasury-test',
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        'BANK-SWEEP-001,2026-11-05,2026-11-04,1000000,AUD,TRANSFER_IN,"Employer","Paycheck sweep"',
      ].join('\n'),
    });
    const statementLine = svc.listStatementLines({ importId: statement.importId })[0];
    svc.createTransactionFromStatementLine({
      statementLineId: statementLine.statementLineId,
      createdBy: 'user:treasury-test',
    });

    const feed = svc.getDailyClearedBalanceFeed(offsetAcct.id, {
      fromDate: '2026-11-01',
      toDate: '2026-11-05',
    });
    assert.equal(feed.daily.length, 5);
    assert.equal(feed.daily.find((d) => d.balanceDate === '2026-11-03').closingClearedCents, 5000000);
    assert.equal(feed.daily.find((d) => d.balanceDate === '2026-11-04').closingClearedCents, 6000000);
    assert.equal(feed.daily.find((d) => d.balanceDate === '2026-11-05').closingClearedCents, 6000000);
  } finally {
    db.close();
  }
});

test('Layer 2 Slice 1: Virtual sinking-fund buckets prevent over-allocation and dual-control payments enforce SoD', () => {
  const db = openTreasuryDatabase(':memory:');
  const svc = createTreasuryService(db);
  try {
    const acct = svc.createAccount({
      bookId: 'book_biz',
      name: 'Operating Bank',
      openingBalanceCents: 1000000, // $10,000
      openingDate: '2026-11-01',
    });

    const b1 = svc.createVirtualBucket({ accountId: acct.id, name: 'Emergency Fund', targetCents: 1000000, allocatedCents: 700000 });
    assert.equal(b1.allocatedCents, 700000);

    assert.throws(
      () => svc.createVirtualBucket({ accountId: acct.id, name: 'Tax Reserve', targetCents: 500000, allocatedCents: 400000 }),
      (err) => err instanceof TreasuryError && err.code === 'BUCKET_OVER_ALLOCATED'
    );

    // Dual-control payment in MULTI_USER_SOD
    const pay = svc.initiatePayment({
      bookId: 'book_biz',
      sourceAccountId: acct.id,
      beneficiaryName: 'Supplier Pty Ltd',
      amountCents: 250000,
      initiatedBy: 'dealer.alice',
      governanceMode: 'MULTI_USER_SOD',
    });
    assert.equal(pay.status, 'PENDING_APPROVAL');

    // Initiator cannot self-approve
    assert.throws(
      () => svc.approvePayment({ paymentId: pay.id, approverId: 'dealer.alice' }),
      (err) => err instanceof TreasuryError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );

    // Independent approver succeeds
    const approved = svc.approvePayment({ paymentId: pay.id, approverId: 'controller.bob' });
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.approvedBy, 'controller.bob');
  } finally {
    db.close();
  }
});
