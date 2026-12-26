import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('createCatalog can skip durable trace storage when a test does not exercise it', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-no-trace-store-'));
  const catalog = createCatalog(dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
  });

  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  assert.equal(catalog.traceStore, null);
  assert.equal(fs.existsSync(path.join(dataDir, 'traces.db')), false);
});
