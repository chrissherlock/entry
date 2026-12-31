/**
 * Deterministic domain classification for Entry's Node.js CI test suite.
 *
 * Every tracked non-erp-identity `test/**\/*.test.js` file must map to exactly
 * one group across Core, Module, and Cross-Cutting categories so CI runs fail
 * fast if a newly added test file is ever unclassified.
 */

export const CI_TEST_GROUPS = Object.freeze([
  // Core
  Object.freeze({
    id: 'core-books',
    category: 'Core',
    label: 'Core: Books & Accounting',
  }),
  Object.freeze({
    id: 'core-catalog-provisioning',
    category: 'Core',
    label: 'Core: Catalog Provisioning, Restore & Cleanup',
  }),
  Object.freeze({
    id: 'core-catalog-governance',
    category: 'Core',
    label: 'Core: Catalog Governance, Audit & Tutorials',
  }),
  Object.freeze({
    id: 'core-platform',
    category: 'Core',
    label: 'Core: Platform, Runtime & Migrations',
  }),

  // Modules
  Object.freeze({
    id: 'module-ar-ap-treasury',
    category: 'Module',
    label: 'Module: Receivables, Payables & Treasury',
  }),
  Object.freeze({
    id: 'module-leasing-loans',
    category: 'Module',
    label: 'Module: Leasing & Loans',
  }),
  Object.freeze({
    id: 'module-payroll',
    category: 'Module',
    label: 'Module: Payroll',
  }),
  Object.freeze({
    id: 'module-specialist',
    category: 'Module',
    label: 'Module: Stock, Assets, Projects, Investments & Tax',
  }),

  // Cross-Cutting
  Object.freeze({
    id: 'cross-cutting-contracts',
    category: 'Cross-Cutting',
    label: 'Cross-Cutting: Integration & Contracts',
  }),
  Object.freeze({
    id: 'cross-cutting-security-ux',
    category: 'Cross-Cutting',
    label: 'Cross-Cutting: Security, Auth, UX & Shared',
  }),
  Object.freeze({
    id: 'cross-cutting-tooling',
    category: 'Cross-Cutting',
    label: 'Cross-Cutting: Scripts, CLI & Tools',
  }),
]);

export const CI_TEST_GROUP_IDS = Object.freeze(CI_TEST_GROUPS.map((group) => group.id));

const CLASSIFICATION_RULES = [
  // Core
  {
    group: 'core-books',
    match: (file) => /^test\/(integration|unit|migrations|legacy)\/books\//.test(file),
  },
  {
    group: 'core-catalog-provisioning',
    match: (file) => (
      /^test\/migrations\/(catalog\/catalog-path-|backup-restore\/)/.test(file)
      || (
        /^test\/(integration|unit|migrations)\/catalog\//.test(file)
        && /\/(catalog-provisioning|catalog-core-currency-provisioning|catalog-pipeline-provisioning|catalog-inventory-provisioning|catalog-path-|catalog-restore-|restore-operation-|restore-recovery|catalog-snapshot-|catalog-migration-|catalog-lifecycle-isolation-migration|catalog-attachment-symlink-security|system-cleanup|receivables-tenant-lifecycle|first-run-setup|posting-rule-presets-provisioning|catalog-change-package-promotion)/.test(file)
      )
    ),
  },
  {
    group: 'core-catalog-governance',
    match: (file) => (
      /^test\/(integration|unit|migrations)\/catalog\//.test(file)
      && !/^test\/migrations\/catalog\/catalog-path-/.test(file)
      && !/\/(catalog-provisioning|catalog-core-currency-provisioning|catalog-pipeline-provisioning|catalog-inventory-provisioning|catalog-path-|catalog-restore-|restore-operation-|restore-recovery|catalog-snapshot-|catalog-migration-|catalog-lifecycle-isolation-migration|catalog-attachment-symlink-security|system-cleanup|receivables-tenant-lifecycle|first-run-setup|posting-rule-presets-provisioning|catalog-change-package-promotion)/.test(file)
    ),
  },
  {
    group: 'core-platform',
    match: (file) => (
      /^test\/(integration|unit)\/core\//.test(file)
      || /^test\/integration\/runtime\//.test(file)
      || /^test\/migrations\/shared\//.test(file)
      || /^test\/unit\/(erp|diagnostics|integrations|wave4)\//.test(file)
      || file === 'test/unit/async-resource-scope.test.js'
      || file === 'test/migrations/modules/satellite-apps-migration.test.js'
    ),
  },

  // Modules
  {
    group: 'module-ar-ap-treasury',
    match: (file) => (
      /^test\/(integration|unit|migrations)\/modules\/(receivables|payables|treasury)\//.test(file)
      || file === 'test/integration/accounting/treasury-ap-payment-settlement.test.js'
    ),
  },
  {
    group: 'module-leasing-loans',
    match: (file) => /^test\/(integration|unit|migrations)\/modules\/(leasing|loans)\//.test(file),
  },
  {
    group: 'module-payroll',
    match: (file) => /^test\/(integration|unit|migrations)\/(modules\/)?payroll\//.test(file),
  },
  {
    group: 'module-specialist',
    match: (file) => /^test\/(integration|unit|migrations)\/modules\/(stock|assets|projects|investments|tax)\//.test(file),
  },

  // Cross-Cutting
  {
    group: 'cross-cutting-contracts',
    match: (file) => (
      /^test\/(contracts|integration\/cross-module|legacy\/module-compatibility|legacy\/operational-retirement)\//.test(file)
      || /^test\/architecture\/(domain-ownership|module-registry|persistence|docs-governance)\//.test(file)
    ),
  },
  {
    group: 'cross-cutting-security-ux',
    match: (file) => (
      /^test\/(integration\/(security|shared|api|accounting|auth)|unit\/(auth|security|shared|ui)|architecture\/(accessibility|ux))\//.test(file)
      && file !== 'test/integration/accounting/treasury-ap-payment-settlement.test.js'
    ),
  },
  {
    group: 'cross-cutting-tooling',
    match: (file) => (
      /^test\/(scripts|unit\/(cli|tools|scripts))\//.test(file)
      || file === 'test/unit/ci-diagnose-test-files.test.js'
    ),
  },
];

/**
 * Classifies a single repository-relative test path into its CI domain group.
 * Throws if the file matches multiple groups, or returns null if unclassified.
 */
export function classifyTestFile(file) {
  const normalized = file.replace(/\\/g, '/');
  const matches = CLASSIFICATION_RULES
    .filter((rule) => rule.match(normalized))
    .map((rule) => rule.group);

  if (matches.length > 1) {
    throw new Error(
      `Test file "${normalized}" matched multiple CI groups: ${matches.join(', ')}`,
    );
  }
  return matches[0] ?? null;
}

/**
 * Partitions an array of repository-relative test files into a Map keyed by
 * group ID. Fails fast if any test file is unclassified or matches more than
 * one group.
 */
export function partitionTestFilesByGroup(testFiles) {
  const buckets = new Map(CI_TEST_GROUP_IDS.map((id) => [id, []]));
  const unclassified = [];

  for (const file of testFiles) {
    const groupId = classifyTestFile(file);
    if (!groupId) {
      unclassified.push(file);
      continue;
    }
    buckets.get(groupId).push(file);
  }

  if (unclassified.length > 0) {
    throw new Error(
      'Unclassified test file(s) not mapped to any CI domain group:\n  - '
      + unclassified.join('\n  - '),
    );
  }

  return buckets;
}
