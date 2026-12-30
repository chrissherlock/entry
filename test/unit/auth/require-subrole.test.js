import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actorSatisfiesSubrole,
  createRequireSubroleMiddleware,
} from '../../../src/middleware/require-subrole.js';
import { compileSubrolesToCapabilities } from '../../../src/models/auth/subrole-registry.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('ADR-0035 AC-03.1: requireSubrole fails fast on unknown subroles and enforces fail-closed 403 + Admin Duty isolation', () => {
  const requireSubrole = createRequireSubroleMiddleware((req) => req._resolved);

  // Fail-fast at route registration on unknown or :none subrole keys
  assert.throws(() => requireSubrole('books:journal:not_real'), /unknown or empty/);
  assert.throws(() => requireSubrole('books:journal:none'), /unknown or empty/);

  const guard = requireSubrole('books:journal:preparer');

  // Unauthenticated -> 401
  const res401 = createMockRes();
  let nextCalled = false;
  guard({ user: null }, res401, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res401.statusCode, 401);

  // Missing required subrole (viewer only) -> 403 MISSING_SUBROLE
  const viewerCaps = compileSubrolesToCapabilities(['books:journal:viewer']).capabilities;
  const res403 = createMockRes();
  guard({ user: { id: 1 }, _resolved: { activeDuty: 'operational', capabilities: viewerCaps } }, res403, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res403.statusCode, 403);
  assert.equal(res403.body.code, 'MISSING_SUBROLE');
  assert.deepEqual(res403.body.requiredSubroles, ['books:journal:preparer']);

  // Superset subrole (Journal Full Operator) satisfies Journal Preparer -> passes
  const fullCaps = compileSubrolesToCapabilities([
    'books:account:lookup',
    'books:tax_code:lookup',
    'books:journal:full_operator_sod',
  ]).capabilities;
  assert.equal(actorSatisfiesSubrole(fullCaps, 'books:journal:preparer'), true);
  assert.equal(actorSatisfiesSubrole(fullCaps, 'books:journal:approver'), true);

  const res200 = createMockRes();
  guard({ user: { id: 2 }, _resolved: { activeDuty: 'operational', capabilities: fullCaps } }, res200, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  // Admin Duty blocked by default on operational subrole, allowed only when allowAdminDuty: true
  const resAdminBlocked = createMockRes();
  nextCalled = false;
  guard({ user: { id: 3, hasAdminDuty: true }, _resolved: { activeDuty: 'admin', capabilities: [] } }, resAdminBlocked, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(resAdminBlocked.statusCode, 403);

  const adminAllowedGuard = requireSubrole('books:account:administrator', { allowAdminDuty: true });
  const resAdminOk = createMockRes();
  adminAllowedGuard({ user: { id: 3, hasAdminDuty: true }, _resolved: { activeDuty: 'admin', capabilities: [] } }, resAdminOk, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
