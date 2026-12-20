import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANONICAL_MODULE_REGISTRY,
  ModuleIdentityError,
  resolveCanonicalModuleId,
  getCanonicalModule,
  listCanonicalModules,
  getModuleDisplayName,
  isLegacyModuleAlias,
} from '../../../src/models/shared/module-registry.js';
import {
  normalizeOwnerModuleKey,
  getOwnerModuleLabel,
} from '../../../src/models/ledger/control-accounts.js';
import { normalizeRuleModuleKey } from '../../../src/models/accounting/posting-rules.js';

test('#55: Canonical module registry resolves all documented legacy aliases to immutable canonical IDs', () => {
  const cases = [
    ['Entry.Stock', 'entry.stock'],
    ['Entry.Inventory', 'entry.stock'],
    ['erp.stock', 'entry.stock'],
    ['inventory', 'entry.stock'],
    ['Entry.Pay', 'entry.pay'],
    ['Entry.Payroll', 'entry.pay'],
    ['erp.payroll', 'entry.pay'],
    ['payroll', 'entry.pay'],
    ['Entry.Books', 'entry.books'],
    ['erp.books', 'entry.books'],
    ['Entry.Payables', 'entry.books.ap'],
    ['entry.payables', 'entry.books.ap'],
    ['Entry.Receivables', 'entry.books.ar'],
    ['entry.receivables', 'entry.books.ar'],
    ['erp.leasing', 'entry.lease'],
    ['Entry.Lease', 'entry.lease'],
    ['leases', 'entry.lease'],
    ['erp.loans', 'entry.loan'],
    ['Entry.Treasury', 'entry.treasury'],
    ['Entry.Assets', 'entry.assets'],
    ['Entry.Tax', 'entry.tax'],
  ];

  for (const [alias, expected] of cases) {
    assert.equal(resolveCanonicalModuleId(alias, { strict: true }), expected, `Alias "${alias}"`);
    assert.equal(normalizeOwnerModuleKey(alias, { strict: true }), expected, `Owner alias "${alias}"`);
    assert.equal(normalizeRuleModuleKey(alias, { strict: true }), expected, `Rule alias "${alias}"`);
  }

  assert.equal(isLegacyModuleAlias('erp.leasing'), true);
  assert.equal(isLegacyModuleAlias('entry.lease'), false);
  assert.equal(getCanonicalModule('Entry.Inventory')?.displayName, 'Entry.Stock');
  assert.equal(getOwnerModuleLabel('erp.payroll'), 'Entry.Pay');
  assert.equal(getModuleDisplayName('*'), 'Any Module (*)');
  assert.ok(listCanonicalModules().length >= 10);
  assert.ok(CANONICAL_MODULE_REGISTRY['entry.lease'].apiNamespace === '/leasing/api/v1');
  assert.equal(CANONICAL_MODULE_REGISTRY['entry.books.ar'].packageName, 'apps/receivables');
  assert.equal(CANONICAL_MODULE_REGISTRY['entry.books.ar'].apiNamespace, '/receivables/api/v1');
  assert.equal(CANONICAL_MODULE_REGISTRY['entry.books.ar'].moduleType, 'receivables');
});

test('#55: Registry strictly rejects unknown and ambiguous identifiers rather than treating them as wildcards', () => {
  for (const ambiguous of ['all', 'any', 'default', 'system', 'erp', 'module', 'unknown', 'none']) {
    assert.throws(
      () => resolveCanonicalModuleId(ambiguous, { allowWildcard: true, strict: true }),
      (err) => err instanceof ModuleIdentityError && err.code === 'AMBIGUOUS_MODULE_IDENTIFIER'
    );
    assert.throws(
      () => normalizeRuleModuleKey(ambiguous, { strict: true }),
      (err) => err.code === 'AMBIGUOUS_MODULE_IDENTIFIER'
    );
  }

  for (const bad of ['entry.nonexistent', 'foo_bar', 'random-app']) {
    assert.throws(
      () => resolveCanonicalModuleId(bad, { allowWildcard: true, strict: true }),
      (err) => err instanceof ModuleIdentityError && err.code === 'UNKNOWN_MODULE_IDENTIFIER'
    );
    assert.throws(
      () => normalizeOwnerModuleKey(bad, { strict: true }),
      (err) => err.code === 'UNKNOWN_MODULE_IDENTIFIER'
    );
  }

  // Wildcard is rejected when allowWildcard=false
  assert.throws(
    () => resolveCanonicalModuleId('*', { allowWildcard: false, strict: true }),
    (err) => err.code === 'AMBIGUOUS_MODULE_IDENTIFIER'
  );
  // Explicit '*' is permitted only when allowWildcard=true
  assert.equal(normalizeRuleModuleKey('*', { strict: true }), '*');
});

test('#55: Third-party managed integration identities (int:<slug> / ext:<slug>) resolve cleanly when allowed', () => {
  assert.equal(resolveCanonicalModuleId('int:xero-sync', { allowExternal: true, strict: true }), 'int:xero-sync');
  assert.equal(resolveCanonicalModuleId('ext:shopify_au', { allowExternal: true, strict: true }), 'ext:shopify_au');
  assert.throws(
    () => resolveCanonicalModuleId('int:xero-sync', { allowExternal: false, strict: true }),
    (err) => err.code === 'UNKNOWN_MODULE_IDENTIFIER'
  );
  assert.throws(
    () => resolveCanonicalModuleId('int:BAD SPACE!', { allowExternal: true, strict: true }),
    (err) => err.code === 'UNKNOWN_MODULE_IDENTIFIER'
  );
});
