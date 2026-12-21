import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validatePasswordPolicy,
  isDevelopmentWeakPasswordMode,
  getEffectiveMinPasswordLength,
} from '../../../src/models/auth/password-policy.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createAuth } from '../../../src/models/auth/auth.js';

function withNodeEnv(envVal, fn) {
  const prev = process.env.NODE_ENV;
  if (envVal === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = envVal;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
}

test('Weak password relaxation is strictly restricted to NODE_ENV=development', () => {
  withNodeEnv('production', () => {
    assert.equal(isDevelopmentWeakPasswordMode(), false);
    assert.equal(getEffectiveMinPasswordLength(8), 8);
    assert.equal(validatePasswordPolicy('chris', { username: 'chris', minLength: 10 }).valid, false);
    assert.equal(validatePasswordPolicy('chris', { username: 'other', minLength: 8 }).valid, false);
  });

  withNodeEnv('test', () => {
    assert.equal(isDevelopmentWeakPasswordMode(), false);
    assert.equal(validatePasswordPolicy('chris', { username: 'chris', minLength: 10 }).valid, false);
  });

  withNodeEnv('development', () => {
    assert.equal(isDevelopmentWeakPasswordMode(), true);
    assert.equal(getEffectiveMinPasswordLength(8), 1);
    assert.equal(validatePasswordPolicy('chris', { username: 'chris', minLength: 10 }).valid, true);
    assert.equal(validatePasswordPolicy('', { username: 'chris' }).valid, false);
    assert.equal(validatePasswordPolicy('a'.repeat(129), { username: 'chris' }).valid, false);
  });
});

test('NODE_ENV=development allows username=chris with identical operational and admin duty password=chris, while production rejects it', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-dev-pw-'));
  const db = createDatabase(path.join(tmpDir, 'books.db'));
  const auth = createAuth(db);

  try {
    withNodeEnv('production', () => {
      assert.throws(
        () =>
          auth.createUser({
            username: 'chris_prod',
            givenName: 'Chris',
            familyName: 'Sherlock',
            password: 'chris',
            role: 'owner',
            adminRole: 'admin',
            adminPassword: 'chris',
          }),
        /at least|characters|match|different/i
      );
    });

    withNodeEnv('development', () => {
      const created = auth.createUser({
        username: 'chris',
        givenName: 'Chris',
        familyName: 'Sherlock',
        password: 'chris',
        role: 'owner',
        adminRole: 'admin',
        adminPassword: 'chris',
      });
      assert.equal(created.username, 'chris');
      assert.equal(created.hasSeparateAdminPassword, true);
      assert.equal(auth.getSystemSettings().minPasswordLength, 1);
    });
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('First-run setup skips setupToken strictly in NODE_ENV=development and enforces it in production', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-dev-setup-'));
  const db = createDatabase(path.join(tmpDir, 'books.db'));
  const auth = createAuth(db);

  try {
    withNodeEnv('production', () => {
      assert.throws(
        () =>
          auth.completeFirstRunSetup({
            setupToken: '',
            username: 'chris',
            displayName: 'Chris',
            password: 'StrongPassword#2026!',
          }),
        /setup token|Invalid|required/i
      );
    });

    withNodeEnv('development', () => {
      const result = auth.completeFirstRunSetup({
        setupToken: '',
        username: 'chris',
        displayName: 'Chris',
        password: 'chris',
      });
      assert.equal(result.user.username, 'chris');
      assert.ok(result.token);
    });
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
