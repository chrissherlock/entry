import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CANONICAL_MODULE_REGISTRY } from '../../../src/models/shared/module-registry.js';
import { DEFAULT_ERP_APPS } from '../../../apps/shell/index.js';
import { ERP_MODULE_OWNERSHIP_MATRIX } from '../../../src/models/shared/domain-ownership.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const APP_SOURCE = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
const SPEC_ROOT = path.join(ROOT, 'docs/specs/modules');
const REGISTRY = Object.values(CANONICAL_MODULE_REGISTRY);
const SPEC_ENTRIES = REGISTRY.filter((entry) => entry.moduleSpecPath);
const ALLOWED_COMPLETENESS = new Set(['implemented', 'partial', 'planned']);
const ALLOWED_VERIFICATION = new Set(['verified', 'unverified']);

test('#125: every canonical module specification maps to exactly one registry entry', () => {
  const specFiles = fs.readdirSync(SPEC_ROOT)
    .filter((name) => /^entry-.+\.md$/.test(name))
    .map((name) => path.posix.join('docs/specs/modules', name))
    .sort();
  const registryPaths = SPEC_ENTRIES.map((entry) => entry.moduleSpecPath).sort();

  assert.equal(specFiles.length, 12, 'The canonical module catalogue should contain 12 Level 4 specifications');
  assert.deepEqual(registryPaths, specFiles, 'Registry/specification paths must be a one-to-one mapping');

  for (const entry of SPEC_ENTRIES) {
    assert.equal(
      REGISTRY.filter((candidate) => candidate.moduleSpecPath === entry.moduleSpecPath).length,
      1,
      `${entry.moduleSpecPath} must map to exactly one canonical module ID`
    );
    assert.ok(fs.existsSync(path.join(ROOT, entry.packageName)), `${entry.id} package path is missing`);
  }

  const platformEntries = REGISTRY.filter((entry) => entry.availabilityStatus === 'platform');
  assert.deepEqual(platformEntries.map((entry) => entry.id), ['entry.core']);
  assert.equal(CANONICAL_MODULE_REGISTRY['entry.core'].moduleSpecPath, null);
});

test('#125: runtime availability and mounts agree with the actual application composition', () => {
  for (const entry of REGISTRY.filter((candidate) => candidate.availabilityStatus === 'mounted')) {
    assert.ok(entry.runtimeMountPath, `${entry.id} is mounted but has no runtimeMountPath`);
    const mountPattern = new RegExp(
      `app\\.use\\(\\s*['"]${entry.runtimeMountPath}['"]`
    );
    assert.match(APP_SOURCE, mountPattern, `${entry.id} mount ${entry.runtimeMountPath} is absent from src/app.js`);

    if (entry.runtimeFactory) {
      assert.match(
        APP_SOURCE,
        new RegExp(`const\\s+${entry.runtimeVariable}\\s*=\\s*${entry.runtimeFactory}\\s*\\(`),
        `${entry.id} runtime factory/variable does not match src/app.js`
      );
      assert.match(
        APP_SOURCE,
        new RegExp(`app\\.use\\(\\s*['"]${entry.runtimeMountPath}['"]\\s*,\\s*${entry.runtimeVariable}\\s*\\)`),
        `${entry.id} is not mounted using its declared runtime variable`
      );
    }
  }
});

