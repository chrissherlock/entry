/**
 * Declarative Module UI Manifest Contract (`packages/shared-ui/module-manifest.js`)
 *
 * Defines the canonical route, Personal/Business display names, and self-collapsing
 * slot rules for all 12 ERP Module Workbenches, plus declarative extension drawer cards.
 * Pure ES module with zero inline handlers or hardcoded role-name checks.
 */

export const MODULE_UI_MANIFESTS = Object.freeze({
  books: Object.freeze({
    key: 'books',
    businessLabel: 'Entry.Books',
    personalLabel: 'Everyday Ledger',
    description: 'Core general ledger, everyday transactions, banking, reports & period close.',
    legacyPath: '/',
    v2Path: '/v2/#books',
    v2Ready: true,
  }),
  treasury: Object.freeze({
    key: 'treasury',
    businessLabel: 'Entry.Treasury',
    personalLabel: 'Bank & Cash',
    description: 'Bank feeds, physical vs. virtual offset allocations, transfers & cash forecast.',
    legacyPath: '/treasury/',
    v2Path: '/v2/#treasury',
    v2Ready: true,
  }),
  payables: Object.freeze({
    key: 'payables',
    businessLabel: 'Entry.Payables',
    personalLabel: 'Bills to Pay',
    description: 'Supplier bills, 3-way matching, approvals & payment batch release.',
    legacyPath: '/payables/',
    v2Path: '/v2/#payables',
    v2Ready: true,
  }),
  receivables: Object.freeze({
    key: 'receivables',
    businessLabel: 'Entry.Receivables',
    personalLabel: 'Customer Invoices',
    description: 'Customer invoices, credit notes, cash settlements & collections.',
    legacyPath: '/receivables/',
    v2Path: '/v2/#receivables',
    v2Ready: true,
  }),
  stock: Object.freeze({
    key: 'stock',
    businessLabel: 'Entry.Stock',
    personalLabel: 'Inventory',
    description: 'Items, lots, locations, stock movements & perpetual COGS.',
    legacyPath: '/stock/',
    v2Path: '/v2/#stock',
    v2Ready: true,
  }),
  payroll: Object.freeze({
    key: 'payroll',
    businessLabel: 'Entry.Pay',
    personalLabel: 'Payroll',
    description: 'Employees, pay runs, payslips & aggregated Payroll Clearing postings.',
    legacyPath: '/payroll/',
    v2Path: '/v2/#payroll',
    v2Ready: true,
  }),
  assets: Object.freeze({
    key: 'assets',
    businessLabel: 'Entry.Assets',
    personalLabel: 'Assets',
    description: 'Fixed asset register, depreciation schedules & explicit-proceeds disposals.',
    legacyPath: '/assets/',
    v2Path: '/v2/#assets',
    v2Ready: true,
  }),
  leases: Object.freeze({
    key: 'leases',
    businessLabel: 'Entry.Lease',
    personalLabel: 'Novated Leases',
    description: 'Commercial & equipment AASB 16 leases, right-of-use assets, CPI resets & disclosures.',
    personalDescription: 'Salary-packaged vehicle leases, deduction schedules, residual tracking & FBT savings.',
    legacyPath: '/leasing/',
    personalLegacyPath: '/leases/',
    v2Path: '/v2/#leases',
    v2Ready: true,
  }),
  loans: Object.freeze({
    key: 'loans',
    businessLabel: 'Entry.Loan',
    personalLabel: 'Home Loans',
    description: 'Loan facilities, daily offset interest audit & repayment schedules.',
    legacyPath: '/loans/',
    v2Path: '/v2/#loans',
    v2Ready: true,
  }),
  tax: Object.freeze({
    key: 'tax',
    businessLabel: 'Entry.Tax',
    personalLabel: 'Tax & Deductions',
    description: 'BAS/GST snapshots, cash-basis adjustments & tax workpapers.',
    legacyPath: '/tax/',
    v2Path: '/v2/#tax',
    v2Ready: true,
  }),
  projects: Object.freeze({
    key: 'projects',
    businessLabel: 'Entry.Projects',
    personalLabel: 'Projects',
    description: 'Project budgets, WIP, time & materials & milestone billing.',
    legacyPath: '/projects/',
    v2Path: '/v2/#projects',
    v2Ready: true,
  }),
  investments: Object.freeze({
    key: 'investments',
    businessLabel: 'Entry.Investments',
    personalLabel: 'Investments',
    description: 'Securities, buy/sell trades, 8dp tax lots & realised capital gains.',
    legacyPath: '/investments/',
    v2Path: '/v2/#investments',
    v2Ready: true,
  }),
});

const extensionCardsByModule = new Map();

export function registerExtensionDrawerCard(moduleKey, cardSpec) {
  if (!MODULE_UI_MANIFESTS[moduleKey] || !cardSpec?.namespace || !cardSpec?.title) {
    throw new Error('Extension drawer card requires valid moduleKey, namespace, and title.');
  }
  if (!extensionCardsByModule.has(moduleKey)) {
    extensionCardsByModule.set(moduleKey, []);
  }
  extensionCardsByModule.get(moduleKey).push(Object.freeze({ ...cardSpec }));
}

export function getExtensionDrawerCards(moduleKey) {
  return [...(extensionCardsByModule.get(moduleKey) || [])];
}

export function getModuleDisplayLabel(moduleKey, uiProfile = 'FULL_ACCOUNTING') {
  const manifest = MODULE_UI_MANIFESTS[moduleKey];
  if (!manifest) return moduleKey;
  return uiProfile === 'SIMPLIFIED_PERSONAL' ? manifest.personalLabel : manifest.businessLabel;
}

export function getModuleDescription(moduleKey, uiProfile = 'FULL_ACCOUNTING') {
  const manifest = MODULE_UI_MANIFESTS[moduleKey];
  if (!manifest) return '';
  if (uiProfile === 'SIMPLIFIED_PERSONAL' && manifest.personalDescription) {
    return manifest.personalDescription;
  }
  return manifest.description || '';
}

export function getModuleTargetPath(moduleKey, uiProfile = 'FULL_ACCOUNTING', { preferV2 = false } = {}) {
  const manifest = MODULE_UI_MANIFESTS[moduleKey];
  if (!manifest) return '/erp';
  if (preferV2 && manifest.v2Ready && manifest.v2Path) {
    return manifest.v2Path;
  }
  if (uiProfile === 'SIMPLIFIED_PERSONAL' && manifest.personalLegacyPath) {
    return manifest.personalLegacyPath;
  }
  return manifest.legacyPath;
}
