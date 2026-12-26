import { createSystemLogger } from '../middleware/logger.js';
import { isDevelopmentWeakPasswordMode } from '../models/auth/password-policy.js';
import { isErpIdentityOpenError } from '../models/erp/erp-db.js';
const authLogger = createSystemLogger({ service: 'entry' });
/**
 * Express router for system/catalog discovery, authentication, session lifecycle,
 * and authenticated user profile, regional, and password settings.
 */

export function createAuthRouter(deps) {
  const {
    express,
    isMultiDb,
    catalog,
    ledger,
    auth,
    audit,
    requireAuth,
    getSessionToken,
    setSessionCookie,
    clearSessionCookie,
    auditListIfAllowed,
    LedgerError,
    parseAndValidateLogoDataUrl,
  } = deps;
  const router = express.Router();

  function recordAndPropagateErpIdentityFailure(req, system, error) {
    if (!isErpIdentityOpenError(error)) return false;
    const tracing = req.app?.locals?.requestTracing;
    tracing?.setContext({
      tenantSlug: system.slug,
      databaseId: system.id,
      module: 'entry.erp',
    });
    tracing?.record('erp.identity.open.rejected', {
      database: 'erp',
      code: String(error?.code || 'ERP_IDENTITY_OPEN_FAILED'),
      statusCode: Number.isInteger(error?.status) ? error.status : 409,
    }, 'warn');
    return true;
  }

  function computeSetupRequired() {
    if (isMultiDb) {
      return typeof catalog?.isSetupRequired === 'function' ? catalog.isSetupRequired() : false;
    }
    return typeof auth?.isSetupRequired === 'function' ? auth.isSetupRequired() : false;
  }

  router.get('/auth/setup-status', (_req, res) => {
    const devMode = isDevelopmentWeakPasswordMode();
    res.json({
      setupRequired: computeSetupRequired(),
      setupTokenRequired: !devMode,
      runtimeMode: devMode ? 'development' : 'production',
      mode: isMultiDb ? 'catalog' : 'system',
    });
  });

  router.post('/auth/setup', (req, res) => {
    const body = req.body ?? {};
    if (isMultiDb) {
      const { user, token } = catalog.completeFirstRunSetup({
        setupToken: body.setupToken,
        username: body.username,
        displayName: body.displayName || [body.givenName, body.familyName].filter(Boolean).join(' '),
        password: body.password,
      });
      setSessionCookie(req, res, `catalog.${token}`);
      res.status(201).json({
        authenticated: true,
        mode: 'catalog',
        setupRequired: false,
        user,
      });
      return;
    }

    const { user, token } = auth.completeFirstRunSetup({
      setupToken: body.setupToken,
      username: body.username,
      givenName: body.givenName,
      familyName: body.familyName,
      displayName: body.displayName,
      email: body.email,
      password: body.password,
      timezone: body.timezone,
    });
    setSessionCookie(req, res, token);
    res.status(201).json({
      authenticated: true,
      mode: 'system',
      setupRequired: false,
      user,
      systemSettings: auth.getSystemSettings(),
    });
  });

  router.get('/auth/systems', (req, res) => {
    const setupRequired = computeSetupRequired();
    if (isMultiDb) {
      const defaultSystemId = catalog.getDefaultSystemId();
      const systems = catalog.listSystems({ includeArchived: false }).map((s) => {
        let hasLogo = false;
        try {
          const ctx = catalog.getSystemContext(s.slug);
          hasLogo = Boolean(ctx?.auth?.getSystemSettings()?.logoDataUrl);
        } catch (error) {
          if (recordAndPropagateErpIdentityFailure(req, s, error)) throw error;
          hasLogo = false;
        }
        return {
          id: s.id,
          slug: s.slug,
          name: s.name,
          currency: s.currency || 'AUD',
          isTutorial: Boolean(s.isTutorial),
          environment: s.environment || 'prod',
          pipelineId: s.pipelineId || null,
          pipelineName: s.pipelineName || '',
          isDefault: Boolean(s.isDefault),
          hasLogo,
        };
      });
      const devMode = isDevelopmentWeakPasswordMode();
      res.json({
        systems,
        defaultSystemId,
        multiDb: true,
        setupRequired,
        setupTokenRequired: !devMode,
        runtimeMode: devMode ? 'development' : 'production',
      });
      return;
    }
    let hasLogo = false;
    try {
      hasLogo = Boolean(auth.getSystemSettings()?.logoDataUrl);
    } catch {
      hasLogo = false;
    }
    const systems = ledger.listLedgers().map((l) => ({
      id: l.id,
      slug: String(l.id),
      name: l.name,
      currency: l.currency || 'AUD',
      hasLogo,
    }));
    const devMode = isDevelopmentWeakPasswordMode();
    res.json({
      systems,
      multiDb: false,
      setupRequired,
      setupTokenRequired: !devMode,
      runtimeMode: devMode ? 'development' : 'production',
    });
  });

  router.get('/auth/systems/:slug/logo', (req, res) => {
    let logoDataUrl = '';
    if (isMultiDb) {
      const sys = catalog.getSystemBySlug(req.params.slug);
      if (!sys || sys.isArchived) {
        res.status(404).end();
        return;
      }
      try {
        const ctx = catalog.getSystemContext(sys.slug);
        logoDataUrl = ctx?.auth?.getSystemSettings()?.logoDataUrl || '';
      } catch (error) {
        if (recordAndPropagateErpIdentityFailure(req, sys, error)) throw error;
        logoDataUrl = '';
      }
    } else {
      try {
        logoDataUrl = auth.getSystemSettings()?.logoDataUrl || '';
      } catch {
        logoDataUrl = '';
      }
    }

    if (!logoDataUrl) {
      res.status(404).end();
      return;
    }
    try {
      const parsed = parseAndValidateLogoDataUrl(logoDataUrl);
      if (!parsed.buffer || !parsed.mimeType) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', parsed.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(parsed.buffer);
    } catch {
      res.status(404).end();
    }
  });

  router.get('/auth/me', (req, res) => {
    if (isMultiDb) {
      if (req.catalogUser) {
        res.json({
          authenticated: true,
          mode: 'catalog',
          multiDb: true,
          user: req.catalogUser,
          system: null,
          systemSettings: catalog.getCatalogSettings(),
        });
        return;
      }
      if (req.user && req.system) {
        res.json({
          authenticated: true,
          mode: 'system',
          multiDb: true,
          user: req.user,
          system: req.system,
          systemSettings: auth.getSystemSettings(),
        });
        return;
      }
      res.json({
        authenticated: false,
        mode: null,
        multiDb: true,
        setupRequired: computeSetupRequired(),
        user: null,
        system: null,
        systemSettings: null,
      });
      return;
    }
    const token = getSessionToken(req);
    const user = auth.getSessionUser(token);
    res.json({
      authenticated: Boolean(user),
      mode: user ? 'system' : null,
      multiDb: false,
      setupRequired: computeSetupRequired(),
      user,
      system: null,
      systemSettings: user ? auth.getSystemSettings() : null,
    });
  });

  router.post('/auth/login', (req, res) => {
    if (computeSetupRequired()) {
      throw new LedgerError(
        'Initial administrator setup is required before signing in. Complete first-run setup first.',
        403
      );
    }
    /* direct-login-failure-log */
    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400) {
        console.error(JSON.stringify({
          timestamp: new Date().toISOString(),
          event: 'auth.login.failed',
          status: res.statusCode,
          username: req.body?.username ?? null,
          reason: body?.error || body?.message || body?.reason || body || null,
        }));
      }
      return origJson(body);
    };
    const body = req.body ?? {};
    if (isMultiDb) {
      if (body.mode === 'catalog') {
        const { user, token } = catalog.loginCatalogAdmin(body);
        setSessionCookie(req, res, `catalog.${token}`);
        res.json({ mode: 'catalog', user });
        return;
      }

      // Resolve target ERP system by slug or ID (or first active system)
      let targetSys = null;
      if (body.systemSlug) {
        targetSys = catalog.getSystemBySlug(body.systemSlug);
      } else if (body.ledgerId !== undefined && body.ledgerId !== null && body.ledgerId !== '') {
        targetSys = catalog.getSystemById(body.ledgerId) || catalog.getSystemBySlug(body.ledgerId);
      } else {
        targetSys = catalog.listSystems({ includeArchived: false })[0] || null;
      }
      if (!targetSys || targetSys.isArchived) {
        throw new LedgerError('Selected bookkeeping system is unavailable or archived.', 404);
      }
      const ctx = catalog.getSystemContext(targetSys.slug);
      const { user, token } = ctx.auth.login({
        username: body.username,
        password: body.password,
        duty: body.duty,
      });
      const activeLedger = ctx.ledger.resolveLedger(undefined);
      setSessionCookie(req, res, `sys.${targetSys.slug}.${token}`);
      res.json({
        mode: 'system',
        user,
        system: targetSys,
        systemSettings: ctx.auth.getSystemSettings(),
        activeLedgerId: activeLedger.id,
      });
      return;
    }

    const { user, activeLedgerId, token } = auth.login(body);
    setSessionCookie(req, res, token);
    res.json({ mode: 'system', user, systemSettings: auth.getSystemSettings(), activeLedgerId });
  });

  router.post('/auth/logout', (req, res) => {
    if (isMultiDb) {
      if (req.sessionMode === 'catalog' && req.rawSessionToken) {
        catalog.logoutCatalogAdmin(req.rawSessionToken);
      } else if (req.sessionMode === 'system' && req.ctx && req.rawSessionToken) {
        req.ctx.auth.logout(req.rawSessionToken);
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
      return;
    }
    const token = getSessionToken(req);
    if (token) {
      auth.logout(token);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.patch('/auth/me/regional', requireAuth, (req, res) => {
    const { user, changes } = auth.updateUserRegionalSettingsWithDiff(req.user.id, req.body ?? {});

    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'user.regional_update',
        targetType: 'user',
        targetId: user.id,
        targetLabel: `${user.formattedName} (${user.username})`,
        details: changes,
      });
    }

    res.json({
      user,
      systemSettings: auth.getSystemSettings(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.patch('/auth/me/profile', requireAuth, (req, res) => {
    const { user, changes } = auth.updateMyProfileWithDiff(req.user.id, req.body ?? {});

    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'user.profile_update',
        targetType: 'user',
        targetId: user.id,
        targetLabel: `${user.formattedName} (${user.username})`,
        details: changes,
      });
    }

    res.json({
      user,
      ...auditListIfAllowed(req.user),
    });
  });

  router.post('/auth/me/password', requireAuth, (req, res) => {
    const result = auth.changeMyPassword(
      req.user.id,
      { ...(req.body ?? {}), duty: req.user.activeDuty },
      getSessionToken(req)
    );

    audit.record({
      actor: req.user,
      action: 'user.password_change',
      targetType: 'user',
      targetId: result.user.id,
      targetLabel: `${result.user.formattedName} (${result.user.username})`,
      details: {
        passwordChanged: true,
        selfService: true,
        clearedDefaultPassword: result.clearedDefaultPassword,
        otherSessionsRevoked: result.otherSessionsRevoked,
      },
    });

    res.json({
      ok: result.ok,
      user: result.user,
      ...auditListIfAllowed(req.user),
    });
  });

  return router;
}
