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
import {
  STARTER_CATALOG_TEMPLATES,
  buildShellNavigationModel,
} from '../../packages/shared-ui/dual-ui-profile.js';
import { UI_PROFILES } from '../../src/models/shared/book-context-policy.js';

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
  {
    key: 'treasury',
    name: 'Entry.Treasury',
    subtitle: 'Value-Dated Cash Balances, 100% Mortgage Offset Feed & Sinking Funds',
    path: '/treasury',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'payables',
    name: 'Entry.Payables',
    subtitle: 'Supplier Master, Purchase Orders, 3-Way Matching & Payment Batches',
    path: '/payables',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'receivables',
    name: 'Entry.Receivables',
    subtitle: 'Customer Credit, Invoicing, Cash Application & Collections',
    path: '/receivables',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'tax',
    name: 'Entry.Tax',
    subtitle: 'Redraw Interest Deductibility, Tax Periods & Accountant Review Packs',
    path: '/tax',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'assets',
    name: 'Entry.Assets',
    subtitle: 'Fixed Asset Register, Straight-Line & Diminishing Value Depreciation',
    path: '/assets',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'projects',
    name: 'Entry.Projects',
    subtitle: 'WBS Job Costing, AASB 138 CapEx Gates, EVM & PoC WIP',
    path: '/projects',
    category: 'operational_app',
    status: 'active',
    storageMode: 'isolated-sqlite-db',
  },
  {
    key: 'investments',
    name: 'Entry.Investments',
    subtitle: 'Core Equities, ETFs, BigInt Tax Lots & FIFO Capital Gains',
    path: '/investments',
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
  resolveUiPreferences = null,
  saveUiPreferences = null,
} = {}) {
  const router = express.Router();
  const uiPrefsByKey = new Map();

  function prefKeyFor(req, user, erpCtx) {
    return `${erpCtx?.erpGuid || 'default'}:${user?.id || user?.username || 'anon'}`;
  }

  function getUiPrefs(req, user, erpCtx) {
    if (typeof resolveUiPreferences === 'function') {
      const resolved = resolveUiPreferences(req, user, erpCtx);
      if (resolved) return resolved;
    }
    const stored = uiPrefsByKey.get(prefKeyFor(req, user, erpCtx));
    const systemDefault = { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true };
    if (stored) {
      return {
        ...stored,
        source: 'user_override',
        systemDefault,
      };
    }
    return {
      ...systemDefault,
      source: 'system_default',
      systemDefault,
    };
  }

  router.use('/erp-shared', express.static(SHARED_UI_DIR));

  router.get('/erp', (_req, res) => {
    res.sendFile(path.join(SHELL_PUBLIC_DIR, 'portal.html'));
  });

  router.get('/books', (_req, res) => {
    res.redirect(302, '/');
  });

  router.get('/api/v1/erp/ui-preferences', (req, res) => {
    const user = typeof resolveUser === 'function' ? resolveUser(req) : null;
    const erpCtx = typeof resolveErpContext === 'function' ? resolveErpContext(req, user) : null;
    const prefs = getUiPrefs(req, user, erpCtx);
    const nav = buildShellNavigationModel({ apps: [], uiPreferences: prefs });
    const templateKey = prefs.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'PERSONAL' : 'BUSINESS';
    res.json({
      uiProfile: nav.uiProfile,
      showAccountingDetails: nav.showAccountingDetails,
      shellMode: nav.shellMode,
      source: prefs.source || 'system_default',
      systemDefault: prefs.systemDefault || { uiProfile: nav.uiProfile, showAccountingDetails: nav.showAccountingDetails },
      terminology: nav.terminology,
      starterCatalog: STARTER_CATALOG_TEMPLATES[templateKey],
    });
  });

  router.put('/api/v1/erp/ui-preferences', (req, res) => {
    const user = typeof resolveUser === 'function' ? resolveUser(req) : null;
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const erpCtx = typeof resolveErpContext === 'function' ? resolveErpContext(req, user) : null;
    const body = req.body ?? {};
    const resetToSystemDefault = Boolean(body.resetToSystemDefault);

    let savedPrefs;
    if (typeof saveUiPreferences === 'function') {
      try {
        savedPrefs = saveUiPreferences(req, user, erpCtx, {
          uiProfile: body.uiProfile,
          showAccountingDetails: body.showAccountingDetails,
          resetToSystemDefault,
        });
      } catch (err) {
        return res.status(err.status || 400).json({
          error: err.message || 'Invalid UI preferences.',
          code: err.code || 'INVALID_UI_PROFILE',
        });
      }
    }

    if (!savedPrefs) {
      if (resetToSystemDefault) {
        uiPrefsByKey.delete(prefKeyFor(req, user, erpCtx));
        savedPrefs = getUiPrefs(req, user, erpCtx);
      } else {
        const current = getUiPrefs(req, user, erpCtx);
        const nextProfile = body.uiProfile !== undefined ? String(body.uiProfile).trim().toUpperCase() : current.uiProfile;
        if (!UI_PROFILES.includes(nextProfile)) {
          return res.status(400).json({
            error: `Invalid uiProfile "${body.uiProfile}". Supported profiles: ${UI_PROFILES.join(', ')}.`,
            code: 'INVALID_UI_PROFILE',
          });
        }
        const nextShowDetails =
          body.showAccountingDetails !== undefined
            ? Boolean(body.showAccountingDetails)
            : nextProfile === 'FULL_ACCOUNTING';
        const nextPrefs = {
          uiProfile: nextProfile,
          showAccountingDetails: nextShowDetails,
        };
        uiPrefsByKey.set(prefKeyFor(req, user, erpCtx), nextPrefs);
        savedPrefs = {
          ...nextPrefs,
          source: 'user_override',
          systemDefault: current.systemDefault || { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
        };
      }
    }

    const nav = buildShellNavigationModel({ apps: [], uiPreferences: savedPrefs });
    const templateKey = savedPrefs.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'PERSONAL' : 'BUSINESS';
    return res.json({
      uiProfile: nav.uiProfile,
      showAccountingDetails: nav.showAccountingDetails,
      shellMode: nav.shellMode,
      source: savedPrefs.source || 'user_override',
      systemDefault: savedPrefs.systemDefault || { uiProfile: nav.uiProfile, showAccountingDetails: nav.showAccountingDetails },
      terminology: nav.terminology,
      starterCatalog: STARTER_CATALOG_TEMPLATES[templateKey],
    });
  });

  router.get('/api/v1/erp/apps', (req, res) => {
    const user = typeof resolveUser === 'function' ? resolveUser(req) : null;
    const erpCtx = typeof resolveErpContext === 'function' ? resolveErpContext(req, user) : null;
    const uiPrefs = getUiPrefs(req, user, erpCtx);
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
    const navModel = buildShellNavigationModel({ apps: annotated, uiPreferences: uiPrefs });
    res.json({
      suite: 'Entry.ERP',
      erpGuid: erpCtx?.erpGuid || '',
      erpName: erpCtx?.erpName || '',
      isErpAdmin: Boolean(erpCtx?.grants?.isErpAdmin),
      activeDuty: user?.activeDuty || 'operator',
      financialAuthority: 'Entry (/api/v1)',
      authenticated: Boolean(user),
      uiPreferences: {
        uiProfile: navModel.uiProfile,
        showAccountingDetails: navModel.showAccountingDetails,
        shellMode: navModel.shellMode,
        source: uiPrefs.source || 'system_default',
        systemDefault: uiPrefs.systemDefault || { uiProfile: navModel.uiProfile, showAccountingDetails: navModel.showAccountingDetails },
      },
      terminology: navModel.terminology,
      apps: navModel.apps,
    });
  });

  return router;
}
