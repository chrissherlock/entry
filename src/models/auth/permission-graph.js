/**
 * Formal Permission Graph (`G_dep` Prerequisite DAG + `G_sod` Undirected SoD Graph),
 * Structural Inference (`module:resource:action`, foreign-key `:lookup` inheritance,
 * `controlRole` algebraic SoD), and Deterministic UI Capability Resolver.
 *
 * Pure domain module (zero I/O or SQLite dependencies) shared across:
 * - `GET /api/v1/me/capabilities`
 * - Admin Role Editor & Interactive Permission DAG Explorer
 * - Combinatorial & Custom-Role UI Fuzz Suite (`test/architecture/ux/ui-capability-fuzz.test.js`)
 */

import { MODULE_ROLE_CATALOG } from '../erp/sod-conflict-matrix.js';

export const CAPABILITY_KINDS = Object.freeze(['lookup', 'read', 'write', 'approve', 'admin']);
export const CONTROL_ROLES = Object.freeze(['maker', 'checker', 'releaser', 'custodian', 'observer', 'reconciler', 'admin']);
export const ACCOUNT_ACCESS_TIERS = Object.freeze(['general', 'payroll', 'banking', 'executive']);

export const ACCOUNT_ACCESS_TIER_CATALOG = Object.freeze([
  Object.freeze({
    key: 'general',
    label: 'General Operational',
    description: 'Standard operational GL accounts, customers, suppliers, bills, invoices, stock, and projects.',
    isDefault: true,
  }),
  Object.freeze({
    key: 'payroll',
    label: 'Payroll Accounts',
    description: 'Wages, superannuation, payroll clearing, and payroll-tagged GL accounts.',
    isDefault: false,
  }),
  Object.freeze({
    key: 'banking',
    label: 'Banking & Cash Accounts',
    description: 'Bank and cash GL accounts, treasury cash-position totals, and bank-feed ledger accounts.',
    isDefault: false,
  }),
  Object.freeze({
    key: 'executive',
    label: 'Executive & Equity Accounts',
    description: 'Director loan accounts, equity/dividends, executive adjustments, and full consolidated totals.',
    isDefault: false,
  }),
]);

export const SENSITIVE_FIELD_GROUPS = Object.freeze([
  Object.freeze({
    key: 'employee.personal_pii',
    label: 'Employee Personal PII',
    description: 'TFN, date of birth, residential address, personal contact details, and emergency contacts.',
    modules: Object.freeze(['payroll']),
  }),
  Object.freeze({
    key: 'employee.remuneration',
    label: 'Employee Pay & Super',
    description: 'Base salary, hourly rates, allowances, superannuation, and payslip gross/net breakdowns.',
    modules: Object.freeze(['payroll']),
  }),
  Object.freeze({
    key: 'banking.account_details',
    label: 'Organisation Bank Details',
    description: 'Live bank balances, BSB/account numbers, bank-feed credentials, and ABA headers.',
    modules: Object.freeze(['treasury', 'payables', 'receivables', 'payroll']),
  }),
  Object.freeze({
    key: 'counterparty.bank_details',
    label: 'Supplier & Customer Bank Details',
    description: 'Supplier and customer BSB, account numbers, and payment remittance bank details.',
    modules: Object.freeze(['payables', 'receivables']),
  }),
  Object.freeze({
    key: 'commercial.cost_and_margin',
    label: 'Commercial Cost & Margin',
    description: 'Inventory unit cost, COGS, gross margin, supplier cost pricing, and investment cost base.',
    modules: Object.freeze(['stock', 'projects', 'receivables', 'investments']),
  }),
  Object.freeze({
    key: 'tax.identifiers_and_filings',
    label: 'Tax Identifiers & Statutory Filings',
    description: 'TFN/ABN filing credentials, BAS/IAS working papers, and ATO/STP lodgement payloads.',
    modules: Object.freeze(['tax', 'payroll', 'books']),
  }),
  Object.freeze({
    key: 'executive.equity_and_loans',
    label: 'Executive Equity & Director Loans',
    description: 'Director loan terms, dividend schedules, and confidential management adjustments.',
    modules: Object.freeze(['books', 'loans', 'investments']),
  }),
]);

export const VALID_FIELD_SCOPES = Object.freeze(SENSITIVE_FIELD_GROUPS.map((g) => g.key));

/** Resolve user and assigned custom-role scopes through canonical catalogs. */
export function resolveEffectiveCustomRoleScopes({
  userAccessTiers = [], customAccessTiers = [], userFieldScopes = [], customFieldScopes = [],
  activeDuty = 'operational',
} = {}) {
  if (String(activeDuty || '').toLowerCase() === 'admin') return { accessTiers: ['general'], fieldScopes: [] };
  const accessTiers = [...new Set([...(userAccessTiers || []), ...(customAccessTiers || [])])]
    .filter((tier) => ACCOUNT_ACCESS_TIERS.includes(tier));
  if (!accessTiers.includes('general')) accessTiers.unshift('general');
  const fieldScopes = [...new Set([...(userFieldScopes || []), ...(customFieldScopes || [])])]
    .filter((scope) => VALID_FIELD_SCOPES.includes(scope));
  return { accessTiers, fieldScopes };
}

/**
 * Grammar-inferred intra-resource prerequisite map (`module:resource:action`).
 */
export const ACTION_IMPLIES = Object.freeze({
  lookup: Object.freeze([]),
  read: Object.freeze(['lookup']),
  create: Object.freeze(['read']),
  edit: Object.freeze(['create']),
  draft: Object.freeze(['read']),
  approve: Object.freeze(['read']),
  release: Object.freeze(['read']),
  void: Object.freeze(['read']),
  manage: Object.freeze(['read']),
});

const MUTATING_FOR_LOOKUP = new Set(['create', 'edit', 'draft', 'release']);

/**
 * Intra-module cross-resource reference declarations.
 * Any mutating action on a resource automatically inherits `:lookup` on every
 * referenced resource WITHIN THE SAME MODULE ONLY.
 *
 * Cross-module reference lookups (tax codes, bank accounts, projects, stock items)
 * are NEVER modelled as user permission prerequisites (ADR-0036); they are served
 * via trusted module-owned reference pickers declared in `INTER_MODULE_REFERENCE_PICKERS`.
 */
