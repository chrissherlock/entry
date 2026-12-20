import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

test('Catalog provisionPipeline sets up DEV -> TEST -> PROD in one click from existing PROD or from scratch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pipe-prov-'));
  const catalog = createCatalog(tmpDir);
  try {
    // 1. From Existing PROD
    const prod = catalog.createSystem({ name: 'Retail Co', currency: 'AUD', environment: 'prod' });
    const res1 = catalog.provisionPipeline({
      mode: 'from_prod',
      prodSystemId: prod.id,
      cloneMode: 'deidentified',
      sandboxPassword: 'SandboxPassword123',
    });
    assert.equal(res1.pipeline.name, 'Retail Co');
    assert.equal(res1.pipeline.stages.prod.id, prod.id);
    assert.equal(res1.pipeline.stages.dev.environment, 'dev');
    assert.equal(res1.pipeline.stages.test.environment, 'test');

    // 2. From Scratch
    const res2 = catalog.provisionPipeline({
      mode: 'from_scratch',
      name: 'New Venture Pty Ltd',
      currency: 'AUD',
      accountingMethod: 'accrual',
      prodAdminUsername: 'owneradmin',
      prodAdminPassword: 'ProdLivePassword123',
      sandboxPassword: 'SandboxPassword123',
    });
    assert.equal(res2.pipeline.name, 'New Venture Pty Ltd');
    assert.equal(res2.pipeline.stages.dev.environment, 'dev');
    assert.equal(res2.pipeline.stages.test.environment, 'test');
    assert.equal(res2.pipeline.stages.prod.environment, 'prod');
    assert.equal(res2.createdSystems.length, 3);
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
