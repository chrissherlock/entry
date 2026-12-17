/**
 * Canonical Module Registry & Stable Module Identity Scheme (ADR-0007, Issue #55).
 *
 * Single authoritative registry for every first-party Entry.ERP module and
 * supported external integration identity pattern (`int:<slug>` / `ext:<slug>`).
 *
 * Canonical immutable module IDs are separated from display names, package names,
 * API namespaces, and event namespaces. Legacy aliases resolve deterministically
 * to their canonical ID, while unknown or ambiguous identifiers are rejected
 * explicitly rather than silently falling back to a wildcard.
 */

export class ModuleIdentityError extends Error {
  constructor(message, status = 400, code = 'UNKNOWN_MODULE_IDENTIFIER', details = null) {
    super(message);
    this.name = 'ModuleIdentityError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const EXTERNAL_MODULE_ID_PATTERN = /^(?:int|ext):[a-z][a-z0-9_-]{1,47}$/;

export const CANONICAL_MODULE_REGISTRY = Object.freeze({
  'entry.core': Object.freeze({
    id: 'entry.core',
    displayName: 'Entry.Core',
    packageName: 'src/models/core',
    moduleType: 'core',
    apiNamespace: '/api/v1/core',
    eventNamespace: 'core',
    controlAccountOwnerKey: 'entry.core',
    owner: 'first-party',
    lifecycleStatus: 'core',
    capabilities: Object.freeze([
      'governance.sod',
      'idempotency.registry',
      'party.master',
      'evidence.vault',
      'fx.rates',
      'baseline.calibration',
      'audit.hash_chain',
    ]),
    legacyAliases: Object.freeze(['entry.core', 'erp.core', 'Entry.Core', 'core']),
  }),
  'entry.books': Object.freeze({
    id: 'entry.books',
    displayName: 'Entry.Books',
    packageName: 'apps/books',
    moduleType: 'books',
    apiNamespace: '/api/v1',
    eventNamespace: 'books',
    controlAccountOwnerKey: 'entry.books',
    owner: 'first-party',
    lifecycleStatus: 'core',
    capabilities: Object.freeze([
      'ledger.authority',
      'posting-rules',
      'control-accounts',
      'financial-reporting',
      'tax-bas',
      'period-close',
    ]),
    legacyAliases: Object.freeze([
      'entry.books',
      'erp.books',
      'books',
      'entry',
      'Entry.Books',
    ]),
  }),
  'entry.receivables': Object.freeze({
    id: 'entry.receivables',
    displayName: 'Entry.Receivables',
    packageName: 'apps/receivables',
    moduleType: 'receivables',
    apiNamespace: '/receivables/api/v1',
    eventNamespace: 'receivables',
    controlAccountOwnerKey: 'entry.receivables',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze([
      'subledger.receivables',
      'credit.control',
      'order_to_cash',
      'control-account.owner',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.receivables',
      'Entry.Receivables',
      'entry.books.ar',
      'Entry.Books (AR)',
      'ar',
      'receivables',
    ]),
  }),
  'entry.books.ap': Object.freeze({
    id: 'entry.books.ap',
    displayName: 'Entry.Books (AP)',
    packageName: 'apps/books',
    moduleType: 'books',
    apiNamespace: '/api/v1/ap',
    eventNamespace: 'ap',
    controlAccountOwnerKey: 'entry.books.ap',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze(['subledger.ap', 'control-account.owner']),
    legacyAliases: Object.freeze([
      'entry.books.ap',
      'entry.payables',
      'Entry.Payables',
      'ap',
      'payables',
    ]),
  }),
  'entry.lease': Object.freeze({
    id: 'entry.lease',
    displayName: 'Entry.Lease',
    packageName: 'apps/leasing',
    moduleType: 'leases',
    apiNamespace: '/leasing/api/v1',
    eventNamespace: 'lease',
    controlAccountOwnerKey: 'entry.lease',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze([
      'subledger.lease',
      'control-account.owner',
      'control-reconciliation:1.1',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.lease',
      'entry.leasing',
      'erp.lease',
      'erp.leasing',
      'Entry.Lease',
      'leases',
      'leasing',
      'lease',
    ]),
  }),
  'entry.loan': Object.freeze({
    id: 'entry.loan',
    displayName: 'Entry.Loan',
    packageName: 'apps/loans',
    moduleType: 'loans',
    apiNamespace: '/loans/api/v1',
    eventNamespace: 'loan',
    controlAccountOwnerKey: 'entry.loan',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze([
      'subledger.loan',
      'control-account.owner',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.loan',
      'entry.loans',
      'erp.loan',
      'erp.loans',
      'Entry.Loan',
      'loans',
      'loan',
    ]),
  }),
  'entry.stock': Object.freeze({
    id: 'entry.stock',
    displayName: 'Entry.Stock',
    packageName: 'apps/stock',
    moduleType: 'stock',
    apiNamespace: '/stock/api/v1',
    eventNamespace: 'stock',
    controlAccountOwnerKey: 'entry.stock',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze([
      'subledger.stock',
      'control-account.owner',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.stock',
      'entry.inventory',
      'erp.stock',
      'erp.inventory',
      'Entry.Stock',
      'Entry.Inventory',
      'stock',
      'inventory',
    ]),
  }),
  'entry.pay': Object.freeze({
    id: 'entry.pay',
    displayName: 'Entry.Pay',
    packageName: 'apps/payroll',
    moduleType: 'payroll',
    apiNamespace: '/payroll/api/v1',
    eventNamespace: 'payroll',
    controlAccountOwnerKey: 'entry.pay',
    owner: 'first-party',
    lifecycleStatus: 'active',
    capabilities: Object.freeze([
      'subledger.payroll',
      'control-account.owner',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.pay',
      'entry.payroll',
      'erp.pay',
      'erp.payroll',
      'Entry.Pay',
      'Entry.Payroll',
      'payroll',
      'pay',
    ]),
  }),
  'entry.treasury': Object.freeze({
    id: 'entry.treasury',
    displayName: 'Entry.Treasury',
    packageName: 'apps/treasury',
    moduleType: 'treasury',
    apiNamespace: '/treasury/api/v1',
    eventNamespace: 'treasury',
    controlAccountOwnerKey: 'entry.treasury',
    owner: 'first-party',
    lifecycleStatus: 'planned',
    capabilities: Object.freeze([
      'bank.statements',
      'bank.feeds',
      'outbox.publisher',
    ]),
    legacyAliases: Object.freeze([
      'entry.treasury',
      'erp.treasury',
      'Entry.Treasury',
      'treasury',
      'banking',
    ]),
  }),
  'entry.assets': Object.freeze({
    id: 'entry.assets',
    displayName: 'Entry.Assets',
    packageName: 'apps/assets',
    moduleType: 'assets',
    apiNamespace: '/assets/api/v1',
    eventNamespace: 'asset',
    controlAccountOwnerKey: 'entry.assets',
    owner: 'first-party',
    lifecycleStatus: 'planned',
    capabilities: Object.freeze([
      'subledger.assets',
      'depreciation.schedules',
      'control-account.owner',
    ]),
    legacyAliases: Object.freeze([
      'entry.assets',
      'erp.assets',
      'Entry.Assets',
      'assets',
      'fixed_assets',
    ]),
  }),
  'entry.tax': Object.freeze({
    id: 'entry.tax',
    displayName: 'Entry.Tax',
    packageName: 'apps/tax',
    moduleType: 'tax',
    apiNamespace: '/tax/api/v1',
    eventNamespace: 'tax',
    controlAccountOwnerKey: 'entry.tax',
    owner: 'first-party',
    lifecycleStatus: 'planned',
    capabilities: Object.freeze(['statutory.reporting', 'fbt.calculation']),
    legacyAliases: Object.freeze([
      'entry.tax',
      'erp.tax',
      'Entry.Tax',
      'tax',
    ]),
  }),
  'entry.projects': Object.freeze({
    id: 'entry.projects',
    displayName: 'Entry.Projects',
    packageName: 'apps/projects',
    moduleType: 'projects',
    apiNamespace: '/projects/api/v1',
    eventNamespace: 'project',
    controlAccountOwnerKey: 'entry.projects',
    owner: 'first-party',
    lifecycleStatus: 'planned',
    capabilities: Object.freeze(['subledger.projects', 'wip.tracking', 'outbox.publisher']),
    legacyAliases: Object.freeze(['entry.projects', 'erp.projects', 'Entry.Projects', 'projects']),
  }),
  'entry.investments': Object.freeze({
    id: 'entry.investments',
    displayName: 'Entry.Investments',
    packageName: 'apps/investments',
    moduleType: 'investments',
    apiNamespace: '/investments/api/v1',
    eventNamespace: 'investment',
    controlAccountOwnerKey: 'entry.investments',
    owner: 'first-party',
    lifecycleStatus: 'planned',
    capabilities: Object.freeze(['subledger.investments', 'tax_lots', 'outbox.publisher']),
    legacyAliases: Object.freeze(['entry.investments', 'erp.investments', 'Entry.Investments', 'investments']),
  }),
});

/**
 * Ambiguous tokens that must never be silently mapped to a module or wildcard.
 */
const AMBIGUOUS_MODULE_TOKENS = new Set([
  'all',
  'any',
  'default',
  'system',
  'erp',
  'module',
  'unknown',
  'none',
]);

// Build reverse alias index once at startup and fail fast on duplicate alias collisions.
const ALIAS_TO_CANONICAL_ID = new Map();
for (const entry of Object.values(CANONICAL_MODULE_REGISTRY)) {
  const candidates = [entry.id, entry.displayName, ...(entry.legacyAliases || [])];
  for (const rawAlias of candidates) {
    const key = String(rawAlias || '').trim().toLowerCase();
    if (!key) continue;
    const existing = ALIAS_TO_CANONICAL_ID.get(key);
    if (existing && existing !== entry.id) {
      throw new Error(`Module registry alias collision for "${key}": ${existing} vs ${entry.id}`);
    }
    ALIAS_TO_CANONICAL_ID.set(key, entry.id);
  }
}

/**
 * Resolve any canonical ID or legacy alias to its canonical immutable module ID.
 * Returns null if unknown/ambiguous unless strict=true (in which case it throws LedgerError).
 */
export function resolveCanonicalModuleId(
  raw,
  { allowWildcard = false, allowExternal = true, strict = false } = {}
) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    if (strict) {
      throw new ModuleIdentityError('Module identifier is required.', 400, 'UNKNOWN_MODULE_IDENTIFIER', {
        input: raw ?? null,
      });
    }
    return null;
  }

