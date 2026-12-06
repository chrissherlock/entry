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

  router.get('/integrations', requireAuth, requirePermission('tokens.manage'), (_req, res) => {
    res.json({ integrations: integrationIdentities.listIntegrations() });
  });

  router.post('/integrations', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const result = integrationIdentities.createIntegration(req.body ?? {}, req.user, slug);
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
      },
    });
    res.status(201).json(result);
  });

  router.post('/integrations/:id/rotate', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const slug = isMultiDb ? req.system?.slug || 'local' : 'local';
    const result = integrationIdentities.rotateIntegrationCredential(
      req.params.id,
      req.body ?? {},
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
      },
    });
    res.status(201).json(result);
  });

  router.post('/integrations/:id/revoke', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const integration = integrationIdentities.revokeIntegration(req.params.id, req.user);
    audit.record({
      actor: req.user,
      action: 'integration.revoke',
      targetType: 'api_token',
      targetId: integration.id,
      targetLabel: `${integration.name} (${integration.slug})`,
      details: { integrationId: integration.id, isDisabled: integration.isDisabled },
    });
    res.json({ integration });
  });

  router.get('/tokens', requireAuth, requirePermission('tokens.manage'), (_req, res) => {
    res.json({ tokens: auth.listServiceTokens() });
  });

  router.post('/tokens', requireAuth, requirePermission('tokens.manage'), (req, res) => {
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
