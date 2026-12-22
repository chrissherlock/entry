import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createCatalog,
  createZipBuffer,
  parseZipBuffer,
} from '../../../src/models/catalog/catalog.js';

test('restore overwrite preflights every attachment destination before replacing tenant files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-preflight-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Restore Preflight Target', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const existingAttachment = path.join(attachmentsDir, 'keep.txt');
    fs.writeFileSync(existingAttachment, 'must-survive-invalid-restore');

    const beforeDb = fs.readFileSync(path.join(dataDir, 'systems', target.dbFilename));
    const backup = catalog.backupSystemDatabase(target.id);
    const entries = [...parseZipBuffer(backup.buffer).entries()];
    entries.push(['attachments/invalid:name.txt', Buffer.from('invalid')]);
    const maliciousArchive = createZipBuffer(entries.map(([name, data]) => ({ name, data })));

    assert.throws(
      () => catalog.restoreSystemFromZip(maliciousArchive, { overwriteSystemId: target.id }),
      /unsafe path component/i
    );
    assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', target.dbFilename)), beforeDb);
    assert.equal(fs.readFileSync(existingAttachment, 'utf8'), 'must-survive-invalid-restore');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
