import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPABILITY_REGISTRY } from '../../../src/models/auth/permission-graph.js';
import { createModuleRouteAuthority } from '../../../src/middleware/module-route-authority.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const modules = ['payables','treasury','leasing','tax','assets','projects','investments','loans','payroll','receivables','stock'];
const validExemptions = new Set(['public-diagnostic','machine-signed','delegated-outbox','module-existing-guard']);

function routeRegexFromPath(routePath) {
  const escaped = routePath.split('/').map((seg) => {
    if (seg.startsWith(':')) return '[^/]+';
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '\\-');
  }).join('/');
  return new RegExp(`^${escaped}$`);
}

test('#1137 AC-04: every satellite module API route has one explicit canonical authority disposition', async () => {
  for (const mod of modules) {
    const rules = (await import(`../../../apps/${mod}/route-authority.js`)).MODULE_ROUTE_RULES;
    const appSource = fs.readFileSync(path.join(root, 'apps', mod, 'app.js'), 'utf8');
    const routes = [];
    const routePattern = /router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
    let match;
    while ((match = routePattern.exec(appSource)) !== null) {
      const method = match[1].toUpperCase();
      const routePath = match[2];
      if (routePath === '/' || routePath === '/health' || !routePath.startsWith('/api/v1')) continue;
      routes.push({ method, path: routePath });
    }
    for (const route of routes) {
      const matching = rules.filter((rule) => rule.method === route.method && rule.path === route.path);
      assert.equal(matching.length, 1, `${mod} ${route.method} ${route.path} must have exactly one route-authority disposition`);
      const rule = matching[0];
      if (rule.exemption) {
        assert.ok(validExemptions.has(rule.exemption), `${mod} ${route.path} has unknown exemption ${rule.exemption}`);
      } else {
        assert.ok(CAPABILITY_REGISTRY[rule.node], `${mod} ${route.path} references unknown capability node ${rule.node}`);
      }
    }
    for (const rule of rules) {
      if (rule.exemption) continue;
      assert.ok(CAPABILITY_REGISTRY[rule.node], `${mod} ${rule.method} ${rule.path} references unknown capability node ${rule.node}`);
    }
    for (const rule of rules) {
      const sharedStandard = rule.path === '/api/v1/config' && ['GET', 'PUT'].includes(rule.method);
      assert.ok(sharedStandard || routes.some((route) => route.method === rule.method && rule.path === rule.path), `${mod} policy declares unknown route ${rule.method} ${rule.path}`);
    }
  }
});

test('#1137 AC-03/AC-04: module authority middleware denies missing/undeclared authority and invokes declared node', async () => {
  const calls = [];
  const guard = createModuleRouteAuthority({
    moduleKey: 'entry.test',
    rules: [{ method: 'POST', path: '/api/v1/widgets', pattern: '^/api/v1/widgets$', node: 'payables:bill:create' }],
    requireCapabilityNode: (node) => (req, res, next) => {
      calls.push({ node, user: req.user?.id || null });
      if (!req.user || req.user.capabilities?.includes(node)) return next();
      return res.status(403).json({ code: 'MISSING_CAPABILITY' });
    },
  });
  const invoke = (req) => new Promise((resolve) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; resolve(this); } };
    guard(req, res, () => { res.statusCode = 204; resolve(res); });
  });
  const allowed = await invoke({ method: 'POST', path: '/api/v1/widgets', user: { id: 1, capabilities: ['payables:bill:create'] } });
  assert.equal(allowed.statusCode, 204);
  assert.deepEqual(calls[0], { node: 'payables:bill:create', user: 1 });
  const denied = await invoke({ method: 'POST', path: '/api/v1/widgets', user: { id: 2, capabilities: [] } });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.code, 'MISSING_CAPABILITY');
  const undeclared = await invoke({ method: 'GET', path: '/api/v1/undeclared', user: { id: 3, capabilities: ['payables:bill:create'] } });
  assert.equal(undeclared.statusCode, 403);
  assert.equal(undeclared.body.code, 'ROUTE_AUTHORITY_UNDECLARED');
});
