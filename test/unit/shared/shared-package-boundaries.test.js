import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  utcNowIso,
  withTransaction,
  hashPassword,
  verifyPassword,
  registerTracingBridge,
  getCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithTraceContext,
} from '../../../packages/shared-runtime/index.js';
import { mountStandardModuleEndpoints } from '../../../packages/shared-config/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages');

const PROHIBITED_IMPORT_RE = /(?:from\s+['"]|import\s*\(\s*['"])(?:\.\.\/)+(?:src|apps)\//g;

function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

export function findProhibitedPackageImports(sourceText) {
  return [...String(sourceText || '').matchAll(PROHIBITED_IMPORT_RE)].map((m) => m[0]);
}

test('#918 AC-02 & AC-03: no file under packages/ imports from src/ or apps/', () => {
  const files = collectJsFiles(PACKAGES_DIR);
  assert.ok(files.length > 0, 'Expected shared package JS files under packages/');
  const violations = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const matches = findProhibitedPackageImports(content);
    if (matches.length > 0) {
      violations.push({ file: path.relative(REPO_ROOT, file), matches });
    }
  }
  assert.deepEqual(violations, [], `Prohibited reverse imports found in packages/: ${JSON.stringify(violations)}`);
});

test('#918 AC-03: boundary detector rejects prohibited packages -> src/apps imports and allows packages -> packages imports', () => {
  assert.ok(
    findProhibitedPackageImports("import { foo } from '../../src/models/ledger/db.js';").length > 0,
    'Expected static src/ import to be flagged'
  );
  assert.ok(
    findProhibitedPackageImports("const m = await import('../../apps/payroll/app.js');").length > 0,
    'Expected dynamic apps/ import to be flagged'
  );
  assert.deepEqual(
    findProhibitedPackageImports("import { withTransaction } from '../shared-runtime/index.js';"),
    [],
    'Permitted shared-to-shared import must pass'
  );
});

test('#918 AC-02: shared-runtime primitives (withTransaction savepoints, utcNowIso, password scrypt) work standalone', () => {
  assert.match(utcNowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const hash = hashPassword('CorrectHorseBatteryStaple!');
  assert.equal(verifyPassword('CorrectHorseBatteryStaple!', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  withTransaction(db, () => {
    db.prepare('INSERT INTO items (name) VALUES (?)').run('outer');
    assert.throws(() => {
      withTransaction(db, () => {
        db.prepare('INSERT INTO items (name) VALUES (?)').run('inner-rollback');
        throw new Error('Abort savepoint');
      });
    }, /Abort savepoint/);
  });
  const rows = db.prepare('SELECT name FROM items').all();
  assert.deepEqual(rows.map((r) => r.name), ['outer']);
  db.close();
});

test('#918 AC-02: shared-config mountStandardModuleEndpoints uses injected or default hasPermission without src/ imports', () => {
  const db = new DatabaseSync(':memory:');
  const routes = new Map();
  const fakeRouter = {
    get(routePath, ...handlers) {
      routes.set(`GET ${routePath}`, handlers);
    },
    put(routePath, ...handlers) {
      routes.set(`PUT ${routePath}`, handlers);
    },
  };

  let injectedCalls = 0;
  mountStandardModuleEndpoints(fakeRouter, {
    appKey: 'demo',
    appName: 'Demo Module',
    getContext: () => ({ slug: 'default' }),
    getDb: () => db,
    defaults: { mode: 'standard' },
    allowedKeys: ['mode'],
    requireAuth: (_req, _res, next) => next(),
    hasPermission: (actor, perm) => {
      injectedCalls += 1;
      return actor.customPerm === perm;
    },
  });

  const putHandlers = routes.get('PUT /api/v1/config');
  assert.ok(Array.isArray(putHandlers) && putHandlers.length >= 2);

  const runPipeline = (req) => {
    const response = { statusCode: 200, body: null };
    const res = {
      status(code) {
        response.statusCode = code;
        return this;
      },
      json(payload) {
        response.body = payload;
        return this;
      },
    };
    let idx = 0;
    const next = () => {
      const fn = putHandlers[idx++];
      if (fn) fn(req, res, next);
    };
    next();
    return response;
  };

  const denied = runPipeline({ user: { role: 'viewer' }, body: { mode: 'strict' } });
  assert.equal(denied.statusCode, 403);
  assert.equal(injectedCalls, 1);

  const allowed = runPipeline({ user: { role: 'viewer', customPerm: 'settings.system' }, body: { mode: 'strict' } });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.body.config.mode, 'strict');
  assert.equal(injectedCalls, 2);

  // Verify tracing bridge registration hook works standalone
  const recorded = [];
  registerTracingBridge({
    getCurrentTraceContext: () => ({ traceId: 'tr-test' }),
    recordCurrentTraceEvent: (name, attrs) => recorded.push({ name, attrs }),
    runWithTraceContext: (_ctx, fn) => fn(),
  });
  assert.deepEqual(getCurrentTraceContext(), { traceId: 'tr-test' });
  runWithTraceContext({}, () => recordCurrentTraceEvent('db.test', { ok: true }));
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, 'db.test');

  db.close();
});
