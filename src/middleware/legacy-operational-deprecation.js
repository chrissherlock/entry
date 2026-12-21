/**
 * Temporary write guard for the remaining legacy Books Inventory and Novated Lease routes (#159).
 *
 * Entry is alpha with no external business-record consumers, so these routes do not
 * carry a long public deprecation/sunset window. The guard identifies the canonical
 * module and can block writes while the final direct-removal and local-data migration
 * work is completed.
 */

export const LEGACY_OPERATIONAL_ROUTES = Object.freeze([
  Object.freeze({
    legacyPrefix: '/inventory',
    canonicalModuleId: 'entry.stock',
    canonicalApiBase: '/stock/api/v1',
    legacyTables: Object.freeze(['inventory_items', 'inventory_movements']),
  }),
  Object.freeze({
    legacyPrefix: '/novated-leases',
    canonicalModuleId: 'entry.lease',
    canonicalApiBase: '/leasing/api/v1',
    legacyTables: Object.freeze([
      'packaging_accounts',
      'novated_leases',
      'lease_deduction_schedules',
      'lease_ledger_events',
    ]),
  }),
]);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function matchLegacyOperationalRoute(reqPath) {
  const clean = String(reqPath || '');
  return (
    LEGACY_OPERATIONAL_ROUTES.find(
      (r) => clean === r.legacyPrefix || clean.startsWith(`${r.legacyPrefix}/`)
    ) || null
  );
}

export function createLegacyOperationalGuard({
  blockWrites = () => process.env.ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES === '1',
  disableRoutes = () => process.env.ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES === '1',
} = {}) {
  const shouldBlockWrites = typeof blockWrites === 'function' ? blockWrites : () => Boolean(blockWrites);
  const shouldDisableRoutes = typeof disableRoutes === 'function' ? disableRoutes : () => Boolean(disableRoutes);

  return function legacyOperationalGuard(req, res, next) {
    const matched = matchLegacyOperationalRoute(req.path);
    if (!matched) return next();

    res.setHeader('X-Canonical-Module', matched.canonicalModuleId);
    res.setHeader('Link', `<${matched.canonicalApiBase}>; rel="successor-version"`);

    if (shouldDisableRoutes()) {
      return res.status(410).json({
        error: `Legacy Entry.Books operational route "${matched.legacyPrefix}" has been retired (Stage 4). Use ${matched.canonicalModuleId} (${matched.canonicalApiBase}) instead.`,
        code: 'LEGACY_OPERATIONAL_ROUTE_RETIRED',
        canonicalModuleId: matched.canonicalModuleId,
        canonicalApiBase: matched.canonicalApiBase,
        requestId: req.requestId || null,
      });
    }

    if (MUTATING_METHODS.has(String(req.method || '').toUpperCase()) && shouldBlockWrites()) {
      return res.status(410).json({
        error: `Legacy Entry.Books operational endpoint "${matched.legacyPrefix}" is retired for writes. Submit operational mutations through ${matched.canonicalModuleId} (${matched.canonicalApiBase}) instead.`,
        code: 'LEGACY_OPERATIONAL_WRITE_RETIRED',
        canonicalModuleId: matched.canonicalModuleId,
        canonicalApiBase: matched.canonicalApiBase,
        requestId: req.requestId || null,
      });
    }

    return next();
  };
}
