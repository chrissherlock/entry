/**
 * Module Manifests, Semver Contract Matching, and Platform Compatibility Matrix
 * (Multi-Database Versioning & Compatibility Matrix Plan).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgPath = path.resolve(__dirname, '..', '..', '..', 'package.json');

export const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

export const ARCHIVE_FORMAT_VERSION = 2;
export const CHANGE_PACKAGE_FORMAT_VERSION = 1;
export const SUPPORTED_LEDGER_EVENT_VERSIONS = Object.freeze([1]);

/**
 * UI/UX Release Registry — Australian Landmarks & Regions naming series.
 * Future planned series milestones: v3.0 "Kimberley", v4.0 "Freycinet".
 */
export const UI_RELEASES = Object.freeze({
  '1.0': Object.freeze({
    version: '1.0',
    major: 1,
    codename: 'Kosciuszko',
    label: 'v1.0 Kosciuszko',
    description: 'Classic multi-page Entry.ERP workspace',
  }),
  '2.0': Object.freeze({
    version: '2.0',
    major: 2,
    codename: 'Daintree',
    label: 'v2.0 Daintree',
    description: 'Consolidated 16-screen Role-First Workbench & AAA Light/Dark Design System',
  }),
});

export const CURRENT_UI_RELEASE = UI_RELEASES['2.0'];

export function resolveUiRelease(uiVersion) {
  if (uiVersion === null || uiVersion === undefined || uiVersion === '') return null;
  const normalized = String(uiVersion).trim();
  if (UI_RELEASES[normalized]) return UI_RELEASES[normalized];
  const [major] = parseVersionTuple(normalized);
  return Object.values(UI_RELEASES).find((r) => r.major === major) || null;
}

