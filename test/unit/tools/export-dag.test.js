import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPolicyDag, DEFAULT_DAG_PATH, DEFAULT_REGISTRY_PATH } from '../../../tools/export-dag.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

test('#1047 AC-01.1: tools/export-dag.js deterministically emits devdocs/ui-dsl/policy/entry.dag matching registry.json', () => {
  const first = renderPolicyDag();
  const second = renderPolicyDag();
  assert.equal(first, second, 'renderPolicyDag() must be byte-for-byte deterministic');
  assert.ok(first.includes('@dag entry v1'));
  assert.ok(first.includes('operating-arrangements: [SINGLE_OPERATOR'));
  assert.ok(first.includes('conflict-dispositions: [PREVENTED, MITIGATED, ACCEPTED, UNCONTROLLED]'));
  assert.ok(first.includes('payables:bill:create'));
  assert.ok(first.includes('SOD-CRIT-01'));

  assert.ok(fs.existsSync(DEFAULT_DAG_PATH), 'devdocs/ui-dsl/policy/entry.dag must exist');
  const onDisk = fs.readFileSync(DEFAULT_DAG_PATH, 'utf8');
  assert.equal(onDisk, first, 'Committed entry.dag must match current runtime permission graph');

  const expectedHash = crypto.createHash('sha256').update(onDisk, 'utf8').digest('hex');
  const registry = JSON.parse(fs.readFileSync(DEFAULT_REGISTRY_PATH, 'utf8'));
  assert.equal(registry.dslVersion, '2.0.0');
  assert.equal(registry.dagFile, 'devdocs/ui-dsl/policy/entry.dag');
  assert.equal(registry.dagSha256, expectedHash);
  assert.ok(Array.isArray(registry.screens));
});

test('#1047 AC-01.1: devdocs/ui-dsl/ schemas, templates and docs are valid and excluded from Express static mounts', () => {
  const dslRoot = path.join(REPO_ROOT, 'devdocs', 'ui-dsl');
  for (const rel of [
    'SPEC.md',
    'RULES.md',
    'CHANGELOG.md',
    'schema/ui-dsl-v2.schema.json',
    'schema/registry.schema.json',
    'templates/workbench.ui.dsl',
    'templates/auth-shell.ui.dsl',
    'templates/custom-region.ui.dsl',
    'policy/entry.dag',
    'registry.json',
  ]) {
    assert.ok(fs.existsSync(path.join(dslRoot, rel)), `Missing required UI-DSL artifact: ${rel}`);
  }

  // Parse JSON schemas cleanly
  const uiSchema = JSON.parse(fs.readFileSync(path.join(dslRoot, 'schema/ui-dsl-v2.schema.json'), 'utf8'));
  const regSchema = JSON.parse(fs.readFileSync(path.join(dslRoot, 'schema/registry.schema.json'), 'utf8'));
  assert.equal(uiSchema.type, 'object');
  assert.equal(regSchema.type, 'object');

  // Verify Express app entrypoints never mount devdocs/ui-dsl
  const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src/app.js'), 'utf8');
  assert.equal(appSource.includes('ui-dsl'), false, 'src/app.js must never mount devdocs/ui-dsl');
});
