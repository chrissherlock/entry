import test from 'node:test';
import assert from 'node:assert/strict';

import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';

function createBoundBooksDatabase(currency) {
  const db = createDatabase(':memory:', {
    bookkeepingSystemIdentity: {
      systemSlug: `currency-${currency.toLowerCase()}`,
      erpGuid: '123e4567-e89b-42d3-a456-426614174000',
      pathGenerationId: '123e4567-e89b-42d3-a456-426614174001',
      functionalCurrency: currency,
    },
  });
  db.prepare(`
    UPDATE books_system_currency_anchor
    SET provisioning_state = 'ACTIVE', updated_at = ?
    WHERE id = 1 AND provisioning_state = 'PROVISIONING'
  `).run(new Date().toISOString());
  return db;
}

test('new ledgers inherit the Bookkeeping System currency and reject conflicting inputs', (t) => {
  const db = createBoundBooksDatabase('USD');
  t.after(() => db.close());
  const ledger = createLedger(db);

  const inherited = ledger.createLedgerSystem({ name: 'Inherited USD ledger' });
  assert.equal(inherited.currency, 'USD');

  const explicitMatch = ledger.createLedgerSystem({ name: 'Explicit USD ledger', currency: 'USD' });
  assert.equal(explicitMatch.currency, 'USD');

  assert.throws(
    () => ledger.createLedgerSystem({ name: 'Conflicting AUD ledger', currency: 'AUD' }),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_MISMATCH'
  );

  const persisted = db.prepare('SELECT currency FROM ledgers ORDER BY id').all();
  assert.deepEqual(persisted.map((row) => row.currency), ['USD', 'USD', 'USD']);
});

test('Books persistence rejects direct ledger currency inserts and updates', (t) => {
  const db = createBoundBooksDatabase('GBP');
  t.after(() => db.close());

  assert.throws(
    () => db.prepare("INSERT INTO ledgers (name, currency) VALUES ('Forged USD ledger', 'USD')").run(),
    /Ledger currency must match the Bookkeeping System functional currency anchor/
  );

  assert.throws(
    () => db.prepare("UPDATE ledgers SET currency = 'USD' WHERE id = 1").run(),
    /Persisted ledger functional currency is immutable/
  );

  db.prepare("UPDATE ledgers SET name = 'Renamed GBP ledger' WHERE id = 1").run();
  assert.equal(db.prepare('SELECT name FROM ledgers WHERE id = 1').get().name, 'Renamed GBP ledger');
  assert.equal(db.prepare('SELECT currency FROM ledgers WHERE id = 1').get().currency, 'GBP');

  db.prepare("UPDATE system_settings SET default_currency = 'AUD' WHERE id = 1").run();
  const ledger = createLedger(db);
  assert.equal(ledger.resolveLedger(1).currency, 'GBP', 'the resolver must return the persisted ledger currency, not the current system default');
});

test('unbound legacy Books databases fail closed instead of inferring a currency', (t) => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());

  db.prepare(`
    UPDATE books_system_currency_anchor
    SET provisioning_state = 'UNBOUND'
    WHERE id = 1
  `).run();

  const ledger = createLedger(db);
  assert.throws(
    () => ledger.resolveLedger(1),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_UNAVAILABLE'
  );
  assert.throws(
    () => ledger.createLedgerSystem({ name: 'Unbound secondary ledger' }),
    (error) => error instanceof LedgerError &&
      error.code === 'BOOKS_SYSTEM_CURRENCY_UNAVAILABLE' &&
      error.status === 409
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 1);
});

test('ledger resolver fails closed when persisted currency is corrupt or conflicts with the Bookkeeping System anchor', (t) => {
  const mismatchedDb = createBoundBooksDatabase('GBP');
  const invalidDb = createBoundBooksDatabase('GBP');
  t.after(() => {
    mismatchedDb.close();
    invalidDb.close();
  });

  // Simulate corruption below the supported persistence boundary so the
  // resolver, rather than the write trigger, is responsible for failing closed.
  mismatchedDb.exec('DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;');
  mismatchedDb.prepare("UPDATE ledgers SET currency = 'USD' WHERE id = 1").run();
  assert.throws(
    () => createLedger(mismatchedDb).resolveLedger(1),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_AUTHORITY_MISMATCH'
  );

  invalidDb.exec('DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;');
  invalidDb.prepare("UPDATE ledgers SET currency = '' WHERE id = 1").run();
  assert.throws(
    () => createLedger(invalidDb).resolveLedger(1),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_UNAVAILABLE'
  );

  const nonCanonicalDb = createBoundBooksDatabase('GBP');
  t.after(() => nonCanonicalDb.close());
  nonCanonicalDb.exec('DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;');
  nonCanonicalDb.prepare("UPDATE ledgers SET currency = 'gbp' WHERE id = 1").run();
  assert.throws(
    () => createLedger(nonCanonicalDb).resolveLedger(1),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_UNAVAILABLE'
  );
});

test('standalone Books fixtures retain one AUD functional currency across secondary ledgers', (t) => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);

  const secondary = ledger.createLedgerSystem({ name: 'Standalone secondary ledger' });
  assert.equal(secondary.currency, 'AUD');
  assert.throws(
    () => ledger.createLedgerSystem({ name: 'Standalone USD ledger', currency: 'USD' }),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_MISMATCH'
  );
});
