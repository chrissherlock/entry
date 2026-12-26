import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

test('Catalog-backed app wires Core API to the verified Catalog data directory', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-app-data-dir-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const app = createApp(catalog);

  try {
    assert.equal(app.locals.coreDataDir, catalog.dataDir);
  } finally {
    await app.closeAll();
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
