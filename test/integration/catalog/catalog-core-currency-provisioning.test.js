import test from 'node:test';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { LedgerError } from '../../../src/models/ledger/ledger.js';
import { rebindBooksSystemCurrencyAnchor } from '../../../src/models/ledger/db.js';

function spawnCurrencyRaceWorker(dataDir, role, systemSlug = 'currency-race-system') {
  const scriptPath = fileURLToPath(new URL('../../../scripts/test-fixtures/catalog-currency-race-worker.mjs', import.meta.url));
  const child = fork(scriptPath, [dataDir, role, systemSlug], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv: [],
  });
  let readyResolve;
  let readyReject;
  let resultResolve;
  let resultReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const result = new Promise((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
  child.on('message', (message) => {
    if (message.type === 'ready') readyResolve();
    else if (message.type === 'startup-error') {
      const error = new Error(message.message);
      readyReject(error);
      resultReject(error);
    } else if (message.type === 'result') resultResolve(message);
  });
  child.on('error', (error) => {
    readyReject(error);
    resultReject(error);
  });
  child.on('exit', (code) => {
    if (code !== 0) {
      const error = new Error(`Currency race worker exited with code ${code}.`);
      readyReject(error);
      resultReject(error);
    }
  });
  return { child, ready, result, start: () => child.send({ type: 'start' }) };
}

test('Catalog provisioning binds Core currency before creating the primary Books ledger', (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-provisioning-')));
  const catalog = createTestCatalog(dataDir, { withCoreCurrencyProvisioner: true });
  const core = catalog.getCoreService();
  assert.ok(core);

  t.after(async () => {
    try { await catalog.closeAll(); } finally {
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

  const secondary = ctx.ledger.createLedgerSystem({ name: 'Secondary USD ledger', currency: 'USD' });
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

  // A different legal/accounting entity is a separate Bookkeeping System and
  // may have a different functional currency without changing the USD system.
  const separateSystem = catalog.createSystem({
    name: 'Separate AUD Entity',
    currency: 'AUD',
    provisionModulesNow: false,
  }, 'admin');
  const separateBinding = core.systemCurrency.getSystemCurrency({
    systemSlug: separateSystem.slug,
    erpGuid: separateSystem.erpGuid,
  });
  assert.equal(separateBinding.currency, 'AUD');
  const separateContext = catalog.getSystemContext(separateSystem.slug);
  assert.equal(separateContext.ledger.resolveLedger(1).currency, 'AUD');
  assert.equal(
    separateContext.ledger.createLedgerSystem({ name: 'Secondary AUD ledger' }).currency,
    'AUD'
  );
  assert.equal(
    core.systemCurrency.getSystemCurrency({ systemSlug: system.slug, erpGuid: system.erpGuid }).currency,
    'USD'
  );
});

test('concurrent first-ledger provisioning rejects a competing Core base-currency change', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-race-')));
  const bootstrap = createTestCatalog(dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
    withCoreCurrencyProvisioner: true,
  });
  await bootstrap.closeAll();

  const workers = [
    spawnCurrencyRaceWorker(dataDir, 'provision'),
    spawnCurrencyRaceWorker(dataDir, 'currency-update'),
  ];
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    await Promise.all(workers.map(async ({ child }) => {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise((resolve) => {
          child.once('exit', resolve);
          child.kill();
        });
      }
    }));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await Promise.all(workers.map((worker) => worker.ready));
  workers.forEach((worker) => worker.start());
  const results = await Promise.all(workers.map((worker) => worker.result));
  const provision = results.find((result) => result.role === 'provision');
  const currencyUpdate = results.find((result) => result.role === 'currency-update');

  assert.equal(provision?.ok, true, JSON.stringify(results));
  assert.equal(currencyUpdate?.ok, true, JSON.stringify(results));
  assert.equal(currencyUpdate.observedState, 'PROVISIONING');
  assert.equal(currencyUpdate.firstLedgerCreated, false, 'the competing update must occur before the first ledger is committed');
  assert.equal(currencyUpdate.firstLedgerProvisioning, true, 'the durable first-ledger reservation must serialize the competing currency update');
  assert.equal(currencyUpdate.updateRejected, true);
  assert.equal(currencyUpdate.directWriteRejected, true);
  assert.match(currencyUpdate.serviceRejection, /CORE_SYSTEM_CURRENCY_LOCKED/);

  catalog = createTestCatalog(dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
    withCoreCurrencyProvisioner: true,
  });
  const core = catalog.getCoreService();
  const system = catalog.catalogDb.prepare(
    'SELECT id, slug, erp_guid AS erpGuid FROM systems WHERE slug = ?'
  ).get('currency-race-system');
  assert.ok(system);
  assert.equal(
    catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems').get().count,
    1,
  );

  const binding = core.systemCurrency.getSystemCurrency({
    systemSlug: system.slug,
    erpGuid: system.erpGuid,
  });
  assert.equal(binding.currency, 'USD');
  const ctx = catalog.getSystemContext(system.slug);
  assert.equal(ctx.ledger.resolveLedger(1).currency, 'USD');
  assert.equal(
    ctx.db.prepare('SELECT functional_currency FROM books_system_currency_anchor WHERE id = 1').get().functional_currency,
    'USD',
  );
});

