import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../apps/treasury/service.js';
import { parseTreasuryStatementCsv, TreasuryStatementCsvError } from '../apps/treasury/statement-csv.js';

function csv(rows) {
  return [
    'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
    ...rows,
  ].join('\n');
}

test('Treasury CSV parser handles quoted commas and escaped quotes', () => {
  const parsed = parseTreasuryStatementCsv(csv([
    'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME, Pty Ltd","Customer said ""paid in full"""',
  ]));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].counterpartyName, 'ACME, Pty Ltd');
  assert.equal(parsed[0].description, 'Customer said "paid in full"');
});

test('Treasury statement import persists source lines and bank transactions atomically', () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({ bookId: 'book_csv', name: 'Operating Bank', currency: 'AUD' });
    const imported = service.importStatementCsv({
      accountId: account.id,
      fileName: 'december.csv',
      importedBy: 'treasury.operator',
      csvText: csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
        'bank-002,2026-12-02,2026-12-02,-1500,AUD,FEE,"Bank","Monthly fee"',
      ]),
    });
    assert.equal(imported.rowCount, 2);
    assert.equal(imported.createdTransactionIds.length, 2);
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 1);
    const lines = service.listStatementLines({ importId: imported.importId, accountId: account.id });
    assert.equal(lines.length, 2);
    assert.equal(lines[0].status, 'MATCHED');
    assert.ok(lines[0].transactionId > 0);
    const updated = service.getAccount(account.id);
    assert.equal(updated.ledgerBalanceCents, 11000);
    assert.equal(updated.clearedBalanceCents, 11000);

    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, fileName: 'copy.csv', importedBy: 'treasury.operator', csvText: csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
        'bank-002,2026-12-02,2026-12-02,-1500,AUD,FEE,"Bank","Monthly fee"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'DUPLICATE_STATEMENT_IMPORT'
    );

    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, fileName: 'overlap.csv', importedBy: 'treasury.operator', csvText: csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'DUPLICATE_STATEMENT_LINE'
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 1);
  } finally {
    db.close();
  }
});

test('Treasury statement import matches an existing operational transaction and clears it', () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({ name: 'Operating Bank' });
    const pending = service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 24000,
      postedDate: '2026-12-03',
      valueDate: '2026-12-03',
      clearingStatus: 'PENDING',
      externalRef: 'bank-match-01',
      description: 'Expected customer receipt',
    });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'treasury.operator',
      csvText: csv([
        'bank-match-01,2026-12-03,2026-12-03,24000,AUD,RECEIPT,"Customer","Receipt"',
      ]),
    });
    assert.deepEqual(imported.createdTransactionIds, []);
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.transactionId, pending.transactionId);
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 24000);
    const stored = db.prepare('SELECT clearing_status AS clearingStatus, reconciliation_status AS reconciliationStatus FROM treasury_transactions WHERE id = ?').get(pending.transactionId);
    assert.equal(stored.clearingStatus, 'CLEARED');
    assert.equal(stored.reconciliationStatus, 'MATCHED');
  } finally {
    db.close();
  }
});

test('Treasury statement import rejects conflicts and rolls back the entire batch', () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({ name: 'Operating Bank' });
    service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 10000,
      postedDate: '2026-12-04',
      valueDate: '2026-12-04',
      clearingStatus: 'PENDING',
      externalRef: 'conflict-01',
    });
    assert.throws(
      () => service.importStatementCsv({
        accountId: account.id,
        importedBy: 'treasury.operator',
        csvText: csv([
          'new-line,2026-12-04,2026-12-04,5000,AUD,RECEIPT,"Customer","First row"',
          'conflict-01,2026-12-04,2026-12-04,9999,AUD,RECEIPT,"Customer","Conflict"',
        ]),
      }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_TRANSACTION_CONFLICT'
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_statement_lines').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_transactions').get().n, 1);
  } finally {
    db.close();
  }
});

test('Treasury statement import rejects invalid dates, currency and malformed CSV', () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({ name: 'AUD Bank', currency: 'AUD' });
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: csv([
        'bad-date,2026-02-30,2026-03-01,1000,AUD,RECEIPT,"A","B"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_ROW_INVALID'
    );
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: csv([
        'wrong-currency,2026-12-01,2026-12-01,1000,USD,RECEIPT,"A","B"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_CURRENCY_MISMATCH'
    );
    assert.throws(
      () => parseTreasuryStatementCsv('external_ref,posted_date'),
      (err) => err instanceof TreasuryStatementCsvError && err.code === 'STATEMENT_CSV_EMPTY'
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 0);
  } finally {
    db.close();
  }
});
