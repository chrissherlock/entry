/**
 * Express router for API service token administration, supporting listing,
 * creating, and revoking scoped service tokens with audit logging.
 */

export function createTokensRouter(deps) {
  const {
    express,
    isMultiDb,
    auth,
    audit,
    requireAuth,
    requirePermission,
    auditListIfAllowed,
  } = deps;
  const router = express.Router();

  router.get('/tokens', requireAuth, requirePermission('settings.system'), (_req, res) => {
    res.json({ tokens: auth.listServiceTokens() });
  });

  router.post('/tokens', requireAuth, requirePermission('settings.system'), (req, res) => {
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

  router.delete('/tokens/:id', requireAuth, requirePermission('settings.system'), (req, res) => {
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
