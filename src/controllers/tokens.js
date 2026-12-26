/**
 * Express router for API service token administration, supporting listing,
 * creating, and revoking scoped service tokens with audit logging.
 */

export function createTokensRouter(deps) {
  const {
    express,
    isMultiDb,
    auth,
    integrationIdentities,
    audit,
    requireAuth,
    requirePermission,
    auditListIfAllowed,
  } = deps;
  const router = express.Router();
  const requireAuditReason = (req, res) => {
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 10 || reason.length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for credential and integration changes.' });
      return null;
    }
    return reason;
  };

  router.get('/integrations', requireAuth, requirePermission('tokens.manage'), (_req, res) => {
    res.json({ integrations: integrationIdentities.listIntegrations() });
  });

  router.post('/integrations', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const result = integrationIdentities.createIntegration({ ...(req.body ?? {}), reason }, req.user, slug);
    audit.record({
      actor: req.user,
      action: 'integration.create',
      targetType: 'api_token',
      targetId: result.integration.id,
      targetLabel: `${result.integration.name} (${result.integration.slug})`,
      details: {
        integrationId: result.integration.id,
        applicationName: result.integration.applicationName,
        ownerEntity: result.integration.ownerEntity,
        capabilityTier: result.integration.capabilityTier,
        permissions: result.integration.permissions,
        allowedLedgerIds: result.integration.allowedLedgerIds,
        reason,
        operation: 'provision_integration_and_initial_credential',
      },
    });
    res.status(201).json(result);
  });

  router.post('/integrations/:id/rotate', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const result = integrationIdentities.rotateIntegrationCredential(
      req.params.id,
      { ...(req.body ?? {}), reason },
      req.user,
      slug
    );
    audit.record({
      actor: req.user,
      action: 'integration.rotate_credential',
      targetType: 'api_token',
      targetId: result.integration.id,
      targetLabel: `${result.integration.name} (${result.integration.slug})`,
      details: {
        integrationId: result.integration.id,
        newCredentialId: result.credential.id,
        tokenPrefix: result.credential.tokenPrefix,
        reason,
        operation: 'rotate_integration_credential',
      },
    });
    res.status(201).json(result);
  });

  router.post('/integrations/:id/revoke', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const integration = integrationIdentities.revokeIntegration(req.params.id, req.user, { reason });
    audit.record({
      actor: req.user,
      action: 'integration.revoke',
      targetType: 'api_token',
      targetId: integration.id,
      targetLabel: `${integration.name} (${integration.slug})`,
      details: { integrationId: integration.id, isDisabled: integration.isDisabled, reason, operation: 'disable_integration_and_revoke_credentials' },
    });
    res.json({ integration });
  });

  router.post('/integrations/:id/reactivate', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const result = integrationIdentities.reactivateIntegration(
      req.params.id,
      { ...(req.body ?? {}), reason },
      req.user,
      slug
    );
    audit.record({
      actor: req.user,
      action: 'integration.reactivate',
      targetType: 'api_token',
      targetId: result.integration.id,
      targetLabel: `${result.integration.name} (${result.integration.slug})`,
      details: {
        integrationId: result.integration.id,
        newCredentialId: result.credential.id,
        tokenPrefix: result.credential.tokenPrefix,
        reason,
        operation: 'explicitly_confirmed_external_integration_reactivation',
        confirmExternalReactivation: true,
      },
    });
    res.status(201).json(result);
  });

  router.get('/tokens', requireAuth, requirePermission('tokens.manage'), (_req, res) => {
    res.json({ tokens: auth.listServiceTokens() });
  });

  router.post('/tokens', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const { token, record } = auth.createServiceToken(req.body ?? {}, req.user, slug);
    audit.record({
      actor: req.user,
      action: 'api_token.create',
      targetType: 'api_token',
      targetId: record.id,
      targetLabel: `${record.name} (${record.tokenPrefix}...)`,
      details: {
        tokenId: record.id,
        name: record.name,
        permissions: record.permissions,
        allowedLedgerIds: record.allowedLedgerIds,
        expiresAt: record.expiresAt,
        reason,
        operation: 'provision_service_token',
      },
    });
    res.status(201).json({
      token,
      record,
      tokens: auth.listServiceTokens(),
      ...auditListIfAllowed(req.user),
    });
  });

  router.delete('/tokens/:id', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const reason = requireAuditReason(req, res);
    if (!reason) return;
    const record = auth.revokeServiceToken(req.params.id);
    audit.record({
      actor: req.user,
      action: 'api_token.revoke',
      targetType: 'api_token',
      targetId: record.id,
      targetLabel: `${record.name} (${record.tokenPrefix}...)`,
      details: {
        tokenId: record.id,
        name: record.name,
        revokedAt: record.revokedAt,
        reason,
        operation: 'revoke_service_token',
      },
    });
    res.json({
      record,
      tokens: auth.listServiceTokens(),
      ...auditListIfAllowed(req.user),
    });
  });

  return router;
}
