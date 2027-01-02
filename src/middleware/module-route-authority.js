/**
 * Module-owned route-authority boundary helper (#1137).
 *
 * Each module supplies its own explicit route policy table and canonical
 * Permission DAG decision. The helper only matches a request against that
 * module-owned table and invokes the supplied module capability check. It does
 * not define cross-module permissions or grant authority.
 */
export function createModuleRouteAuthority({ moduleKey, rules, requireCapabilityNode }) {
  if (!moduleKey || !Array.isArray(rules) || rules.length === 0) {
    throw new Error('createModuleRouteAuthority requires moduleKey and explicit rules.');
  }
  const compiled = rules.map((rule) => ({
    ...rule,
    method: String(rule.method || '').toUpperCase(),
    regex: rule.pattern instanceof RegExp ? rule.pattern : new RegExp(rule.pattern),
  }));
  return function moduleRouteAuthority(req, res, next) {
    const path = String(req.path || '');
    if (!path.startsWith('/api/v1/')) return next();
    if (req.method === 'OPTIONS') return next();
    const rule = compiled.find((entry) => entry.method === req.method && entry.regex.test(path));
    if (!rule) {
      return res.status(403).json({
        error: `No explicit route authority disposition exists for ${req.method} ${path} in ${moduleKey}.`,
        code: 'ROUTE_AUTHORITY_UNDECLARED',
        module: moduleKey,
      });
    }
    if (rule.exemption === 'public-diagnostic' || rule.exemption === 'machine-signed' || rule.exemption === 'delegated-outbox') {
      return next();
    }
    if (typeof requireCapabilityNode !== 'function') {
      return next();
    }
    return requireCapabilityNode(rule.node, {
      allowAdminDuty: Boolean(rule.allowAdminDuty),
      denialCode: ['GET', 'HEAD'].includes(req.method) ? 'MISSING_SUBROLE' : 'MODULE_WRITE_FORBIDDEN',
    })(req, res, next);
  };
}
