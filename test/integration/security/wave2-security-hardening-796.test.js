import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createSharedIdentity, ensureIdentitySchema } from '../../../packages/shared-identity/index.js';
import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';
import { openTaxDatabase } from '../../../apps/tax/db.js';
import { createTaxService } from '../../../apps/tax/service.js';

test('#919: shared-identity rejects malformed/non-array/empty role metadata instead of granting owner', () => {
  const db = new DatabaseSync(':memory:');
  ensureIdentitySchema(db);
  const identity = createSharedIdentity(db, { signingSecret: 'test-secret-919' });
  const tenantGuid = '11111111-1111-4111-8111-111111111111';

  // Issuing a token with missing, empty, or non-array roles fails closed
  for (const badRoles of [undefined, null, [], 'owner', { role: 'owner' }, ['']]) {
    assert.throws(
      () => identity.issueContextToken(
        { userId: 1, username: 'alice', roles: badRoles },
        { tenantErpGuid: tenantGuid, principalType: 'human', principalId: '1' }
      ),
      /Invalid claims\.roles/
    );
  }

  // Valid explicit role succeeds and verifies
  const token = identity.issueContextToken(
    { userId: 1, username: 'alice', roles: ['viewer'] },
    { tenantErpGuid: tenantGuid, principalType: 'human', principalId: '1' }
  );
  const verified = identity.verifyContextToken(token);
  assert.deepEqual(verified.roles, ['viewer']);

  // Malformed persisted roles_json throws instead of returning ['owner']
  const bob = identity.upsertUser({ username: 'bob', password: 'StrongPassword!123', roles: ['operator'] });
  db.prepare("UPDATE shared_users SET roles_json = '{corrupt' WHERE id = ?").run(bob.userId);
  assert.throws(() => identity.getUserById(bob.userId), /malformed JSON/);

  db.prepare("UPDATE shared_users SET roles_json = '[]' WHERE id = ?").run(bob.userId);
  assert.throws(() => identity.getUserById(bob.userId), /non-empty array/);
  db.close();
});

test('#924: Books SQLite triggers block cross-ledger journal lines and posted journal deletion', () => {
  const db = createBooksDb(':memory:');
  const ledger = createLedger(db);
  const l1 = ledger.resolveLedger(null);
  const l2Info = db.prepare(
    "INSERT INTO ledgers (name, currency, accounting_method, created_at) VALUES ('Second Entity Ledger', 'AUD', 'accrual', datetime('now'))"
  ).run();
  const l2Id = Number(l2Info.lastInsertRowid);
  const foreignAccInfo = db.prepare(
    "INSERT INTO accounts (ledger_id, code, name, type, is_active, created_at) VALUES (?, '1010', 'Foreign Cash', 'asset', 1, datetime('now'))"
  ).run(l2Id);
  const foreignAcc = { id: Number(foreignAccInfo.lastInsertRowid) };

  const l1Accounts = ledger.listAccounts(l1.id);
  const a1 = l1Accounts[0];
  const a2 = l1Accounts[1];

  const entry = ledger.createJournalEntry(
    {
      entryDate: '2026-03-10',
      description: 'Valid balanced entry',
      entryType: 'standard',
      lines: [
        { accountId: a1.id, debit: '100.00', credit: '0' },
        { accountId: a2.id, debit: '0', credit: '100.00' },
      ],
    },
    l1.id,
    null
  );

  // Direct SQL inserting a line referencing an account from ledger 2 into ledger 1's journal fails
  assert.throws(
    () => db.prepare('INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES (?, ?, 500, 0)').run(entry.id, foreignAcc.id),
    /JOURNAL_LINE_LEDGER_MISMATCH/
  );

  // Direct SQL deleting posted journal lines or entries fails
  assert.throws(
    () => db.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(entry.id),
    /POSTED_JOURNAL_DELETE_FORBIDDEN/
  );
  assert.throws(
    () => db.prepare('DELETE FROM journal_entries WHERE id = ?').run(entry.id),
    /POSTED_JOURNAL_DELETE_FORBIDDEN/
  );
  db.close();
});