export const RESOURCES = Object.freeze({
  'books:journal': Object.freeze({ references: Object.freeze(['books:account', 'books:tax_code']) }),
  'treasury:transfer': Object.freeze({ references: Object.freeze(['treasury:account']) }),
  'treasury:statement': Object.freeze({ references: Object.freeze(['treasury:account']) }),
  'payables:bill': Object.freeze({ references: Object.freeze(['payables:supplier']) }),
  'payables:batch': Object.freeze({ references: Object.freeze(['payables:bill']) }),
  'receivables:invoice': Object.freeze({ references: Object.freeze(['receivables:customer']) }),
  'receivables:receipt': Object.freeze({ references: Object.freeze(['receivables:invoice']) }),
  'stock:movement': Object.freeze({ references: Object.freeze(['stock:item', 'stock:location']) }),
  'stock:outbox': Object.freeze({ references: Object.freeze([]) }),
  'assets:outbox': Object.freeze({ references: Object.freeze([]) }),
  'investments:outbox': Object.freeze({ references: Object.freeze([]) }),
  'projects:outbox': Object.freeze({ references: Object.freeze([]) }),
  'payables:outbox': Object.freeze({ references: Object.freeze([]) }),
  'receivables:outbox': Object.freeze({ references: Object.freeze([]) }),
  'treasury:outbox': Object.freeze({ references: Object.freeze([]) }),
  'treasury:remittance': Object.freeze({ references: Object.freeze([]) }),
  'payroll:run': Object.freeze({ references: Object.freeze(['payroll:employee']) }),
  'projects:entry': Object.freeze({ references: Object.freeze(['projects:project']) }),
  'investments:trade': Object.freeze({ references: Object.freeze(['investments:security']) }),
});

/**
 * Canonical registry of cross-module reference pickers served over inter-module
 * trust (ADR-0036). Each entry declares which foreign reference picker a module
 * resource consumes via its own backend picker endpoint — NEVER requiring the
 * operator to hold a foreign module capability or subrole.
 */
export const INTER_MODULE_REFERENCE_PICKERS = Object.freeze({
  'payables:bill': Object.freeze(['books:tax_code', 'projects:project']),
  'payables:batch': Object.freeze(['treasury:account']),
  'receivables:invoice': Object.freeze(['books:tax_code']),
  'receivables:receipt': Object.freeze(['treasury:account']),
  'payroll:run': Object.freeze(['treasury:account']),
  'assets:asset': Object.freeze(['books:tax_code']),
  'leases:contract': Object.freeze(['books:tax_code']),
  'loans:facility': Object.freeze(['treasury:account']),
  'tax:return': Object.freeze(['books:tax_code']),
  'projects:entry': Object.freeze(['stock:item']),
  'investments:trade': Object.freeze(['treasury:account']),
});

function node(key, config) {
  const parts = key.split(':');
  if (parts.length !== 3) {
    throw new Error(`Invalid capability key "${key}" — must follow module:resource:action grammar`);
  }
  const [module, resource, action] = parts;
  return Object.freeze({
    key,
    module,
    resource,
    action,
    kind: config.kind,
    controlRole: config.controlRole,
    requires: Object.freeze([...(config.requires || [])]),
    dataScope: config.dataScope || null,
    uiSlots: Object.freeze([...(config.uiSlots || [])]),
    backendOnly: Boolean(config.backendOnly),
    sodConflicts: config.sodConflicts === 'none' ? 'none' : Object.freeze([...(config.sodConflicts || [])]),
  });
}

/**
 * Self-describing canonical capability registry covering all 12 ERP modules + Settings.
 */
