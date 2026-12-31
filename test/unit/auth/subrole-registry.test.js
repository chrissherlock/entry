import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUBROLE_REGISTRY,
  SUBROLE_CATALOG,
  compileSubrolesToCapabilities,
  resolveSubrolesFromCapabilities,
  evaluateSubroleSod,
  validateSubroleRegistry,
} from '../../../src/models/auth/subrole-registry.js';
import { CAPABILITY_REGISTRY } from '../../../src/models/auth/permission-graph.js';

test('ADR-0035 AC-01.1: SUBROLE_REGISTRY has 157 finite subroles, zero orphan capabilities, and is acyclic', () => {
  const report = validateSubroleRegistry();
  assert.equal(report.ok, true, `Validation errors: ${report.errors.join('; ')}`);
  assert.equal(report.subroleCount, 157);
  assert.equal(report.activeSubroleCount, 127);
  assert.equal(report.coveredCapabilityCount, Object.keys(CAPABILITY_REGISTRY).length);
  assert.equal(SUBROLE_CATALOG.length, 13);
  assert.equal(SUBROLE_CATALOG[0].module, 'books');
  assert.equal(SUBROLE_CATALOG[1].module, 'treasury');

  // ADR-0036: zero cross-module subrole prerequisites across all 13 modules
  for (const sr of Object.values(SUBROLE_REGISTRY)) {
    for (const req of sr.requiresSubroles) {
      assert.equal(
        SUBROLE_REGISTRY[req].module,
        sr.module,
        `Subrole ${sr.key} must not depend on cross-module subrole ${req}`,
      );
    }
  }

  // Pure single-module Payables Bill Preparer compiles with zero Books/Projects grants
  const purePayables = compileSubrolesToCapabilities([
    'payables:supplier:lookup',
    'payables:bill:preparer',
  ]);
  assert.ok(purePayables.capabilities.includes('payables:bill:create'));
  assert.equal(
    purePayables.capabilities.some((c) => !c.startsWith('payables:')),
    false,
    'Pure Payables subrole must not pull in foreign module capabilities',
  );
});

test('ADR-0035 AC-01.1: compileSubrolesToCapabilities enforces fail-closed prerequisites and admin-plane boundary', () => {
  // Missing cross-row prerequisites must fail closed
  assert.throws(
    () => compileSubrolesToCapabilities(['books:journal:preparer']),
    (err) => err.status === 400 && err.code === 'MISSING_SUBROLE_PREREQUISITES',
  );

  // Unknown subrole must fail closed
  assert.throws(
    () => compileSubrolesToCapabilities(['books:journal:nonexistent']),
    (err) => err.status === 400 && err.code === 'INVALID_SUBROLE',
  );

  // Admin-plane subrole rejected on operational roles
  assert.throws(
    () => compileSubrolesToCapabilities(['settings:iam:administrator']),
    (err) => err.status === 400 && err.code === 'INVALID_SUBROLE',
  );

  // Valid DAG-closed subroles compile cleanly and round-trip
  const compiled = compileSubrolesToCapabilities([
    'books:account:lookup',
    'books:tax_code:lookup',
    'books:journal:preparer',
  ]);
  assert.ok(compiled.capabilities.includes('books:journal:create'));
  assert.ok(compiled.capabilities.includes('books:journal:read'));
  assert.ok(compiled.capabilities.includes('books:account:lookup'));
  assert.deepEqual(
    resolveSubrolesFromCapabilities(compiled.capabilities),
    ['books:account:lookup', 'books:journal:preparer', 'books:tax_code:lookup'],
  );
});

test('ADR-0035 AC-02.1: evaluateSubroleSod projects capability conflicts into canonical subrole conflict descriptors', () => {
  const compiled = compileSubrolesToCapabilities([
    'books:account:lookup',
    'books:tax_code:lookup',
    'books:journal:full_operator_sod',
  ]);
  const sod = evaluateSubroleSod(compiled.capabilities);
  assert.equal(sod.isValid, false);
  assert.ok(sod.subroleConflicts.length >= 1);
  assert.equal(sod.subroleConflicts[0].scope, 'Entry.Books');
  assert.equal(sod.subroleConflicts[0].subroles[0].key, 'books:journal:full_operator_sod');
  assert.ok(sod.subroleConflicts[0].permissionPairs.length >= 2);
});