test('#933: Investments FIFO sell executes atomically in IMMEDIATE transaction and prevents stale lot over-consumption', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-inv933-'));
  try {
    const dbPath = path.join(dir, 'inv.db');
    const db = openInvestmentsDatabase(dbPath);
    const inv = createInvestmentsService(db);
    const sec = inv.createSecurity({ ticker: 'VAS.AX', name: 'Vanguard Aus Shares', assetClass: 'ETF', currency: 'AUD' });
    inv.recordBuyTrade({ securityId: sec.id, units: '10', unitPrice: '100', tradeDate: '2026-01-10', emitOutbox: false });

    const sell1 = inv.recordSellTrade({ securityId: sec.id, units: '6', unitPrice: '110', tradeDate: '2026-02-01', emitOutbox: false });
    assert.ok(sell1.tradeId > 0);

    // Attempting to sell more than remaining 4 units fails closed
    assert.throws(
      () => inv.recordSellTrade({ securityId: sec.id, units: '5', unitPrice: '110', tradeDate: '2026-02-02', emitOutbox: false }),
      (err) => err.code === 'INSUFFICIENT_UNITS'
    );
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#934/#937: Payables enforces composite supplier/PO/receipt/invoice ownership and prevents receipt reuse across invoices', () => {
  const db = openPayablesDatabase(':memory:');
  const ap = createPayablesService(db);
  const s1 = ap.createSupplier({ supplierCode: 'SUP-1', legalName: 'Supplier One Pty Ltd' });
  const s2 = ap.createSupplier({ supplierCode: 'SUP-2', legalName: 'Supplier Two Pty Ltd' });
  const po = ap.createPurchaseOrder({ supplierId: s1.id, poNumber: 'PO-934', subtotalCents: 100000, taxCents: 0 });

  // #934: receipt under wrong supplier fails at service & DB boundary
  assert.throws(
    () => ap.recordReceipt({ purchaseOrderId: po.id, supplierId: s2.id, receiptNumber: 'GRN-BAD', receivedCents: 100000 }),
    (err) => err.code === 'SUPPLIER_PO_MISMATCH'
  );
  assert.throws(
    () => db.prepare("INSERT INTO payables_receipts (book_id, purchase_order_id, supplier_id, receipt_number, receipt_type, received_cents, received_by, inspection_status) VALUES ('default', ?, ?, 'GRN-RAW', 'GOODS_RECEIPT', 100000, 'u', 'PASSED')").run(po.id, s2.id),
    /PAYABLES_RECEIPT_PO_OWNERSHIP_MISMATCH/
  );

  // Valid receipt under s1
  const rec = ap.recordReceipt({ purchaseOrderId: po.id, supplierId: s1.id, receiptNumber: 'GRN-OK', receivedCents: 100000 });

  // #934: invoice under wrong supplier fails
  assert.throws(
    () => ap.captureAndMatchInvoice({
      supplierId: s2.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-WRONG-SUP',
      subtotalCents: 100000,
      taxCents: 0,
      requireThreeWayMatch: true,
    }),
    (err) => err.code === 'SUPPLIER_PO_MISMATCH'
  );

  // #937: first 3-way matched invoice consumes receipt allocation; second invoice cannot reuse the same receipt!
  const first = ap.captureAndMatchInvoice({
    supplierId: s1.id,
    purchaseOrderId: po.id,
    invoiceNumber: 'INV-1',
    subtotalCents: 100000,
    taxCents: 0,
    requireThreeWayMatch: true,
  });
  assert.equal(first.invoice.matchStatus, 'MATCHED');

  const second = ap.captureAndMatchInvoice({
    supplierId: s1.id,
    purchaseOrderId: po.id,
    invoiceNumber: 'INV-2',
    subtotalCents: 100000,
    taxCents: 0,
    requireThreeWayMatch: true,
  });
  assert.equal(second.invoice.matchStatus, 'EXCEPTION_HOLD');

  // Direct SQL over-allocation trigger also fires
  assert.throws(
    () => db.prepare("INSERT INTO payables_invoice_receipt_allocations (invoice_id, receipt_id, purchase_order_id, allocated_cents, status) VALUES (?, ?, ?, 1, 'ACTIVE')").run(second.invoice.id, rec.id, po.id),
    /PAYABLES_RECEIPT_OVER_ALLOCATED/
  );
  db.close();
});

test('#936: Tax period enforces controlled forward transitions, blocks locked/lodged reopening via status setter, and requires audited reopen capability', () => {
  const db = openTaxDatabase(':memory:');
  const tax = createTaxService(db);
  const period = tax.createTaxPeriod({
    taxPeriodId: 'FY26-Q3',
    periodType: 'QUARTERLY',
    startDate: '2026-01-01',
    endDate: '2026-03-31',
  });
  assert.equal(period.status, 'OPEN');

  // Skipping OPEN -> LOCKED fails
  assert.throws(
    () => tax.setTaxPeriodStatus('FY26-Q3', 'LOCKED'),
    (err) => err.code === 'INVALID_TAX_PERIOD_TRANSITION'
  );

  // Valid forward progression: OPEN -> REVIEW -> LODGED -> LOCKED
  assert.equal(tax.setTaxPeriodStatus('FY26-Q3', 'REVIEW', { actorId: 'tax-1' }).status, 'REVIEW');
  assert.equal(tax.setTaxPeriodStatus('FY26-Q3', 'LODGED', { actorId: 'tax-1' }).status, 'LODGED');
  assert.equal(tax.setTaxPeriodStatus('FY26-Q3', 'LOCKED', { actorId: 'tax-1' }).status, 'LOCKED');

  // Ordinary status setter cannot reopen LOCKED period
  assert.throws(
    () => tax.setTaxPeriodStatus('FY26-Q3', 'OPEN'),
    (err) => err.code === 'TAX_PERIOD_LOCKED'
  );

  // Direct SQL update cannot bypass lock trigger
  assert.throws(
    () => db.prepare("UPDATE tax_periods SET status = 'OPEN' WHERE tax_period_id = 'FY26-Q3'").run(),
    /TAX_PERIOD_INVALID_STATUS_TRANSITION/
  );

  // Exceptional reopen without capability fails closed
  assert.throws(
    () => tax.reopenTaxPeriod('FY26-Q3', { actorId: 'tax-admin', reason: 'BAS amendment required by ATO', hasReopenCapability: false }),
    (err) => err.code === 'TAX_REOPEN_FORBIDDEN'
  );

  // Exceptional reopen with capability + reason succeeds and writes audit row
  const reopened = tax.reopenTaxPeriod('FY26-Q3', {
    actorId: 'tax-admin',
    reason: 'BAS amendment required by ATO',
    hasReopenCapability: true,
  });
  assert.equal(reopened.status, 'OPEN');
  const auditRows = db.prepare("SELECT * FROM tax_period_status_audit WHERE tax_period_id = 'FY26-Q3' AND is_exceptional_reopen = 1").all();
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].actor_id, 'tax-admin');
  db.close();
});
