/**
 * Dual-UI Presentation Layer: Terminology Dictionary, Adaptive Navigation Model,
 * and Starter Catalog Templates (`packages/shared-ui/dual-ui-profile.js`).
 *
 * Implements Layer 1 of the Entry.ERP Unified Roadmap on top of ADR-0009
 * (`src/models/shared/book-context-policy.js`).
 *
 * Security Invariant:
 *   This module controls presentation labels, grouping, and visual defaults ONLY.
 *   It NEVER grants permissions, expands API access, or overrides `bookContext`.
 */

export const DUAL_UI_TERMINOLOGY = Object.freeze({
  equity: Object.freeze({
    FULL_ACCOUNTING: 'Equity',
    SIMPLIFIED_PERSONAL: 'Net Worth',
  }),
  chart_of_accounts: Object.freeze({
    FULL_ACCOUNTING: 'Chart of Accounts',
    SIMPLIFIED_PERSONAL: 'Accounts & Categories',
  }),
  general_ledger: Object.freeze({
    FULL_ACCOUNTING: 'General Ledger',
    SIMPLIFIED_PERSONAL: 'All Transactions',
  }),
  counterparty: Object.freeze({
    FULL_ACCOUNTING: 'Counterparty',
    SIMPLIFIED_PERSONAL: 'Merchant / Payee',
  }),
  posting_rules: Object.freeze({
    FULL_ACCOUNTING: 'Posting Rules',
    SIMPLIFIED_PERSONAL: 'Auto-Categorize Rules',
  }),
  accounts_payable: Object.freeze({
    FULL_ACCOUNTING: 'Accounts Payable',
    SIMPLIFIED_PERSONAL: 'Bills & Subscriptions',
  }),
  accounts_receivable: Object.freeze({
    FULL_ACCOUNTING: 'Accounts Receivable',
    SIMPLIFIED_PERSONAL: 'Money Owed to Me',
  }),
  fixed_assets: Object.freeze({
    FULL_ACCOUNTING: 'Fixed Assets',
    SIMPLIFIED_PERSONAL: 'Household & Life Assets',
  }),
  profit_and_loss: Object.freeze({
    FULL_ACCOUNTING: 'Profit & Loss',
    SIMPLIFIED_PERSONAL: 'Income & Spending',
  }),
  balance_sheet: Object.freeze({
    FULL_ACCOUNTING: 'Balance Sheet',
    SIMPLIFIED_PERSONAL: 'Net Worth Snapshot',
  }),
  leases: Object.freeze({
    FULL_ACCOUNTING: 'Entry.Lease (Commercial & Novated)',
    SIMPLIFIED_PERSONAL: 'My Car & Novated Leases',
  }),
  loans: Object.freeze({
    FULL_ACCOUNTING: 'Entry.Loan (Debt Facilities)',
    SIMPLIFIED_PERSONAL: 'Home Loan & Debt Payoff',
  }),
  payroll: Object.freeze({
    FULL_ACCOUNTING: 'Entry.Pay (Payroll & STP)',
    SIMPLIFIED_PERSONAL: 'Paycheck & Income Planner',
  }),
  stock: Object.freeze({
    FULL_ACCOUNTING: 'Entry.Stock (Inventory & COGS)',
    SIMPLIFIED_PERSONAL: 'Household Supplies',
  }),
  catalog_admin: Object.freeze({
    FULL_ACCOUNTING: 'Commercial Catalog (SKUs & GL Mappings)',
    SIMPLIFIED_PERSONAL: 'Household Categories & Bill Templates',
  }),
});

/**
 * Resolve a UI label according to `{ uiProfile, showAccountingDetails }`.
 * When `showAccountingDetails === true`, canonical accounting terms are exposed
 * immediately even in `SIMPLIFIED_PERSONAL` mode.
 */
export function resolveUiLabel(termKey, uiPreferences = {}) {
  const entry = DUAL_UI_TERMINOLOGY[String(termKey || '').trim()];
  if (!entry) return String(termKey || '');
  const uiProfile = uiPreferences?.uiProfile === 'SIMPLIFIED_PERSONAL'
    ? 'SIMPLIFIED_PERSONAL'
    : 'FULL_ACCOUNTING';
  const showDetails = Boolean(uiPreferences?.showAccountingDetails);
  if (uiProfile === 'SIMPLIFIED_PERSONAL' && !showDetails) {
    return entry.SIMPLIFIED_PERSONAL;
  }
  return entry.FULL_ACCOUNTING;
}

/**
 * Return the full resolved label dictionary for a UI preference tuple.
 */
export function buildTerminologyMap(uiPreferences = {}) {
  const out = {};
  for (const key of Object.keys(DUAL_UI_TERMINOLOGY)) {
    out[key] = resolveUiLabel(key, uiPreferences);
  }
  return Object.freeze(out);
}

/**
 * Adapt Entry.ERP shell navigation items for the active UI profile while preserving
 * 100% of underlying app routes and never altering backend authorization (`allowed`).
 */
