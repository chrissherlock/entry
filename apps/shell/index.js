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
    name: 'Entry',
    subtitle: 'Financial System of Record (GL, AR/AP, Tax, Periods, Reporting)',
    path: '/',
    category: 'financial_core',
    status: 'active',
    storageMode: 'entry-system-db',
  },
  {
    key: 'leases',
    name: 'Entry.Lease',
    subtitle: 'Salary-Packaged Novated Leases, Fleet & Tax Savings',
    path: '/leases',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'loans',
    name: 'Entry.Loan',
    subtitle: 'Home Loan & Offset Daily Interest Audit (extraction planned)',
    path: '/#operations',
    category: 'operational_app',
    status: 'planned_extraction',
    storageMode: 'legacy-in-entry',
  },
  {
    key: 'stock',
    name: 'Entry.Stock',
    subtitle: 'Multi-Location Inventory, UoM & Batch/Lot Tracking (extraction planned)',
    path: '/#operations',
    category: 'operational_app',
    status: 'planned_extraction',
    storageMode: 'legacy-in-entry',
  },
  {
    key: 'payroll',
    name: 'Entry.Pay',
    subtitle: 'Payroll Register, Deductions & Pay Runs (extraction planned)',
    path: '/#operations',
    category: 'operational_app',
    status: 'planned_extraction',
    storageMode: 'legacy-in-entry',
  },
]);

export function createErpShellRouter({ express, apps = DEFAULT_ERP_APPS } = {}) {
  const router = express.Router();

  router.use('/erp-shared', express.static(SHARED_UI_DIR));

  router.get('/erp', (_req, res) => {
    res.sendFile(path.join(SHELL_PUBLIC_DIR, 'portal.html'));
  });

  router.get('/books', (_req, res) => {
    res.redirect(302, '/');
  });

  router.get('/api/v1/erp/apps', (_req, res) => {
    res.json({
      suite: 'Entry.ERP',
      financialAuthority: 'Entry (/api/v1)',
      apps,
    });
  });

  return router;
}
