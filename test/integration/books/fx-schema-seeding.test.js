import test from 'node:test';
import assert from 'node:assert/strict';

import { createDatabase } from '../../../src/models/ledger/db.js';
import {
  ISO_4217_CURRENCIES,
  seedDefaultCurrencies,
} from '../../../src/models/finance/fx-schema.js';

test('default currency seeding is complete, idempotent, and preserves existing rows', () => {
  const db = createDatabase(':memory:');
  try {
    const expectedCodes = ISO_4217_CURRENCIES.map((currency) => currency.code).sort();
    const seededCodes = db.prepare('SELECT code FROM currencies ORDER BY code').all().map((row) => row.code);
    assert.deepEqual(seededCodes, expectedCodes);

    db.prepare("UPDATE currencies SET name = 'Australian Dollar (customised)', symbol = 'AU$', minor_units = 3, is_active = 0 WHERE code = 'AUD'").run();
    db.prepare("DELETE FROM currencies WHERE code = 'USD'").run();

    seedDefaultCurrencies(db);

    const rows = db.prepare('SELECT code, name, symbol, minor_units AS minorUnits, is_active AS isActive FROM currencies ORDER BY code').all();
    assert.deepEqual(rows.map((row) => row.code), expectedCodes);
    assert.equal(rows.length, ISO_4217_CURRENCIES.length);

    const customised = rows.find((row) => row.code === 'AUD');
    assert.equal(customised.name, 'Australian Dollar (customised)');
    assert.equal(customised.symbol, 'AU$');
    assert.equal(customised.minorUnits, 3);
    assert.equal(customised.isActive, 0);

    const restored = rows.find((row) => row.code === 'USD');
    assert.equal(restored.name, 'US Dollar');
    assert.equal(restored.symbol, '$');
    assert.equal(restored.minorUnits, 2);
    assert.equal(restored.isActive, 1);
  } finally {
    db.close();
  }
});
