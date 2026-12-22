import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCatalog } from '../../../src/models/catalog/catalog.js';

test('full-unmasked clone refuses attachment symlinks that target files outside the tenant root', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-symlink-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Symlink Source', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', source.attachmentsDirname);
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'outside-secret');
    fs.symlinkSync(outsideFile, path.join(attachmentsDir, 'linked-secret.txt'));

    assert.throws(
      () =>
        catalog.cloneSystem(
          source.id,
          {
            name: 'Symlink Clone',
            environment: 'dev',
            cloneMode: 'full_unmasked',
            confirmUnmaskedData: true,
            devPassword: 'ClonePassword123!',
          },
          'admin'
        ),
      /symbolic link|unsupported filesystem entry/i
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-secret');
    assert.equal(catalog.getSystemBySlug('symlink-clone'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
