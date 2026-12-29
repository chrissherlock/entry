import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

/**
 * Audited baseline of source files permitted to import `node:sqlite` directly (ADR-0026, #926).
 * Removing a file's `node:sqlite` import is allowed; adding a new unapproved file fails this test.
 */
export const SQLITE_IMPORT_ALLOWLIST = new Set([
  'apps/assets/db.js',
  'apps/investments/db.js',
  'apps/leases/db.js',
  'apps/leasing/db.js',
  'apps/leasing/migrate-novated.js',
  'apps/loans/db.js',
  'apps/payables/db.js',
  'apps/payroll/db.js',
  'apps/projects/db.js',
  'apps/receivables/db.js',
  'apps/stock/db.js',
  'apps/tax/db.js',
  'apps/treasury/db.js',
  'packages/shared-identity/index.js',
  'src/models/auth/local-erp-identity.js',
  'src/models/catalog/catalog.js',
  'src/models/catalog/erp-identity-integrity.js',
  'src/models/catalog/erp-identity-migration.js',
  'src/models/catalog/erp-identity-repair.js',
  'src/models/catalog/erp-identity-schema.js',
  'src/models/catalog/migrate-to-catalog.js',
  'src/models/core/db.js',
  'src/models/diagnostics/trace-store-worker.js',
  'src/models/diagnostics/trace-store.js',
  'src/models/erp/erp-db.js',
  'src/models/ledger/db.js'
]);

const SCAN_ROOTS = ['src', 'apps', 'packages'];
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const SQLITE_IMPORT_RE = /(?:from\s+['"]node:sqlite['"]|require\(\s*['"]node:sqlite['"]\s*\)|import\(\s*['"]node:sqlite['"]\s*\))/;

function stripJSDocComments(source) {
  // JSDoc import('node:sqlite').DatabaseSync annotations are type references,
  // not runtime imports or database-connection ownership.
  return source.replace(/\\/\\*\\*[\\s\\S]*?\\*\\//g, '');
}

function hasDirectSqliteImport(source) {
  return SQLITE_IMPORT_RE.test(stripJSDocComments(source));
}

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

export function findDirectSqliteImporters(rootDir = REPO_ROOT) {
  const importers = [];
  for (const relRoot of SCAN_ROOTS) {
    const files = walkSourceFiles(path.join(rootDir, relRoot));
    for (const filePath of files) {
      const source = fs.readFileSync(filePath, 'utf8');
      if (hasDirectSqliteImport(source)) {
        importers.push(path.relative(rootDir, filePath).split(path.sep).join('/'));
      }
    }
  }
  return importers.sort();
}

export function evaluateSqliteImportBoundary(importers, allowlist = SQLITE_IMPORT_ALLOWLIST) {
  return importers.filter(file => !allowlist.has(file));
}

test('#926 (ADR-0026): no new source file outside the approved baseline imports node:sqlite directly', () => {
  const importers = findDirectSqliteImporters(REPO_ROOT);
  const violations = evaluateSqliteImportBoundary(importers, SQLITE_IMPORT_ALLOWLIST);
  assert.deepEqual(
    violations,
    [],
    `Unapproved direct node:sqlite import(s) found: ${violations.join(', ')}. ` +
      'Route persistence through an existing storage module or record an ADR-0026 amendment.'
  );
  assert.ok(importers.length <= SQLITE_IMPORT_ALLOWLIST.size, 'Importer count must not exceed baseline allowlist');
});

test('#926 (ADR-0026): JSDoc SQLite types are not runtime imports', () => {
  assert.equal(
    hasDirectSqliteImport("/** @param {import('node:sqlite').DatabaseSync} db */\\nfunction useDb(db) {}"),
    false
  );
  assert.equal(
    hasDirectSqliteImport("const { DatabaseSync } = await import('node:sqlite');"),
    true
  );
});

test('#926 (ADR-0026): boundary detector rejects unapproved imports and allows removals', () => {
  const withNewFile = [...SQLITE_IMPORT_ALLOWLIST, 'src/controllers/rogue-direct-sqlite.js'];
  assert.deepEqual(
    evaluateSqliteImportBoundary(withNewFile, SQLITE_IMPORT_ALLOWLIST),
    ['src/controllers/rogue-direct-sqlite.js']
  );

  const withRemoval = [...SQLITE_IMPORT_ALLOWLIST].slice(1);
  assert.deepEqual(evaluateSqliteImportBoundary(withRemoval, SQLITE_IMPORT_ALLOWLIST), []);
});
