import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePasswordPolicy } from '../../../src/models/auth/password-policy.js';

test('Phase 9: Password policy enforces bounds, rejects username reuse, and blocks common passwords', () => {
  assert.equal(validatePasswordPolicy('').valid, false);
  assert.equal(validatePasswordPolicy('short').valid, false);
  assert.equal(validatePasswordPolicy('a'.repeat(129)).valid, false);
  assert.equal(validatePasswordPolicy('password123').valid, false);
  assert.equal(validatePasswordPolicy('alice_smith', { username: 'alice_smith' }).valid, false);
  assert.equal(validatePasswordPolicy('Correct-Horse-99!', { username: 'alice' }).valid, true);
});
