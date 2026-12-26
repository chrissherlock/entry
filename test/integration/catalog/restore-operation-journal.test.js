import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  createCatalogRestoreOperationJournal,
  ensureCatalogRestoreOperationJournalSchema,
} from '../../../src/models/catalog/restore-operation-journal.js';

const temporaryDirectories = [];

function createFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-journal-'));
  temporaryDirectories.push(directory);
  const databasePath = path.join(directory, 'catalog.db');
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE catalog_path_generations (
      generation_id TEXT PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      terminal_metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE catalog_path_claims (
      claim_id TEXT PRIMARY KEY,
      generation_id TEXT NOT NULL,
      claim_state TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO catalog_path_generations
      (generation_id, erp_guid, lifecycle_state, terminal_metadata_json, updated_at)
      VALUES ('generation-1', 'erp-guid-1', 'active', '{}', '2026-01-01T00:00:00.000Z');
    INSERT INTO catalog_path_claims
      (claim_id, generation_id, claim_state, updated_at)
      VALUES
        ('claim-1', 'generation-1', 'active', '2026-01-01T00:00:00.000Z'),
        ('claim-2', 'generation-1', 'active', '2026-01-01T00:00:00.000Z');
  `);
  ensureCatalogRestoreOperationJournalSchema(db);
  return { directory, databasePath, db };
}

function record() {
  return {
    operationId: '00000000-0000-4000-8000-000000000001',
    mode: 'overwrite_same_tenant',
    generationId: 'generation-1',
    erpGuid: 'erp-guid-1',
    archiveSha256: 'a'.repeat(64),
    plan: { operationId: '00000000-0000-4000-8000-000000000001', target: { generationId: 'generation-1' } },
    recoveryRoot: '/private/recovery/operation-1',
    recoveryManifestSha256: 'b'.repeat(64),
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('restore operation journal survives Catalog database reopen and quarantines incomplete generations', () => {
  const fixture = createFixture();
  const journal = createCatalogRestoreOperationJournal(fixture.db);
  journal.create(record());
  journal.advance(record().operationId, 'publishing');
  fixture.db.close();

  const restartedDb = new DatabaseSync(fixture.databasePath);
  const restartedJournal = createCatalogRestoreOperationJournal(restartedDb);
  const incomplete = restartedJournal.listIncomplete();
  assert.equal(incomplete.length, 1);
  assert.equal(incomplete[0].phase, 'publishing');

  const reconciled = restartedJournal.reconcileIncomplete();
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].disposition, 'generation_fenced_manual_repair');
  assert.equal(restartedDb.prepare(
    'SELECT lifecycle_state FROM catalog_path_generations WHERE generation_id = ?'
  ).get('generation-1').lifecycle_state, 'manual_repair');
  assert.deepEqual(
    restartedDb.prepare(
      'SELECT claim_state FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
    ).all('generation-1').map((row) => row.claim_state),
    ['manual_repair', 'manual_repair'],
  );
  assert.equal(restartedJournal.listIncomplete().length, 0);
  const terminal = restartedDb.prepare(
    'SELECT phase, disposition FROM catalog_restore_operations WHERE operation_id = ?'
  ).get(record().operationId);
  assert.equal(terminal.phase, 'manual_repair');
  assert.equal(terminal.disposition, 'generation_fenced_manual_repair');
  restartedDb.close();
});

test('restore operation journal does not reconcile a verified terminal operation', () => {
  const { db } = createFixture();
  const journal = createCatalogRestoreOperationJournal(db);
  journal.create(record());
  journal.advance(record().operationId, 'verified');
  journal.advance(record().operationId, 'succeeded', { disposition: 'published_and_verified' });

  assert.deepEqual(journal.reconcileIncomplete(), []);
  assert.equal(db.prepare(
    'SELECT lifecycle_state FROM catalog_path_generations WHERE generation_id = ?'
  ).get('generation-1').lifecycle_state, 'active');
  assert.equal(db.prepare(
    'SELECT phase FROM catalog_restore_operations WHERE operation_id = ?'
  ).get(record().operationId).phase, 'succeeded');
  db.close();
});


test('hard process termination at every durable restore boundary quarantines both restore modes', async (t) => {
  const boundaries = [
    'prepared',
    'publishing',
    'books_published',
    'attachments_published',
    'databases_published',
    'registered',
    'activated',
  ];
  for (const mode of ['restore_as_new', 'overwrite_same_tenant']) {
    for (const phase of boundaries) {
      await t.test(`${mode} / ${phase}`, () => {
        const fixture = createFixture();
        if (mode === 'restore_as_new') {
          fixture.db.prepare(
            "UPDATE catalog_path_generations SET lifecycle_state = 'provisioning' WHERE generation_id = ?"
          ).run('generation-1');
          fixture.db.prepare(
            "UPDATE catalog_path_claims SET claim_state = 'reserved' WHERE generation_id = ?"
          ).run('generation-1');
        }
        fixture.db.close();

        const targetPath = path.join(fixture.directory, 'partially-published-target.db');
        const modulePath = path.resolve('src/models/catalog/restore-operation-journal.js');
        const childSource = `
          import fs from 'node:fs';
          import { pathToFileURL } from 'node:url';
          import { DatabaseSync } from 'node:sqlite';
          const { createCatalogRestoreOperationJournal } = await import(pathToFileURL(process.argv[1]).href);
          const db = new DatabaseSync(process.argv[2]);
          const journal = createCatalogRestoreOperationJournal(db);
          const mode = process.argv[4];
          const phase = process.argv[5];
          journal.create({
            operationId: '00000000-0000-4000-8000-000000000001',
            mode,
            generationId: 'generation-1',
            erpGuid: 'erp-guid-1',
            archiveSha256: '${'a'.repeat(64)}',
            plan: { operationId: '00000000-0000-4000-8000-000000000001', mode },
          });
          if (phase !== 'prepared') {
            journal.advance('00000000-0000-4000-8000-000000000001', 'publishing');
            fs.writeFileSync(process.argv[3], 'partially-published:' + phase);
            journal.advance('00000000-0000-4000-8000-000000000001', phase);
          }
          process.kill(process.pid, 'SIGKILL');
        `;
        const child = spawnSync(process.execPath, [
          '--input-type=module', '-e', childSource,
          modulePath, fixture.databasePath, targetPath, mode, phase,
        ], { encoding: 'utf8' });
        assert.equal(child.signal, 'SIGKILL', child.stderr || child.stdout);

        const restartedDb = new DatabaseSync(fixture.databasePath);
        const restartedJournal = createCatalogRestoreOperationJournal(restartedDb);
        const reconciled = restartedJournal.reconcileIncomplete();
        assert.equal(reconciled.length, 1);
        assert.equal(reconciled[0].previousPhase, phase);
        assert.equal(reconciled[0].disposition, 'generation_fenced_manual_repair');
        assert.equal(restartedDb.prepare(
          'SELECT lifecycle_state FROM catalog_path_generations WHERE generation_id = ?'
        ).get('generation-1').lifecycle_state, 'manual_repair');
        assert.deepEqual(
          restartedDb.prepare(
            'SELECT claim_state FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
          ).all('generation-1').map((row) => row.claim_state),
          ['manual_repair', 'manual_repair'],
        );
        if (phase === 'prepared') {
          assert.equal(fs.existsSync(targetPath), false);
        } else {
          assert.equal(fs.readFileSync(targetPath, 'utf8'), `partially-published:${phase}`);
        }
        assert.equal(restartedJournal.listIncomplete().length, 0);
        restartedDb.close();
      });
    }
  }
});


test('Catalog startup quarantines a hard-interrupted restore before tenant context can open', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-startup-'));
  temporaryDirectories.push(directory);
  const catalogHelperPath = path.resolve('test/helpers/catalog-identity.js');
  const journalModulePath = path.resolve('src/models/catalog/restore-operation-journal.js');
  const prepareSource = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';
    const { createTestCatalog } = await import(pathToFileURL(process.argv[1]).href);
    const { createCatalogRestoreOperationJournal } = await import(pathToFileURL(process.argv[2]).href);
    const dataDir = process.argv[3];
    const catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({ name: 'Crash Recovery', provisionModulesNow: false });
    const generationId = system.pathGenerationId;
    const erpGuid = system.erpGuid;
    const journal = createCatalogRestoreOperationJournal(catalog.catalogDb);
    journal.create({
      operationId: '00000000-0000-4000-8000-000000000001',
      mode: 'overwrite_same_tenant',
      generationId,
      erpGuid,
      archiveSha256: '${'a'.repeat(64)}',
      plan: { operationId: '00000000-0000-4000-8000-000000000001', slug: system.slug },
    });
    journal.advance('00000000-0000-4000-8000-000000000001', 'publishing');
    fs.writeFileSync(path.join(dataDir, 'interrupted-restore-identity.json'), JSON.stringify({ slug: system.slug, generationId, erpGuid }));
    process.kill(process.pid, 'SIGKILL');
  `;
  const prepared = spawnSync(process.execPath, [
    '--input-type=module', '-e', prepareSource,
    catalogHelperPath, journalModulePath, directory,
  ], { encoding: 'utf8' });
  assert.equal(prepared.signal, 'SIGKILL', prepared.stderr || prepared.stdout);
  const identity = JSON.parse(fs.readFileSync(path.join(directory, 'interrupted-restore-identity.json'), 'utf8'));

  const restartSource = `
    import { pathToFileURL } from 'node:url';
    const { createTestCatalog } = await import(pathToFileURL(process.argv[1]).href);
    const catalog = createTestCatalog(process.argv[2], { skipAutoSeed: true });
    const generation = catalog.pathReservations.read({ generationId: process.argv[3], erpGuid: process.argv[4] });
    let contextError = null;
    try { catalog.getSystemContext(process.argv[5]); }
    catch (error) { contextError = error.message; }
    const claims = catalog.catalogDb.prepare(
      'SELECT claim_state AS state FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
    ).all(process.argv[3]).map((row) => row.state);
    process.stdout.write(JSON.stringify({
      lifecycleState: generation.lifecycleState,
      claims,
      contextOpened: contextError === null,
      contextError,
    }));
    await catalog.closeAll();
  `;
  const restarted = spawnSync(process.execPath, [
    '--input-type=module', '-e', restartSource,
    catalogHelperPath, directory, identity.generationId, identity.erpGuid, identity.slug,
  ], { encoding: 'utf8' });
  assert.equal(restarted.status, 0, restarted.stderr || restarted.stdout);
  const result = JSON.parse(restarted.stdout.trim().split('\\n').at(-1));
  assert.equal(result.lifecycleState, 'manual_repair');
  assert.ok(result.claims.length > 0);
  assert.ok(result.claims.every((state) => state === 'manual_repair'));
  assert.equal(result.contextOpened, false);
  assert.match(result.contextError, /manual repair|generation|claim|reservation/i);
});


