/**
 * Temporary write guard for the remaining legacy Books Novated Lease route (#159).
 *
 * Entry is alpha with no external business-record consumers, so these routes do not
 * carry a long public deprecation/sunset window. The guard identifies the canonical
 * module and can block writes while the final direct-removal and local-data migration
 * work is completed.
 */

export const LEGACY_OPERATIONAL_ROUTES = Object.freeze([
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
  Object.freeze({
    legacyPrefix: '/fixed-assets',
    canonicalModuleId: 'entry.assets',
    canonicalApiBase: '/assets/api/v1',
    legacyTables: Object.freeze(['fixed_assets', 'fixed_asset_depreciation_runs']),
  }),
  Object.freeze({
    legacyPrefix: '/amortization-schedules',
    canonicalModuleId: 'entry.assets',
    canonicalApiBase: '/assets/api/v1',
    legacyTables: Object.freeze(['amortization_schedules', 'amortization_runs']),
  }),
  Object.freeze({
    legacyPrefix: '/bills',
    canonicalModuleId: 'entry.books.ap',
    canonicalApiBase: '/payables/api/v1',
    legacyTables: Object.freeze(['bills', 'bill_lines', 'bill_payments', 'bill_payment_allocations']),
  }),
  Object.freeze({
    legacyPrefix: '/bill-payments',
    canonicalModuleId: 'entry.books.ap',
    canonicalApiBase: '/payables/api/v1',
    legacyTables: Object.freeze(['bill_payments', 'bill_payment_allocations']),
  }),
  Object.freeze({
    legacyPrefix: '/invoices',
    canonicalModuleId: 'entry.books.ar',
    canonicalApiBase: '/receivables/api/v1',
    legacyTables: Object.freeze(['invoices', 'invoice_lines', 'invoice_payments', 'invoice_payment_allocations']),
  }),
  Object.freeze({
    legacyPrefix: '/invoice-payments',
    canonicalModuleId: 'entry.books.ar',
    canonicalApiBase: '/receivables/api/v1',
    legacyTables: Object.freeze(['invoice_payments', 'invoice_payment_allocations']),
  }),
  Object.freeze({
    legacyPrefix: '/credit-memos',
    canonicalModuleId: 'entry.books.ar',
    canonicalApiBase: '/receivables/api/v1',
    legacyTables: Object.freeze(['credit_memos']),
  }),
  Object.freeze({
    legacyPrefix: '/approvals',
    canonicalModuleId: 'entry.books',
    canonicalApiBase: '/api/v1',
    legacyTables: Object.freeze(['approval_requests']),
  }),
  Object.freeze({
    legacyPrefix: '/commercial',
    canonicalModuleId: 'entry.books',
    canonicalApiBase: '/api/v1',
    legacyTables: Object.freeze([
      'commercial_quotes',
      'commercial_sales_orders',
      'commercial_deliveries',
      'commercial_purchase_requests',
      'commercial_purchase_orders',
      'commercial_goods_receipts',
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
