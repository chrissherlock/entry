import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestLedger } from '../src/controllers/ledger-events.js';

test('ledger-event controller refuses to reuse a request ledger bound to another database', () => {
  const databaseA = { name: 'tenant-a' };
  const databaseB = { name: 'tenant-b' };
  const ledgerA = { database: databaseA };
  let factoryCalls = 0;

  const selected = resolveRequestLedger(
    databaseB,
    { db: databaseA, ledger: ledgerA },
    (database) => {
      factoryCalls += 1;
      return { database };
    }
  );

  assert.equal(factoryCalls, 1, 'mismatched request context must use a database-local ledger');
  assert.equal(selected.database, databaseB);
  assert.notEqual(selected, ledgerA);
});

test('ledger-event controller reuses a request ledger only when its database handle is identical', () => {
  const database = { name: 'tenant-a' };
  const ledger = { database };
  let factoryCalls = 0;

  const selected = resolveRequestLedger(
    database,
    { db: database, ledger },
    () => {
      factoryCalls += 1;
      return {};
    }
  );

  assert.equal(selected, ledger);
  assert.equal(factoryCalls, 0);
});