test('startup records verified restore-as-new cleanup when retirement preceded journal completion', () => {
  const fixture = createFixture();
  const journal = createCatalogRestoreOperationJournal(fixture.db);
  journal.create({ ...record(), mode: 'restore_as_new' });
  journal.advance(record().operationId, 'publishing');
  const proof = {
    proofId: 'provision-rollback:generation-1',
    evidenceRef: 'catalog-provisioning-rollback:generation-1',
    verifiedAt: '2026-12-26T00:00:00.000Z',
    outcome: 'removed',
    verifiedClaimIds: ['claim-1', 'claim-2'],
  };
  fixture.db.prepare(
    "UPDATE catalog_path_generations SET lifecycle_state = 'retired', terminal_metadata_json = ? WHERE generation_id = ?"
  ).run(JSON.stringify({ provisioningRollback: proof }), 'generation-1');
  fixture.db.prepare(
    "UPDATE catalog_path_claims SET claim_state = 'released' WHERE generation_id = ?"
  ).run('generation-1');

  const reconciled = journal.reconcileIncomplete();
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].disposition, 'cleanup_verified_before_journal_terminal');
  assert.equal(journal.listIncomplete().length, 0);
  assert.equal(fixture.db.prepare(
    'SELECT phase FROM catalog_restore_operations WHERE operation_id = ?'
  ).get(record().operationId).phase, 'rolled_back');
});