export const CAPABILITY_REGISTRY = Object.freeze({
  // ── Entry.Books ──────────────────────────────────────────────────────────
  'books:account:lookup': node('books:account:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'books:account:read': node('books:account:read', { kind: 'read', controlRole: 'observer', dataScope: 'account_tier', uiSlots: ['books.tab.accounts'] }),
  'books:account:manage': node('books:account:manage', { kind: 'admin', controlRole: 'custodian', dataScope: 'account_tier', uiSlots: ['books.action.manage_coa'], sodConflicts: 'none' }),
  'books:tax_code:lookup': node('books:tax_code:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'books:journal:lookup': node('books:journal:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'books:journal:read': node('books:journal:read', { kind: 'read', controlRole: 'observer', dataScope: 'account_tier', uiSlots: ['books.tab.transactions', 'books.tab.reports'] }),
  'books:journal:create': node('books:journal:create', { kind: 'write', controlRole: 'maker', uiSlots: ['books.action.new_transaction'] }),
  'books:journal:approve': node('books:journal:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['books.action.approve_journal'] }),
  'books:journal:void': node('books:journal:void', { kind: 'write', controlRole: 'checker', uiSlots: ['books.action.void_journal'] }),
  'books:period:manage': node('books:period:manage', { kind: 'admin', controlRole: 'checker', requires: ['books:journal:read'], uiSlots: ['books.tab.period_close'], sodConflicts: 'none' }),

  // ── Entry.Treasury ───────────────────────────────────────────────────────
  'treasury:account:lookup': node('treasury:account:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'treasury:account:read': node('treasury:account:read', { kind: 'read', controlRole: 'observer', uiSlots: ['treasury.tab.accounts'] }),
  'treasury:transfer:lookup': node('treasury:transfer:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'treasury:transfer:read': node('treasury:transfer:read', { kind: 'read', controlRole: 'observer', uiSlots: ['treasury.tab.transfers'] }),
  'treasury:transfer:create': node('treasury:transfer:create', { kind: 'write', controlRole: 'maker', uiSlots: ['treasury.action.new_transfer'] }),
  'treasury:transfer:release': node('treasury:transfer:release', { kind: 'approve', controlRole: 'releaser', uiSlots: ['treasury.action.release_transfer'] }),
  'treasury:statement:lookup': node('treasury:statement:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'treasury:statement:read': node('treasury:statement:read', { kind: 'read', controlRole: 'observer', uiSlots: ['treasury.tab.reconcile'] }),
  'treasury:statement:manage': node('treasury:statement:manage', { kind: 'write', controlRole: 'reconciler', uiSlots: ['treasury.action.reconcile'], sodConflicts: ['treasury:transfer:create', 'payables:bill:create', 'receivables:receipt:create'] }),
  // Books outbox delivery release is separate from bank-transfer release authority.
  'treasury:outbox:lookup': node('treasury:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'treasury:outbox:read': node('treasury:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'treasury:outbox:release': node('treasury:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),
  // Leasing provider-remittance delivery release is separate from Books outbox dispatch.
  'treasury:remittance:lookup': node('treasury:remittance:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'treasury:remittance:read': node('treasury:remittance:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'treasury:remittance:release': node('treasury:remittance:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Entry.Payables ───────────────────────────────────────────────────────
  'payables:supplier:lookup': node('payables:supplier:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'payables:supplier:read': node('payables:supplier:read', { kind: 'read', controlRole: 'observer', uiSlots: ['payables.tab.suppliers'] }),
  'payables:supplier:manage': node('payables:supplier:manage', { kind: 'write', controlRole: 'custodian', uiSlots: ['payables.action.manage_supplier'], sodConflicts: ['payables:batch:release'] }),
  'payables:bill:lookup': node('payables:bill:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'payables:bill:read': node('payables:bill:read', { kind: 'read', controlRole: 'observer', uiSlots: ['payables.tab.bills'] }),
  'payables:bill:create': node('payables:bill:create', { kind: 'write', controlRole: 'maker', uiSlots: ['payables.action.new_bill'] }),
  'payables:bill:edit': node('payables:bill:edit', { kind: 'write', controlRole: 'maker', uiSlots: ['payables.action.edit_bill'] }),
  'payables:bill:approve': node('payables:bill:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['payables.action.approve_bill'] }),
  'payables:batch:lookup': node('payables:batch:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'payables:batch:read': node('payables:batch:read', { kind: 'read', controlRole: 'observer', uiSlots: ['payables.tab.batches'] }),
  'payables:batch:draft': node('payables:batch:draft', { kind: 'write', controlRole: 'maker', uiSlots: ['payables.action.draft_batch'] }),
  'payables:batch:release': node('payables:batch:release', { kind: 'approve', controlRole: 'releaser', uiSlots: ['payables.action.release_batch'] }),
  // Books outbox delivery release is separate from payment-batch release authority.
  'payables:outbox:lookup': node('payables:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'payables:outbox:read': node('payables:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'payables:outbox:release': node('payables:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Entry.Receivables ────────────────────────────────────────────────────
  'receivables:customer:lookup': node('receivables:customer:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'receivables:customer:read': node('receivables:customer:read', { kind: 'read', controlRole: 'observer', uiSlots: ['receivables.tab.customers'] }),
  'receivables:customer:manage': node('receivables:customer:manage', { kind: 'write', controlRole: 'custodian', uiSlots: ['receivables.action.manage_customer'], sodConflicts: ['receivables:receipt:create'] }),
  'receivables:invoice:lookup': node('receivables:invoice:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'receivables:invoice:read': node('receivables:invoice:read', { kind: 'read', controlRole: 'observer', uiSlots: ['receivables.tab.invoices'] }),
  'receivables:invoice:create': node('receivables:invoice:create', { kind: 'write', controlRole: 'maker', uiSlots: ['receivables.action.new_invoice'] }),
  'receivables:invoice:approve': node('receivables:invoice:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['receivables.action.approve_credit'] }),
  'receivables:receipt:lookup': node('receivables:receipt:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'receivables:receipt:read': node('receivables:receipt:read', { kind: 'read', controlRole: 'observer', uiSlots: ['receivables.tab.receipts'] }),
  'receivables:receipt:create': node('receivables:receipt:create', { kind: 'write', controlRole: 'releaser', uiSlots: ['receivables.action.record_receipt'], sodConflicts: ['treasury:statement:manage'] }),
  // Books outbox delivery release is separate from invoice approval and receipt recording.
  'receivables:outbox:lookup': node('receivables:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'receivables:outbox:read': node('receivables:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'receivables:outbox:release': node('receivables:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // Credit-limit exception authority is explicit and never inherited from a
  // broad Receivables operational tier or the generic invoice/approval roles.
  'receivables:credit_limit:read_policy': node('receivables:credit_limit:read_policy', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'receivables:credit_limit:manage_policy': node('receivables:credit_limit:manage_policy', {
    kind: 'admin', controlRole: 'custodian', requires: ['receivables:credit_limit:read_policy'],
    backendOnly: true,
    sodConflicts: ['receivables:credit_limit:acknowledge_warning', 'receivables:credit_limit:prepare_exception', 'receivables:credit_limit:approve_override'],
  }),
  'receivables:credit_limit:acknowledge_warning': node('receivables:credit_limit:acknowledge_warning', {
    kind: 'write', controlRole: 'maker',
    requires: ['receivables:invoice:create', 'receivables:credit_limit:read_policy'],
    backendOnly: true, sodConflicts: ['receivables:credit_limit:manage_policy'],
  }),
  'receivables:credit_limit:prepare_exception': node('receivables:credit_limit:prepare_exception', {
    kind: 'write', controlRole: 'maker',
    requires: ['receivables:invoice:create', 'receivables:credit_limit:read_policy'],
    backendOnly: true, sodConflicts: ['receivables:credit_limit:manage_policy'],
  }),
  'receivables:credit_limit:approve_override': node('receivables:credit_limit:approve_override', {
    kind: 'approve', controlRole: 'checker',
    requires: ['receivables:invoice:read', 'receivables:credit_limit:read_policy'],
    backendOnly: true, sodConflicts: ['receivables:credit_limit:manage_policy'],
  }),

  // ── Entry.Stock ──────────────────────────────────────────────────────────
  'stock:item:lookup': node('stock:item:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'stock:item:read': node('stock:item:read', { kind: 'read', controlRole: 'observer', uiSlots: ['stock.tab.items'] }),
  'stock:item:manage': node('stock:item:manage', { kind: 'write', controlRole: 'custodian', uiSlots: ['stock.action.new_item'], sodConflicts: 'none' }),
  'stock:location:lookup': node('stock:location:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'stock:movement:lookup': node('stock:movement:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'stock:movement:read': node('stock:movement:read', { kind: 'read', controlRole: 'observer', uiSlots: ['stock.tab.movements'] }),
  'stock:movement:create': node('stock:movement:create', { kind: 'write', controlRole: 'maker', uiSlots: ['stock.action.record_movement'] }),
  'stock:movement:approve': node('stock:movement:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['stock.action.approve_stocktake'] }),
  // Stock-only business correction authority; deliberately unrelated to Books journal creation.
  'stock:movement:void': node('stock:movement:void', { kind: 'write', controlRole: 'checker', requires: ['stock:item:read'], uiSlots: ['stock.action.reverse_movement'] }),
  // Outbox delivery recovery is separate from movement creation and correction.
  'stock:outbox:lookup': node('stock:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'stock:outbox:read': node('stock:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'stock:outbox:release': node('stock:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Entry.Pay (Payroll) ──────────────────────────────────────────────────
  'payroll:employee:lookup': node('payroll:employee:lookup', { kind: 'lookup', controlRole: 'observer', dataScope: 'account_tier', backendOnly: true }),
  'payroll:employee:read': node('payroll:employee:read', { kind: 'read', controlRole: 'observer', dataScope: 'account_tier', uiSlots: ['payroll.tab.employees'] }),
  'payroll:employee:manage': node('payroll:employee:manage', { kind: 'write', controlRole: 'custodian', dataScope: 'account_tier', uiSlots: ['payroll.action.manage_employee'], sodConflicts: ['payroll:run:approve'] }),
  'payroll:run:lookup': node('payroll:run:lookup', { kind: 'lookup', controlRole: 'observer', dataScope: 'account_tier', backendOnly: true }),
  'payroll:run:read': node('payroll:run:read', { kind: 'read', controlRole: 'observer', dataScope: 'account_tier', uiSlots: ['payroll.tab.runs'] }),
  'payroll:run:create': node('payroll:run:create', { kind: 'write', controlRole: 'maker', dataScope: 'account_tier', uiSlots: ['payroll.action.prepare_run'] }),
  'payroll:run:approve': node('payroll:run:approve', { kind: 'approve', controlRole: 'checker', dataScope: 'account_tier', uiSlots: ['payroll.action.approve_run'] }),

  // ── Entry.Assets ─────────────────────────────────────────────────────────
  'assets:asset:lookup': node('assets:asset:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'assets:asset:read': node('assets:asset:read', { kind: 'read', controlRole: 'observer', uiSlots: ['assets.tab.register'] }),
  'assets:asset:create': node('assets:asset:create', { kind: 'write', controlRole: 'maker', uiSlots: ['assets.action.capitalize'] }),
  'assets:asset:approve': node('assets:asset:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['assets.action.dispose_or_run_dep'] }),
  // Books outbox delivery release is separate from asset capitalisation and disposal approval.
  'assets:outbox:lookup': node('assets:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'assets:outbox:read': node('assets:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'assets:outbox:release': node('assets:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Entry.Lease ──────────────────────────────────────────────────────────
  'leases:contract:lookup': node('leases:contract:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'leases:contract:read': node('leases:contract:read', { kind: 'read', controlRole: 'observer', uiSlots: ['leases.tab.contracts'] }),
  'leases:contract:create': node('leases:contract:create', { kind: 'write', controlRole: 'maker', uiSlots: ['leases.action.new_contract'] }),
  'leases:contract:approve': node('leases:contract:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['leases.action.approve_modification'] }),

  // ── Entry.Loan ───────────────────────────────────────────────────────────
  'loans:facility:lookup': node('loans:facility:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'loans:facility:read': node('loans:facility:read', { kind: 'read', controlRole: 'observer', uiSlots: ['loans.tab.facilities'] }),
  'loans:facility:create': node('loans:facility:create', { kind: 'write', controlRole: 'maker', uiSlots: ['loans.action.record_event'] }),
  'loans:facility:approve': node('loans:facility:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['loans.action.approve_reconcile'] }),

  // ── Entry.Tax ────────────────────────────────────────────────────────────
  'tax:return:lookup': node('tax:return:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'tax:return:read': node('tax:return:read', { kind: 'read', controlRole: 'observer', uiSlots: ['tax.tab.returns'] }),
  'tax:return:create': node('tax:return:create', { kind: 'write', controlRole: 'maker', uiSlots: ['tax.action.prepare_bas'] }),
  'tax:return:approve': node('tax:return:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['tax.action.lock_bas'] }),

  // ── Entry.Projects ───────────────────────────────────────────────────────
  'projects:project:lookup': node('projects:project:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'projects:project:read': node('projects:project:read', { kind: 'read', controlRole: 'observer', uiSlots: ['projects.tab.projects'] }),
  'projects:entry:lookup': node('projects:entry:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'projects:entry:read': node('projects:entry:read', { kind: 'read', controlRole: 'observer', uiSlots: ['projects.tab.entries'] }),
  'projects:entry:create': node('projects:entry:create', { kind: 'write', controlRole: 'maker', uiSlots: ['projects.action.log_time_materials'] }),
  'projects:entry:approve': node('projects:entry:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['projects.action.approve_milestone'] }),
  // Books outbox delivery release is separate from project cost and WIP approval.
  'projects:outbox:lookup': node('projects:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'projects:outbox:read': node('projects:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'projects:outbox:release': node('projects:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Entry.Investments ────────────────────────────────────────────────────
  'investments:security:lookup': node('investments:security:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'investments:security:read': node('investments:security:read', { kind: 'read', controlRole: 'observer', uiSlots: ['investments.tab.holdings'] }),
  'investments:trade:lookup': node('investments:trade:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'investments:trade:read': node('investments:trade:read', { kind: 'read', controlRole: 'observer', uiSlots: ['investments.tab.trades'] }),
  'investments:trade:create': node('investments:trade:create', { kind: 'write', controlRole: 'maker', uiSlots: ['investments.action.record_trade'] }),
  'investments:trade:approve': node('investments:trade:approve', { kind: 'approve', controlRole: 'checker', uiSlots: ['investments.action.approve_corporate_action'] }),
  // Books outbox delivery release is separate from trade recording and corporate-action approval.
  'investments:outbox:lookup': node('investments:outbox:lookup', { kind: 'lookup', controlRole: 'observer', backendOnly: true }),
  'investments:outbox:read': node('investments:outbox:read', { kind: 'read', controlRole: 'observer', backendOnly: true }),
  'investments:outbox:release': node('investments:outbox:release', { kind: 'approve', controlRole: 'releaser', backendOnly: true }),

  // ── Tenant Settings / IAM ────────────────────────────────────────────────
  'settings:iam:read': node('settings:iam:read', { kind: 'admin', controlRole: 'admin', uiSlots: ['settings.tab.people_access'], sodConflicts: 'none' }),
  'settings:iam:manage': node('settings:iam:manage', { kind: 'admin', controlRole: 'admin', requires: ['settings:iam:read'], uiSlots: ['settings.action.manage_grants'], sodConflicts: 'none' }),
  'settings:dag:read': node('settings:dag:read', { kind: 'read', controlRole: 'observer', requires: ['settings:iam:read'], uiSlots: ['settings.tab.full_dag'], sodConflicts: 'none' }),
});

/**
 * Returns true when an actor is entitled to inspect the full system-wide
 * Permission & Screen DAGs (`settings:dag:read`): automatically enabled for
 * Super Admins / ERP Admins and Business Owners.
 */
export function hasFullDagPermission({ moduleGrants = {}, isErpAdmin = false } = {}) {
  if (isErpAdmin) return true;
  return Object.values(moduleGrants || {}).some(
    (grant) => String(grant?.operationalRole || '').toLowerCase() === 'owner'
  );
}

/**
 * Returns direct prerequisite edges in G_dep for a given capability key,
 * combining grammar-inferred intra-resource prerequisites, foreign-key `:lookup`
 * inheritance, and explicit `requires`.
 */
export function getDirectPrerequisites(key) {
  const cap = CAPABILITY_REGISTRY[key];
  if (!cap) return [];
  const deps = new Set();

  // 1. Grammar-inferred intra-resource prerequisites
  const impliedActions = ACTION_IMPLIES[cap.action] || [];
  for (const parentAction of impliedActions) {
    const candidate = `${cap.module}:${cap.resource}:${parentAction}`;
    if (CAPABILITY_REGISTRY[candidate] && candidate !== key) {
      deps.add(candidate);
    }
  }

  // 2. Foreign-key `:lookup` inheritance for mutating actions
  if (MUTATING_FOR_LOOKUP.has(cap.action)) {
    const resKey = `${cap.module}:${cap.resource}`;
    const resDef = RESOURCES[resKey];
    if (resDef?.references) {
      for (const ref of resDef.references) {
        const lookupKey = `${ref}:lookup`;
        if (CAPABILITY_REGISTRY[lookupKey] && lookupKey !== key) {
          deps.add(lookupKey);
        }
      }
    }
  }

  // 3. Explicit escape-hatch prerequisites
  for (const req of cap.requires) {
    if (req !== key) deps.add(req);
  }

  return [...deps];
}

/**
 * Computes the downward-closed transitive closure (order ideal) in G_dep.
 */
export function computeTransitiveClosure(capabilityKeys = []) {
  const closure = new Set();
  const stack = [...capabilityKeys].filter((k) => Boolean(CAPABILITY_REGISTRY[k]));
  while (stack.length > 0) {
    const cur = stack.pop();
    if (closure.has(cur)) continue;
    closure.add(cur);
    for (const dep of getDirectPrerequisites(cur)) {
      if (!closure.has(dep)) stack.push(dep);
    }
  }
  return [...closure].sort();
}

/**
 * Builds the undirected SoD conflict adjacency list G_sod from:
 * 1. Algebraic intra-module controlRole rules (maker != checker, maker != releaser, checker != releaser)
 * 2. Explicit pairwise `sodConflicts` declarations
 */
export function buildSodEdges() {
  const keys = Object.keys(CAPABILITY_REGISTRY);
  const edgeMap = new Map();
  const addEdge = (a, b, reason) => {
    if (a === b || !CAPABILITY_REGISTRY[a] || !CAPABILITY_REGISTRY[b]) return;
    const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!edgeMap.has(pairKey)) {
      edgeMap.set(pairKey, { a: a < b ? a : b, b: a < b ? b : a, reason });
    }
  };

  // 1. Algebraic intra-module controlRole conflicts
  const byModule = new Map();
  for (const key of keys) {
    const cap = CAPABILITY_REGISTRY[key];
    if (!byModule.has(cap.module)) byModule.set(cap.module, []);
    byModule.get(cap.module).push(cap);
  }
  const incompatiblePairs = [
    ['maker', 'checker'],
    ['maker', 'releaser'],
    ['checker', 'releaser'],
  ];
  const ROLE_PHRASES = {
    maker: 'create/submit (Maker)',
    checker: 'approve (Checker)',
    releaser: 'release operational items (Releaser)',
  };
  for (const [mod, caps] of byModule.entries()) {
    const modLabel = MODULE_ROLE_CATALOG[mod]?.label || mod;
    for (let i = 0; i < caps.length; i += 1) {
      for (let j = i + 1; j < caps.length; j += 1) {
        const c1 = caps[i];
        const c2 = caps[j];
        if (c1.sodConflicts === 'none' || c2.sodConflicts === 'none') continue;
        for (const [r1, r2] of incompatiblePairs) {
          if (
            (c1.controlRole === r1 && c2.controlRole === r2) ||
            (c1.controlRole === r2 && c2.controlRole === r1)
          ) {
            addEdge(
              c1.key,
              c2.key,
              `${modLabel}: this account can both ${ROLE_PHRASES[r1]} and ${ROLE_PHRASES[r2]} in the same module.`
            );
          }
        }
      }
    }
  }

  // 2. Explicit pairwise conflicts (plain-English descriptions, never raw keys or !=)
  const CAP_PHRASES = {
    'treasury:statement:manage': 'reconcile bank statements',
    'treasury:transfer:create': 'create bank transfers',
    'payables:bill:create': 'enter supplier bills',
    'payables:supplier:manage': 'manage supplier records',
    'payables:batch:release': 'release supplier payment batches',
    'receivables:customer:manage': 'manage customer records',
    'receivables:receipt:create': 'record customer receipts',
    'payroll:employee:manage': 'manage employee records',
    'payroll:run:approve': 'approve pay runs',
  };
  const describeCap = (capKey) => {
    if (CAP_PHRASES[capKey]) return CAP_PHRASES[capKey];
    const [mod, res, act] = String(capKey).split(':');
    const modLabel = MODULE_ROLE_CATALOG[mod]?.label || mod;
    return `${act || 'use'} ${(res || '').replace(/_/g, ' ')} in ${modLabel}`;
  };
  for (const key of keys) {
    const cap = CAPABILITY_REGISTRY[key];
    if (Array.isArray(cap.sodConflicts)) {
      for (const other of cap.sodConflicts) {
        addEdge(
          key,
          other,
          `Separation of Duties: this account can both ${describeCap(key)} and ${describeCap(other)}.`
        );
      }
    }
  }

  return [...edgeMap.values()];
}

const CACHED_SOD_EDGES = Object.freeze(buildSodEdges());

/**
 * Evaluates SoD conflicts on the transitive closure of a capability set.
 * - Under `SINGLE_OWNER`, conflicts are surfaced as non-blocking INFORMATIONAL notices (direct posting).
 * - Under `TWO_PARTY_FOUR_EYES`, static Maker/Checker overlaps are INFORMATIONAL because both co-owners
 *   may initiate and approve, while Four-Eyes enforcement prevents approving one's own transaction.
 * - Under `DUAL_DUTY_MAKER_CHECKER`, static Maker/Checker overlaps are BLOCKING.
 */
export function evaluateCapabilitySod(capabilityKeys = [], { governanceMode = 'DUAL_DUTY_MAKER_CHECKER' } = {}) {
  const closure = new Set(computeTransitiveClosure(capabilityKeys));
  const allowsStaticOverlap =
    governanceMode === 'SINGLE_OWNER' ||
    governanceMode === 'TWO_PARTY_FOUR_EYES' ||
    governanceMode === 'SOD_DISABLED';
  const conflicts = [];
  for (const edge of CACHED_SOD_EDGES) {
    if (closure.has(edge.a) && closure.has(edge.b)) {
      conflicts.push({
        a: edge.a,
        b: edge.b,
        reason: edge.reason,
        severity: allowsStaticOverlap ? 'INFORMATIONAL' : 'BLOCKING',
      });
    }
  }
  return {
    governanceMode,
    closure: [...closure].sort(),
    conflicts,
    isValid: allowsStaticOverlap || conflicts.length === 0,
  };
}

/**
 * Validates the entire permission graph for CI governance:
 * - Self-describing schema fields present on every node
 * - Every referenced prerequisite and SoD conflict target exists
 * - Kahn's algorithm cycle detection proves G_dep is strictly acyclic (a DAG)
 * - Every write/approve capability declares a valid controlRole or sodConflicts: 'none'
 */
export function validatePermissionGraph() {
  const errors = [];
  const keys = Object.keys(CAPABILITY_REGISTRY);
  const inDegree = new Map();
  const dependents = new Map();

  for (const key of keys) {
    inDegree.set(key, 0);
    dependents.set(key, []);
  }

  for (const key of keys) {
    const cap = CAPABILITY_REGISTRY[key];
    if (!CAPABILITY_KINDS.includes(cap.kind)) {
      errors.push(`${key}: invalid kind "${cap.kind}"`);
    }
    if (!CONTROL_ROLES.includes(cap.controlRole)) {
      errors.push(`${key}: invalid controlRole "${cap.controlRole}"`);
    }
    if (!cap.backendOnly && cap.uiSlots.length === 0) {
      errors.push(`${key}: must declare at least one uiSlots entry or backendOnly: true`);
    }
    for (const req of cap.requires) {
      if (!CAPABILITY_REGISTRY[req]) {
        errors.push(`${key}: explicit prerequisite "${req}" does not exist in CAPABILITY_REGISTRY`);
      }
    }
    if (Array.isArray(cap.sodConflicts)) {
      for (const target of cap.sodConflicts) {
        if (!CAPABILITY_REGISTRY[target]) {
          errors.push(`${key}: explicit sodConflict target "${target}" does not exist in CAPABILITY_REGISTRY`);
        }
      }
    }
    const prereqs = getDirectPrerequisites(key);
    inDegree.set(key, prereqs.length);
    for (const prereq of prereqs) {
      const prereqNode = CAPABILITY_REGISTRY[prereq];
      if (prereqNode && prereqNode.module !== cap.module) {
        errors.push(
          `${key}: cross-module prerequisite "${prereq}" violates ADR-0036 module-scoped permission isolation`
        );
      }
      dependents.get(prereq)?.push(key);
    }
  }

  // Kahn's algorithm for DAG acyclicity
  const queue = [];
  for (const [k, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(k);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift();
    visited += 1;
    for (const next of dependents.get(cur) || []) {
      const nextDeg = inDegree.get(next) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  if (visited !== keys.length) {
    errors.push(`G_dep cycle detected: visited ${visited} of ${keys.length} nodes`);
  }

  return {
    ok: errors.length === 0,
    nodeCount: keys.length,
    sodEdgeCount: CACHED_SOD_EDGES.length,
    errors,
  };
}

function mapModuleGrantToDirectCapabilities(moduleKey, grant = {}) {
  const tier = String(grant.operationalRole || 'none').toLowerCase();
  const domainRole = String(grant.domainRole || '').toLowerCase();
  if (tier === 'none') return [];

  const keys = new Set();
  const moduleNodes = Object.values(CAPABILITY_REGISTRY).filter((c) => c.module === moduleKey);

  // Domain-role specific least-privilege mappings
  if (moduleKey === 'payables' && domainRole === 'ap_clerk') {
    ['payables:supplier:manage', 'payables:supplier:read', 'payables:bill:read', 'payables:bill:create', 'payables:bill:edit', 'payables:batch:read', 'payables:batch:draft'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'payables' && domainRole === 'ap_approver') {
    ['payables:bill:approve', 'payables:batch:read', 'payables:batch:release'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'treasury' && domainRole === 'cash_handler') {
    ['treasury:account:read', 'treasury:transfer:create', 'treasury:transfer:release'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'treasury' && domainRole === 'bank_reconciler') {
    ['treasury:account:read', 'treasury:statement:manage'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'ar_billing_clerk') {
    ['receivables:invoice:create', 'receivables:customer:read'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'ar_cash_applier') {
    ['receivables:receipt:create', 'receivables:invoice:read'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'ar_approver') {
    ['receivables:invoice:approve', 'receivables:receipt:read', 'receivables:customer:read'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'credit_analyst') {
    ['receivables:credit_limit:manage_policy', 'receivables:customer:read'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'credit_warning_acknowledger') {
    ['receivables:credit_limit:acknowledge_warning'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'credit_exception_preparer') {
    ['receivables:credit_limit:prepare_exception'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'receivables' && domainRole === 'credit_exception_approver') {
    ['receivables:credit_limit:approve_override'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'books' && domainRole === 'journal_preparer') {
    ['books:account:read', 'books:journal:create'].forEach((k) => keys.add(k));
    return [...keys];
  }
  if (moduleKey === 'books' && domainRole === 'journal_approver') {
    ['books:account:read', 'books:journal:approve', 'books:journal:void'].forEach((k) => keys.add(k));
    return [...keys];
  }

  // Credit-limit policy and exception capabilities require their explicit
  // domain-role assignments; even an operational owner receives none by tier.
  const tierModuleNodes = moduleKey === 'receivables'
    ? moduleNodes.filter((cap) => cap.resource !== 'credit_limit')
    : moduleNodes;

  // Standard tier fallback mappings
  for (const cap of tierModuleNodes) {
    if (tier === 'viewer' && cap.kind === 'read') keys.add(cap.key);
    else if (tier === 'operator' && (cap.kind === 'read' || (cap.kind === 'write' && cap.controlRole !== 'checker' && cap.controlRole !== 'releaser'))) {
      keys.add(cap.key);
    } else if (tier === 'approver' && (cap.kind === 'read' || cap.kind === 'approve' || cap.controlRole === 'checker')) {
      keys.add(cap.key);
    } else if (tier === 'owner' && cap.kind !== 'lookup') {
      keys.add(cap.key);
    }
  }

  return [...keys];
}

/**
 * Maps an erp.db per-module grant (`operationalRole` + `domainRole`) to canonical capability keys.
 */
export function mapModuleGrantToCapabilities(moduleKey, grant = {}) {
  return computeTransitiveClosure(mapModuleGrantToDirectCapabilities(moduleKey, grant));
}

/**
 * Resolves the complete deterministic capability payload for `GET /api/v1/me/capabilities`.
 */
export function resolveActorCapabilities({
  moduleGrants = {},
  customCapabilities = [],
  isErpAdmin = false,
  activeDuty = 'operational',
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  uiProfile = 'FULL_ACCOUNTING',
  accessTiers = ['general'],
} = {}) {
  const isAdminSession = String(activeDuty || '').toLowerCase() === 'admin';
  const rawCapabilities = new Set();
  const resolvedModules = {};

  const customByModule = new Map();
  if (!isAdminSession && Array.isArray(customCapabilities)) {
    for (const capKey of customCapabilities) {
      const def = CAPABILITY_REGISTRY[capKey];
      if (!def || def.module === 'settings') continue;
      rawCapabilities.add(capKey);
      if (!customByModule.has(def.module)) customByModule.set(def.module, []);
      customByModule.get(def.module).push(capKey);
    }
  }

  for (const modKey of Object.keys(MODULE_ROLE_CATALOG)) {
    const grant = moduleGrants[modKey] || { operationalRole: 'none', domainRole: '' };
    const modCaps = mapModuleGrantToCapabilities(modKey, grant);
    const extraCaps = customByModule.get(modKey) || [];
    const combinedCaps = [...new Set([...modCaps, ...extraCaps])];
    // Strict Three-Tier SoD (ADR-0005): Admin Duty sessions never carry operational module capabilities.
    if (!isAdminSession) {
      for (const c of combinedCaps) rawCapabilities.add(c);
    }
    resolvedModules[modKey] = {
      label: MODULE_ROLE_CATALOG[modKey].label,
      operationalRole: grant.operationalRole || 'none',
      domainRole: grant.domainRole || '',
      isModuleAdmin: Boolean(grant.isModuleAdmin),
      capabilities: isAdminSession ? [] : combinedCaps,
    };
  }

  if (isErpAdmin && isAdminSession) {
    rawCapabilities.add('settings:iam:read');
    rawCapabilities.add('settings:iam:manage');
    rawCapabilities.add('settings:dag:read');
  } else if (hasFullDagPermission({ moduleGrants, isErpAdmin })) {
    rawCapabilities.add('settings:dag:read');
  }

  const sod = evaluateCapabilitySod([...rawCapabilities], { governanceMode });
  const controlRoles = [...new Set(sod.closure.map((k) => CAPABILITY_REGISTRY[k]?.controlRole).filter(Boolean))].sort();
  const normalizedTiers = [...new Set((accessTiers || ['general']).filter((t) => ACCOUNT_ACCESS_TIERS.includes(t)))];
  if (!normalizedTiers.includes('general')) normalizedTiers.unshift('general');

  const ui = composeWorkbenchUiState(sod.closure, { uiProfile, governanceMode, activeDuty, isErpAdmin });

  return {
    governanceMode,
    uiProfile,
    activeDuty,
    isErpAdmin: Boolean(isErpAdmin),
    accessTiers: normalizedTiers,
    controlRoles,
    capabilities: sod.closure,
    sodConflicts: sod.conflicts,
    isSodValid: sod.isValid,
    modules: resolvedModules,
    ui,
  };
}

const SIDEBAR_GROUPS = Object.freeze({
  SIMPLIFIED_PERSONAL: Object.freeze([
    { id: 'money', label: 'Money', modules: ['books', 'treasury', 'loans', 'leases'] },
    { id: 'planning', label: 'Planning', modules: ['investments', 'assets', 'tax'] },
    { id: 'business', label: 'Business', modules: ['payables', 'receivables', 'stock', 'payroll', 'projects'] },
  ]),
  FULL_ACCOUNTING: Object.freeze([
    { id: 'finance', label: 'Finance', modules: ['books', 'treasury', 'payables', 'receivables', 'tax'] },
    { id: 'operations', label: 'Operations', modules: ['stock', 'assets', 'leases', 'loans', 'projects'] },
    { id: 'people', label: 'People & Portfolio', modules: ['payroll', 'investments'] },
  ]),
});

/**
 * Pure UI-composition projector shared by the Workbench shell and combinatorial fuzz tests.
 * Guarantees the 5 UI Invariants: no dead doors, no broken forms, no empty chrome,
 * zero-permission fallback, and SoD-consistent action rendering.
 */
export function composeWorkbenchUiState(
  capabilityKeys = [],
  { uiProfile = 'FULL_ACCOUNTING', governanceMode = 'DUAL_DUTY_MAKER_CHECKER', activeDuty = 'operational', isErpAdmin = false } = {}
) {
  const capSet = new Set(computeTransitiveClosure(capabilityKeys));
  const workbenches = {};

  for (const modKey of Object.keys(MODULE_ROLE_CATALOG)) {
    const modCaps = Object.values(CAPABILITY_REGISTRY).filter((c) => c.module === modKey && capSet.has(c.key));
    const tabs = [];
    const actions = [];

    for (const cap of modCaps) {
      for (const slot of cap.uiSlots) {
        if (slot.includes('.tab.') && !tabs.includes(slot)) tabs.push(slot);
        if (slot.includes('.action.') && !actions.includes(slot)) actions.push(slot);
      }
    }

    const visible = tabs.length > 0;
    workbenches[modKey] = {
      visible,
      defaultLandingTab: tabs[0] || null,
      tabs,
      showTopActionBar: actions.length > 0,
      actions,
      handoffMode:
        governanceMode === 'SINGLE_OWNER'
          ? 'direct_post'
          : actions.some((a) => a.includes('approve') || a.includes('release'))
            ? 'checker_or_releaser'
            : actions.length > 0
              ? 'maker_handoff'
              : 'read_only',
    };
  }

  const groupDefs = SIDEBAR_GROUPS[uiProfile] || SIDEBAR_GROUPS.FULL_ACCOUNTING;
  const sidebarGroups = [];
  for (const group of groupDefs) {
    const visibleModules = group.modules.filter((m) => workbenches[m]?.visible);
    if (visibleModules.length > 0) {
      sidebarGroups.push({
        id: group.id,
        label: group.label,
        modules: visibleModules,
      });
    }
  }

  const hasAnyWorkspace = sidebarGroups.length > 0 || (isErpAdmin && activeDuty === 'admin');
  return {
    zeroPermissionFallback: !hasAnyWorkspace,
    sidebarGroups,
    workbenches,
  };
}

function titleCaseToken(token) {
  return String(token || '')
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatCapabilityLabel(cap) {
  if (!cap) return '';
  const actionLabels = {
    lookup: 'Dropdown Lookup',
    read: 'View',
    create: 'Create',
    edit: 'Edit',
    draft: 'Draft',
    approve: 'Approve',
    release: 'Release',
    void: 'Void / Reverse',
    manage: 'Manage',
  };
  const act = actionLabels[cap.action] || titleCaseToken(cap.action);
  const res = titleCaseToken(cap.resource);
  return cap.action === 'lookup' ? `${res} (${act})` : `${act} ${res}`;
}

function formatUiSlotLabel(slot) {
  const parts = String(slot || '').split('.');
  if (parts.length < 3) return slot;
  const kind = parts[1] === 'tab' ? 'Tab' : parts[1] === 'action' ? 'Action' : titleCaseToken(parts[1]);
  return `${kind}: ${titleCaseToken(parts.slice(2).join('_'))}`;
}

/**
 * Projects the formal G_dep Prerequisite DAG and G_sod Undirected Conflict Graph
 * into a human-readable Module -> Resource -> Capability tree for the Admin Duty
 * Effective Access Explorer.
 */
export function buildPermissionTree({
  moduleGrants = {},
  isErpAdmin = false,
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
} = {}) {
  // 1. Collect direct operational grants (before G_dep transitive closure)
  const directCaps = new Set();
  for (const modKey of Object.keys(MODULE_ROLE_CATALOG)) {
    const grant = moduleGrants[modKey] || { operationalRole: 'none', domainRole: '' };
    for (const c of mapModuleGrantToDirectCapabilities(modKey, grant)) {
      directCaps.add(c);
    }
  }
  const canViewFullDag = hasFullDagPermission({ moduleGrants, isErpAdmin });
  if (isErpAdmin) {
    directCaps.add('settings:iam:read');
    directCaps.add('settings:iam:manage');
    directCaps.add('settings:dag:read');
  } else if (canViewFullDag) {
    directCaps.add('settings:dag:read');
  }

  // 2. Compute transitive closure in G_dep and SoD evaluation in G_sod
  const closure = computeTransitiveClosure([...directCaps]);
  const closureSet = new Set(closure);
  const sod = evaluateCapabilitySod([...directCaps], { governanceMode });

  // 3. Precompute how many capabilities depend on each node in G_dep (shared/diamond count)
  const sharedByCount = new Map();
  for (const key of Object.keys(CAPABILITY_REGISTRY)) {
    for (const dep of getDirectPrerequisites(key)) {
      sharedByCount.set(dep, (sharedByCount.get(dep) || 0) + 1);
    }
  }

  // 4. Index active G_sod conflicts by capability key so the tree can render inline conflict chips
  const conflictsByCap = new Map();
  for (const conflict of sod.conflicts || []) {
    const a = conflict.a || conflict.capabilities?.[0];
    const b = conflict.b || conflict.capabilities?.[1];
    if (!a || !b) continue;
    const addFor = (fromKey, withKey) => {
      const targetCap = CAPABILITY_REGISTRY[withKey];
      if (!targetCap) return;
      if (!conflictsByCap.has(fromKey)) conflictsByCap.set(fromKey, []);
      conflictsByCap.get(fromKey).push({
        withKey,
        withModule: targetCap.module,
        withModuleLabel: MODULE_ROLE_CATALOG[targetCap.module]?.label || titleCaseToken(targetCap.module),
        withLabel: formatCapabilityLabel(targetCap),
        severity: conflict.severity,
        reason: conflict.reason,
      });
    };
    addFor(a, b);
    addFor(b, a);
  }

  // 5. Build Module -> Resource -> Capability tree
  const moduleKeys = [...Object.keys(MODULE_ROLE_CATALOG)];
  const hasSettings = Object.values(CAPABILITY_REGISTRY).some((c) => c.module === 'settings');
  if (hasSettings) moduleKeys.push('settings');

  const modules = [];
  let totalDirect = 0;
  let totalInherited = 0;
  let totalConflictingNodes = 0;

  for (const modKey of moduleKeys) {
    const modCaps = Object.values(CAPABILITY_REGISTRY).filter((c) => c.module === modKey);
    if (modCaps.length === 0) continue;

    const grant = moduleGrants[modKey] || { operationalRole: modKey === 'settings' && isErpAdmin ? 'admin' : 'none', domainRole: '' };
    const byResource = new Map();

    for (const cap of modCaps) {
      if (!byResource.has(cap.resource)) byResource.set(cap.resource, []);
      byResource.get(cap.resource).push(cap);
    }

    let modGrantedCount = 0;
    let modInheritedCount = 0;
    let modConflictCount = 0;
    const resources = [];

    for (const [resKey, caps] of byResource.entries()) {
      const capNodes = caps.map((cap) => {
        const isDirect = directCaps.has(cap.key);
        const isClosure = closureSet.has(cap.key);
        const grantState = isDirect ? 'direct' : isClosure ? 'inherited' : 'none';
        if (grantState === 'direct') {
          modGrantedCount += 1;
          totalDirect += 1;
        } else if (grantState === 'inherited') {
          modInheritedCount += 1;
          totalInherited += 1;
        }

        const prereqs = getDirectPrerequisites(cap.key).map((depKey) => {
          const depCap = CAPABILITY_REGISTRY[depKey];
          const crossModule = depCap ? depCap.module !== cap.module : false;
          return {
            key: depKey,
            label: depCap ? formatCapabilityLabel(depCap) : depKey,
            module: depCap?.module || '',
            moduleLabel: depCap ? (MODULE_ROLE_CATALOG[depCap.module]?.label || titleCaseToken(depCap.module)) : '',
            kind: depCap?.kind || 'lookup',
            crossModule,
            sharedByCount: sharedByCount.get(depKey) || 1,
            granted: closureSet.has(depKey),
          };
        });

        const nodeConflicts = conflictsByCap.get(cap.key) || [];
        if (nodeConflicts.length > 0) {
          modConflictCount += 1;
          totalConflictingNodes += 1;
        }

        return {
          key: cap.key,
          action: cap.action,
          label: formatCapabilityLabel(cap),
          kind: cap.kind,
          controlRole: cap.controlRole,
          grantState,
          backendOnly: Boolean(cap.backendOnly),
          uiSlots: (cap.uiSlots || []).map((slot) => ({
            id: slot,
            label: formatUiSlotLabel(slot),
          })),
          sharedByCount: sharedByCount.get(cap.key) || 0,
          prerequisites: prereqs,
          conflicts: nodeConflicts,
        };
      });

      resources.push({
        key: `${modKey}:${resKey}`,
        resource: resKey,
        label: titleCaseToken(resKey),
        grantedCount: capNodes.filter((n) => n.grantState !== 'none').length,
        conflictCount: capNodes.filter((n) => n.conflicts.length > 0).length,
        capabilities: capNodes,
      });
    }

    modules.push({
      key: modKey,
      label: MODULE_ROLE_CATALOG[modKey]?.label || (modKey === 'settings' ? 'Tenant Settings & IAM' : titleCaseToken(modKey)),
      operationalRole: grant.operationalRole || 'none',
      domainRole: grant.domainRole || '',
      grantedCount: modGrantedCount,
      inheritedCount: modInheritedCount,
      conflictCount: modConflictCount,
      totalCount: modCaps.length,
      resources,
    });
  }

  return {
    governanceMode,
    canViewFullDag,
    summary: {
      totalCapabilities: Object.keys(CAPABILITY_REGISTRY).length,
      directCount: totalDirect,
      inheritedCount: totalInherited,
      effectiveCount: closure.length,
      conflictEdgeCount: (sod.conflicts || []).length,
      conflictingNodeCount: totalConflictingNodes,
    },
    modules,
  };
}