  if (trimmed === '*') {
    if (allowWildcard) return '*';
    if (strict) {
      throw new ModuleIdentityError(
        'Wildcard module identifier "*" is not permitted in this context.',
        400,
        'AMBIGUOUS_MODULE_IDENTIFIER',
        { input: trimmed }
      );
    }
    return null;
  }

  const lower = trimmed.toLowerCase();

  if (AMBIGUOUS_MODULE_TOKENS.has(lower)) {
    if (strict) {
      throw new ModuleIdentityError(
        `Module identifier "${trimmed}" is ambiguous and cannot be resolved.`,
        400,
        'AMBIGUOUS_MODULE_IDENTIFIER',
        { input: trimmed }
      );
    }
    return null;
  }

  const canonical = ALIAS_TO_CANONICAL_ID.get(lower);
  if (canonical) return canonical;

  if (allowExternal && EXTERNAL_MODULE_ID_PATTERN.test(lower)) {
    return lower;
  }

  if (strict) {
    throw new ModuleIdentityError(
      `Unknown module identifier "${trimmed}". Register the module or use a canonical module ID (e.g., entry.lease, entry.loan, entry.stock, entry.pay).`,
      400,
      'UNKNOWN_MODULE_IDENTIFIER',
      {
        input: trimmed,
        supportedCanonicalIds: Object.keys(CANONICAL_MODULE_REGISTRY),
      }
    );
  }
  return null;
}

export function getCanonicalModule(raw) {
  const id = resolveCanonicalModuleId(raw, { allowWildcard: false, allowExternal: false, strict: false });
  return id ? CANONICAL_MODULE_REGISTRY[id] || null : null;
}

export function listCanonicalModules({ includePlanned = true } = {}) {
  return Object.values(CANONICAL_MODULE_REGISTRY).filter(
    (m) => includePlanned || m.lifecycleStatus !== 'planned'
  );
}

export function getModuleDisplayName(raw) {
  if (String(raw || '').trim() === '*') return 'Any Module (*)';
  const mod = getCanonicalModule(raw);
  if (mod) return mod.displayName;
  const resolved = resolveCanonicalModuleId(raw, { allowExternal: true, strict: false });
  return resolved || String(raw || '').trim();
}

export function isLegacyModuleAlias(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return false;
  const resolved = resolveCanonicalModuleId(trimmed, { allowExternal: false, strict: false });
  return Boolean(resolved && resolved !== trimmed);
}
