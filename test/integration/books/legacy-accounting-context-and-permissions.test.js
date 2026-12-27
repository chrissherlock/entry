import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('each accounting transaction executes atomically in a DB transaction and records the acting user', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  const partner = auth.createUser({
    username: 'partner',
    displayName: 'Pat',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const income = ledger.listAccounts().find((a) => a.code === '4000');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  // Admin saves opening balances -> attributed to admin
  const opening = ledger.saveOpeningBalances(
    { entryDate: '2026-11-29', balances: [{ accountId: checking.id, amount: '2000.00' }] },
    undefined,
    admin
  );
  assert.equal(opening.entry.createdBy.id, admin.id);
  assert.equal(opening.entry.createdBy.username, 'admin');
  assert.equal(opening.entry.createdBy.displayName, 'Administrator');

  // Partner posts a standard transaction -> attributed to partner
  const tx = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29',
      description: 'Consulting payment',
      lines: [
        { accountId: checking.id, debitCents: 50000, creditCents: 0 },
        { accountId: income.id, debitCents: 0, creditCents: 50000 },
      ],
    },
    undefined,
    partner
  );
  assert.equal(tx.createdBy.id, partner.id);
  assert.equal(tx.createdBy.username, 'partner');
  assert.equal(tx.createdBy.displayName, 'Pat');

  // Disabled user cannot record transactions
  auth.updateUser(partner.id, { isDisabled: true }, admin.id);
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-11-29',
          description: 'Should fail for disabled user',
          lines: [
            { accountId: expense.id, debitCents: 1000, creditCents: 0 },
            { accountId: checking.id, debitCents: 0, creditCents: 1000 },
          ],
        },
        undefined,
        partner
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Prove true DB transaction atomicity: force a mid-transaction DB error on the 2nd line insert
  // and verify NEITHER the journal_entries row NOR the 1st journal_lines row persists!
  const beforeEntries = Number(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c);
  const beforeLines = Number(db.prepare('SELECT COUNT(*) AS c FROM journal_lines').get().c);

  db.exec(`
    CREATE TEMP TRIGGER fail_on_credit_line
    BEFORE INSERT ON journal_lines
    WHEN NEW.credit_cents = 12345
    BEGIN
      SELECT RAISE(ABORT, 'Simulated mid-transaction DB failure');
    END;
  `);

  assert.throws(() =>
    ledger.createJournalEntry(
      {
        entryDate: '2026-11-29',
        description: 'Must roll back completely',
        lines: [
          { accountId: expense.id, debitCents: 12345, creditCents: 0 },
          { accountId: checking.id, debitCents: 0, creditCents: 12345 },
        ],
      },
      undefined,
      admin
    )
  );

  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c),
    beforeEntries
  );
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM journal_lines').get().c), beforeLines);
});

