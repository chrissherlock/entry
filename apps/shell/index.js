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
import { CANONICAL_MODULE_REGISTRY } from '../../src/models/shared/module-registry.js';
import {
  CURRENT_UI_RELEASE,
  UI_RELEASES,
  resolveUiRelease,
} from '../../src/models/shared/compatibility.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHELL_PUBLIC_DIR = path.resolve(__dirname, 'public');
const SHARED_UI_DIR = path.resolve(__dirname, '..', '..', 'packages', 'shared-ui');

export const DEFAULT_ERP_APPS = Object.freeze(
  Object.values(CANONICAL_MODULE_REGISTRY)
    .filter((module) => module.shell)
    .sort((a, b) => a.shell.order - b.shell.order)
    .map((module) => Object.freeze({
      key: module.shell.key,
      name: module.shell.name || module.displayName,
      subtitle: module.shell.subtitle,
      path: module.shell.path,
      ...(module.shell.legacyCompatibilityPath
        ? { legacyCompatibilityPath: module.shell.legacyCompatibilityPath }
        : {}),
      category: module.shell.category,
      status: module.availabilityStatus === 'mounted' ? 'active' : 'planned',
      storageMode: module.shell.storageMode,
    }))
);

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
  router.use('/v2', express.static(path.join(SHELL_PUBLIC_DIR, 'v2')));

  router.get('/v2', (_req, res) => {
    res.sendFile(path.join(SHELL_PUBLIC_DIR, 'v2', 'index.html'));
  });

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
    const uiRel = resolveUiRelease(prefs.uiVersion) || CURRENT_UI_RELEASE;
    const templateKey = prefs.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'PERSONAL' : 'BUSINESS';
    res.json({
      uiProfile: nav.uiProfile,
      showAccountingDetails: nav.showAccountingDetails,
      uiVersion: uiRel.version,
      uiCodename: uiRel.codename,
      supportedUiReleases: Object.values(UI_RELEASES),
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
          uiVersion: body.uiVersion,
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
        let nextUiVersion = current.uiVersion || CURRENT_UI_RELEASE.version;
        if (body.uiVersion !== undefined) {
          const trimmedVer = String(body.uiVersion).trim();
          if (!UI_RELEASES[trimmedVer]) {
            return res.status(400).json({
              error: `Invalid uiVersion "${body.uiVersion}". Supported UI releases: ${Object.keys(UI_RELEASES).join(', ')}.`,
              code: 'INVALID_UI_VERSION',
            });
          }
          nextUiVersion = UI_RELEASES[trimmedVer].version;
        }
        const nextShowDetails =
          body.showAccountingDetails !== undefined
            ? Boolean(body.showAccountingDetails)
            : body.uiProfile !== undefined
              ? nextProfile === 'FULL_ACCOUNTING'
              : current.showAccountingDetails;
        const nextPrefs = {
          uiProfile: nextProfile,
          showAccountingDetails: nextShowDetails,
          uiVersion: nextUiVersion,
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
    const uiRel = resolveUiRelease(savedPrefs.uiVersion) || CURRENT_UI_RELEASE;
    const templateKey = savedPrefs.uiProfile === 'SIMPLIFIED_PERSONAL' ? 'PERSONAL' : 'BUSINESS';
    return res.json({
      uiProfile: nav.uiProfile,
      showAccountingDetails: nav.showAccountingDetails,
      uiVersion: uiRel.version,
      uiCodename: uiRel.codename,
      supportedUiReleases: Object.values(UI_RELEASES),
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
