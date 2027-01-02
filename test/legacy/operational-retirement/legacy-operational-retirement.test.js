import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_OPERATIONAL_ROUTES,
  createLegacyOperationalGuard,
} from '../../../src/middleware/legacy-operational-deprecation.js';

function invokeGuard(guard, { method = 'GET', path = '/inventory' } = {}) {
  const headers = {};
  let statusCode = 200;
  let body = null;
  let nextCalled = false;

  const req = { method, path, requestId: 'req_test_64' };
  const res = {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  guard(req, res, () => {
    nextCalled = true;
  });
  return { headers, statusCode, body, nextCalled };
}

test('#159: Remaining legacy operational prefixes identify their canonical module without a sunset window', () => {
  assert.equal(LEGACY_OPERATIONAL_ROUTES.length, 10);
  const guard = createLegacyOperationalGuard({ blockWrites: false });

  for (const r of LEGACY_OPERATIONAL_ROUTES) {
    const res = invokeGuard(guard, { method: 'GET', path: r.legacyPrefix });
    assert.equal(res.nextCalled, true);
    assert.equal(res.headers['deprecation'], undefined);
    assert.equal(res.headers['sunset'], undefined);
    assert.equal(res.headers['x-canonical-module'], r.canonicalModuleId);
    assert.equal(res.headers['link'], `<${r.canonicalApiBase}>; rel=\"successor-version\"`);
  }

  // Non-legacy Books routes (e.g., /ledger-events) are untouched
  const booksRes = invokeGuard(guard, { method: 'POST', path: '/ledger-events' });
  assert.equal(booksRes.nextCalled, true);
  assert.equal(booksRes.headers['deprecation'], undefined);
});

test('#159: Write-freeze mode blocks mutating requests to legacy operational routes with 410 while allowing GET reads and /ledger-events', () => {
  const guard = createLegacyOperationalGuard({ blockWrites: true });

  for (const r of LEGACY_OPERATIONAL_ROUTES) {
    const postRes = invokeGuard(guard, { method: 'POST', path: `${r.legacyPrefix}/items` });
    assert.equal(postRes.nextCalled, false);
    assert.equal(postRes.statusCode, 410);
    assert.equal(postRes.body.code, 'LEGACY_OPERATIONAL_WRITE_RETIRED');
    assert.equal(postRes.body.canonicalModuleId, r.canonicalModuleId);

    const getRes = invokeGuard(guard, { method: 'GET', path: r.legacyPrefix });
    assert.equal(getRes.nextCalled, true, `Read-only GET should still be allowed on ${r.legacyPrefix}`);
  }

  // Authoritative financial-event ingestion into Entry.Books remains open
  const eventsRes = invokeGuard(guard, { method: 'POST', path: '/ledger-events' });
  assert.equal(eventsRes.nextCalled, true);
});