test('#125: availability, completeness and verification are independent, validated dimensions', () => {
  for (const entry of REGISTRY) {
    assert.ok(
      ['platform', 'registered', 'mounted', 'deprecated'].includes(entry.availabilityStatus),
      `${entry.id} has an invalid availabilityStatus`
    );
    assert.ok(
      ALLOWED_COMPLETENESS.has(entry.capabilityCompleteness?.status),
      `${entry.id} has no valid capability completeness status`
    );
    assert.equal(
      entry.capabilityCompleteness.source,
      'docs/specs/accounting-posting-rules-register.md',
      `${entry.id} must point to the workflow-level evidence register`
    );
    assert.ok(entry.capabilityCompleteness.scope, `${entry.id} must describe the scope behind its summary status`);
    assert.ok(
      ALLOWED_VERIFICATION.has(entry.verification?.status),
      `${entry.id} has no valid verification status`
    );
    if (entry.verification.status === 'verified') {
      assert.ok(
        Array.isArray(entry.verification.evidence) && entry.verification.evidence.length > 0,
        `${entry.id} cannot be verified without explicit evidence references`
      );
      for (const evidencePath of entry.verification.evidence) {
        assert.ok(
          fs.existsSync(path.join(ROOT, evidencePath)),
          `${entry.id} verification evidence is missing: ${evidencePath}`
        );
      }
    }
  }
  for (const entry of REGISTRY) {
    if (entry.moduleSpecPath) {
      assert.equal(entry.apiVersion, 'v1', `${entry.id} must declare its API version`);
      assert.ok(CANONICAL_MODULE_REGISTRY[entry.operationalOwner], `${entry.id} has an unknown operational owner`);
      assert.ok(CANONICAL_MODULE_REGISTRY[entry.accountingOwner], `${entry.id} has an unknown accounting owner`);
      assert.ok(entry.deploymentModel, `${entry.id} must declare its deployment model`);
      if (!['entry.books'].includes(entry.id)) {
        assert.ok(
          Object.values(ERP_MODULE_OWNERSHIP_MATRIX).some((domain) =>
            domain.operationalOwner === entry.operationalOwner &&
            domain.accountingOwner === entry.accountingOwner
          ),
          `${entry.id} ownership metadata disagrees with the detailed domain ownership matrix`
        );
      }


      assert.ok(entry.databasePath, `${entry.id} must declare its database location`);
      assert.ok(Array.isArray(entry.dependencies), `${entry.id} must declare dependencies`);
      for (const dependency of entry.dependencies) {
        assert.ok(CANONICAL_MODULE_REGISTRY[dependency], `${entry.id} has unknown dependency ${dependency}`);
      }
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) assert.fail(`Module dependency cycle detected at ${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of CANONICAL_MODULE_REGISTRY[id].dependencies || []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const entry of REGISTRY) visit(entry.id);
  assert.equal(
    REGISTRY.some((entry) => Object.hasOwn(entry, 'lifecycleStatus')),
    false,
    'The ambiguous legacy lifecycleStatus field must not return'
  );
});

test('#125: ERP shell catalogue is generated from canonical registry identity and availability', () => {
  const shellModules = REGISTRY.filter((entry) => entry.shell);
  assert.equal(shellModules.length, 12, 'All 12 canonical module specifications must appear in the ERP shell');
  assert.equal(DEFAULT_ERP_APPS.length, shellModules.length);
  const expectedOrder = [...shellModules].sort((a, b) => a.shell.order - b.shell.order).map((entry) => entry.shell.key);
  assert.deepEqual(DEFAULT_ERP_APPS.map((app) => app.key), expectedOrder);
  for (const entry of shellModules) {
    const app = DEFAULT_ERP_APPS.find((candidate) => candidate.key === entry.shell.key);
    assert.ok(app, `${entry.id} is missing from the ERP shell catalogue`);
    assert.equal(app.name, entry.shell.name || entry.displayName);
    assert.equal(app.path, entry.shell.path);
    assert.equal(app.status, entry.availabilityStatus === 'mounted' ? 'active' : 'planned');
    assert.equal(app.storageMode, entry.shell.storageMode);
  }
});

test('#125: Payables identity reflects its hybrid operational and Books accounting boundary', () => {
  const payables = CANONICAL_MODULE_REGISTRY['entry.books.ap'];
  assert.equal(payables.deploymentModel, 'hybrid_module');
  assert.equal(payables.packageName, 'apps/payables');
  assert.equal(payables.runtimeMountPath, '/payables');
  assert.equal(payables.operationalApiNamespace, '/payables/api/v1');
  assert.equal(payables.apiNamespace, '/api/v1/ap');
  const lease = CANONICAL_MODULE_REGISTRY['entry.lease'];
  assert.deepEqual(lease.legacyPackagePaths, ['apps/leases']);
  assert.deepEqual(lease.legacyRuntimeMountPaths, ['/leases']);
  for (const legacyPath of lease.legacyPackagePaths) {
    assert.ok(fs.existsSync(path.join(ROOT, legacyPath)), `Missing declared legacy package ${legacyPath}`);
  }
  for (const legacyRoute of lease.legacyRuntimeMountPaths) {
    assert.ok(APP_SOURCE.includes(`'${legacyRoute}'`), `Missing declared legacy runtime route ${legacyRoute}`);
  }
});