test('startup refuses a retired restore-as-new generation without complete cleanup proof', () => {
  const fixture = createFixture();
  const journal = createCatalogRestoreOperationJournal(fixture.db);
  journal.create({ ...record(), mode: 'restore_as_new' });
  journal.advance(record().operationId, 'publishing');
  fixture.db.prepare(
    "UPDATE catalog_path_generations SET lifecycle_state = 'retired' WHERE generation_id = ?"
  ).run('generation-1');
  fixture.db.prepare(
    "UPDATE catalog_path_claims SET claim_state = 'released' WHERE generation_id = ?"
  ).run('generation-1');

  assert.throws(
    () => journal.reconcileIncomplete(),
    /lacks complete verified cleanup proof/,
  );
  assert.equal(journal.listIncomplete().length, 1);
});

test('restore operation status projection maps every supported journal phase and disposition', () => {
  const { db } = createFixture();
  const journal = createCatalogRestoreOperationJournal(db);
  const phases = [
    ['prepared', 'staged', false, false, null],
    ['publishing', 'publishing', false, false, null],
    ['books_published', 'publishing', false, false, null],
    ['attachments_published', 'publishing', false, false, null],
    ['databases_published', 'publishing', false, false, null],
    ['registered', 'publishing', false, false, null],
    ['activated', 'publishing', false, false, null],
    ['verified', 'verified', false, false, null],
    ['succeeded', 'published', true, false, 'published_and_verified'],
    ['rolled_back', 'rolled_back', true, false, 'prior_state_restored_and_verified'],
    ['manual_repair', 'manual_repair_required', true, true, 'generation_fenced_manual_repair'],
  ];
  const cases = phases.map(([phase, status, terminal, interrupted, disposition], index) => ({
    operationId: `00000000-0000-4000-8000-${String(index + 12).padStart(12, '0')}`,
    phase, status, terminal, interrupted, disposition,
  }));
  for (const item of cases) {
    journal.create({ ...record(), operationId: item.operationId });
    if (item.phase !== 'prepared') {
      journal.advance(item.operationId, item.phase, { disposition: item.disposition });
    }
  }
  const statuses = journal.listStatuses({ limit: 100 });
  assert.equal(statuses.length, cases.length);
  for (const item of cases) {
    const status = statuses.find((entry) => entry.operationId === item.operationId);
    assert.ok(status, `missing status projection for ${item.phase}`);
    assert.equal(status.status, item.status, item.phase);
    assert.equal(status.phase, item.phase);
    assert.equal(status.terminal, item.terminal, item.phase);
    assert.equal(status.interrupted, item.interrupted, item.phase);
    assert.equal(status.disposition, item.disposition, item.phase);
  }
  db.close();
});


