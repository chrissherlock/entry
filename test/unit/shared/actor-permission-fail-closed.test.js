import test from 'node:test';
import assert from 'node:assert/strict';
import { actorHasPermission } from '../../../src/models/auth/permissions.js';

test('#105: actorHasPermission fails closed when actor is null or undefined', () => {
  assert.equal(actorHasPermission(null, 'journal.create'), false);
  assert.equal(actorHasPermission(undefined, 'users.manage'), false);
  assert.equal(actorHasPermission({ role: 'admin' }, 'users.manage'), true);
});
