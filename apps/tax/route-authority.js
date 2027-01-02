/** Module-owned route authority policy (#1137). */
export const MODULE_ROUTE_RULES = Object.freeze([
  Object.freeze({ method: 'GET', path: '/api/v1/periods', pattern: "^/api/v1/periods$", node: 'tax:return:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/periods', pattern: "^/api/v1/periods$", node: 'tax:return:create' }),
  Object.freeze({ method: 'PATCH', path: '/api/v1/periods/:id/status', pattern: "^/api/v1/periods/[^/]+/status$", node: 'tax:return:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/loan-interest-summaries/ingest', pattern: "^/api/v1/loan-interest-summaries/ingest$", node: 'tax:return:create' }),
  Object.freeze({ method: 'POST', path: '/api/v1/employee-vehicle/gst-component-assessments', pattern: "^/api/v1/employee-vehicle/gst-component-assessments$", node: 'tax:return:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/employee-vehicle/gst-component-assessments/:id', pattern: "^/api/v1/employee-vehicle/gst-component-assessments/[^/]+$", node: 'tax:return:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/employee-vehicle/gst-component-assessments/:id/decision', pattern: "^/api/v1/employee-vehicle/gst-component-assessments/[^/]+/decision$", node: 'tax:return:approve' }),
  Object.freeze({ method: 'POST', path: '/api/v1/employee-vehicle/fbt-assessments', pattern: "^/api/v1/employee-vehicle/fbt-assessments$", node: 'tax:return:create' }),
  Object.freeze({ method: 'GET', path: '/api/v1/employee-vehicle/fbt-assessments/:id', pattern: "^/api/v1/employee-vehicle/fbt-assessments/[^/]+$", node: 'tax:return:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/employee-vehicle/fbt-assessments/:id/decision', pattern: "^/api/v1/employee-vehicle/fbt-assessments/[^/]+/decision$", node: 'tax:return:approve' }),
  Object.freeze({ method: 'GET', path: '/api/v1/periods/:id/workpaper', pattern: "^/api/v1/periods/[^/]+/workpaper$", node: 'tax:return:read' }),
  Object.freeze({ method: 'POST', path: '/api/v1/periods/:id/review-pack', pattern: "^/api/v1/periods/[^/]+/review-pack$", node: 'tax:return:approve' }),
  Object.freeze({ method: 'GET', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'tax:return:read' }),
  Object.freeze({ method: 'PUT', path: '/api/v1/config', pattern: "^/api/v1/config$", node: 'tax:return:create' }),
]);
