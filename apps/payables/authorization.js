import { resolveActorCapabilities } from '../../src/models/auth/permission-graph.js';

export function createPayablesCapabilityMiddleware(capabilityKey) {
  return (req, res, next) => {
    try {
      const erpStore = req?.ctx?.erpStore;
      const actorId = req?.user?.id;
      if (!erpStore || !actorId || typeof erpStore.getUserGrants !== 'function') {
        return res.status(403).json({
          error: 'Payables capability context is unavailable; access is denied.',
          code: 'PAYABLES_CAPABILITY_CONTEXT_REQUIRED',
        });
      }

      const entityContext = typeof erpStore.getEntityContext === 'function'
        ? erpStore.getEntityContext()
        : {};
      const grants = erpStore.getUserGrants(actorId);
      const resolved = resolveActorCapabilities({
        moduleGrants: grants?.modules || {},
        isErpAdmin: Boolean(req.user?.isErpAdmin),
        activeDuty: req.user?.activeDuty || 'operational',
        governanceMode: entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER',
        uiProfile: entityContext?.uiProfile || 'FULL_ACCOUNTING',
        accessTiers: grants?.accessTiers || ['general'],
        activeWaivers: grants?.activeWaivers || [],
      });
      const hasCapability = resolved.capabilities.includes(capabilityKey);
      const hasBlockingSodConflict = (resolved.sodConflicts || [])
        .some((conflict) => conflict.severity === 'BLOCKING'
          && (conflict.a === capabilityKey || conflict.b === capabilityKey));

      if (!hasCapability || hasBlockingSodConflict) {
        return res.status(403).json({
          error: 'The required Payables capability is not granted to this actor.',
          code: 'PAYABLES_CAPABILITY_FORBIDDEN',
          capability: capabilityKey,
        });
      }
      return next();
    } catch (err) {
      req.log?.error?.({ err, capabilityKey }, 'Payables capability resolution failed');
      return res.status(403).json({
        error: 'Payables capability could not be verified; access is denied.',
        code: 'PAYABLES_CAPABILITY_VERIFICATION_FAILED',
      });
    }
  };
}
