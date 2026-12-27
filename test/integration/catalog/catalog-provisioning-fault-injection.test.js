import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

// Fault injection hooks in catalog.js are strictly gated on NODE_ENV=test.
process.env.NODE_ENV = 'test';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-fault-inj-'));
}

function assertAllClaimsAbsentAndReleased(catalog, dataDir, generationRow) {
  assert.equal(generationRow.lifecycleState, 'retired');
  const generation = catalog.pathReservations.read({
    generationId: generationRow.generationId,
    erpGuid: generationRow.erpGuid,
  });
  assert.ok(generation.claims.every((claim) => claim.state === 'released'), 'all claims must be released');
  for (const claim of generation.claims) {
    assert.equal(
      fs.existsSync(path.join(dataDir, ...claim.relativePath.split('/'))),
      false,
      `rollback must remove ${claim.relativePath}`,
    );
  }
}

test('#1014: pre-Core provisioning failure rolls back without leaving a Core binding', async (t) => {
  const dataDir = tempDir();
  let catalog;
  let armed = false;
  let fired = false;
  try {
    catalog = createCatalog(dataDir, {
      skipAutoSeed: true,
      disableTraceStore: true,
      withCoreCurrencyProvisioner: true,
      provisioningFaultInjector(detail) {
        if (armed && !fired && detail.boundary === 'mkdir' && detail.phase === 'before') {
          fired = true;
          throw new Error('Injected pre-Core mkdir fault');
        }
      },
    });
    const core = catalog.getCoreService();
    armed = true;
    assert.throws(
      () => catalog.createSystem({
        name: 'Core Pre-binding Fault',
        currency: 'USD',
        provisionModulesNow: false,
        provisioningOperationKey: 'core-pre-binding-fault-create',
      }, 'admin'),
      /Injected pre-Core mkdir fault/,
    );
    armed = false;
    assert.equal(fired, true);
    assert.equal(
      catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM systems WHERE slug = 'core-pre-binding-fault'").get().count,
      0,
    );
    assert.equal(
      core.db.prepare('SELECT COUNT(*) AS count FROM core_system_book_bindings').get().count,
      0,
      'failure before Core commit must leave no orphan Core binding',
    );
    const generation = catalog.catalogDb.prepare(`
      SELECT lifecycle_state AS lifecycleState
      FROM catalog_path_generations
      ORDER BY rowid DESC LIMIT 1
    `).get();
    assert.equal(generation.lifecycleState, 'retired');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('#1014: failure after Core currency binding commit fences both stores for manual repair', async (t) => {
  const dataDir = tempDir();
  let catalog;
  let armed = false;
  let fired = false;
  try {
    catalog = createCatalog(dataDir, {
      skipAutoSeed: true,
      disableTraceStore: true,
      withCoreCurrencyProvisioner: true,
      provisioningFaultInjector(detail) {
        if (armed && !fired && detail.boundary === 'core-binding' && detail.phase === 'after') {
          fired = true;
          throw new Error('Injected core-binding:after fault');
        }
      },
    });
    const core = catalog.getCoreService();
    armed = true;
    assert.throws(
      () => catalog.createSystem({
        name: 'Core Fault Target',
        currency: 'USD',
        provisionModulesNow: false,
        provisioningOperationKey: 'core-fault-target-create',
      }, 'admin'),
      /Injected core-binding:after fault/,
    );
    armed = false;
    assert.equal(fired, true);

    const generation = catalog.catalogDb.prepare(`
      SELECT generation_id AS generationId, erp_guid AS erpGuid,
             lifecycle_state AS lifecycleState
      FROM catalog_path_generations
      ORDER BY rowid DESC LIMIT 1
    `).get();
    assert.equal(generation.lifecycleState, 'manual_repair');
    const reserved = catalog.pathReservations.read({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
    });
    assert.equal(reserved.lifecycleState, 'manual_repair');
    assert.ok(reserved.claims.length > 0);
    assert.ok(reserved.claims.every((claim) => claim.state === 'manual_repair'));

    const binding = core.systemCurrency.readBinding('core-fault-target');
    assert.ok(binding);
    assert.equal(binding.currency, 'USD');
    assert.equal(binding.provisioningState, 'MANUAL_REPAIR');
    assert.equal(binding.erpGuid, generation.erpGuid);
    assert.equal(binding.pathGenerationId, generation.generationId);
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE slug = ?').get('core-fault-target').count,
      0,
      'a partially provisioned system must not be published as active',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('#805: createSystem before/after mkdir and open-db faults roll back cleanly, preserve siblings, and allow same-key retry', async (t) => {
  const cases = [
    { boundary: 'mkdir', phase: 'before', match: (d) => d.relativePath.startsWith('erps/') },
    { boundary: 'mkdir', phase: 'after', match: (d) => d.relativePath.startsWith('erps/') },
    { boundary: 'open-db', phase: 'before', match: (d) => d.relativePath.endsWith('.db') },
    { boundary: 'open-db', phase: 'after', match: (d) => d.relativePath.endsWith('.db') },
  ];

  for (const tc of cases) {
    const dataDir = tempDir();
    let catalog;
    try {
      let armed = false;
      let fired = false;
      catalog = createCatalog(dataDir, {
        skipAutoSeed: true,
        disableTraceStore: true,
        provisioningFaultInjector(detail) {
          if (armed && !fired && detail.boundary === tc.boundary && detail.phase === tc.phase && tc.match(detail)) {
            fired = true;
            throw new Error(`Injected ${tc.boundary}:${tc.phase} fault at ${detail.relativePath}`);
          }
        },
      });

      const sibling = catalog.createSystem({ name: 'Sibling System', provisionModulesNow: false }, 'admin');
      const unexpectedMarker = path.join(dataDir, 'systems', 'unexpected-operator-note.txt');
      fs.writeFileSync(unexpectedMarker, 'keep-me', 'utf8');

      armed = true;
      const opKey = `fault-create-${tc.boundary}-${tc.phase}`;
      assert.throws(
        () => catalog.createSystem({
          name: 'Fault Target',
          provisionModulesNow: false,
          provisioningOperationKey: opKey,
        }, 'admin'),
        new RegExp(`Injected ${tc.boundary}:${tc.phase} fault`),
      );
      armed = false;
      assert.equal(fired, true, `fault ${tc.boundary}:${tc.phase} must fire`);

      // Unexpected pre-existing files and sibling systems are untouched.
      assert.equal(fs.readFileSync(unexpectedMarker, 'utf8'), 'keep-me');
      assert.equal(catalog.getSystemById(sibling.id)?.slug, sibling.slug);

      const failedGen = catalog.catalogDb.prepare(
        'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
      ).get();
      assertAllClaimsAbsentAndReleased(catalog, dataDir, failedGen);

      // Same-key retry after verified rollback succeeds cleanly.
      const retry = catalog.createSystem({
        name: 'Fault Target',
        provisionModulesNow: false,
        provisioningOperationKey: opKey,
      }, 'admin');
      assert.equal(retry.slug, 'fault-target');
      assert.notEqual(retry.pathGenerationId, failedGen.generationId);
    } finally {
      await catalog?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

test('#805: cloneSystem (structure-only and full) before/after open-db faults leave source intact and release claims', async (t) => {
  for (const [mode, boundary] of [['structure_only', 'open-db'], ['full_unmasked', 'mkdir']]) {
    for (const phase of ['before', 'after']) {
      const dataDir = tempDir();
      let catalog;
      try {
        let armed = false;
        let fired = false;
        catalog = createCatalog(dataDir, {
          skipAutoSeed: true,
          disableTraceStore: true,
          provisioningFaultInjector(detail) {
            if (armed && !fired && detail.boundary === boundary && detail.phase === phase) {
              fired = true;
              throw new Error(`Injected clone ${mode} ${boundary}:${phase}`);
            }
          },
        });

        const source = catalog.createSystem({ name: 'Source Clone System', provisionModulesNow: false }, 'admin');
        armed = true;
        assert.throws(
          () => catalog.cloneSystem(source.id, {
            name: `Cloned ${mode}`,
            cloneMode: mode,
            confirmUnmaskedData: mode === 'full_unmasked',
            provisioningOperationKey: `clone-${mode}-${phase}`,
            devAdminUsername: 'clone.bootstrap',
            devPassword: 'FreshClonePassword!2026',
          }, 'admin'),
          new RegExp(`Injected clone ${mode} ${boundary}:${phase}`),
        );
        armed = false;
        assert.equal(fired, true);

        // Source system remains active and readable.
        assert.equal(catalog.getSystemById(source.id)?.slug, source.slug);
        const failedGen = catalog.catalogDb.prepare(
          'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
        ).get();
        assertAllClaimsAbsentAndReleased(catalog, dataDir, failedGen);
      } finally {
        await catalog?.closeAll();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    }
  }
});

test('#805: lazy module provisioning before/after open faults fence generation in manual_repair and reject retries', async (t) => {
  for (const phase of ['before', 'after']) {
    const dataDir = tempDir();
    let catalog;
    try {
      let armed = false;
      let fired = false;
      catalog = createCatalog(dataDir, {
        skipAutoSeed: true,
        disableTraceStore: true,
        provisioningFaultInjector(detail) {
          if (armed && !fired && detail.boundary === 'lazy-module-open' && detail.phase === phase) {
            fired = true;
            throw new Error(`Injected lazy-module-open:${phase}`);
          }
        },
      });

      const system = catalog.createSystem({
        name: 'Lazy Fault System',
        enabledModules: ['leases'],
        provisionModulesNow: false,
      }, 'admin');

      armed = true;
      assert.throws(
        () => catalog.provisionErpModules(system.id, ['leases'], 'admin'),
        new RegExp(`Injected lazy-module-open:${phase}`),
      );
      armed = false;
      assert.equal(fired, true);

      const gen = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(gen.lifecycleState, 'manual_repair');
      assert.ok(gen.claims.every((claim) => claim.state === 'manual_repair'));
    } finally {
      await catalog?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

test('#805: process restart mid-provisioning preserves incomplete generation and blocks silent reuse', async (t) => {
  const dataDir = tempDir();
  let catalog1;
  let catalog2;
  t.after(async () => {
    await catalog1?.closeAll();
    await catalog2?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog1 = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const erpGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const opKey = 'create:restart-crash-op';
  const reserved = catalog1.pathReservations.acquire({
    erpGuid,
    operationKey: opKey,
    requestFingerprint: { op: 'create', slug: 'crashed-tenant' },
    targets: [
      { targetRole: 'system-directory', relativePath: 'systems/crashed-tenant' },
      { targetRole: 'books-database', relativePath: 'systems/crashed-tenant.db' },
    ],
  });
  assert.equal(reserved.lifecycleState, 'provisioning');
  await catalog1.closeAll();
  catalog1 = null;

  // Simulate process restart with a fresh Catalog instance.
  catalog2 = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const afterRestart = catalog2.pathReservations.read({
    generationId: reserved.generationId,
    erpGuid,
  });
  assert.equal(afterRestart.lifecycleState, 'provisioning');
  assert.ok(afterRestart.claims.every((claim) => claim.state === 'reserved'));

  // Reusing the same operation key with a different fingerprint is rejected.
  assert.throws(
    () => catalog2.pathReservations.readByOperationKey({
      operationKey: opKey,
      requestFingerprint: 'fp-different-request',
    }),
    /idempotency|fingerprint|different/i,
  );
});
