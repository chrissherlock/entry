/**
 * Legacy Operational Endpoint Deprecation & Write-Retirement Guard (Issue #64).
 *
 * Marks legacy operational subledger routes still mounted inside Entry.Books
 * with RFC 8594 `Deprecation` / `Sunset` / `X-Canonical-Module` headers and
 * optionally blocks new writes (`410 LEGACY_OPERATIONAL_WRITE_RETIRED`) once
 * an installation has cut over to the extracted Tier 3 specialist modules.
 */

export const LEGACY_OPERATIONAL_SUNSET_HTTP_DATE = 'Wed, 30 Jun 2027 00:00:00 GMT';

export const LEGACY_OPERATIONAL_ROUTES = Object.freeze([
  Object.freeze({
    legacyPrefix: '/inventory',
    canonicalModuleId: 'entry.stock',
    canonicalApiBase: '/stock/api/v1',
    legacyTables: Object.freeze(['inventory_items', 'inventory_movements']),
  }),
  Object.freeze({
    legacyPrefix: '/payroll',
    canonicalModuleId: 'entry.pay',
    canonicalApiBase: '/payroll/api/v1',
    legacyTables: Object.freeze(['payroll_runs', 'payroll_lines']),
  }),
  Object.freeze({
    legacyPrefix: '/loan-audits',
    canonicalModuleId: 'entry.loan',
    canonicalApiBase: '/loans/api/v1',
    legacyTables: Object.freeze(['loan_audit_accounts', 'loan_audit_transactions', 'loan_audit_rate_changes']),
  }),
  Object.freeze({
    legacyPrefix: '/invoices',
    canonicalModuleId: 'entry.receivables',
    canonicalApiBase: '/receivables/api/v1',
    legacyTables: Object.freeze(['invoices', 'invoice_lines']),
  }),
  Object.freeze({
    legacyPrefix: '/invoice-payments',
    canonicalModuleId: 'entry.receivables',
    canonicalApiBase: '/receivables/api/v1/receipts',
    legacyTables: Object.freeze(['invoice_payments', 'invoice_payment_allocations']),
  }),
  Object.freeze({
    legacyPrefix: '/credit-memos',
    canonicalModuleId: 'entry.receivables',
    canonicalApiBase: '/receivables/api/v1/invoices',
    legacyTables: Object.freeze(['credit_memos']),
  }),
  Object.freeze({
    legacyPrefix: '/reports/ar-aging',
    canonicalModuleId: 'entry.receivables',
    canonicalApiBase: '/receivables/api/v1/reports/aging',
    legacyTables: Object.freeze(['invoices', 'invoice_payments', 'credit_memos']),
  }),
  Object.freeze({
    legacyPrefix: '/customers',
    canonicalModuleId: 'entry.receivables',
    canonicalApiBase: '/receivables/api/v1/customers',
    legacyTables: Object.freeze(['contacts']),
  }),
  Object.freeze({
    legacyPrefix: '/novated-leases',
    canonicalModuleId: 'entry.lease',
    canonicalApiBase: '/leases/api/v1',
    legacyTables: Object.freeze([
      'novated_packaging_accounts',
      'novated_lease_vehicles',
      'novated_deduction_schedules',
      'novated_packaging_transactions',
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

    res.setHeader('Deprecation', 'true');
    res.setHeader('Sunset', LEGACY_OPERATIONAL_SUNSET_HTTP_DATE);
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
