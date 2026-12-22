import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

test('#658: tutorial reset HTTP endpoint rejects unauthenticated requests', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tutorial-reset-http-'));
  const catalog = createCatalog(dir, { skipEnvInitialAdmin: true });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/catalog/tutorial/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signOut: false }),
    });
    assert.equal(response.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});