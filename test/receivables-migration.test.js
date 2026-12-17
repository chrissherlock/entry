import test from 'node:test';
import assert from 'node:assert/strict';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import { createReceivablesService } from '../apps/receivables/service.js';
import { migrateLegacyReceivables } from '../apps/receivables/migrate-legacy.js';

test('legacy AR migration is idempotent and preserves posted balances without reposting journals', () => {
  const db = openReceivablesDatabase(':memory:');
  try {
    const legacyPayables = {
      listContacts: () => [{
        id: 77, name: 'Legacy Customer Pty Ltd', taxId: 'ABN-77',
        address: '1 Legacy Street', paymentTermsDays: 30, isActive: true,
      }],
    };
    const legacyReceivables = {
      listInvoices: () => [{
        id: 11, customerId: 77, invoiceNumber: 'INV-1001',
        invoiceDate: '2026-10-01', dueDate: '2026-10-31',
        totalCents: 10000, paidCents: 4000, creditedCents: 1000,
        balanceDueCents: 5000, status: 'partial', journalEntryId: 501,
        createdByUsername: 'legacy.user', createdAt: '2026-10-01T10:00:00Z',
        lines: [{ description: 'Legacy service', amountCents: 10000, accountId: 4000 }],
      }],
      listInvoicePayments: () => [{
        id: 21, customerId: 77, paymentDate: '2026-10-15', paymentMethod: 'bank_transfer',
        referenceNumber: 'BANK-21', totalCents: 4000, journalEntryId: 502,
        allocations: [{ invoiceId: 11, amountCents: 4000 }],
      }],
      listCreditMemos: () => [
        { id: 31, customerId: 77, invoiceId: 11, memoNumber: 'CM-1001', memoDate: '2026-10-20', amountCents: 1000, journalEntryId: 503 },
        { id: 32, customerId: 77, invoiceId: null, memoNumber: '1002', memoDate: '2026-10-21', amountCents: 500, journalEntryId: 504 },
      ],
    };

    const first = migrateLegacyReceivables({ legacyReceivables, legacyPayables, targetDb: db, ledgerId: 1 });
    assert.deepEqual(first.migrated, { customers: 1, invoices: 1, receipts: 1, applications: 1, creditMemos: 2, skipped: 0 });
    assert.equal(first.journalsReposted, 0);

    const second = migrateLegacyReceivables({ legacyReceivables, legacyPayables, targetDb: db, ledgerId: 1 });
    assert.equal(second.migrated.customers, 0);
    assert.equal(second.migrated.invoices, 0);
    assert.equal(second.migrated.receipts, 0);
    assert.equal(second.migrated.creditMemos, 0);

    const service = createReceivablesService(db);
    const control = service.getControlBalancesForSlug('legacy-system', { ledgerId: 1 });
    assert.equal(control.balances[0].subledgerBalanceCents, 4500);
    assert.equal(service.getCreditExposure(1, '1').exposureCents, 4500);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_subledger_movements').get().n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_receipt_applications WHERE posting_status = \'POSTED\'').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_invoices WHERE invoice_type = \'CREDIT_MEMO\' AND balance_cents > 0').get().n, 1);
  } finally {
    db.close();
  }
});
