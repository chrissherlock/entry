import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { createGracefulShutdown } from '../../../src/runtime.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Issue #97: createGracefulShutdown invokes app.closeAll() and catalog.closeAll()', async (t) => {
  const dataDir = makeTempDir('entry-shutdown-');
  let catalog = null;
  let app = null;
  let shutdownCompleted = false;
  t.after(async () => {
    if (!shutdownCompleted) {
      await Promise.allSettled([
        app?.closeAll?.(),
        catalog?.closeAll?.(),
      ]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });
  app = createApp(catalog);
  assert.equal(typeof app.closeAll, 'function', 'app.closeAll must be exposed');

  let appClosed = false;
  const origCloseAll = app.closeAll;
  app.closeAll = async () => {
    appClosed = true;
    await origCloseAll();
  };

  let exitCode = null;
  const shutdown = createGracefulShutdown({
    catalog,
    app,
    timeoutMs: 2000,
    onExit(code) {
      exitCode = code;
    },
  });

  const result = await shutdown('SIGTERM');
  shutdownCompleted = true;
  assert.equal(result.ok, true);
  assert.equal(appClosed, true, 'app.closeAll() must be invoked during graceful shutdown');
  assert.equal(exitCode, 0);
});
