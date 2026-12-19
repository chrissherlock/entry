/**
 * Express router for multi-database catalog administration, environment pipelines,
 * signed change packages, database backup/restore, and tutorial provisioning.
 */

import { buildSafeContentDisposition } from '../security/file-hardening.js';
import { evaluateCompatibilityMatrix } from '../models/shared/compatibility.js';
import {
  doesSystemMatchTutorial,
  getTutorialSystemSpec,
} from '../models/tutorials/tutorial-mazo.js';

export function createCatalogRouter(deps) {
  const {
    express,
    isMultiDb,
    catalog,
    auth,
    tutorial,
    requireCatalogAuth,
    requireCatalogInventoryAuth,
    clearSessionCookie,
    LedgerError,
    DEFAULT_ACCOUNTS,
    MAZO_ACCOUNTS,
    MAZO_FISCAL_YEAR_START,
    MAZO_FISCAL_YEAR_END,
  } = deps;
  const router = express.Router();

  // Bind request metadata to every catalog audit event, including calls made by
  // existing catalog model methods. AsyncLocalStorage keeps concurrent requests
  // isolated without mutable process-wide actor state.
  router.use((req, res, next) => {
    const context = {
      requestId: req.requestId || req.headers['x-request-id'] || '',
      sourceIp: req.ip || req.socket?.remoteAddress || '',
      userAgent: req.headers['user-agent'] || '',
      authMethod: req.sessionMode === 'catalog-token' ? 'catalog-bearer' :
        req.catalogUser ? 'catalog-session' :
          req.sessionMode === 'token' ? 'tenant-bearer' : 'unknown',
    };
    catalog.withCatalogAuditContext(context, () => {
      res.once('finish', () => {
        try {
          const routePath = String(req.route?.path || req.path || '').slice(0, 240);
          const action = routePath.includes('database-inventory') ? 'catalog.inventory_read' :
            routePath.includes('audit-events') ? 'catalog.audit_events_access' :
              routePath.includes('read-tokens') ? 'catalog.read_tokens_access' :
                req.method === 'GET' ? 'catalog.resource_read' : 'catalog.resource_mutation';
          const outcome = res.statusCode === 401 || res.statusCode === 403 ? 'denied' :
            res.statusCode >= 500 ? 'failure' : 'success';
          catalog.recordCatalogAuditEvent({
            actorId: req.catalogUser?.id ? String(req.catalogUser.id) :
              req.catalogReadToken?.id ? String(req.catalogReadToken.id) : '',
            actor: req.catalogUser?.username ? `catalog-admin:${req.catalogUser.username}` :
              req.catalogReadToken?.id ? `catalog-token:${req.catalogReadToken.id}` :
                req.user?.username ? `erp-user:${req.user.username}` : 'anonymous',
            authMethod: context.authMethod,
            action,
            targetType: 'catalog-api-route',
            targetId: routePath,
            outcome,
            reasonCode: outcome === 'denied' ? 'AUTHORIZATION_DENIED' :
              outcome === 'failure' ? 'HTTP_SERVER_ERROR' : '',
            requestId: context.requestId,
            sourceIp: context.sourceIp,
            userAgent: context.userAgent,
            details: { method: req.method, statusCode: res.statusCode },
          });
        } catch {
          // Response completion must not be destabilised by audit instrumentation.
        }
      });
      next();
    });
  });

  router.get('/catalog/defaults', requireCatalogAuth, (_req, res) => {
    res.json({
      defaultAccounts: DEFAULT_ACCOUNTS.map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        isSystem: Boolean(a.isSystem),
      })),
      settings: catalog.getCatalogSettings(),
    });
  });

  router.get('/catalog/database-inventory', requireCatalogInventoryAuth, (req, res) => {
    const inventory = catalog.listCatalogDatabaseInventory({
      search: req.query.search,
      environment: req.query.environment,
      archived: req.query.archived,
    });
    catalog.recordCatalogInventoryAccess({
      allowed: true,
      credentialId: req.catalogReadToken?.id ?? null,
      actor: req.catalogReadToken ? `token:${req.catalogReadToken.id}` :
        `catalog-admin:${req.catalogUser?.username || 'unknown'}`,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(inventory);
  });

  router.get('/catalog/read-tokens', requireCatalogAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ credentials: catalog.listCatalogReadTokens() });
  });

  router.post('/catalog/read-tokens', requireCatalogAuth, (req, res) => {
    const created = catalog.createCatalogReadToken(req.body ?? {}, req.catalogUser);
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(created);
  });

  router.delete('/catalog/read-tokens/:id', requireCatalogAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const credential = catalog.revokeCatalogReadToken(req.params.id, req.catalogUser);
    res.json({ credential });
  });

  router.get('/catalog/audit-events', requireCatalogAuth, (req, res) => {
    catalog.recordCatalogAuditEvent({
      actor: `catalog-admin:${req.catalogUser?.username || 'unknown'}`,
      action: 'catalog.audit_events_read',
      targetType: 'catalog-audit',
      outcome: 'success',
      details: { filters: {
        actor: req.query.actor || '', action: req.query.action || '',
        outcome: req.query.outcome || '', from: req.query.from || '', to: req.query.to || '',
      } },
    });
    try {
      const result = catalog.listCatalogAuditEvents({
        cursor: req.query.cursor, limit: req.query.limit,
        actor: req.query.actor, action: req.query.action, outcome: req.query.outcome,
        from: req.query.from, to: req.query.to,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: error.message, code: 'CATALOG_AUDIT_FILTER_INVALID' });
    }
  });

  router.get('/catalog/audit-events/export', requireCatalogAuth, (req, res) => {
    catalog.recordCatalogAuditEvent({
      actor: `catalog-admin:${req.catalogUser?.username || 'unknown'}`,
      action: 'catalog.audit_events_export',
      targetType: 'catalog-audit',
      outcome: 'success',
      details: { format: 'ndjson' },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', buildSafeContentDisposition('attachment', 'catalog-audit-events.ndjson'));
    let cursor = req.query.cursor || null;
    let exported = 0;
    try {
      do {
        const page = catalog.listCatalogAuditEvents({
          cursor, limit: 500, actor: req.query.actor, action: req.query.action,
          outcome: req.query.outcome, from: req.query.from, to: req.query.to,
        });
        for (const event of page.events) {
          res.write(JSON.stringify(event) + '\\n');
          exported += 1;
        }
        cursor = page.nextCursor;
      } while (cursor && !res.destroyed);
      res.setHeader('X-Exported-Event-Count', String(exported));
      res.end();
    } catch (error) {
      if (!res.headersSent) res.status(400).json({ error: error.message, code: 'CATALOG_AUDIT_EXPORT_INVALID' });
      else res.destroy(error);
    }
  });

  router.get('/catalog/audit-events/integrity', requireCatalogAuth, (req, res) => {
    catalog.recordCatalogAuditEvent({
      actor: `catalog-admin:${req.catalogUser?.username || 'unknown'}`,
      action: 'catalog.audit_integrity_check',
      targetType: 'catalog-audit',
      outcome: 'success',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(catalog.verifyCatalogAuditChain());
  });

  router.get('/catalog/systems', requireCatalogAuth, (_req, res) => {
    res.json({
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      defaultSystemId: catalog.getDefaultSystemId(),
      pipelines: catalog.listPipelines(),
      changePackages: catalog.listChangePackages(),
      promotionHistory: catalog.listPromotionHistory({ limit: 50 }),
      settings: catalog.getCatalogSettings(),
      admins: catalog.listCatalogAdmins(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/systems', requireCatalogAuth, (req, res) => {
    const created = catalog.createSystem(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      system: created,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/systems/:id/modules', requireCatalogAuth, (req, res) => {
    const inspection = catalog.inspectErpModuleDatabases(req.params.id);
    res.json(inspection);
  });

  router.patch('/catalog/systems/:id/modules', requireCatalogAuth, (req, res) => {
    const system = catalog.setSystemModules(
      req.params.id,
      req.body?.enabledModules ?? [],
      req.catalogUser.username
    );
    const inspection = catalog.inspectErpModuleDatabases(system.id);
    res.json({
      system,
      ...inspection,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/systems/:id/modules/provision', requireCatalogAuth, (req, res) => {
    const inspection = catalog.provisionErpModules(
      req.params.id,
      Array.isArray(req.body?.moduleTypes) ? req.body.moduleTypes : null,
      req.catalogUser.username
    );
    res.status(201).json({
      ...inspection,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/diagnostics', requireCatalogAuth, (req, res) => {
    const settings = catalog.getCatalogSettings();
    const searchRequestId = String(req.query.requestId || '').trim();
    const recentErrors =
      typeof deps.systemLogger?.getRecentErrors === 'function'
        ? deps.systemLogger.getRecentErrors()
        : [];
    const filteredErrors = searchRequestId
      ? recentErrors.filter((e) => String(e.requestId || '').includes(searchRequestId))
      : recentErrors;
    res.json({
      service: 'Entry.ERP Catalog',
      debugLogging: Boolean(settings.debugLogging),
      disableTutorialAccountLockout: Boolean(settings.disableTutorialAccountLockout),
      logLocations: {
        errorLog: '~/Library/Logs/entry.err.log',
        outputLog: '~/Library/Logs/entry.out.log',
      },
      compatibility: evaluateCompatibilityMatrix(),
      modules: [
        { key: 'entry', name: 'Entry.Books', healthPath: '/readyz', status: 'ok' },
        { key: 'leases', name: 'Entry.Lease', healthPath: '/leases/health', status: 'ok' },
        { key: 'loans', name: 'Entry.Loan', healthPath: '/loans/health', status: 'ok' },
        { key: 'stock', name: 'Entry.Stock', healthPath: '/stock/health', status: 'ok' },
        { key: 'payroll', name: 'Entry.Pay', healthPath: '/payroll/health', status: 'ok' },
      ],
      recentErrors: filteredErrors.slice(0, 50),
    });
  });

  router.patch('/catalog/systems/:id/archive', requireCatalogAuth, (req, res) => {
    const updated = catalog.setSystemArchived(
      req.params.id,
      Boolean(req.body?.isArchived),
      req.catalogUser.username
    );
    res.json({
      system: updated,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.patch('/catalog/systems/:id/tutorial', requireCatalogAuth, (req, res) => {
    const updated = catalog.setSystemTutorial(
      req.params.id,
      Boolean(req.body?.isTutorial),
      req.catalogUser.username
    );
    res.json({
      system: updated,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.patch('/catalog/systems/:id/environment', requireCatalogAuth, (req, res) => {
    const updated = catalog.setSystemEnvironment(
      req.params.id,
      req.body?.environment,
      req.catalogUser.username
    );
    res.json({
      system: updated,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      pipelines: catalog.listPipelines(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.patch('/catalog/systems/:id/pipeline', requireCatalogAuth, (req, res) => {
    const updated = catalog.setSystemPipeline(
      req.params.id,
      req.body?.pipelineId ?? null,
      req.catalogUser.username
    );
    res.json({
      system: updated,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      pipelines: catalog.listPipelines(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.patch('/catalog/default-system', requireCatalogAuth, (req, res) => {
    const defaultSystemId = catalog.setDefaultSystem(
      req.body?.systemId ?? null,
      req.catalogUser.username
    );
    res.json({
      defaultSystemId,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/systems/:id/users', requireCatalogAuth, (req, res) => {
    const users = catalog.listSystemUsers(req.params.id);
    res.json({ users });
  });

  router.post('/catalog/systems/:id/clone', requireCatalogAuth, (req, res) => {
    const result = catalog.cloneSystem(req.params.id, req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      ...result,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      pipelines: catalog.listPipelines(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/pipelines', requireCatalogAuth, (_req, res) => {
    res.json({ pipelines: catalog.listPipelines() });
  });

  router.post('/catalog/pipelines', requireCatalogAuth, (req, res) => {
    const pipeline = catalog.createPipeline(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      pipeline,
      pipelines: catalog.listPipelines(),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/pipelines/provision', requireCatalogAuth, (req, res) => {
    const result = catalog.provisionPipeline(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      ...result,
      pipelines: catalog.listPipelines(),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.delete('/catalog/pipelines/:id', requireCatalogAuth, (req, res) => {
    const result = catalog.deletePipeline(req.params.id, req.catalogUser.username);
    res.json({
      ...result,
      pipelines: catalog.listPipelines(),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/packages', requireCatalogAuth, (req, res) => {
    res.json({
      changePackages: catalog.listChangePackages({
        pipelineId: req.query.pipelineId ? Number(req.query.pipelineId) : null,
      }),
    });
  });

  router.post('/catalog/packages', requireCatalogAuth, (req, res) => {
    const pkg = catalog.createChangePackage(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      package: pkg,
      changePackages: catalog.listChangePackages(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/packages/:id/export', requireCatalogAuth, (req, res) => {
    const exported = catalog.exportChangePackage(req.params.id);
    const safeVer = String(exported.version || 'pkg').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', buildSafeContentDisposition(`entry-package-${safeVer}.entrypkg.json`, 'attachment'));
    res.send(JSON.stringify(exported, null, 2));
  });

  router.post('/catalog/packages/import', requireCatalogAuth, (req, res) => {
    const pkg = catalog.importChangePackage(
      req.body?.package || req.body,
      {
        pipelineId: req.body?.pipelineId ?? null,
        verifySignature: req.body?.verifySignature !== false,
      },
      req.catalogUser.username
    );
    res.status(201).json({
      package: pkg,
      changePackages: catalog.listChangePackages(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/packages/:id/diff', requireCatalogAuth, (req, res) => {
    const preview = catalog.previewChangePackageDiff(req.params.id, req.query.targetSystemId);
    res.json(preview);
  });

  router.post('/catalog/packages/:id/verify-test', requireCatalogAuth, (req, res) => {
    const pkg = catalog.verifyChangePackageInTest(req.params.id, req.catalogUser.username);
    res.json({
      package: pkg,
      changePackages: catalog.listChangePackages(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/packages/:id/promote', requireCatalogAuth, (req, res) => {
    const result = catalog.applyChangePackageToStage(
      req.params.id,
      req.body?.targetSystemId,
      req.catalogUser.username
    );
    res.json({
      ...result,
      changePackages: catalog.listChangePackages(),
      promotionHistory: catalog.listPromotionHistory({ limit: 50 }),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/promotions', requireCatalogAuth, (req, res) => {
    res.json({
      promotionHistory: catalog.listPromotionHistory({
        pipelineId: req.query.pipelineId ? Number(req.query.pipelineId) : null,
        limit: Number(req.query.limit || 50),
      }),
    });
  });

  router.delete('/catalog/systems/:id', requireCatalogAuth, (req, res) => {
    const deleted = catalog.deleteSystem(req.params.id, req.catalogUser.username);
    res.json({
      ...deleted,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/systems/:id/backup', requireCatalogAuth, (req, res) => {
    const { filename, buffer } = catalog.backupSystemDatabase(
      req.params.id,
      req.catalogUser.username
    );
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', buildSafeContentDisposition(filename, 'attachment'));
    res.send(buffer);
  });

  router.post(
    '/catalog/systems/restore',
    requireCatalogAuth,
    express.raw({ type: '*/*', limit: '100mb' }),
    (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        throw new LedgerError('Upload a valid .zip backup file.', 400);
      }
      const nameOverride = typeof req.query.name === 'string' ? req.query.name : '';
      const overwriteSystemId =
        typeof req.query.overwriteSystemId === 'string' && req.query.overwriteSystemId.trim()
          ? Number(req.query.overwriteSystemId)
          : null;
      const result = catalog.restoreSystemFromZip(
        req.body,
        { nameOverride, overwriteSystemId },
        req.catalogUser.username
      );
      res.status(201).json({
        ok: true,
        ...result,
        systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      });
    }
  );

  router.get('/catalog/settings', requireCatalogAuth, (_req, res) => {
    res.json({ settings: catalog.getCatalogSettings() });
  });

  router.patch('/catalog/settings', requireCatalogAuth, (req, res) => {
    const settings = catalog.updateCatalogSettings(req.body ?? {}, req.catalogUser.username);
    res.json({
      settings,
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.get('/catalog/admins', requireCatalogAuth, (_req, res) => {
    res.json({ admins: catalog.listCatalogAdmins() });
  });

  router.post('/catalog/admins', requireCatalogAuth, (req, res) => {
    const admin = catalog.createCatalogAdmin(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      admin,
      admins: catalog.listCatalogAdmins(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.patch('/catalog/admins/:id', requireCatalogAuth, (req, res) => {
    const body = req.body ?? {};
    const hasProfileUpdates =
      body.username !== undefined ||
      body.displayName !== undefined ||
      (body.password !== undefined && body.password !== '');
    const admin = hasProfileUpdates
      ? catalog.updateCatalogAdmin(
          req.params.id,
          body,
          req.catalogUser.id,
          req.catalogUser.username,
          req.rawSessionToken
        )
      : catalog.setCatalogAdminDisabled(
          req.params.id,
          Boolean(body.isDisabled),
          req.catalogUser.id,
          req.catalogUser.username
        );
    res.json({
      admin,
      ...(Number(admin.id) === Number(req.catalogUser.id) ? { user: admin } : {}),
      admins: catalog.listCatalogAdmins(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/me/password', requireCatalogAuth, (req, res) => {
    const user = catalog.changeCatalogAdminPassword(
      req.catalogUser.id,
      req.body ?? {},
      req.rawSessionToken
    );
    res.json({
      ok: true,
      user,
      admins: catalog.listCatalogAdmins(),
      auditLogs: catalog.listCatalogAuditLogs(50),
    });
  });

  router.post('/catalog/tutorial/provision', requireCatalogAuth, (req, res) => {
    const requestedTutorialId = String(req.body?.tutorialId || '').trim();
    const spec = getTutorialSystemSpec(requestedTutorialId);
    if (!spec) {
      throw new LedgerError(`Tutorial "${requestedTutorialId}" was not found.`, 404);
    }
    const cur = spec.curriculum;
    const adminUsername =
      String(req.body?.adminUsername || spec.defaultAdminUsername || 'admin').trim() ||
      spec.defaultAdminUsername ||
      'admin';
    const adminPassword = String(req.body?.adminPassword || '').trim();
    const givenName =
      String(req.body?.givenName || spec.defaultAdminGivenName || adminUsername).trim() ||
      spec.defaultAdminGivenName ||
      adminUsername;
    const familyName =
      req.body?.familyName !== undefined
        ? String(req.body.familyName || '').trim()
        : spec.defaultAdminFamilyName || '';
    const adminRole = String(req.body?.adminRole || 'admin').trim() || 'admin';

    let sys =
      catalog.getSystemBySlug(spec.systemSlug) ||
      catalog
        .listSystems({ includeArchived: true })
        .find((s) => doesSystemMatchTutorial(s, spec)) ||
      null;
    let created = false;
    if (!sys) {
      sys = catalog.createSystem(
        {
          name: spec.systemName,
          currency: spec.currency || 'AUD',
          fiscalYearStart: spec.fiscalYearStart || MAZO_FISCAL_YEAR_START,
          fiscalYearEnd: spec.fiscalYearEnd || MAZO_FISCAL_YEAR_END,
          accountingMethod: 'accrual',
          description: `Interactive 12-Month Accounting Tutorial — ${spec.title}`,
          accounts: cur.accounts || MAZO_ACCOUNTS,
          initialAdmin: adminPassword
            ? { username: adminUsername, password: adminPassword, givenName, familyName, adminRole }
            : null,
          isTutorial: true,
        },
        req.catalogUser.username
      );
      created = true;
    } else if (sys.isArchived) {
      sys = catalog.setSystemArchived(sys.id, false, req.catalogUser.username);
    }
    const ctx = catalog.getSystemContext(sys.slug);
    const adminUser =
      ctx.auth.listUsers().find((u) => u.hasAdminDuty || u.role === 'admin') ||
      ctx.auth.listUsers()[0];
    ctx.tutorial.startOrResume(adminUser, spec.id);

    res.json({
      ok: true,
      created,
      tutorialId: spec.id,
      adminUsername: adminUser?.username || adminUsername,
      system: sys,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
    });
  });

  router.post('/catalog/tutorial/reset', (req, res) => {
    if (!isMultiDb) {
      throw new LedgerError('Tutorial database factory reset requires Database-Per-System mode.', 400);
    }
    const isCatAdmin = req.sessionMode === 'catalog' && Boolean(req.catalogUser);
    const activeSys = req.system || req.activeSystem || null;
    const isTutUser =
      req.sessionMode === 'system' &&
      Boolean(req.user) &&
      Boolean(
        activeSys?.isTutorial ||
          activeSys?.slug === 'tutorial-mazo-resells' ||
          /mazo\s*resells/i.test(String(activeSys?.name || ''))
      );
    if (!isCatAdmin && !isTutUser) {
      throw new LedgerError(
        'Sign in as Catalog Administrator or inside the Tutorial database to reset the tutorial system.',
        403
      );
    }
    const actorName = isCatAdmin ? req.catalogUser.username : req.user.username;
    const result = catalog.resetTutorialSystems(actorName, {
      systemId: req.body?.systemId ?? null,
    });
    const shouldSignOut = isTutUser || req.body?.signOut === true;
    if (shouldSignOut) {
      if (isCatAdmin && req.rawSessionToken) {
        catalog.logoutCatalogAdmin(req.rawSessionToken);
      }
      clearSessionCookie(req, res);
    }
    res.json({
      ...result,
      signedOut: shouldSignOut,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
    });
  });

  return router;
}