test('restore operation status projection allowlists every supported disposition', () => {
  const { db } = createFixture();
  const journal = createCatalogRestoreOperationJournal(db);
  const cases = [
    ['published_and_verified', false],
    ['prior_state_restored_and_verified', false],
    ['rollback_failed_manual_repair_fence_retained', false],
    ['partial_or_ambiguous_manual_repair_fence_retained', false],
    ['generation_fenced_manual_repair', true],
    ['generation_already_manual_repair', true],
    ['generation_missing_manual_review', true],
    ['cleanup_verified_before_journal_terminal', true],
    ['owned_targets_removed_and_generation_retired', false],
    ['cleanup_incomplete_or_unverified_manual_repair', false],
  ];
  for (const [index, [disposition, interrupted]] of cases.entries()) {
    const operationId = `00000000-0000-4000-8000-${String(index + 40).padStart(12, '0')}`;
    journal.create({ ...record(), operationId });
    journal.advance(operationId, 'manual_repair', { disposition });
    const projected = journal.listStatuses({ limit: 100 }).find((entry) => entry.operationId === operationId);
    assert.equal(projected.status, 'manual_repair_required', disposition);
    assert.equal(projected.disposition, disposition, disposition);
    assert.equal(projected.interrupted, interrupted, disposition);
  }
  const unknownOperationId = '00000000-0000-4000-8000-000000000099';
  journal.create({ ...record(), operationId: unknownOperationId });
  journal.advance(unknownOperationId, 'manual_repair', { disposition: 'sensitive-path-or-secret' });
  const unknown = journal.listStatuses({ limit: 100 }).find((entry) => entry.operationId === unknownOperationId);
  assert.equal(unknown.disposition, null);
  assert.equal(unknown.interrupted, false);
  db.close();
});


