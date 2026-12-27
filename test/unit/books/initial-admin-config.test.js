import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ensureAuthTables, resolveInitialAdminFromEnv } from '../../../src/models/ledger/db.js';

const ENV_NAMES = [
  'ENTRY_INITIAL_ADMIN_USERNAME',
  'ENTRY_INITIAL_ADMIN_PASSWORD',
  'ENTRY_INITIAL_ADMIN_NAME',
  'ENTRY_INITIAL_ADMIN_EMAIL',
  'ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD',
  'ENTRY_ADMIN_USERNAME',
  'ENTRY_ADMIN_PASSWORD',
];

function withInitialAdminEnv(values, fn) {
  const previous = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  for (const name of ENV_NAMES) {
    if (Object.prototype.hasOwnProperty.call(values, name)) {
      process.env[name] = values[name];
    } else {
      delete process.env[name];
    }
  }
  try {
    return fn();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const validEnv = {
  ENTRY_INITIAL_ADMIN_USERNAME: '  bootstrap.admin  ',
  ENTRY_INITIAL_ADMIN_PASSWORD: 'StrongPassword#2026!',
  ENTRY_INITIAL_ADMIN_NAME: 'Bootstrap Admin',
  ENTRY_INITIAL_ADMIN_EMAIL: 'ADMIN@example.com',
  ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD: '1',
};

test('initial administrator resolver returns null when no bootstrap configuration is supplied', () => {
  withInitialAdminEnv({}, () => {
    assert.equal(resolveInitialAdminFromEnv(), null);
    assert.equal(resolveInitialAdminFromEnv({ skipEnvInitialAdmin: true }), null);
  });
});

test('new initial administrator environment variables are normalized and validated', () => {
  withInitialAdminEnv(validEnv, () => {
    assert.deepEqual(resolveInitialAdminFromEnv(), {
      username: 'bootstrap.admin',
      password: 'StrongPassword#2026!',
      displayName: 'Bootstrap Admin',
      givenName: 'Bootstrap Admin',
      familyName: '',
      email: 'admin@example.com',
      mustChangePassword: true,
    });
  });
});

test('legacy initial administrator aliases remain supported', () => {
  withInitialAdminEnv({
    ENTRY_ADMIN_USERNAME: 'legacy.admin',
    ENTRY_ADMIN_PASSWORD: 'LegacyStrongPassword#2026!',
  }, () => {
    const resolved = resolveInitialAdminFromEnv();
    assert.equal(resolved.username, 'legacy.admin');
    assert.equal(resolved.password, 'LegacyStrongPassword#2026!');
  });
});

test('matching new and legacy credential aliases are accepted but conflicting aliases fail closed', () => {
  withInitialAdminEnv({
    ...validEnv,
    ENTRY_ADMIN_USERNAME: 'bootstrap.admin',
    ENTRY_ADMIN_PASSWORD: 'StrongPassword#2026!',
  }, () => {
    assert.equal(resolveInitialAdminFromEnv().username, 'bootstrap.admin');
  });
  withInitialAdminEnv({
    ...validEnv,
    ENTRY_ADMIN_USERNAME: 'different.admin',
    ENTRY_ADMIN_PASSWORD: 'StrongPassword#2026!',
  }, () => {
    assert.throws(resolveInitialAdminFromEnv, /Conflicting initial administrator credentials/);
  });
  withInitialAdminEnv({
    ...validEnv,
    ENTRY_ADMIN_USERNAME: 'bootstrap.admin',
    ENTRY_ADMIN_PASSWORD: 'DifferentStrongPassword#2026!',
  }, () => {
    assert.throws(resolveInitialAdminFromEnv, /Conflicting initial administrator credentials/);
  });
});

test('partial new, partial legacy and metadata-only environment configuration fail closed', () => {
  withInitialAdminEnv({ ENTRY_INITIAL_ADMIN_USERNAME: 'bootstrap.admin' }, () => {
    assert.throws(resolveInitialAdminFromEnv, /ENTRY_INITIAL_ADMIN_USERNAME and ENTRY_INITIAL_ADMIN_PASSWORD/);
  });
  withInitialAdminEnv({ ENTRY_ADMIN_PASSWORD: 'LegacyStrongPassword#2026!' }, () => {
    assert.throws(resolveInitialAdminFromEnv, /ENTRY_ADMIN_USERNAME and ENTRY_ADMIN_PASSWORD/);
  });
  withInitialAdminEnv({ ENTRY_INITIAL_ADMIN_EMAIL: 'admin@example.com' }, () => {
    assert.throws(resolveInitialAdminFromEnv, /complete username\/password pair/);
  });
  withInitialAdminEnv({ ...validEnv, ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD: 'yes' }, () => {
    assert.throws(resolveInitialAdminFromEnv, /must be 0 or 1/);
  });
});

test('bootstrap accepts the documented minimum and maximum valid field lengths', () => {
  withInitialAdminEnv({
    ENTRY_INITIAL_ADMIN_USERNAME: 'u'.repeat(80),
    ENTRY_INITIAL_ADMIN_PASSWORD: '1234567890',
    ENTRY_INITIAL_ADMIN_NAME: 'N'.repeat(80),
    ENTRY_INITIAL_ADMIN_EMAIL: `${'a'.repeat(108)}@example.com`,
  }, () => {
    const resolved = resolveInitialAdminFromEnv();
    assert.equal(resolved.username.length, 80);
    assert.equal(resolved.givenName.length, 80);
    assert.equal(resolved.email.length, 120);
    assert.equal(resolved.password.length, 10);
  });
});

test('bootstrap username, email, names and password obey their documented bounds', () => {
  const cases = [
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_USERNAME: 'ab' }, /Username must be 3–80 characters/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_USERNAME: 'has white space' }, /Username must be 3–80 characters/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_USERNAME: 'u'.repeat(81) }, /Username must be 3–80 characters/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_EMAIL: 'not-an-email' }, /Enter a valid email address/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_EMAIL: `${'a'.repeat(110)}@example.com` }, /Enter a valid email address/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_NAME: 'N'.repeat(81) }, /First \/ given name must be 80 characters or fewer/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_PASSWORD: 'short' }, /at least 10 characters/],
    [{ ...validEnv, ENTRY_INITIAL_ADMIN_PASSWORD: 'admin' }, /at least 10 characters/],
  ];
  for (const [values, expected] of cases) {
    withInitialAdminEnv(values, () => assert.throws(resolveInitialAdminFromEnv, expected));
  }
});

