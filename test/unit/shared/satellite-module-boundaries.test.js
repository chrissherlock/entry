import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('#920 AC-03.1: migrated satellite services consume transaction/time primitives from packages/shared-runtime instead of src/models/ledger/db.js', () => {
  const migratedServices = [
    'apps/projects/service.js',
    'apps/leasing/service.js',
    'apps/stock/inventory-service.js',
    'apps/payroll/payroll-service.js',
  ];

  for (const relPath of migratedServices) {
    const src = readRepoFile(relPath);
    assert.doesNotMatch(
      src,
      /import\s*\{[^}]*\b(withTransaction|runInTransaction|utcNowIso)\b[^}]*\}\s*from\s*['"][^'"]*src\/models\/ledger\/db\.js['"]/,
      `${relPath} must import transaction/time primitives from packages/shared-runtime, not src/models/ledger/db.js`
    );
    assert.match(
      src,
      /from\s*['"]\.\.\/\.\.\/packages\/shared-runtime\/index\.js['"]/,
      `${relPath} must import from packages/shared-runtime/index.js`
    );
  }
});

test('#920 AC-02.1: migrated Projects HTTP router contains zero direct SQL queries', () => {
  const src = readRepoFile('apps/projects/app.js');
  assert.doesNotMatch(src, /\.prepare\s*\(/, 'apps/projects/app.js must delegate SQL to service.js');
});

test('#920 AC-04.1: documented satellite service factories expose JSDoc contracts with @param, @returns, and @throws', () => {
  const factories = [
    { file: 'apps/projects/service.js', fn: 'createProjectsService' },
    { file: 'apps/leasing/service.js', fn: 'createLeasingService' },
    { file: 'apps/stock/inventory-service.js', fn: 'createInventory' },
    { file: 'apps/receivables/service.js', fn: 'createReceivablesService' },
    { file: 'apps/payroll/payroll-service.js', fn: 'createPayroll' },
  ];

  for (const { file, fn } of factories) {
    const src = readRepoFile(file);
    const re = new RegExp(`/\\*\\*[\\s\\S]*?\\*/\\s*export function ${fn}\\b`);
    const match = src.match(re);
    assert.ok(match, `${file} must have an adjacent JSDoc block on export function ${fn}`);
    const jsdoc = match[0];
    assert.match(jsdoc, /@param\b/, `${file}:${fn} JSDoc must declare @param`);
    assert.match(jsdoc, /@returns\b/, `${file}:${fn} JSDoc must declare @returns`);
    assert.match(jsdoc, /@throws\b/, `${file}:${fn} JSDoc must declare @throws`);
  }
});
