import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURRENT_UI_RELEASE,
  MODULE_MANIFESTS,
  SUPPORTED_ACCOUNTING_COMMAND_VERSIONS,
  SUPPORTED_LEDGER_EVENT_VERSIONS,
  UI_RELEASES,
  evaluateCompatibilityMatrix,
  resolveUiRelease,
} from '../../../src/models/shared/compatibility.js';
import { createDatabase } from '../../../src/models/ledger/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('#63: Compatibility matrix, OpenAPI v1.json, books-v1.md, and live books.db user_version have zero drift', () => {
  const matrixEval = evaluateCompatibilityMatrix();
  assert.equal(matrixEval.compatible, true, `Incompatible module manifests: ${JSON.stringify(matrixEval.issues)}`);

  const booksApiVer = MODULE_MANIFESTS.books.provides['books-api'];
  const booksDbVer = MODULE_MANIFESTS.books.dbSchemaVersion;
  const ledgerEventsVer = MODULE_MANIFESTS.books.provides['ledger-events'];

  // 1. OpenAPI info.version matches books-api minor version
  const openapi = JSON.parse(fs.readFileSync(path.join(rootDir, 'docs', 'openapi', 'v1.json'), 'utf8'));
  assert.ok(
    openapi.info.version.startsWith(`${booksApiVer}.`) || openapi.info.version === booksApiVer,
    `OpenAPI info.version (${openapi.info.version}) drifted from books-api (${booksApiVer})`
  );

  // 2. Core documented endpoints exist in OpenAPI v1.json
  const requiredPaths = [
    '/ledger-events',
    '/accounting/commands',
    '/posting-rules',
    '/posting-rules/preview',
    '/reports/control-account-tie-out',
  ];
  for (const p of requiredPaths) {
    assert.ok(openapi.paths?.[p], `OpenAPI v1.json is missing required path "${p}"`);
  }

  // 3. books-v1.md matches authoritative books-api, books.db, and ledger-events versions
  const booksMd = fs.readFileSync(path.join(rootDir, 'docs', 'api', 'books-v1.md'), 'utf8');
  assert.match(booksMd, new RegExp(`books-api ${booksApiVer.replace('.', '\\.')}`));
  assert.match(booksMd, new RegExp(`books\\.db\` v${booksDbVer}`));
  assert.match(booksMd, new RegExp(`ledger-events ${ledgerEventsVer.replace('.', '\\.')}`));

  // 4. Compatibility matrix spec matches authoritative versions
  const matrixDoc = fs.readFileSync(
    path.join(rootDir, 'docs', 'specs', 'books-api-and-db-compatibility-matrix.md'),
    'utf8'
  );
  assert.match(matrixDoc, new RegExp(`\`${booksApiVer.replace('.', '\\.')}\``));
  assert.match(matrixDoc, new RegExp(`\`v${booksDbVer}\``));
  assert.ok(SUPPORTED_LEDGER_EVENT_VERSIONS.includes(1));
  assert.deepEqual([...SUPPORTED_ACCOUNTING_COMMAND_VERSIONS], [1]);
  assert.deepEqual(matrixEval.supportedAccountingCommandVersions, [1]);

  // 5. Platform UI/UX release registry (Australian Landmarks series; active UI is per-user)
  assert.equal(UI_RELEASES['1.0'].codename, 'Kosciuszko');
  assert.equal(UI_RELEASES['2.0'].codename, 'Daintree');
  assert.equal(CURRENT_UI_RELEASE.version, '2.0');
  assert.equal(CURRENT_UI_RELEASE.codename, 'Daintree');
  assert.equal(matrixEval.uiVersion, '2.0');
  assert.equal(matrixEval.uiCodename, 'Daintree');
  assert.ok(Array.isArray(matrixEval.uiReleases) && matrixEval.uiReleases.length >= 2);
  assert.equal(resolveUiRelease(null), null);
  assert.equal(resolveUiRelease('2.1')?.codename, 'Daintree');
  for (const check of matrixEval.checks) {
    assert.equal('uiVersion' in check, false, `Compatibility row for ${check.moduleType} should not track per-module uiVersion`);
  }
  assert.match(matrixDoc, /Kosciuszko/);
  assert.match(matrixDoc, /Daintree/);

  // 6. Freshly initialized books.db PRAGMA user_version matches MODULE_MANIFESTS.books.dbSchemaVersion
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-compat-'));
  const dbPath = path.join(tmpDir, 'books.db');
  const db = createDatabase(dbPath);
  try {
    const uv = Number(db.prepare('PRAGMA user_version').get().user_version);
    assert.equal(uv, booksDbVer, `Live books.db user_version (${uv}) drifted from MODULE_MANIFESTS (${booksDbVer})`);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
