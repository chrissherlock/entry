/**
 * Entry.ERP Single-Origin Portal & Navigation Shell (ADR-0004).
 *
 * Provides:
 * - GET /erp                  -> Entry.ERP App Launcher Portal
 * - GET /api/v1/erp/apps      -> Machine-readable app registry
 * - /erp-shared/*             -> Shared UI chrome (app switcher)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHELL_PUBLIC_DIR = path.resolve(__dirname, 'public');
const SHARED_UI_DIR = path.resolve(__dirname, '..', '..', 'packages', 'shared-ui');

export const DEFAULT_ERP_APPS = Object.freeze([
  {
    key: 'entry',
    name: 'Entry.Books',
    subtitle: 'Double-Entry Bookkeeping, Ledgers, Tax & Financial Reporting',
    path: '/',
    category: 'financial_core',
    status: 'active',
    storageMode: 'entry-system-db',
  },
  {
    key: 'leases',
    name: 'Entry.Lease',
    subtitle: 'Commercial, Equipment & Salary-Packaged Novated Leasing (AASB 16 / ASC 842)',
    path: '/leasing',
    legacyCompatibilityPath: '/leases',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'loans',
    name: 'Entry.Loan',
    subtitle: 'Home Loan & Offset Daily Interest Audit',
    path: '/loans',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'stock',
    name: 'Entry.Stock',
    subtitle: 'Perpetual Inventory, FIFO & Weighted-Average Costing',
    path: '/stock',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'payroll',
    name: 'Entry.Pay',
    subtitle: 'Payroll Register, Deductions & Pay Runs',
    path: '/payroll',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
]);

export function createErpShellRouter({
  express,
  apps = DEFAULT_ERP_APPS,
  resolveUser = null,
  resolveErpContext = null,
  canAccessApp = null,
  isModuleEnabled = null,
} = {}) {
  const router = express.Router();

  router.use('/erp-shared', express.static(SHARED_UI_DIR));

  router.get('/erp', (_req, res) => {
    res.sendFile(path.join(SHELL_PUBLIC_DIR, 'portal.html'));
  });

  router.get('/books', (_req, res) => {
    res.redirect(302, '/');
  });

  router.get('/api/v1/erp/apps', (req, res) => {
    const user = typeof resolveUser === 'function' ? resolveUser(req) : null;
    const erpCtx = typeof resolveErpContext === 'function' ? resolveErpContext(req, user) : null;
    const enabledApps = apps.filter((app) => {
      if (app.key === 'entry') return true;
      if (typeof isModuleEnabled === 'function') {
        return Boolean(isModuleEnabled(req, app.key));
      }
      return true;
    });
    const annotated = enabledApps.map((app) => {
      const modKey = app.key === 'entry' ? 'books' : app.key;
      const grant = erpCtx?.grants?.modules?.[modKey] || null;
      return {
        ...app,
        moduleGuid: grant?.moduleGuid || '',
        allowed: user && typeof canAccessApp === 'function'
          ? Boolean(canAccessApp(user, app.key, req))
          : true,
        operationalRole: grant?.operationalRole || (user ? 'operator' : 'none'),
        isModuleAdmin: Boolean(grant?.isModuleAdmin),
      };
    });
    res.json({
      suite: 'Entry.ERP',
      erpGuid: erpCtx?.erpGuid || '',
      erpName: erpCtx?.erpName || '',
      isErpAdmin: Boolean(erpCtx?.grants?.isErpAdmin),
      activeDuty: user?.activeDuty || 'operator',
      financialAuthority: 'Entry (/api/v1)',
      authenticated: Boolean(user),
      apps: annotated,
    });
  });

  return router;
}