export const MODULE_MANIFESTS = Object.freeze({
  catalog: Object.freeze({
    moduleType: 'catalog',
    displayName: 'Catalog Admin',
    moduleVersion: APP_VERSION,
    uiVersion: '2.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'catalog-api': '1.0' },
    requires: {},
  }),
  erp: Object.freeze({
    moduleType: 'erp',
    displayName: 'Entry.ERP Control Plane',
    moduleVersion: APP_VERSION,
    uiVersion: '2.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'erp-identity': '1.0', 'erp-grants': '1.0', 'ui-design-system': '2.0' },
    requires: {},
  }),
  core: Object.freeze({
    moduleType: 'core',
    displayName: 'Entry.Core Platform Foundation',
    moduleVersion: APP_VERSION,
    uiVersion: null,
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'core-api': '1.0' },
    requires: { 'erp-identity': '^1.0' },
  }),
  books: Object.freeze({
    moduleType: 'books',
    displayName: 'Entry.Books',
    moduleVersion: APP_VERSION,
    uiVersion: '2.0',
    dbSchemaVersion: 6,
    minSupportedDbSchemaVersion: 1,
    provides: { 'books-api': '1.2', 'ledger-events': '1.1' },
    requires: { 'erp-identity': '^1.0' },
  }),
  leases: Object.freeze({
    moduleType: 'leases',
    displayName: 'Entry.Lease',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'leases-api': '1.1', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  loans: Object.freeze({
    moduleType: 'loans',
    displayName: 'Entry.Loan',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'loans-api': '1.0' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0' },
  }),
  stock: Object.freeze({
    moduleType: 'stock',
    displayName: 'Entry.Stock',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'stock-api': '1.0' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  payroll: Object.freeze({
    moduleType: 'payroll',
    displayName: 'Entry.Pay',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'payroll-api': '1.0' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  treasury: Object.freeze({
    moduleType: 'treasury',
    displayName: 'Entry.Treasury',
    moduleVersion: APP_VERSION,
    uiVersion: '2.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'treasury-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  payables: Object.freeze({
    moduleType: 'payables',
    displayName: 'Entry.Payables',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'payables-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  receivables: Object.freeze({
    moduleType: 'receivables',
    displayName: 'Entry.Receivables',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'receivables-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  tax: Object.freeze({
    moduleType: 'tax',
    displayName: 'Entry.Tax',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'tax-api': '1.0' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0' },
  }),
  assets: Object.freeze({
    moduleType: 'assets',
    displayName: 'Entry.Assets',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'assets-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  projects: Object.freeze({
    moduleType: 'projects',
    displayName: 'Entry.Projects',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'projects-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
  investments: Object.freeze({
    moduleType: 'investments',
    displayName: 'Entry.Investments',
    moduleVersion: APP_VERSION,
    uiVersion: '1.0',
    dbSchemaVersion: 1,
    minSupportedDbSchemaVersion: 1,
    provides: { 'investments-api': '1.0', 'control-reconciliation': '1.1' },
    requires: { 'erp-identity': '^1.0', 'books-api': '^1.0', 'ledger-events': '^1.0' },
  }),
});

export const DIAGNOSTIC_MODULES = Object.freeze([
  Object.freeze({ key: 'entry', name: 'Entry.Books', healthPath: '/readyz', status: 'ok' }),
  Object.freeze({ key: 'treasury', name: 'Entry.Treasury', healthPath: '/treasury/health', status: 'ok' }),
  Object.freeze({ key: 'payables', name: 'Entry.Payables', healthPath: '/payables/health', status: 'ok' }),
  Object.freeze({ key: 'entry.books.ar', name: 'Entry.Receivables', healthPath: '/receivables/health', status: 'ok' }),
  Object.freeze({
    key: 'leases',
    name: 'Entry.Lease',
    canonicalPath: '/leasing',
    compatibilityAdapterPath: '/leases',
    healthPath: '/leasing/health',
    status: 'ok',
  }),
  Object.freeze({ key: 'loans', name: 'Entry.Loan', healthPath: '/loans/health', status: 'ok' }),
  Object.freeze({ key: 'stock', name: 'Entry.Stock', healthPath: '/stock/health', status: 'ok' }),
  Object.freeze({ key: 'payroll', name: 'Entry.Pay', healthPath: '/payroll/health', status: 'ok' }),
  Object.freeze({ key: 'tax', name: 'Entry.Tax', healthPath: '/tax/health', status: 'ok' }),
  Object.freeze({ key: 'assets', name: 'Entry.Assets', healthPath: '/assets/health', status: 'ok' }),
  Object.freeze({ key: 'projects', name: 'Entry.Projects', healthPath: '/projects/health', status: 'ok' }),
  Object.freeze({ key: 'investments', name: 'Entry.Investments', healthPath: '/investments/health', status: 'ok' }),
]);

function parseVersionTuple(v) {
  const parts = String(v || '0.0.0')
    .replace(/^[^\d]*/, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function satisfiesSemverRange(version, range) {
  const cleanRange = String(range || '').trim();
  if (!cleanRange || cleanRange === '*') return true;
  const [vMaj, vMin, vPat] = parseVersionTuple(version);
  if (cleanRange.startsWith('^')) {
    const [rMaj, rMin, rPat] = parseVersionTuple(cleanRange.slice(1));
    if (vMaj !== rMaj) return false;
    if (vMin !== rMin) return vMin > rMin;
    return vPat >= rPat;
  }
  if (cleanRange.startsWith('>=')) {
    const [rMaj, rMin, rPat] = parseVersionTuple(cleanRange.slice(2));
    if (vMaj !== rMaj) return vMaj > rMaj;
    if (vMin !== rMin) return vMin > rMin;
    return vPat >= rPat;
  }
  const [rMaj, rMin, rPat] = parseVersionTuple(cleanRange);
  return vMaj === rMaj && vMin === rMin && vPat === rPat;
}

export function evaluateCompatibilityMatrix(manifests = Object.values(MODULE_MANIFESTS)) {
  const providedContracts = new Map();
  for (const m of manifests) {
    for (const [contract, ver] of Object.entries(m.provides || {})) {
      providedContracts.set(contract, { version: ver, provider: m.moduleType });
    }
  }

  const checks = [];
  let compatible = true;

  for (const m of manifests) {
    const reqEntries = Object.entries(m.requires || {});
    const moduleIssues = [];
    for (const [contract, requiredRange] of reqEntries) {
      const prov = providedContracts.get(contract);
      if (!prov) {
        moduleIssues.push(`Missing required contract "${contract}" (${requiredRange})`);
      } else if (!satisfiesSemverRange(prov.version, requiredRange)) {
        moduleIssues.push(
          `Contract "${contract}" v${prov.version} does not satisfy ${requiredRange}`
        );
      }
    }
    const ok = moduleIssues.length === 0;
    if (!ok) compatible = false;
    const uiRelease = resolveUiRelease(m.uiVersion);
    checks.push({
      moduleType: m.moduleType,
      displayName: m.displayName,
      moduleVersion: m.moduleVersion,
      uiVersion: m.uiVersion ?? null,
      uiCodename: uiRelease?.codename ?? null,
      dbSchemaVersion: m.dbSchemaVersion,
      minSupportedDbSchemaVersion: m.minSupportedDbSchemaVersion,
      provides: m.provides || {},
      requires: m.requires || {},
      status: ok ? 'compatible' : 'incompatible',
      issues: moduleIssues,
    });
  }

  return {
    compatible,
    appVersion: APP_VERSION,
    uiVersion: CURRENT_UI_RELEASE.version,
    uiCodename: CURRENT_UI_RELEASE.codename,
    uiReleases: Object.values(UI_RELEASES),
    archiveFormatVersion: ARCHIVE_FORMAT_VERSION,
    changePackageFormatVersion: CHANGE_PACKAGE_FORMAT_VERSION,
    supportedLedgerEventVersions: [...SUPPORTED_LEDGER_EVENT_VERSIONS],
    checks,
  };
}
