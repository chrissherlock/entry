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

const MODULE_IDENTITY_REGISTRY = Object.freeze({
  'entry.core': Object.freeze({
    id: 'entry.core',
    displayName: 'Entry.Core',
    packageName: 'src/models',
    moduleType: 'core',
    apiNamespace: '/api/v1/core',
    eventNamespace: 'core',
    controlAccountOwnerKey: 'entry.core',
    owner: 'first-party',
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
    packageName: 'src/models/ledger',
    moduleType: 'books',
    apiNamespace: '/api/v1',
    eventNamespace: 'books',
    controlAccountOwnerKey: 'entry.books',
    owner: 'first-party',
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
  'entry.books.ar': Object.freeze({
    id: 'entry.books.ar',
    displayName: 'Entry.Receivables',
    packageName: 'apps/receivables',
    moduleType: 'receivables',
    apiNamespace: '/receivables/api/v1',
    eventNamespace: 'AR',
    controlAccountOwnerKey: 'entry.books.ar',
    owner: 'first-party',
    capabilities: Object.freeze(['subledger.ar', 'control-account.owner', 'control-reconciliation:1.1', 'outbox.publisher']),
    legacyAliases: Object.freeze([
      'entry.books.ar',
      'entry.receivables',
      'Entry.Receivables',
      'ar',
      'receivables',
    ]),
  }),
  'entry.books.ap': Object.freeze({
    id: 'entry.books.ap',
    displayName: 'Entry.Books (AP)',
    packageName: 'apps/payables',
    moduleType: 'books',
    apiNamespace: '/api/v1/ap',
    operationalApiNamespace: '/payables/api/v1',
    deploymentModel: 'hybrid_module',
    eventNamespace: 'ap',
    controlAccountOwnerKey: 'entry.books.ap',
    owner: 'first-party',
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
    capabilities: Object.freeze([
      'subledger.loan',
      'control-account.owner',
      'control-reconciliation:1.1',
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
    capabilities: Object.freeze(['subledger.investments', 'tax_lots', 'outbox.publisher']),
    legacyAliases: Object.freeze(['entry.investments', 'erp.investments', 'Entry.Investments', 'investments']),
  }),
});


/**
 * Runtime and delivery governance for the canonical first-party modules.
 *
 * Availability describes whether the module is actually present in the runtime.
 * Capability completeness is a conservative module-level summary; workflow-level
 * implementation status is maintained in the accounting posting rules register.
 * Verification is deliberately separate: a mounted app or existing test file is
 * not sufficient to claim that the complete module lifecycle is verified.
 */
const MODULE_GOVERNANCE = Object.freeze({
  'entry.core': {
    operationalOwner: 'entry.core',
    accountingOwner: 'entry.books',
    deploymentModel: 'platform',
    availabilityStatus: 'platform',
    moduleSpecPath: null,
    runtimeMountPath: null,
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Foundational identity, tenancy, permissions and governance services.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
  'entry.books': {
    apiVersion: 'v1',
    databasePath: 'data/systems/<slug>.db',
    dependencies: Object.freeze([]),
    shell: Object.freeze({ order: 0,  key: 'entry', subtitle: 'Double-Entry Bookkeeping, Ledgers, Tax & Financial Reporting', path: '/', category: 'financial_core', storageMode: 'entry-system-db' }),
    operationalOwner: 'entry.books',
    accountingOwner: 'entry.books',
    deploymentModel: 'books_native',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-books.md',
    runtimeMountPath: '/api/v1',
    runtimeFactory: null,
    runtimeVariable: null,
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Books ledger, posting, periods, tax and financial reporting workflows.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
  'entry.books.ar': {
    apiVersion: 'v1',
    databasePath: 'data/apps/receivables/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 7,  key: 'receivables', subtitle: 'Customer Credit, Invoicing, Cash Application & Collections', path: '/receivables', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.books.ar',
    accountingOwner: 'entry.books',
    deploymentModel: 'extracted_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-receivables.md',
    runtimeMountPath: '/receivables',
    runtimeFactory: 'createReceivablesApp',
    runtimeVariable: 'receivablesApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Customer credit and hierarchies, invoices and tax-provenance adjustments, receipts and reversal/reapplication, dunning and communications, disputes, statements, payment plans, write-offs/provisions, aging and DSO/CEI/BQI/collection metrics, action-level route authority, published authenticated Books metadata APIs, and signed Projects billing invoice/credit-note receiver. FX remains #126; external email provider transport remains extension work.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-receivables.md',
        'test/integration/modules/receivables/receivables-module.test.js',
        'test/integration/modules/receivables/receivables-http.test.js',
        'test/integration/modules/receivables/receivables-lifecycle-completion.test.js',
        'test/integration/cross-module/receivables-books-metadata-api.test.js',
        'test/integration/cross-module/receivables-books-reconciliation-tenant.test.js',
      ]),
    }),
  },
  'entry.books.ap': {
    apiVersion: 'v1',
    databasePath: 'data/apps/payables/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 6, name: 'Entry.Payables', key: 'payables', subtitle: 'Supplier Master, Purchase Orders, 3-Way Matching & Payment Batches', path: '/payables', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.books.ap',
    accountingOwner: 'entry.books',
    deploymentModel: 'hybrid_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-payables.md',
    runtimeMountPath: '/payables',
    runtimeFactory: 'createPayablesApp',
    runtimeVariable: 'payablesApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Supplier master and bank-detail controls, PO/receipt lifecycle, invoice capture/matching/exceptions, payment batch approvals, production Treasury handoff, settlement/return state, control-balance reconciliation, reporting and action-level route authority; Payables→Projects WBS attribution remains #1115, production Treasury→Payables bank-settlement callback #1042 and full v2 DSL workbench #1054.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-payables.md',
        'test/unit/modules/payables/supplier-normalization.test.js',
        'test/integration/modules/payables/p2p-matching.test.js',
        'test/integration/modules/payables/payables-control-balance-scope.test.js',
        'test/integration/modules/payables/payables-outbox-dispatch-authority.test.js',
        'test/integration/cross-module/payables-stock-receipt-contract.test.js',
        'test/integration/cross-module/payables-assets-capital-purchase.test.js',
        'test/integration/cross-module/payables-treasury-production-handoff.test.js',
        'test/integration/cross-module/payables-treasury-books-settlement-return.test.js',
        'test/integration/modules/payables/payables-controls-and-reports.test.js',
        'test/integration/modules/payables/payables-route-authority-http.test.js',
        'test/unit/auth/payables-domain-role-capabilities.test.js',
      ]),
    }),
  },
  'entry.lease': {
    apiVersion: 'v1',
    databasePath: 'data/apps/leasing/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 1,  key: 'leases', subtitle: 'Commercial, Equipment & Salary-Packaged Novated Leasing (AASB 16 / ASC 842)', path: '/leasing', legacyCompatibilityPath: '/leases', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.lease',
    accountingOwner: 'entry.books',
    deploymentModel: 'extracted_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-lease.md',
    runtimeMountPath: '/leasing',
    runtimeFactory: 'createLeasingRouter',
    runtimeVariable: 'leasingApp',
    legacyPackagePaths: Object.freeze(['apps/leases']),
    legacyRuntimeMountPaths: Object.freeze(['/leases']),
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Commercial and novated lease lifecycle, AASB 16/IFRS 16/ASC 842 measurement, vehicle tax and classification evidence, Payroll acknowledgements, Books posting contracts, reconciliation and action-level route authority; production Leasing→Assets ROU register wiring remains with #1113.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-lease.md',
        'test/unit/modules/leasing/leasing-accounting.test.js',
        'test/unit/modules/leasing/novated-lease-engine.test.js',
        'test/integration/modules/leasing/leasing-remediation-tier1.test.js',
        'test/integration/modules/leasing/leasing-remediation-tier2.test.js',
        'test/integration/modules/leasing/novated-packaging-profile.test.js',
        'test/integration/modules/leasing/leasing-remediation-phase6-kestrel.test.js',
        'test/integration/cross-module/leasing-books-posting-contract-e2e.test.js',
        'test/integration/cross-module/commercial-leasing-workflow.test.js',
      ]),
    }),
  },
  'entry.loan': {
    apiVersion: 'v1',
    databasePath: 'data/apps/loans/<slug>.db',
    dependencies: Object.freeze(['entry.books', 'entry.treasury']),
    shell: Object.freeze({ order: 2,  key: 'loans', subtitle: 'Home Loan & Offset Daily Interest Audit', path: '/loans', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.loan',
    accountingOwner: 'entry.books',
    deploymentModel: 'extracted_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-loan.md',
    runtimeMountPath: '/loans',
    runtimeFactory: 'createLoanApp',
    runtimeVariable: 'loanApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Loan facilities, interest, repayments, lender reconciliation, AASB 9 modification, disclosures, scoped control balances and Books posting contracts.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-loan.md',
        'test/integration/modules/loans/loan-audit-service.test.js',
        'test/integration/modules/loans/loan-remediation-tier1.test.js',
        'test/integration/cross-module/loan-books-posting-contract.test.js',
        'test/integration/cross-module/layer2-treasury-loan-lease-integration.test.js',
      ]),
    }),
  },
  'entry.stock': {
    apiVersion: 'v1',
    databasePath: 'data/apps/stock/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 3,  key: 'stock', subtitle: 'Perpetual Inventory, FIFO & Weighted-Average Costing', path: '/stock', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.stock',
    accountingOwner: 'entry.books',
    deploymentModel: 'extracted_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-stock.md',
    runtimeMountPath: '/stock',
    runtimeFactory: 'createStockApp',
    runtimeVariable: 'stockApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Perpetual inventory lifecycle, FIFO and weighted-average valuation, warehouse and UoM operations, landed cost, stocktake approval, shrinkage, expiry and consumables, Books outbox and tie-out, and action-level route authority.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-stock.md',
        'test/integration/modules/stock/stock-1036-completion.test.js',
        'test/integration/modules/stock/perpetual-inventory-outbox.test.js',
        'test/integration/modules/stock/perpetual-inventory-reversal-http.test.js',
      ]),
    }),
  },
  'entry.pay': {
    apiVersion: 'v1',
    databasePath: 'data/apps/payroll/<slug>.db',
    dependencies: Object.freeze(['entry.books', 'entry.lease']),
    shell: Object.freeze({ order: 4,  key: 'payroll', subtitle: 'Payroll Register, Deductions & Pay Runs', path: '/payroll', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.pay',
    accountingOwner: 'entry.books',
    deploymentModel: 'extracted_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-pay.md',
    runtimeMountPath: '/payroll',
    runtimeFactory: 'createPayrollApp',
    runtimeVariable: 'payrollApp',
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Payroll runs and direct Books journals; statutory completeness is not claimed.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
  'entry.treasury': {
    apiVersion: 'v1',
    databasePath: 'data/apps/treasury/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 5,  key: 'treasury', subtitle: 'Value-Dated Cash Balances, 100% Mortgage Offset Feed & Sinking Funds', path: '/treasury', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.treasury',
    accountingOwner: 'entry.books',
    deploymentModel: 'books_native_to_planned_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-treasury.md',
    runtimeMountPath: '/treasury',
    runtimeFactory: 'createTreasuryApp',
    runtimeVariable: 'treasuryApp',
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Bank statement, feed, payment and reconciliation workflows.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
  'entry.assets': {
    apiVersion: 'v1',
    databasePath: 'data/apps/assets/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 9,  key: 'assets', subtitle: 'Fixed Asset Register, Straight-Line & Diminishing Value Depreciation', path: '/assets', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.assets',
    accountingOwner: 'entry.books',
    deploymentModel: 'books_native_to_planned_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-assets.md',
    runtimeMountPath: '/assets',
    runtimeFactory: 'createAssetsApp',
    runtimeVariable: 'assetsApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Fixed-asset register, direct/Payables/Projects-CIP capitalisation, depreciation, impairment, complete disposal accounting, Books posting contracts, control-account reconciliation and action-level route authority; production Leasing ROU adapter remains with #1113.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-assets.md',
        'test/integration/modules/assets/assets-register-depreciation.test.js',
        'test/integration/modules/assets/asset-disposal-outbox.test.js',
        'test/integration/modules/assets/assets-outbox-dispatch-authority.test.js',
        'test/integration/cross-module/assets-books-lifecycle-boundary.test.js',
        'test/integration/cross-module/wave3-assets-stock-lifecycle.test.js',
        'test/integration/cross-module/payables-assets-capital-purchase.test.js',
        'test/integration/cross-module/layer4-projects-investments-assets-integration.test.js',
        'test/integration/cross-module/projects-assets-cip-commissioning.test.js',
        'test/integration/modules/assets/assets-reconciliation-book-scope.test.js',
        'test/integration/modules/assets/assets-route-authority-http.test.js',
        'test/contracts/events/payroll-projects-investments-assets-operational-ledger-event-schema-artifacts.test.js',
      ]),
    }),
  },
  'entry.tax': {
    apiVersion: 'v1',
    databasePath: 'data/apps/tax/<slug>.db',
    dependencies: Object.freeze(['entry.books', 'entry.lease', 'entry.pay']),
    shell: Object.freeze({ order: 8,  key: 'tax', subtitle: 'Redraw Interest Deductibility, Tax Periods & Accountant Review Packs', path: '/tax', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.tax',
    accountingOwner: 'entry.books',
    deploymentModel: 'books_native_to_planned_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-tax.md',
    runtimeMountPath: '/tax',
    runtimeFactory: 'createTaxApp',
    runtimeVariable: 'taxApp',
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Tax workpapers and statutory reporting; no tax-module GL producer is claimed.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
  'entry.projects': {
    apiVersion: 'v1',
    databasePath: 'data/apps/projects/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 10,  key: 'projects', subtitle: 'WBS Job Costing, AASB 138 CapEx Gates, EVM & PoC WIP', path: '/projects', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.projects',
    accountingOwner: 'entry.books',
    deploymentModel: 'planned_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-projects.md',
    runtimeMountPath: '/projects',
    runtimeFactory: 'createProjectsApp',
    runtimeVariable: 'projectsApp',
    capabilityCompleteness: Object.freeze({
      status: 'implemented',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Project/WBS job costing, CapEx gates, source-linked cost/WIP/PoC Books posting, approved CIP commissioning to Assets, and signed billable-WIP invoicing/credit-note/reissue hand-off to Receivables.',
    }),
    verification: Object.freeze({
      status: 'verified',
      evidence: Object.freeze([
        'docs/specs/modules/entry-projects.md',
        'test/integration/modules/projects/projects-wbs-job-costing.test.js',
        'test/integration/modules/projects/job-costing-time-entry.test.js',
        'test/integration/modules/projects/projects-profitability-service.test.js',
        'test/integration/modules/projects/projects-lifecycle-amendments.test.js',
        'test/integration/modules/projects/projects-reconciliation-book-scope.test.js',
        'test/integration/modules/projects/projects-route-authority-http.test.js',
        'test/integration/cross-module/projects-books-ac03-production-boundary.test.js',
        'test/integration/cross-module/projects-books-control-balance-reconciliation.test.js',
        'test/integration/cross-module/projects-assets-cip-commissioning.test.js',
      ]),
    }),
  },
  'entry.investments': {
    apiVersion: 'v1',
    databasePath: 'data/apps/investments/<slug>.db',
    dependencies: Object.freeze(['entry.books']),
    shell: Object.freeze({ order: 11,  key: 'investments', subtitle: 'Core Equities, ETFs, BigInt Tax Lots & FIFO Capital Gains', path: '/investments', category: 'operational_app', storageMode: 'isolated-sqlite-db' }),
    operationalOwner: 'entry.investments',
    accountingOwner: 'entry.books',
    deploymentModel: 'planned_module',
    availabilityStatus: 'mounted',
    moduleSpecPath: 'docs/specs/modules/entry-investments.md',
    runtimeMountPath: '/investments',
    runtimeFactory: 'createInvestmentsApp',
    runtimeVariable: 'investmentsApp',
    capabilityCompleteness: Object.freeze({
      status: 'partial',
      source: 'docs/specs/accounting-posting-rules-register.md',
      scope: 'Trade, disposal, dividend, tax-lot and corporate-action workflows.',
    }),
    verification: Object.freeze({ status: 'unverified', evidence: Object.freeze([]) }),
  },
});

export const CANONICAL_MODULE_REGISTRY = Object.freeze(
  Object.fromEntries(
    Object.entries(MODULE_IDENTITY_REGISTRY).map(([id, entry]) => [
      id,
      Object.freeze({ ...entry, ...MODULE_GOVERNANCE[id] }),
    ])
  )
);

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
    (m) => includePlanned || m.capabilityCompleteness?.status !== 'planned'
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
