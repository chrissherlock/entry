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

    db.prepare("UPDATE currencies SET name = 'Australian Dollar (customised)', symbol = 'AU").run();
    db.prepare("DELETE FROM currencies WHERE code = 'USD'").run();

    seedDefaultCurrencies(db);

    const rows = db.prepare('SELECT code, name, is_active FROM currencies ORDER BY code').all();
    assert.deepEqual(rows.map((row) => row.code), expectedCodes);
    assert.equal(rows.length, ISO_4217_CURRENCIES.length);
    assert.deepEqual(
      rows.find((row) => row.code === 'AUD'),
      { code: 'AUD', name: 'Australian Dollar (customised)', symbol: 'AU,
      'existing currency configuration must not be overwritten'
    );
    assert.deepEqual(
      rows.find((row) => row.code === 'USD'),
      { code: 'USD', name: 'US Dollar', is_active: 1 },
      'a missing default currency must be restored'
    );
  } finally {
    db.close();
  }
});
, minor_units = 3, is_active = 0 WHERE code = 'AUD'").run();
    db.prepare("DELETE FROM currencies WHERE code = 'USD'").run();

    seedDefaultCurrencies(db);

    const rows = db.prepare('SELECT code, name, is_active FROM currencies ORDER BY code').all();
    assert.deepEqual(rows.map((row) => row.code), expectedCodes);
    assert.equal(rows.length, ISO_4217_CURRENCIES.length);
    assert.deepEqual(
      rows.find((row) => row.code === 'AUD'),
      { code: 'AUD', name: 'Australian Dollar (customised)', is_active: 0 },
      'existing currency configuration must not be overwritten'
    );
    assert.deepEqual(
      rows.find((row) => row.code === 'USD'),
      { code: 'USD', name: 'US Dollar', is_active: 1 },
      'a missing default currency must be restored'
    );
  } finally {
    db.close();
  }
});
, minor_units: 3, is_active: 0 },
      'existing currency configuration must not be overwritten'
    );
    assert.deepEqual(
      rows.find((row) => row.code === 'USD'),
      { code: 'USD', name: 'US Dollar', is_active: 1 },
      'a missing default currency must be restored'
    );
  } finally {
    db.close();
  }
});
, minor_units = 3, is_active = 0 WHERE code = 'AUD'").run();
    db.prepare("DELETE FROM currencies WHERE code = 'USD'").run();

    seedDefaultCurrencies(db);

    const rows = db.prepare('SELECT code, name, is_active FROM currencies ORDER BY code').all();
    assert.deepEqual(rows.map((row) => row.code), expectedCodes);
    assert.equal(rows.length, ISO_4217_CURRENCIES.length);
    assert.deepEqual(
      rows.find((row) => row.code === 'AUD'),
      { code: 'AUD', name: 'Australian Dollar (customised)', is_active: 0 },
      'existing currency configuration must not be overwritten'
    );
    assert.deepEqual(
      rows.find((row) => row.code === 'USD'),
      { code: 'USD', name: 'US Dollar', is_active: 1 },
      'a missing default currency must be restored'
    );
  } finally {
    db.close();
  }
});
