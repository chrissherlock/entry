/** Module-owned route authority policy (#1137). */
export const MODULE_ROUTE_RULES = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/v1/accounting-mappings', pattern: "^/api/v1/accounting-mappings$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/accounting-mappings', pattern: "^/api/v1/accounting-mappings$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/status', pattern: "^/api/v1/status$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'GET', path: '/api/v1/runs', pattern: "^/api/v1/runs$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/runs', pattern: "^/api/v1/runs$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/parse-csv', pattern: "^/api/v1/parse-csv$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/calculations', pattern: "^/api/v1/calculations$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/calculations/:id/post', pattern: "^/api/v1/calculations/[^/]+/post$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/acknowledgement-outbox/dispatch', pattern: "^/api/v1/acknowledgement-outbox/dispatch$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/calculations/:id', pattern: "^/api/v1/calculations/[^/]+$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/gross-to-net/calculate', pattern: "^/api/v1/gross-to-net/calculate$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/pay-runs/validate-transition', pattern: "^/api/v1/pay-runs/validate-transition$", node: 'payroll:run:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/reconciliation/control-balances', pattern: "^/api/v1/reconciliation/control-balances$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'GET', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'payroll:run:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'payroll:run:create' }),
]);
