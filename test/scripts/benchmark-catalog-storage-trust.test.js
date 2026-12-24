import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditCatalogDescendants } from '../../scripts/audit-catalog-descendant-trust.mjs';
import {
  BENCHMARK_PROFILES,
  calculateFixturePlan,
  createBenchmarkFixture,
  parseBenchmarkArgs,
} from '../../scripts/benchmark-catalog-storage-trust.mjs';

test('approved benchmark profiles preserve the baseline, large and boundary workload definitions', () => {
  assert.deepEqual(BENCHMARK_PROFILES.baseline, {
    systems: 100, totalObjects: 25_000, attachments: 10_000, depth: 16,
  });
  assert.deepEqual(BENCHMARK_PROFILES.large, {
    systems: 5_000, totalObjects: 1_000_000, attachments: 500_000, depth: 32,
  });
  assert.deepEqual(BENCHMARK_PROFILES.boundary, {
    systems: 10_000, totalObjects: 2_000_000, attachments: 1_000_000, depth: 64,
  });
});

test('fixture planning accounts for every directory, database, attachment and auxiliary file', () => {
  const plan = calculateFixturePlan({ systems: 2, totalObjects: 80, attachments: 6, depth: 6 });
  assert.equal(plan.fixedObjects, 26);
  assert.equal(plan.auxiliaryFileCount, 54);
  assert.equal(plan.expectedObjectCount, 80);
});

test('fixture planning rejects an object budget too small for its required structure', () => {
  assert.throws(
    () => calculateFixturePlan({ systems: 2, totalObjects: 20, attachments: 6, depth: 6 }),
    /too small/
  );
});

test('benchmark CLI accepts an explicit profile and keep flag and rejects unknown options', () => {
  assert.deepEqual(parseBenchmarkArgs(['--profile', 'large', '--keep']), {
    profileName: 'large', inspectionMode: 'batch', keep: true, help: false,
  });
  assert.deepEqual(parseBenchmarkArgs(['--help']), {
    profileName: 'baseline', inspectionMode: 'batch', keep: false, help: true,
  });
  assert.deepEqual(parseBenchmarkArgs(['--profile', 'baseline', '--inspection-mode', 'single']), {
    profileName: 'baseline', inspectionMode: 'single', keep: false, help: false,
  });
  assert.throws(() => parseBenchmarkArgs(['--inspection-mode', 'unsafe']), /requires single or batch/);
  assert.throws(() => parseBenchmarkArgs(['--profile', 'million']), /Unknown benchmark profile/);
  assert.throws(() => parseBenchmarkArgs(['--unknown']), /Unknown benchmark option/);
});

test('generated fixture has the exact object count and selected maximum depth', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trust-benchmark-fixture-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const profile = { systems: 2, totalObjects: 80, attachments: 6, depth: 6 };
  const fixture = createBenchmarkFixture(dataDir, profile);
  assert.equal(fixture.attachmentsCreated, 6);
  assert.equal(fixture.auxiliaryFilesCreated, 54);
  const audited = auditCatalogDescendants({
    root: dataDir,
    inspectObject: () => Object.freeze({ verified: true }),
    maxObjects: profile.totalObjects,
    maxDepth: profile.depth,
  });
  assert.equal(audited.count, profile.totalObjects);
  assert.throws(() => auditCatalogDescendants({
    root: dataDir,
    inspectObject: () => Object.freeze({ verified: true }),
    maxObjects: profile.totalObjects,
    maxDepth: profile.depth - 1,
  }), /exceeded maximum depth/);
});
