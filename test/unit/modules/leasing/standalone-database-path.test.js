import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { resolveStandaloneLeasingDatabasePath } from '../../../../apps/leasing/database-path.js';

const releaseRoot = '/opt/entry/releases/42';
const legacyPath = path.join(releaseRoot, 'data', 'leasing.sqlite');

test('developer checkout retains the historical release-relative database default', () => {
  assert.equal(
    resolveStandaloneLeasingDatabasePath({ env: { NODE_ENV: 'development' }, releaseRoot }),
    legacyPath
  );
});

test('production defaults beneath DATA_DIR in a stable shared-state location', () => {
  assert.equal(
    resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'production', DATA_DIR: '/srv/entry state' },
      releaseRoot,
      existsSync: () => false,
    }),
    '/srv/entry state/leasing/standalone.sqlite'
  );
});

test('system-wide mode uses /var/lib/entry when DATA_DIR is absent', () => {
  assert.equal(
    resolveStandaloneLeasingDatabasePath({
      env: { ENTRY_SYSTEM_WIDE: '1', NODE_ENV: 'development' },
      releaseRoot,
      existsSync: () => false,
    }),
    '/var/lib/entry/leasing/standalone.sqlite'
  );
});

test('production alias prod also selects stable shared state', () => {
  assert.equal(
    resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'prod' },
      releaseRoot,
      existsSync: () => false,
    }),
    '/var/lib/entry/leasing/standalone.sqlite'
  );
});

test('explicit LEASING_DB_PATH is preserved and takes precedence', () => {
  const configured = '/mnt/operator leases/primary.sqlite';
  assert.equal(
    resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'production', DATA_DIR: '/var/lib/entry', LEASING_DB_PATH: configured },
      releaseRoot,
      existsSync: () => { throw new Error('explicit path must bypass default-path probing'); },
    }),
    configured
  );
});

test('existing legacy production database blocks silent creation at the new default', () => {
  assert.throws(
    () => resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'production' },
      releaseRoot,
      existsSync: (candidate) => candidate === legacyPath,
    }),
    /legacy release-relative database exists but the stable database does not/
  );
});

test('coexisting legacy and stable databases require explicit operator selection', () => {
  assert.throws(
    () => resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'production' },
      releaseRoot,
      existsSync: () => true,
    }),
    /both the legacy release-relative database and the stable database exist/
  );
});

test('an already-established stable database is reused after the legacy file is retired', () => {
  assert.equal(
    resolveStandaloneLeasingDatabasePath({
      env: { NODE_ENV: 'production' },
      releaseRoot,
      existsSync: (candidate) => candidate === '/var/lib/entry/leasing/standalone.sqlite',
    }),
    '/var/lib/entry/leasing/standalone.sqlite'
  );
});
