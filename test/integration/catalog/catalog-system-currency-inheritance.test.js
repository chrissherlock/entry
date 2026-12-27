import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { LedgerError } from '../../../src/models/ledger/ledger.js';
import { CoreError } from '../../../src/models/core/governance.js';

test('Catalog system currency is authoritative for primary, secondary, and Core governance books', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-books-currency-'));
  let catalog;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });

    const usdSystem = catalog.createSystem({
      name: 'USD Entity',
      currency: 'USD',
      provisionModulesNow: false,
      initialAdmin: { username: 'usd_admin', password: 'UsdPassword123!', displayName: 'USD Admin' },
    }, 'admin');
    const gbpSystem = catalog.createSystem({
      name: 'GBP Entity',
      currency: 'GBP',
      provisionModulesNow: false,
      initialAdmin: { username: 'gbp_admin', password: 'GbpPassword123!', displayName: 'GBP Admin' },
    }, 'admin');

    const usdContext = catalog.getSystemContext(usdSystem.slug);
    const gbpContext = catalog.getSystemContext(gbpSystem.slug);
    const core = catalog.getCoreService();

    const usdCoreBook = core.governance.getBook(usdSystem.slug);
    const gbpCoreBook = core.governance.getBook(gbpSystem.slug);
    assert.equal(usdCoreBook.baseCurrency, 'USD');
    assert.equal(usdCoreBook.tenantErpGuid, usdSystem.erpGuid);
    assert.equal(usdCoreBook.systemBookId, usdSystem.slug);
    assert.equal(usdCoreBook.catalogPathGenerationId, usdSystem.pathGenerationId);
    assert.equal(gbpCoreBook.baseCurrency, 'GBP');

    const usdIdentity = usdContext.db.prepare(
      'SELECT system_slug AS systemSlug, erp_guid AS erpGuid, base_currency AS baseCurrency FROM book_system_identity WHERE id = 1'
    ).get();
    assert.deepEqual(usdIdentity, {
      systemSlug: usdSystem.slug,
      erpGuid: usdSystem.erpGuid,
      baseCurrency: 'USD',
    });
    assert.equal(usdContext.ledger.resolveLedger(1).currency, 'USD');
    assert.equal(gbpContext.ledger.resolveLedger(1).currency, 'GBP');

    const usdAdmin = usdContext.auth.listUsers().find((user) => user.username === 'usd_admin');
    const parallelLedger = usdContext.ledger.createLedgerSystem({ name: 'USD Management Ledger' }, usdAdmin);
    assert.equal(parallelLedger.currency, 'USD');
    assert.throws(
      () => usdContext.ledger.createLedgerSystem({ name: 'Wrong Currency Ledger', currency: 'AUD' }, usdAdmin),
      (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_MISMATCH'
    );
    const matchingCurrencyLedger = usdContext.ledger.createLedgerSystem(
      { name: 'USD Explicit Match Ledger', currency: 'USD' },
      usdAdmin
    );
    assert.equal(matchingCurrencyLedger.currency, 'USD');
    assert.throws(
      () => usdContext.db.prepare('INSERT INTO ledgers (name, currency) VALUES (?, ?)').run('Direct SQL AUD Ledger', 'AUD'),
      /must match the Bookkeeping System base currency/
    );
    assert.throws(
      () => usdContext.tutorial.createTutorialLedgerForUser(usdAdmin, {
        key: 'currency-mismatch-tutorial',
        title: 'Currency Mismatch Tutorial',
        currency: 'AUD',
        fiscalYearStart: '2026-07-01',
        fiscalYearEnd: '2027-06-30',
      }),
      /Tutorial currency must match/
    );

    const scopedBook = core.governance.createBook({
      bookId: 'usd-governance-scope',
      name: 'USD Governance Scope',
      baseCurrency: 'USD',
      tenantErpGuid: usdSystem.erpGuid,
      systemBookId: usdSystem.slug,
    });
    assert.equal(scopedBook.baseCurrency, 'USD');
    assert.equal(scopedBook.systemBookId, usdSystem.slug);
    assert.throws(
      () => core.governance.createBook({
        bookId: 'usd-wrong-currency-scope',
        name: 'Wrong Currency Scope',
        baseCurrency: 'AUD',
        tenantErpGuid: usdSystem.erpGuid,
        systemBookId: usdSystem.slug,
      }),
      (error) => error instanceof CoreError && error.code === 'CORE_BOOK_SYSTEM_CURRENCY_MISMATCH'
    );
  } finally {
    await catalog?.closeAll?.();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
