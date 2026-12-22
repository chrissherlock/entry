/**
 * Express router for system settings, organisation logo management, role
 * and user administration, and audit log inspection.
 */

export function createSettingsRouter(deps) {
  const {
    express,
    ledger,
    auth,
    audit,
    requireAuth,
    requirePermission,
    getSessionToken,
    auditListIfAllowed,
    logoJsonParser,
    LedgerError,
    PERMISSIONS,
    actorHasPermission,
  } = deps;
  const router = express.Router();

  router.get('/system-settings', requireAuth, (_req, res) => {
    res.json({ systemSettings: auth.getSystemSettings() });
  });

  router.patch(
    '/system-settings',
    requireAuth,
    requirePermission('settings.system'),
    (req, res) => {
      const { systemSettings, changes } = auth.updateSystemSettingsWithDiff(req.body ?? {});
      const updatedUser = auth.getSessionUser(getSessionToken(req)) || req.user;

      if (Object.keys(changes).length > 0) {
        audit.record({
          actor: req.user,
          action: 'system_settings.update',
          targetType: 'system',
          targetId: '1',
          targetLabel: 'System Settings',
          details: changes,
        });
      }

      res.json({
        systemSettings,
        user: updatedUser,
        ...(actorHasPermission(req.user, 'users.manage') ? { users: auth.listUsers() } : {}),
        ...auditListIfAllowed(req.user),
      });
    }
  );

  router.post(
    '/system-settings/logo',
    logoJsonParser,
    requireAuth,
    requirePermission('settings.system'),
    (req, res) => {
      const rawLogo = req.body?.logoDataUrl;
      if (typeof rawLogo !== 'string' || !rawLogo.trim()) {
        throw new LedgerError('Please select a PNG, JPEG, WebP, or GIF image to upload.', 400);
      }
      const { systemSettings, hadLogo, mimeType, byteLength } = auth.updateSystemLogo(rawLogo);
      audit.record({
        actor: req.user,
        action: 'system_settings.logo_update',
        targetType: 'system',
        targetId: '1',
        targetLabel: 'Organisation Logo',
        details: {
          mimeType,
          byteLength,
          replacedExisting: hadLogo,
        },
      });
      res.json({
        systemSettings,
        ...auditListIfAllowed(req.user),
      });
    }
  );

  router.delete(
    '/system-settings/logo',
    requireAuth,
    requirePermission('settings.system'),
    (req, res) => {
      const { systemSettings, hadLogo } = auth.updateSystemLogo('');
      if (hadLogo) {
        audit.record({
          actor: req.user,
          action: 'system_settings.logo_remove',
          targetType: 'system',
          targetId: '1',
          targetLabel: 'Organisation Logo',
          details: { removed: true },
        });
      }
      res.json({
        systemSettings,
        ...auditListIfAllowed(req.user),
      });
    }
  );

  router.get('/roles', requireAuth, (_req, res) => {
    res.json({
      roles: auth.listRoles(),
      permissions: PERMISSIONS,
    });
  });

  router.post('/roles', requireAuth, requirePermission('roles.manage'), (req, res) => {
    const role = auth.createRole(req.body ?? {});
    audit.record({
      actor: req.user,
      action: 'role.create',
      targetType: 'role',
      targetId: role.key,
      targetLabel: `${role.name} (${role.key})`,
      details: {
        key: role.key,
        name: role.name,
        permissions: role.permissions,
      },
    });
    res.status(201).json({
      role,
      roles: auth.listRoles(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.patch('/roles/:key', requireAuth, requirePermission('roles.manage'), (req, res) => {
    const { role, changes } = auth.updateRoleWithDiff(req.params.key, req.body ?? {});
    if (Object.keys(changes).length > 0) {
      audit.record({
        actor: req.user,
        action: 'role.update',
        targetType: 'role',
        targetId: role.key,
        targetLabel: `${role.name} (${role.key})`,
        details: changes,
      });
    }
    res.json({
      role,
      roles: auth.listRoles(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.delete('/roles/:key', requireAuth, requirePermission('roles.manage'), (req, res) => {
    const result = auth.deleteRole(req.params.key);
    audit.record({
      actor: req.user,
      action: 'role.delete',
      targetType: 'role',
      targetId: result.deletedKey,
      targetLabel: `${result.deletedName} (${result.deletedKey})`,
      details: { key: result.deletedKey, name: result.deletedName },
    });
    res.json({
      ...result,
      roles: auth.listRoles(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.get('/users', requireAuth, requirePermission('users.manage'), (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const users = auth.listUsers().map((u) => ({
      ...u,
      ...(erpStore ? { erpGrants: erpStore.getUserGrants(u.id) } : {}),
    }));
    res.json({ users });
  });

  function pickSafeErpGrantsPayload(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const safe = {};
    if (raw.isErpAdmin !== undefined) safe.isErpAdmin = Boolean(raw.isErpAdmin);
    if (raw.modules && typeof raw.modules === 'object') safe.modules = raw.modules;
    if (Array.isArray(raw.waivers)) safe.waivers = raw.waivers;
    return safe;
  }

  router.post('/users', requireAuth, requirePermission('users.manage'), (req, res) => {
    const user = auth.createUser(req.body ?? {});
    const erpStore = req.ctx?.erpStore || null;
    if (erpStore) {
      const safeGrants = pickSafeErpGrantsPayload(req.body?.erpGrants);
      if (safeGrants) {
        erpStore.setUserGrants(user.id, safeGrants, req.user);
      } else {
        erpStore.syncUserGrantsFromAppAccess(
          user.id,
          {
            allAppsAccess: user.allAppsAccess,
            allowedAppKeys: user.allowedAppKeys,
            role: user.role,
            hasAdminDuty: user.hasAdminDuty,
          },
          req.user
        );
      }
    }
    const ledgerNameMap = new Map(ledger.listLedgers().map((l) => [Number(l.id), l.name]));
    const systemAccessSummary = user.allSystemsAccess
      ? 'All systems'
      : user.allowedLedgerIds.length
        ? user.allowedLedgerIds.map((id) => ledgerNameMap.get(id) || `#${id}`).join(', ')
        : 'No systems';
    audit.record({
      actor: req.user,
      action: 'user.create',
      targetType: 'user',
      targetId: user.id,
      targetLabel: `${user.formattedName} (${user.username})`,
      details: {
        username: user.username,
        title: user.title,
        fullName: user.fullName,
        role: user.role,
        timezone: user.timezone,
        systemAccess: systemAccessSummary,
      },
    });
    res.status(201).json({
      user,
      users: auth.listUsers(),
      roles: auth.listRoles(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.patch('/users/:id', requireAuth, requirePermission('users.manage'), (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const safeGrants = pickSafeErpGrantsPayload(req.body?.erpGrants);
    if (erpStore && safeGrants) {
      // Validate & apply ERP grants with full SoD enforcement before or alongside user update (#74)
      erpStore.setUserGrants(Number(req.params.id), safeGrants, req.user);
    }
    const { user: updated, changes } = auth.updateUserWithDiff(
      req.params.id,
      req.body ?? {},
      req.user.id
    );
    if (erpStore && !safeGrants) {
      if (
        req.body?.allAppsAccess !== undefined ||
        req.body?.allowedAppKeys !== undefined ||
        req.body?.role !== undefined ||
        req.body?.hasAdminDuty !== undefined
      ) {
        erpStore.syncUserGrantsFromAppAccess(
          updated.id,
          {
            allAppsAccess: updated.allAppsAccess,
            allowedAppKeys: updated.allowedAppKeys,
            role: updated.role,
            hasAdminDuty: updated.hasAdminDuty,
          },
          req.user
        );
      }
    }
    const currentUser = updated.id === req.user.id ? updated : req.user;

    if (Object.keys(changes).length > 0) {
      let action = 'user.update';
      if (changes.isDisabled?.to === true) {
        action = 'user.disable';
      } else if (changes.isDisabled?.to === false) {
        action = 'user.enable';
      }

      audit.record({
        actor: req.user,
        action,
        targetType: 'user',
        targetId: updated.id,
        targetLabel: `${updated.formattedName} (${updated.username})`,
        details: changes,
      });
    }

    res.json({
      user: updated,
      currentUser,
      users: auth.listUsers(),
      roles: auth.listRoles(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.get('/audit-logs', requireAuth, requirePermission('audit.view'), (req, res) => {
    const logs = audit.list({
      limit: req.query.limit,
      targetType: req.query.targetType,
    });
    res.json({ logs });
  });

  router.get('/diagnostics', requireAuth, requirePermission('audit.view'), (req, res) => {
    const bundle = deps.systemLogger
      ? deps.systemLogger.buildDiagnosticBundle({
          requestId: req.query.requestId || '',
          limit: req.query.limit || 50,
          isMultiDb: Boolean(deps.isMultiDb),
          system: req.system || null,
        })
      : { generatedAt: new Date().toISOString(), logging: { manager: 'foreground', destination: 'console', stdout: 'process stdout', stderr: 'process stderr' }, recentErrors: [] };

    if (String(req.query.download || '') === '1') {
      res.setHeader('Content-Disposition', 'attachment; filename="entry-diagnostics.json"');
    }
    res.json(bundle);
  });

  return router;
}