export function buildShellNavigationModel({ apps = [], uiPreferences = {} } = {}) {
  const uiProfile = uiPreferences?.uiProfile === 'SIMPLIFIED_PERSONAL'
    ? 'SIMPLIFIED_PERSONAL'
    : 'FULL_ACCOUNTING';
  const showAccountingDetails =
    uiProfile === 'FULL_ACCOUNTING' || Boolean(uiPreferences?.showAccountingDetails);

  const APP_TERM_MAP = {
    entry: { term: 'general_ledger', personalName: 'My Money & Net Worth', businessName: 'Entry.Books' },
    leases: { term: 'leases', personalName: 'My Car & Novated Leases', businessName: 'Entry.Lease' },
    loans: { term: 'loans', personalName: 'Home Loan & Debt Payoff', businessName: 'Entry.Loan' },
    stock: { term: 'stock', personalName: 'Household Supplies', businessName: 'Entry.Stock' },
    payroll: { term: 'payroll', personalName: 'Paycheck & Income Planner', businessName: 'Entry.Pay' },
    treasury: { term: 'general_ledger', personalName: 'Bank Accounts & Sinking Funds', businessName: 'Entry.Treasury' },
    payables: { term: 'accounts_payable', personalName: 'Bills & Subscriptions', businessName: 'Entry.Payables' },
    tax: { term: 'general_ledger', personalName: 'Tax-Time Summary', businessName: 'Entry.Tax' },
    assets: { term: 'fixed_assets', personalName: 'Household & Life Assets', businessName: 'Entry.Assets' },
    projects: { term: 'general_ledger', personalName: 'Life Projects & Renovations', businessName: 'Entry.Projects' },
    investments: { term: 'equity', personalName: 'Shares, ETFs & Portfolio', businessName: 'Entry.Investments' },
  };

  const items = apps.map((app) => {
    const mapping = APP_TERM_MAP[app.key] || null;
    const displayName =
      uiProfile === 'SIMPLIFIED_PERSONAL' && !showAccountingDetails && mapping
        ? mapping.personalName
        : mapping?.businessName || app.name;
    const resolvedPath =
      app.key === 'leases'
        ? (uiProfile === 'SIMPLIFIED_PERSONAL' ? '/leases' : '/leasing')
        : app.path;
    return {
      ...app,
      path: resolvedPath,
      displayName,
      canonicalName: app.name,
      // Presentation hint only: never drops routes or mutates `app.allowed`
      advancedByDefault: uiProfile === 'SIMPLIFIED_PERSONAL' && !showAccountingDetails && app.key === 'stock',
    };
  });

  return {
    shellMode: uiProfile === 'SIMPLIFIED_PERSONAL' ? 'PersonalShell' : 'BusinessShell',
    uiProfile,
    showAccountingDetails,
    terminology: buildTerminologyMap({ uiProfile, showAccountingDetails }),
    apps: items,
  };
}

/**
 * Starter Catalog Templates distinguishing BUSINESS (SKUs/COGS/GST/GL bindings)
 * from PERSONAL (household categories, bills/subscriptions, renewal templates).
 */
export const STARTER_CATALOG_TEMPLATES = Object.freeze({
  BUSINESS: Object.freeze([
    { code: 'SVC-CONSULT', name: 'Professional Consulting', itemClass: 'service', taxTreatment: 'GST_10', glRole: 'REVENUE', billingCycle: 'PER_INVOICE' },
    { code: 'SKU-RESALE', name: 'Standard Resale Stock', itemClass: 'inventory', taxTreatment: 'GST_10', glRole: 'INVENTORY_COGS', billingCycle: 'PER_ORDER' },
    { code: 'EQ-LEASE', name: 'Commercial Equipment Lease', itemClass: 'equipment', taxTreatment: 'GST_10', glRole: 'ROU_ASSET', billingCycle: 'MONTHLY' },
    { code: 'OPS-SAAS', name: 'Business Software / SaaS', itemClass: 'overhead', taxTreatment: 'GST_10', glRole: 'OPERATING_EXPENSE', billingCycle: 'MONTHLY' },
  ]),
  PERSONAL: Object.freeze([
    { code: 'LIFE-GROCERY', name: 'Groceries & Pantry', itemClass: 'household_category', taxDeductible: false, billingCycle: 'WEEKLY' },
    { code: 'LIFE-UTILITY', name: 'Electricity, Gas & Water', itemClass: 'recurring_bill', taxDeductible: false, billingCycle: 'QUARTERLY' },
    { code: 'LIFE-CAR-NOV', name: 'Novated Car Lease & Running Costs', itemClass: 'novated_packaging', taxDeductible: false, billingCycle: 'FORTNIGHTLY' },
    { code: 'LIFE-RENEWAL', name: 'Vehicle Rego, CTP & Insurance', itemClass: 'life_renewal', taxDeductible: false, billingCycle: 'ANNUAL' },
    { code: 'LIFE-WFH', name: 'Work-From-Home Internet & Office', itemClass: 'household_category', taxDeductible: true, billingCycle: 'MONTHLY' },
  ]),
});