test('wizard createLedgerSystem atomically creates custom metadata, custom Chart of Accounts, and opening balances', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);
  const admin = auth.listUsers()[0];

  const created = ledger.createLedgerSystem(
    {
      name: 'Australian Consulting',
      currency: 'AUD',
      fiscalYearStartMonth: 7,
      accountingMethod: 'cash',
      description: 'FY2026-27 books',
      accounts: [
        { code: '1010', name: 'ANZ Everyday', type: 'asset' },
        { code: '2010', name: 'GST Payable', type: 'liability' },
        { code: '3900', name: 'Opening Balance Equity', type: 'equity', isSystem: true },
        { code: '4010', name: 'Consulting Fees', type: 'income' },
        { code: '5010', name: 'Home Office', type: 'expense' },
      ],
      openingDate: '2026-07-01T00:00:00.000Z',
      openingDescription: 'FY26-27 Opening',
      openingBalances: [
        { accountCode: '1010', amount: '15000.00' },
        { accountCode: '2010', amount: '1200.50' },
      ],
    },
    admin
  );

  assert.equal(created.currency, 'AUD');
  assert.equal(created.fiscalYearStartMonth, 7);
  assert.equal(created.accountingMethod, 'cash');
  assert.equal(created.description, 'FY2026-27 books');

  const accounts = ledger.listAccounts(created.id);
  assert.equal(accounts.length, 5);
  assert.equal(accounts.some((a) => a.code === '1010' && a.name === 'ANZ Everyday'), true);

  const summary = ledger.getSummary(created.id);
  assert.equal(summary.totals.assetsCents, 1500000);
  assert.equal(summary.totals.liabilitiesCents, 120050);
  assert.equal(summary.totals.equityCents, 1379950);
  assert.equal(summary.totals.isTrialBalanceBalanced, true);

  const opening = ledger.getOpeningBalances(created.id);
  assert.equal(opening.entry.createdBy.username, 'admin');

  // Omitting fiscal year dates chooses sane start/end dates based on currency and opening date
  const auDefault = ledger.createLedgerSystem(
    { name: 'AU Auto FY', currency: 'AUD', openingDate: '2026-11-29' },
    admin
  );
  const createCurrencySystem = (slug, currency, erpGuid, pathGenerationId) => {
    const currencyDb = createDatabase(':memory:', {
      bookkeepingSystemIdentity: {
        systemSlug: slug,
        erpGuid,
        pathGenerationId,
        functionalCurrency: currency,
      },
    });
    currencyDb.prepare(
      "UPDATE books_system_currency_anchor SET provisioning_state = 'ACTIVE', updated_at = ? WHERE id = 1"
    ).run(new Date().toISOString());
    return { db: currencyDb, ledger: createLedger(currencyDb) };
  };
  const uk = createCurrencySystem('uk-books', 'GBP',
    '123e4567-e89b-42d3-a456-426614174010', '123e4567-e89b-42d3-a456-426614174011');
  const nz = createCurrencySystem('nz-books', 'NZD',
    '123e4567-e89b-42d3-a456-426614174012', '123e4567-e89b-42d3-a456-426614174013');
  const us = createCurrencySystem('us-books', 'USD',
    '123e4567-e89b-42d3-a456-426614174014', '123e4567-e89b-42d3-a456-426614174015');
  t.after(() => {
    uk.db.close();
    nz.db.close();
    us.db.close();
  });
  const ukDefault = uk.ledger.createLedgerSystem({ name: 'UK Auto FY', openingDate: '2026-11-29' });
  const nzDefault = nz.ledger.createLedgerSystem({ name: 'NZ Auto FY', openingDate: '2026-11-29' });
  const usDefault = us.ledger.createLedgerSystem({ name: 'US Auto FY', openingDate: '2026-11-29' });
  assert.equal(auDefault.fiscalYearStart, '2026-07-01T00:00:00.000Z');
  assert.equal(auDefault.fiscalYearEnd, '2027-06-30T00:00:00.000Z');
  assert.equal(ukDefault.fiscalYearStart, '2026-04-06T00:00:00.000Z');
  assert.equal(ukDefault.fiscalYearEnd, '2027-04-05T00:00:00.000Z');
  assert.equal(nzDefault.fiscalYearStart, '2026-04-01T00:00:00.000Z');
  assert.equal(nzDefault.fiscalYearEnd, '2027-03-31T00:00:00.000Z');
  assert.equal(usDefault.fiscalYearStart, '2026-01-01T00:00:00.000Z');
  assert.equal(usDefault.fiscalYearEnd, '2026-12-31T00:00:00.000Z');

  // Invalid fiscal year range (end <= start) rejected
  assert.throws(
    () =>
      ledger.createLedgerSystem(
        {
          name: 'Invalid FY',
          currency: 'AUD',
          fiscalYearStart: '2026-07-01',
          fiscalYearEnd: '2026-06-30',
        },
        admin
      ),
    LedgerError
  );

  // If opening balances fail validation, the entire system creation rolls back cleanly
  const beforeLedgers = ledger.listLedgers().length;
  assert.throws(
    () =>
      ledger.createLedgerSystem(
        {
          name: 'Broken System',
          currency: 'USD',
          accounts: [{ code: '1000', name: 'Cash', type: 'asset' }],
          openingDate: '2026-07-01',
          openingBalances: [{ accountCode: '9999', amount: '500' }],
        },
        admin
      ),
    LedgerError
  );
  assert.equal(ledger.listLedgers().length, beforeLedgers);
});

test('only administrators can set opening balances', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  const member = auth.createUser({
    username: 'bookkeeper',
    givenName: 'Sam',
    familyName: 'Taylor',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });

  const checking = ledger.listAccounts().find((a) => a.code === '1100');

  // Standard user blocked from saving opening balances
  assert.throws(
    () =>
      ledger.saveOpeningBalances(
        { entryDate: '2026-11-29', balances: [{ accountId: checking.id, amount: '500.00' }] },
        undefined,
        member
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Standard user blocked from creating a system with opening balances
  assert.throws(
    () =>
      ledger.createLedgerSystem(
        {
          name: 'Blocked System',
          currency: 'AUD',
          openingDate: '2026-11-29',
          openingBalances: [{ accountCode: '1100', balanceCents: 10000 }],
        },
        member
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Admin succeeds on both
  const saved = ledger.saveOpeningBalances(
    { entryDate: '2026-11-29', balances: [{ accountId: checking.id, amount: '500.00' }] },
    undefined,
    admin
  );
  assert.equal(saved.balances.length, 1);
  assert.equal(saved.balances[0].balanceCents, 50000);

  const createdByAdmin = ledger.createLedgerSystem(
    {
      name: 'Admin Opening System',
      currency: 'AUD',
      openingDate: '2026-11-29',
      openingBalances: [{ accountCode: '1100', balanceCents: 25000 }],
    },
    admin
  );
  assert.equal(ledger.getOpeningBalances(createdByAdmin.id).balances[0].balanceCents, 25000);
});
