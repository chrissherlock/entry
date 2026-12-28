/**
 * Express router for multi-database catalog administration, environment pipelines,
 * signed change packages, database backup/restore, and tutorial provisioning.
 */

import crypto from 'node:crypto';
import { once } from 'node:events';
import { buildSafeContentDisposition } from '../security/file-hardening.js';
import { DIAGNOSTIC_MODULES, evaluateCompatibilityMatrix } from '../models/shared/compatibility.js';
import {
  doesSystemMatchTutorial,
  getTutorialSystemSpec,
} from '../models/tutorials/tutorial-mazo.js';

export function classifyCatalogHttpOutcome(statusCode) {
  const code = Number(statusCode) || 0;
  if (code === 401 || code === 403) {
    return { outcome: 'denied', reasonCode: 'AUTHORIZATION_DENIED' };
  }
  if (code >= 500) {
    return { outcome: 'failure', reasonCode: 'HTTP_SERVER_ERROR' };
  }
  if (code >= 400) {
    return { outcome: 'failure', reasonCode: 'HTTP_CLIENT_ERROR' };
  }
  return { outcome: 'success', reasonCode: '' };
}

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

  router.use((req, res, next) => {
    if (!catalog?.withCatalogAuditContext) {
      next();
      return;
    }
    const context = {
      actorId: req.catalogUser?.id ? String(req.catalogUser.id) :
        req.catalogReadToken?.id ? String(req.catalogReadToken.id) : '',
      requestId: req.requestId || req.headers['x-request-id'] || '',
      sourceIp: req.ip || req.socket?.remoteAddress || '',
      userAgent: req.headers['user-agent'] || '',
      authMethod: req.sessionMode === 'catalog-token' ? 'catalog-bearer' :
        req.catalogUser ? 'catalog-session' :
          req.sessionMode === 'token' ? 'tenant-bearer' : 'unknown',
    };
    catalog.withCatalogAuditContext(context, () => {
      let recorded = false;
      const recordRequestOutcome = (terminatedBeforeFinish) => {
        if (recorded) return;
        recorded = true;
        req._catalogRouteAuditRecorded = true;
        const outcomeAuditStarted = req.catalogRevokeTiming ? performance.now() : 0;
        try {
          const routePath = String(req.route?.path || req.path || '').slice(0, 240);
          const tutorialResetAudit = req.catalogTutorialResetAudit || null;
          const action = routePath.includes('tutorial/reset') ? 'catalog.tutorial_factory_reset_attempt' :
            routePath.includes('database-inventory') ? 'catalog.inventory_request_completed' :
              routePath.includes('audit-events') ? 'catalog.audit_events_access' :
                routePath.includes('read-tokens') ? 'catalog.read_tokens_access' :
                  req.method === 'GET' ? 'catalog.resource_read' : 'catalog.resource_mutation';
          const classified = terminatedBeforeFinish
            ? { outcome: 'failure', reasonCode: 'RESPONSE_CLOSED_BEFORE_FINISH' }
            : classifyCatalogHttpOutcome(res.statusCode);
          catalog.recordCatalogAuditEvent({
            actorId: req.catalogUser?.id ? String(req.catalogUser.id) :
              req.catalogReadToken?.id ? String(req.catalogReadToken.id) : context.actorId,
            actor: req.catalogUser?.username ? `catalog-admin:${req.catalogUser.username}` :
              req.catalogReadToken?.id ? `catalog-token:${req.catalogReadToken.id}` :
                req.user?.username ? `erp-user:${req.user.username}` : 'anonymous',
            authMethod: context.authMethod,
            action,
            targetType: tutorialResetAudit ? 'catalog-tutorial-reset' : 'catalog-api-route',
            targetId: tutorialResetAudit?.targetId ? String(tutorialResetAudit.targetId) : routePath,
            outcome: classified.outcome,
            reasonCode: classified.reasonCode,
            requestId: context.requestId, sourceIp: context.sourceIp,
            userAgent: context.userAgent,
            details: {
              method: req.method,
              statusCode: res.statusCode,
              ...(terminatedBeforeFinish ? { terminatedBeforeFinish: true } : {}),
              ...(tutorialResetAudit ? {
                authority: tutorialResetAudit.authority,
                operationType: tutorialResetAudit.operationType,
                targetScope: tutorialResetAudit.targetScope,
                targetIds: tutorialResetAudit.targetIds || [],
              } : {}),
              ...(routePath.includes('audit-events') ? { filters: {
                actor: req.query.actor || '',
                action: req.query.action || '',
                outcome: req.query.outcome || '',
                from: req.query.from || '',
                to: req.query.to || '',
              } } : {}),
            },
          });
          if (req.catalogRevokeTiming) {
            console.info('[catalog-request-audit-timing] read-token-revoke', JSON.stringify({
              requestId: req.requestId,
              auditAppendMs: Number((performance.now() - outcomeAuditStarted).toFixed(3)),
            }));
          }
        } catch (error) {
          // The response has completed; preserve it but surface audit-storage failures.
          console.error('[catalog-audit] failed to append request outcome:', error?.message || 'unknown error');
        }
      };
      res.once('finish', () => recordRequestOutcome(false));
      res.once('close', () => {
        if (!res.writableEnded) recordRequestOutcome(true);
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
    // This is the successful read boundary: commit the audit event before
    // constructing or returning the inventory projection. Bearer last-used
    // metadata is committed in the same Catalog transaction as the event.
    catalog.recordCatalogInventoryAccess({
      allowed: true,
      credentialId: req.catalogReadToken?.id ?? null,
      actor: req.catalogReadToken?.id
        ? `catalog-token:${req.catalogReadToken.id}`
        : req.catalogUser?.username ? `catalog-admin:${req.catalogUser.username}` : 'unknown',
    });
    const inventory = catalog.listCatalogDatabaseInventory({
      search: req.query.search,
      environment: req.query.environment,
      archived: req.query.archived,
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
    req.catalogRevokeTiming?.mark('deleteHandlerEntered');
    res.setHeader('Cache-Control', 'no-store');
    const modelStarted = req.catalogRevokeTiming ? performance.now() : 0;
    const credential = catalog.revokeCatalogReadToken(req.params.id, req.catalogUser);
    if (req.catalogRevokeTiming) {
      req.catalogRevokeTiming.phases.modelCallMs =
        Number((performance.now() - modelStarted).toFixed(3));
      req.catalogRevokeTiming.mark('modelReturned');
    }
    res.json({ credential });
    req.catalogRevokeTiming?.mark('responseJsonCalled');
  });

  router.get('/catalog/audit-events', requireCatalogAuth, (req, res) => {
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

  router.get('/catalog/audit-events/export', requireCatalogAuth, async (req, res) => {
    const baseFilters = {
      actor: req.query.actor,
      action: req.query.action,
      outcome: req.query.outcome,
      from: req.query.from,
      to: req.query.to,
    };
    let page;
    try {
      page = catalog.listCatalogAuditEvents({ ...baseFilters, cursor: null, limit: 500 });
    } catch (error) {
      res.status(400).json({ error: error.message, code: 'CATALOG_AUDIT_EXPORT_INVALID' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', buildSafeContentDisposition('attachment', 'catalog-audit-events.ndjson'));
    try {
      while (page && !res.destroyed && !res.writableEnded) {
        for (const event of page.events) {
          if (res.destroyed || res.writableEnded) break;
          const ok = res.write(JSON.stringify(event) + '\n');
          if (!ok) {
            await Promise.race([
              once(res, 'drain'),
              once(res, 'close'),
            ]);
          }
        }
        const cursor = page.nextCursor;
        if (!cursor || res.destroyed || res.writableEnded) break;
        page = catalog.listCatalogAuditEvents({ ...baseFilters, cursor, limit: 500 });
      }
      if (!res.destroyed && !res.writableEnded) res.end();
    } catch (error) {
      if (!res.headersSent) res.status(400).json({ error: error.message, code: 'CATALOG_AUDIT_EXPORT_INVALID' });
      else res.destroy(error);
    }
  });

  router.get('/catalog/audit-events/integrity', requireCatalogAuth, (_req, res) => {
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
    });
  });

  router.post('/catalog/systems', requireCatalogAuth, (req, res) => {
    const created = catalog.createSystem({ ...(req.body ?? {}), provisioningOperationKey: req.get('Idempotency-Key') || null }, req.catalogUser.username);
    res.status(201).json({
      system: created,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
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
      logging: deps.systemLogger?.getLogDestination?.() || {
        manager: 'foreground',
        destination: 'console',
        stdout: 'process stdout',
        stderr: 'process stderr',
      },
      compatibility: evaluateCompatibilityMatrix(),
      modules: DIAGNOSTIC_MODULES,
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
    });
  });

  router.get('/catalog/systems/:id/users', requireCatalogAuth, (req, res) => {
    const users = catalog.listSystemUsers(req.params.id);
    res.json({ users });
  });

  router.post('/catalog/systems/:id/clone', requireCatalogAuth, (req, res) => {
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 10 || reason.length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for clone credential disposition.' });
      return;
    }
    const result = catalog.cloneSystem(req.params.id, {
      ...(req.body ?? {}),
      actorId: String(req.catalogUser.id),
      provisioningOperationKey: req.get('Idempotency-Key') || null,
    }, req.catalogUser.username);
    catalog.recordCatalogAuditEvent({
      actorId: String(req.catalogUser.id),
      actor: `catalog-admin:${req.catalogUser.username}`,
      authMethod: 'catalog-session',
      action: 'catalog.clone_credential_disposition',
      targetType: 'catalog-system',
      targetId: String(result.system?.id || ''),
      outcome: 'success',
      reasonCode: 'OPERATOR_PROVIDED',
      details: {
        reason,
        operation: 'clone_as_new',
        cloneMode: result.cloneMode,
        credentialDispositionStatus: 'completed',
        securityDisposition: 'copied accounts are disabled with both password hashes discarded; a new bootstrap administrator was provisioned using operator-supplied credentials',
        bootstrapAdminUsername: String(req.body?.devAdminUsername || '').trim(),
        requiredCredentialActions: [
          'ensure copied sessions and refresh-token state cannot authenticate',
          'invalidate copied API/service access credentials before activation',
          'copied password hashes discarded and copied accounts disabled; fresh bootstrap administrator provisioned',
          'keep integration and webhook secrets disabled until freshly provisioned and verified',
        ],
        userMigrationSummary: result.userMigrationSummary || null,
      },
    });
    res.status(201).json({
      ...result,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
      pipelines: catalog.listPipelines(),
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
    });
  });

  router.post('/catalog/pipelines/provision', requireCatalogAuth, (req, res) => {
    const result = catalog.provisionPipeline(req.body ?? {}, req.catalogUser.username);
    res.status(201).json({
      ...result,
      pipelines: catalog.listPipelines(),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
    });
  });

  router.delete('/catalog/pipelines/:id', requireCatalogAuth, (req, res) => {
    const result = catalog.deletePipeline(req.params.id, req.catalogUser.username);
    res.json({
      ...result,
      pipelines: catalog.listPipelines(),
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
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
    const deleted = catalog.deleteSystem(req.params.id, req.catalogUser.username, {
      actor: {
        kind: 'catalog_admin',
        principalId: 'catalog-admin:' + req.catalogUser.id,
        catalogUserId: req.catalogUser.id,
        username: req.catalogUser.username,
        authMethod: 'catalog-session',
      },
      idempotencyKey: req.get('Idempotency-Key') || null,
      confirmArchived: req.body?.confirmArchived === true,
    });
    res.json({
      ...deleted,
      systems: catalog.listSystems({ includeArchived: true, includeStats: true }),
    });
  });

  router.get('/catalog/restore-operations', requireCatalogAuth, (req, res) => {
    const rawLimit = req.query.limit === undefined ? '50' : String(req.query.limit);
    if (!/^\d+$/.test(rawLimit)) {
      throw new LedgerError('Restore operation status limit must be an integer between 1 and 100.', 400);
    }
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new LedgerError('Restore operation status limit must be an integer between 1 and 100.', 400);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      operations: catalog.listRestoreOperationStatuses({ limit }),
      generatedAt: new Date().toISOString(),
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
      const operation = typeof req.query.operation === 'string' ? req.query.operation : '';
      const nameOverride = typeof req.query.name === 'string' ? req.query.name : '';
      const overwriteSystemId =
        typeof req.query.overwriteSystemId === 'string' && req.query.overwriteSystemId.trim()
          ? Number(req.query.overwriteSystemId)
          : null;
      const reason = String(req.headers['x-operation-reason'] || '').trim();
      if (reason.length < 10 || reason.length > 500) {
        res.status(400).json({ error: 'A reason of 10–500 characters is required for restore credential disposition.' });
        return;
      }
      const operationId = crypto.randomUUID();
      let result;
      try {
        result = catalog.restoreSystemFromZip(
          req.body,
          {
            operationId,
            operation,
            nameOverride,
            overwriteSystemId,
            actorId: String(req.catalogUser.id),
            provisioningOperationKey: req.get('Idempotency-Key') || null,
            bootstrapAdminUsername: String(req.headers['x-bootstrap-username'] || '').trim(),
            bootstrapAdminPassword: String(req.headers['x-bootstrap-password'] || ''),
          },
          req.catalogUser.username
        );
      } catch (error) {
        try {
          const target = Number.isSafeInteger(overwriteSystemId)
            ? catalog.getSystemById(overwriteSystemId)
            : null;
          const restoreIdentity = catalog.getRestoreOperationAuditIdentity(operationId);
          const outcome = Number(error?.status) >= 400 && Number(error?.status) < 500
            ? 'denied'
            : 'failure';
          catalog.recordCatalogAuditEvent({
            actorId: String(req.catalogUser.id),
            actor: `catalog-admin:${req.catalogUser.username}`,
            authMethod: 'catalog-session',
            action: 'catalog.restore_credential_disposition',
            targetType: target ? 'catalog-system' : 'restore-operation',
            targetId: target ? String(target.id) : operationId,
            outcome,
            reasonCode: String(error?.code || (outcome === 'denied' ? 'RESTORE_REJECTED' : 'RESTORE_OPERATION_FAILED')).slice(0, 128),
            details: {
              operationId,
              operation,
              reason,
              targetGenerationId: target?.pathGenerationId || restoreIdentity?.generationId || null,
              targetErpGuid: target?.erpGuid || restoreIdentity?.erpGuid || null,
              journalPhase: restoreIdentity?.phase || null,
              journalDisposition: restoreIdentity?.disposition || null,
              errorCode: error?.code || null,
              credentialDispositionStatus: restoreIdentity ? 'started' : 'not_started',
            },
          });
        } catch (auditError) {
          throw new AggregateError(
            [error, auditError],
            'Restore attempt failed and its audit event could not be recorded.'
          );
        }
        throw error;
      }
      catalog.recordCatalogAuditEvent({
        actorId: String(req.catalogUser.id),
        actor: `catalog-admin:${req.catalogUser.username}`,
        authMethod: 'catalog-session',
        action: 'catalog.restore_credential_disposition',
        targetType: 'catalog-system',
        targetId: String(result.system?.id || overwriteSystemId || ''),
        outcome: 'success',
        reasonCode: 'OPERATOR_PROVIDED',
        details: {
          operationId,
          operation,
          targetGenerationId: result.system?.pathGenerationId || null,
          targetErpGuid: result.system?.erpGuid || null,
          reason,
          mode: result.mode,
          credentialDispositionStatus: operation === 'restore_as_new' ? 'completed' : 'pending',
          bootstrapAdminUsername: operation === 'restore_as_new'
            ? String(req.headers['x-bootstrap-username'] || '').trim()
            : null,
          securityDisposition: operation === 'overwrite_same_tenant'
            ? 'session, API-token and integration invalidation applied; password authority remains governed by the existing same-tenant restore policy'
            : 'copied accounts are disabled with both password hashes discarded; a new bootstrap administrator was provisioned using operator-supplied credentials',
          requiredCredentialActions: operation === 'overwrite_same_tenant'
            ? [
                'invalidate target sessions and refresh-token state at the restore boundary',
                'exclude archived API/service access credentials and retain target-side credential authority',
                'revoke or rotate affected target-issued access credentials',
                'keep integrations and webhook secrets disabled pending fresh provisioning and verification',
              ]
            : [
                'ensure copied sessions and refresh-token state cannot authenticate',
                'invalidate copied API/service access credentials before activation',
                'discard copied password hashes and keep copied accounts disabled until fresh bootstrap provisioning',
                'keep integration and webhook secrets disabled until freshly provisioned and verified',
              ],
          operationAlreadyCompleted: Boolean(result.operationAlreadyCompleted),
        },
      });
      res.status(201).json({
        ok: true,
        operationId,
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
    const isCatAdmin = req.sessionMode === 'catalog' && Boolean(req.catalogUser);
    const activeSys = req.system || req.activeSystem || null;
    req.catalogTutorialResetAudit = {
      authority: isCatAdmin ? 'catalog-admin' :
        req.sessionMode === 'system' ? 'tutorial-self-service' : 'unknown',
      operationType: isCatAdmin
        ? (req.body?.allTutorials === true ? 'administrator-batch' :
            req.body?.systemId !== undefined && req.body?.systemId !== null && req.body?.systemId !== ''
              ? 'administrator-single' : 'administrator-unconfirmed')
        : req.sessionMode === 'system' ? 'self-service' : 'unclassified',
      targetScope: isCatAdmin
        ? (req.body?.allTutorials === true ? 'all-tutorial-systems' :
            req.body?.systemId !== undefined && req.body?.systemId !== null && req.body?.systemId !== ''
              ? 'explicit-single-target' : 'unconfirmed')
        : req.sessionMode === 'system' ? 'authenticated-active-system' : 'unresolved',
      // For self-service, only the server-resolved active system is safe to log.
      // Never copy a caller-supplied cross-system ID into a denial event.
      targetId: !isCatAdmin && req.sessionMode === 'system' &&
        activeSys?.isArchived !== true && activeSys?.isTutorial === true
        ? String(activeSys.id) : '',
      targetIds: [],
    };
    if (!isMultiDb) {
      throw new LedgerError('Tutorial database factory reset requires Database-Per-System mode.', 400);
    }
    const isTutUser =
      req.sessionMode === 'system' &&
      Boolean(req.user) &&
      activeSys?.isArchived !== true &&
      activeSys?.isTutorial === true;
    if (!isCatAdmin && !isTutUser) {
      throw new LedgerError(
        'Sign in as Catalog Administrator or inside the Tutorial database to reset the tutorial system.',
        403
      );
    }
    const actorName = isCatAdmin ? req.catalogUser.username : req.user.username;
    const result = catalog.resetTutorialSystems(actorName, {
      authority: isCatAdmin ? 'catalog-admin' : 'tutorial-self-service',
      actor: isCatAdmin
        ? {
            kind: 'catalog_admin',
            principalId: 'catalog-admin:' + req.catalogUser.id,
            catalogUserId: req.catalogUser.id,
            username: actorName,
            authMethod: 'catalog-session',
          }
        : {
            kind: 'tutorial_user',
            principalId: 'tutorial-user:' + activeSys.id + ':' + req.user.id,
            userId: req.user.id,
            activeSystemId: activeSys.id,
            username: actorName,
            authMethod: 'system-session',
          },
      idempotencyKey: req.get('Idempotency-Key') || null,
      ...(isCatAdmin
        ? {
            systemId: req.body?.systemId ?? null,
            allTutorials: req.body?.allTutorials === true,
            includeArchived: req.body?.includeArchived === true,
          }
        : {
            activeSystemId: activeSys?.id,
            systemId: req.body?.systemId ?? activeSys?.id,
          }),
    });
    // IDs are populated only after the model has resolved and committed the
    // authorised target set. Denied requests never log caller-supplied IDs.
    req.catalogTutorialResetAudit.targetIds = (result.deletedIds || [])
      .map((systemId) => String(systemId));
    if (isCatAdmin && req.catalogTutorialResetAudit.targetIds.length === 1) {
      req.catalogTutorialResetAudit.targetId = req.catalogTutorialResetAudit.targetIds[0];
    }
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
      // System users may reset only their own tutorial; returning the Catalog
      // inventory here would disclose every other tenant's identity.
      ...(isCatAdmin
        ? { systems: catalog.listSystems({ includeArchived: true, includeStats: true }) }
        : {}),
    });
  });

  return router;
}
