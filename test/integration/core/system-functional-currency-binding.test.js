import test from 'node:test';
import assert from 'node:assert/strict';

import { createDatabase } from '../../../src/models/ledger/db.js';

import {
  CoreError,
  createEntryCoreService,
  openCoreDatabase,
} from '../../../src/models/core/index.js';

test('Core canonical system book binds Catalog identity and one functional currency', (t) => {
  const db = openCoreDatabase(':memory:');
  t.after(() => db.close());
  const core = createEntryCoreService(db);
  const identity = {
    systemSlug: 'northwind-us',
    erpGuid: '123e4567-e89b-42d3-a456-426614174000',
    pathGenerationId: '123e4567-e89b-42d3-a456-426614174001',
    currency: 'USD',
    name: 'Northwind US',
  };

  const pending = core.systemCurrency.provisionSystemBook(identity);
  assert.equal(pending.provisioningState, 'PROVISIONING');
  assert.equal(pending.currency, 'USD');
  assert.equal(pending.firstLedgerCreated, false);

  const changed = core.systemCurrency.updateSystemCurrency({ ...identity, currency: 'GBP' });
  assert.equal(changed.currency, 'GBP');
  assert.equal(changed.firstLedgerCreated, false);
  assert.equal(
    db.prepare('SELECT base_currency AS baseCurrency FROM books WHERE book_id = ?').get(identity.systemSlug).baseCurrency,
    'GBP',
    'the canonical Core book must follow the pre-first-ledger currency change atomically'
  );

  const reservation = core.systemCurrency.beginFirstLedgerProvisioning({ ...identity, currency: 'GBP' });
  assert.equal(reservation.firstLedgerProvisioning, true);
  assert.equal(reservation.firstLedgerCreated, false);
  assert.throws(
    () => core.systemCurrency.updateSystemCurrency({ ...identity, currency: 'AUD' }),
    (error) => error instanceof CoreError && error.code === 'CORE_SYSTEM_CURRENCY_LOCKED'
  );
  assert.throws(
    () => db.prepare("UPDATE core_system_book_bindings SET currency = 'AUD' WHERE system_slug = ?").run(identity.systemSlug),
    /Core system functional currency is locked/
  );

  const booksDb = createDatabase(':memory:', {
    writeSetupTokenFile: false,
    skipEnvInitialAdmin: true,
    bookkeepingSystemIdentity: {
      systemSlug: identity.systemSlug,
      erpGuid: identity.erpGuid,
      pathGenerationId: identity.pathGenerationId,
      functionalCurrency: 'GBP',
    },
  });
  t.after(() => booksDb.close());
  assert.equal(booksDb.prepare('SELECT currency FROM ledgers WHERE id = 1').get().currency, 'GBP');

  const active = core.systemCurrency.activateSystemBookBinding({ ...identity, currency: 'GBP' });
  assert.equal(active.provisioningState, 'ACTIVE');
  assert.equal(active.firstLedgerCreated, true);
  assert.throws(
    () => core.systemCurrency.updateSystemCurrency({ ...identity, currency: 'AUD' }),
    (error) => error instanceof CoreError && error.code === 'CORE_SYSTEM_CURRENCY_LOCKED'
  );
  assert.throws(
    () => db.prepare("UPDATE core_system_book_bindings SET currency = 'AUD' WHERE system_slug = ?").run(identity.systemSlug),
    /Core system functional currency is locked after its first ledger/
  );

  const canonical = core.systemCurrency.getSystemCurrency({
    systemSlug: identity.systemSlug,
    erpGuid: identity.erpGuid,
  });
  assert.equal(canonical.currency, 'GBP');

  const governanceBook = core.governance.createBook({
    bookId: 'northwind-us-management',
    name: 'Northwind Management',
    baseCurrency: 'GBP',
  });
  const boundGovernanceBook = core.systemCurrency.bindBookScope({
    bookId: governanceBook.bookId,
    systemSlug: identity.systemSlug,
    erpGuid: identity.erpGuid,
    requestedCurrency: 'GBP',
  });
  assert.equal(boundGovernanceBook.baseCurrency, 'GBP');

  assert.throws(
    () => core.systemCurrency.assertNewBookCurrency({
      systemSlug: identity.systemSlug,
      erpGuid: identity.erpGuid,
      requestedCurrency: 'AUD',
    }),
    (error) => error instanceof CoreError && error.code === 'CORE_BOOK_CURRENCY_MISMATCH'
  );

  assert.throws(
    () => db.prepare(`
      INSERT INTO books (
        book_id, name, base_currency, profile_mode, fiscal_year_start_md,
        status, created_at, updated_at, tenant_erp_guid
      ) VALUES ('northwind-us-forged', 'Forged', 'AUD', 'MULTI_USER_SOD', '07-01', 'ACTIVE', ?, ?, ?)
    `).run(new Date().toISOString(), new Date().toISOString(), identity.erpGuid),
    /Core book currency must match its owning Bookkeeping System/
  );

  assert.throws(
    () => db.prepare("UPDATE books SET base_currency = 'AUD' WHERE book_id = ?").run(identity.systemSlug),
    /Core book currency must match the immutable Bookkeeping System functional currency/
  );
});

test('Core currency resolution rejects missing and mismatched owning-system identity', (t) => {
  const db = openCoreDatabase(':memory:');
  t.after(() => db.close());
  const core = createEntryCoreService(db);
  const identity = {
    systemSlug: 'northwind-ca',
    erpGuid: '123e4567-e89b-42d3-a456-426614174010',
    pathGenerationId: '123e4567-e89b-42d3-a456-426614174011',
    currency: 'CAD',
  };

  core.systemCurrency.provisionSystemBook(identity);
  core.systemCurrency.beginFirstLedgerProvisioning(identity);
  core.systemCurrency.activateSystemBookBinding(identity);

  assert.throws(
    () => core.systemCurrency.getSystemCurrency({
      systemSlug: identity.systemSlug,
      erpGuid: '123e4567-e89b-42d3-a456-426614174012',
    }),
    (error) => error instanceof CoreError && error.code === 'CORE_SYSTEM_CURRENCY_UNAVAILABLE'
  );
  assert.throws(
    () => core.systemCurrency.getSystemCurrency({
      systemSlug: 'missing-system',
      erpGuid: identity.erpGuid,
    }),
    (error) => error instanceof CoreError && error.code === 'CORE_SYSTEM_CURRENCY_UNAVAILABLE'
  );
});

test('Core provisioning retries are idempotent only for the same generation and currency', (t) => {
  const db = openCoreDatabase(':memory:');
  t.after(() => db.close());
  const core = createEntryCoreService(db);
  const identity = {
    systemSlug: 'northwind-gb',
    erpGuid: '123e4567-e89b-42d3-a456-426614174002',
    pathGenerationId: '123e4567-e89b-42d3-a456-426614174003',
    currency: 'GBP',
  };

  const first = core.systemCurrency.provisionSystemBook(identity);
  const replay = core.systemCurrency.provisionSystemBook(identity);
  assert.equal(replay.pathGenerationId, first.pathGenerationId);
  assert.equal(replay.currency, 'GBP');

  assert.throws(
    () => core.systemCurrency.provisionSystemBook({ ...identity, currency: 'AUD' }),
    (error) => error instanceof CoreError && error.code === 'CORE_SYSTEM_CURRENCY_BINDING_CONFLICT'
  );
});