test('omitted initial currency resolves from the configured Catalog default', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-default-')));
  const catalog = createTestCatalog(dataDir, { withCoreCurrencyProvisioner: true });
  const core = catalog.getCoreService();
  t.after(async () => {
    try { await catalog.closeAll(); } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  catalog.updateCatalogSettings({ defaultCurrency: 'CAD' }, 'admin');
  const system = catalog.createSystem({
    name: 'Configured Default Currency',
    provisionModulesNow: false,
  }, 'admin');

  const binding = core.systemCurrency.getSystemCurrency({
    systemSlug: system.slug,
    erpGuid: system.erpGuid,
  });
  assert.equal(binding.currency, 'CAD');
  assert.equal(catalog.getSystemContext(system.slug).ledger.resolveLedger(1).currency, 'CAD');

  assert.throws(
    () => catalog.createSystem({
      name: 'Invalid Currency System',
      currency: 'ZZ',
      provisionModulesNow: false,
    }, 'admin'),
    /currency/i
  );
  assert.equal(
    catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM systems WHERE name = 'Invalid Currency System'").get().count,
    0
  );
});

test('structure clone, full clone and restore-as-new preserve the same Core-bound functional currency', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-currency-derived-provisioning-')));
  const catalog = createTestCatalog(dataDir, { withCoreCurrencyProvisioner: true });
  const core = catalog.getCoreService();
  t.after(async () => {
    try { await catalog.closeAll(); } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const source = catalog.createSystem({
    name: 'USD Currency Source',
    currency: 'USD',
    provisionModulesNow: false,
  }, 'admin');
  const sourceBinding = core.systemCurrency.getSystemCurrency({
    systemSlug: source.slug,
    erpGuid: source.erpGuid,
  });
  assert.equal(sourceBinding.currency, 'USD');

  const structureClone = catalog.cloneSystem(source.id, {
    name: 'USD Structure Clone',
    cloneMode: 'structure_only',
    devAdminUsername: 'structure-admin',
    devPassword: 'StructureClonePassword123',
  }, 'admin');
  const structureBinding = core.systemCurrency.getSystemCurrency({
    systemSlug: structureClone.system.slug,
    erpGuid: structureClone.system.erpGuid,
  });
  assert.equal(structureBinding.currency, 'USD');
  assert.equal(catalog.getSystemContext(structureClone.system.slug).ledger.resolveLedger(1).currency, 'USD');

  const fullClone = catalog.cloneSystem(source.id, {
    name: 'USD Full Clone',
    cloneMode: 'full_unmasked',
    confirmUnmaskedData: true,
    devAdminUsername: 'full-admin',
    devPassword: 'FullClonePassword123',
  }, 'admin');
  const fullBinding = core.systemCurrency.getSystemCurrency({
    systemSlug: fullClone.system.slug,
    erpGuid: fullClone.system.erpGuid,
  });
  assert.equal(fullBinding.currency, 'USD');
  const fullContext = catalog.getSystemContext(fullClone.system.slug);
  assert.equal(fullContext.ledger.resolveLedger(1).currency, 'USD');
  assert.throws(
    () => fullContext.db.prepare("UPDATE ledgers SET currency = 'AUD' WHERE id = 1").run(),
    /Persisted ledger functional currency is immutable/
  );
  const fullAnchor = fullContext.db.prepare(
    'SELECT system_slug AS systemSlug, erp_guid AS erpGuid, path_generation_id AS pathGenerationId FROM books_system_currency_anchor WHERE id = 1'
  ).get();
  assert.equal(fullAnchor.systemSlug, fullClone.system.slug);
  assert.equal(fullAnchor.erpGuid, fullClone.system.erpGuid);
  assert.equal(fullAnchor.pathGenerationId, fullClone.system.pathGenerationId);

  const backup = catalog.backupSystemDatabase(source.id, 'admin');
  const restored = catalog.restoreSystemFromZip(backup.buffer, {
    operation: 'restore_as_new',
    nameOverride: 'USD Restored Copy',
    bootstrapAdminUsername: 'restore-admin',
    bootstrapAdminPassword: 'RestoreAdminPassword123',
  }, 'admin');
  const restoredBinding = core.systemCurrency.getSystemCurrency({
    systemSlug: restored.system.slug,
    erpGuid: restored.system.erpGuid,
  });
  assert.equal(restoredBinding.currency, 'USD');
  const restoredContext = catalog.getSystemContext(restored.system.slug);
  assert.equal(restoredContext.ledger.resolveLedger(1).currency, 'USD');
  assert.throws(
    () => restoredContext.db.prepare("UPDATE ledgers SET currency = 'AUD' WHERE id = 1").run(),
    /Persisted ledger functional currency is immutable/
  );
  assert.throws(
    () => rebindBooksSystemCurrencyAnchor(restoredContext.db, {
      systemSlug: restored.system.slug,
      erpGuid: restored.system.erpGuid,
      pathGenerationId: restored.system.pathGenerationId,
      functionalCurrency: 'AUD',
    }),
    /Cloned Books ledger currencies do not agree with the verified source and target functional currency/
  );
  assert.equal(restoredContext.ledger.resolveLedger(1).currency, 'USD');
  const restoredAnchor = restoredContext.db.prepare(
    'SELECT system_slug AS systemSlug, erp_guid AS erpGuid, path_generation_id AS pathGenerationId FROM books_system_currency_anchor WHERE id = 1'
  ).get();
  assert.equal(restoredAnchor.systemSlug, restored.system.slug);
  assert.equal(restoredAnchor.erpGuid, restored.system.erpGuid);
  assert.equal(restoredAnchor.pathGenerationId, restored.system.pathGenerationId);
});