test('restore audit identity lookup returns only safe correlation fields', () => {
  const { db } = createFixture();
  const journal = createCatalogRestoreOperationJournal(db);
  journal.create(record());
  journal.advance(record().operationId, 'manual_repair', {
    disposition: 'rollback_failed_manual_repair_fence_retained',
  });
  assert.deepEqual(journal.getAuditIdentity(record().operationId), {
    operationId: record().operationId,
    mode: 'overwrite_same_tenant',
    generationId: 'generation-1',
    erpGuid: 'erp-guid-1',
    phase: 'manual_repair',
    disposition: 'rollback_failed_manual_repair_fence_retained',
  });
  assert.equal(journal.getAuditIdentity(''), null);
  assert.equal(journal.getAuditIdentity('00000000-0000-4000-8000-000000000099'), null);
  db.close();
});

test('restore operation status projection is allowlisted, terminal-aware and bounded', () => {
  const { db } = createFixture();
  const journal = createCatalogRestoreOperationJournal(db);
  journal.create(record());
  journal.advance(record().operationId, 'verified');
  journal.advance(record().operationId, 'succeeded', { disposition: 'published_and_verified' });

  const statuses = journal.listStatuses({ limit: 10 });
  assert.equal(statuses.length, 1);
  assert.deepEqual(statuses[0], {
    operationId: record().operationId,
    mode: 'overwrite_same_tenant',
    generationId: 'generation-1',
    erpGuid: 'erp-guid-1',
    status: 'published',
    phase: 'succeeded',
    disposition: 'published_and_verified',
    terminal: true,
    interrupted: false,
    createdAt: statuses[0].createdAt,
    updatedAt: statuses[0].updatedAt,
  });
  assert.equal(Object.hasOwn(statuses[0], 'planJson'), false);
  assert.equal(Object.hasOwn(statuses[0], 'recoveryRoot'), false);
  assert.equal(Object.hasOwn(statuses[0], 'recoveryManifestSha256'), false);
  assert.equal(Object.hasOwn(statuses[0], 'archiveSha256'), false);
  assert.doesNotMatch(JSON.stringify(statuses), /private\/recovery|a{64}|b{64}/);
  db.prepare('UPDATE catalog_restore_operations SET disposition = ? WHERE operation_id = ?')
    .run('sensitive-path-or-secret', record().operationId);
  assert.equal(journal.listStatuses({ limit: 10 })[0].disposition, null);
  assert.throws(() => journal.listStatuses({ limit: 0 }), /between 1 and 100/);
  assert.throws(() => journal.listStatuses({ limit: 101 }), /between 1 and 100/);
  db.close();
});
