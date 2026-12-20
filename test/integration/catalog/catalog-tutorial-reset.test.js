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

test('Catalog resetTutorialSystems deletes only tutorial databases and preserves real business systems', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-'));
  const catalog = createCatalog(tmpDir);
  try {
    const realSys = catalog.createSystem({
      name: 'My Real Business',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
    });
    const tutSys = catalog.createSystem({
      name: 'Tutorial: Mazo Resells (Year 1)',
      currency: 'AUD',
      accountingMethod: 'accrual',
      isTutorial: true,
      provisionModulesNow: false,
    });
    assert.ok(catalog.getSystemById(realSys.id));
    assert.ok(catalog.getSystemById(tutSys.id));

    // Toggle tutorial flag on an existing system cleanly
    const marked = catalog.setSystemTutorial(realSys.id, true, 'admin');
    assert.equal(marked.isTutorial, true);
    const unmarked = catalog.setSystemTutorial(realSys.id, false, 'admin');
    assert.equal(unmarked.isTutorial, false);

    const res = catalog.resetTutorialSystems('admin');
    assert.equal(res.ok, true);
    assert.equal(res.deletedCount, 1);
    assert.deepEqual(res.deletedNames, ['Tutorial: Mazo Resells (Year 1)']);

    // Tutorial DB is completely gone; real business DB is untouched
    assert.equal(catalog.getSystemById(tutSys.id), null);
    assert.ok(catalog.getSystemById(realSys.id));
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
