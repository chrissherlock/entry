import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

test('#1134 AC-03.1: shared migration runner has no dependency on Books ledger database internals', () => {
  const migrations = readRepoFile('src/models/shared/migrations.js');
  assert.match(
    migrations,
    /from\s*['"][^'"]*packages\/shared-runtime\/index\.js['"]/,
    'shared migration runner must obtain utcNowIso from shared-runtime'
  );
  assert.doesNotMatch(
    migrations,
    /from\s*['"][^'"]*ledger\/db\.js['"]/,
    'shared migration runner must not import the Books ledger database'
  );

  const booksDb = readRepoFile('src/models/ledger/db.js');
  assert.match(
    booksDb,
    /import\s*\{\s*getSchemaVersion\s*,\s*runMigrations\s*\}\s*from\s*['"][^'"]*shared\/migrations\.js['"]/,
    'Books DB remains a consumer of the shared migration runner'
  );

  for (const consumer of ['src/models/core/db.js', 'src/models/diagnostics/trace-store.js']) {
    const source = readRepoFile(consumer);
    assert.match(
      source,
      /import\s*\{\s*runMigrations\s*\}\s*from\s*['"][^'"]*shared\/migrations\.js['"]/,
      `${consumer} must consume the shared migration runner directly`
    );
  }
});
