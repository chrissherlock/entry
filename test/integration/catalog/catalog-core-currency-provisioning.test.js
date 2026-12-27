import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { createEntryCoreService, openCoreDatabase } from '../../../src/models/core/index.js';
import { LedgerError } from '../../../src/models/ledger/ledger.js';

test('Catalog provisioning binds Core currency before creating the primary Books ledger', (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-provisioning-')));
  const catalog = createTestCatalog(dataDir);
  const coreDb = openCoreDatabase(path.join(dataDir, 'core.db'));
  const core = createEntryCoreService(coreDb);
  catalog.setCoreCurrencyProvisioner(core.systemCurrency);

  t.after(() => {
    try { catalog.closeAll(); } finally {
      coreDb.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const system = catalog.createSystem({
    name: 'Currency Provisioning Test',
    currency: 'USD',
    provisionModulesNow: false,
  }, 'admin');

  const binding = core.systemCurrency.getSystemCurrency({
    systemSlug: system.slug,
    erpGuid: system.erpGuid,
  });
  assert.equal(binding.currency, 'USD');

  const ctx = catalog.getSystemContext(system.slug);
  const anchor = ctx.db.prepare(`
    SELECT system_slug AS systemSlug, erp_guid AS erpGuid,
           path_generation_id AS pathGenerationId,
           functional_currency AS currency,
           provisioning_state AS state,
           first_ledger_created AS firstLedgerCreated
    FROM books_system_currency_anchor WHERE id = 1
  `).get();
  assert.equal(anchor.systemSlug, system.slug);
  assert.equal(anchor.erpGuid, system.erpGuid);
  assert.equal(anchor.pathGenerationId, system.pathGenerationId);
  assert.equal(anchor.currency, 'USD');
  assert.equal(anchor.state, 'ACTIVE');
  assert.equal(anchor.firstLedgerCreated, 1);
  assert.equal(ctx.ledger.resolveLedger(1).currency, 'USD');

  const secondary = ctx.ledger.createLedgerSystem({ name: 'Secondary USD ledger' });
  assert.equal(secondary.currency, 'USD');
  assert.throws(
    () => ctx.ledger.createLedgerSystem({ name: 'Conflicting AUD ledger', currency: 'AUD' }),
    (error) => error instanceof LedgerError && error.code === 'LEDGER_CURRENCY_MISMATCH'
  );

  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
});
