/** Module-owned route authority policy (#1137). */
export const MODULE_ROUTE_RULES = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/v1/assets', pattern: "^/api/v1/assets$", node: 'assets:asset:read' }),
  Object.freeze({ method: 'GET', path: '/api/v1/reconciliation/control-balances', pattern: "^/api/v1/reconciliation/control-balances$", node: 'assets:asset:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/assets', pattern: "^/api/v1/assets$", node: 'assets:asset:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/assets/:id/depreciate', pattern: "^/api/v1/assets/[^/]+/depreciate$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'POST', path: '/api/v1/assets/:id/impair', pattern: "^/api/v1/assets/[^/]+/impair$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'POST', path: '/api/v1/assets/events/:outboxEventId/reverse', pattern: "^/api/v1/assets/events/[^/]+/reverse$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'POST', path: '/api/v1/assets/:id/dispose', pattern: "^/api/v1/assets/[^/]+/dispose$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'GET', path: '/api/v1/outbox', pattern: "^/api/v1/outbox$", node: 'assets:outbox:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/outbox/dispatch', pattern: "^/api/v1/outbox/dispatch$", node: 'assets:outbox:release' }),
  Object.freeze({ method: 'POST', path: '/api/v1/capital-purchase-requests', pattern: "^/api/v1/capital-purchase-requests$", node: 'assets:asset:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/capital-purchase-requests', pattern: "^/api/v1/capital-purchase-requests$", node: 'assets:asset:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/capital-purchase-requests/:id/capitalize', pattern: "^/api/v1/capital-purchase-requests/[^/]+/capitalize$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'POST', path: '/api/v1/capital-purchase-requests/:id/reject', pattern: "^/api/v1/capital-purchase-requests/[^/]+/reject$", node: 'assets:asset:approve' }),
  Object.freeze({ method: 'GET', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'assets:asset:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'assets:asset:create' }),
]);
