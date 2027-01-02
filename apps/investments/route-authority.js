/** Module-owned route authority policy (#1137). */
export const MODULE_ROUTE_RULES = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/v1/securities', pattern: "^/api/v1/securities$", node: 'investments:security:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/securities', pattern: "^/api/v1/securities$", node: 'investments:trade:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/securities/:id', pattern: "^/api/v1/securities/[^/]+$", node: 'investments:security:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/securities/:id', pattern: "^/api/v1/securities/[^/]+$", node: 'investments:trade:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/trades/buy', pattern: "^/api/v1/trades/buy$", node: 'investments:trade:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/trades/sell', pattern: "^/api/v1/trades/sell$", node: 'investments:trade:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/reconciliation/control-balances', pattern: "^/api/v1/reconciliation/control-balances$", node: 'investments:security:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/outbox/dispatch', pattern: "^/api/v1/outbox/dispatch$", node: 'investments:outbox:release' }),
  Object.freeze({ method: 'GET', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'investments:security:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'investments:trade:create' }),
]);