test('options.initialAdmin is validated as an explicit source and never falls through to process env', () => {
  withInitialAdminEnv(validEnv, () => {
    assert.throws(
      () => resolveInitialAdminFromEnv({ initialAdmin: { username: 'option.admin' } }),
      /configuration is incomplete/,
    );
    assert.throws(
      () => resolveInitialAdminFromEnv({ initialAdmin: {} }),
      /configuration is incomplete/,
    );
  });
});

test('options.initialAdmin uses the same username, email and name validation contract', () => {
  withInitialAdminEnv({}, () => {
    const resolved = resolveInitialAdminFromEnv({
      initialAdmin: {
        username: ' option.admin ',
        password: 'OptionStrongPassword#2026!',
        givenName: 'Option',
        familyName: 'Admin',
        email: 'OPTION@example.com',
      },
    });
    assert.equal(resolved.username, 'option.admin');
    assert.equal(resolved.email, 'option@example.com');
    assert.equal(resolved.givenName, 'Option');
    assert.equal(resolved.familyName, 'Admin');
    assert.throws(
      () => resolveInitialAdminFromEnv({
        initialAdmin: {
          username: 'bad username',
          password: 'OptionStrongPassword#2026!',
        },
      }),
      /Username must be 3–80 characters/,
    );
  });
});

test('valid initial administrator configuration seeds a fresh disposable Books database', () => {
  withInitialAdminEnv(validEnv, () => {
    const db = new DatabaseSync(':memory:');
    try {
      ensureAuthTables(db);
      const user = db.prepare(
        'SELECT username, email, given_name, role, must_change_password FROM users',
      ).get();
      assert.deepEqual({ ...user }, {
        username: 'bootstrap.admin',
        email: 'admin@example.com',
        given_name: 'Bootstrap Admin',
        role: 'admin',
        must_change_password: 1,
      });
      assert.equal(db.isTransaction, false);
    } finally {
      db.close();
    }
  });
});

test('invalid partial bootstrap configuration is rejected before any database schema mutation', () => {
  withInitialAdminEnv({ ENTRY_INITIAL_ADMIN_USERNAME: 'bootstrap.admin' }, () => {
    const db = new DatabaseSync(':memory:');
    try {
      assert.throws(() => ensureAuthTables(db), /configuration is incomplete/);
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      assert.deepEqual(tables, []);
    } finally {
      db.close();
    }
  });
});
