import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('Playwright server prepares only a private parent for the Catalog DATA_DIR', (t) => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-playwright-server-')));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const fakeBin = path.join(tmpDir, 'bin');
  fs.mkdirSync(fakeBin);
  const dataDir = path.join(tmpDir, '.tmp', 'playwright-data-123');
  const dataParent = path.dirname(dataDir);
  const artifactDir = path.join(tmpDir, '.artifacts', 'playwright', '123');
  const markerPath = path.join(tmpDir, 'server-start.json');
  const fakeNode = path.join(fakeBin, 'node');

  fs.writeFileSync(fakeNode, `#!/bin/sh
exec "$REAL_NODE" --input-type=module -e '
import fs from "node:fs";
const parent = process.env.DATA_DIR.slice(0, process.env.DATA_DIR.lastIndexOf("/"));
if (!fs.statSync(parent).isDirectory()) process.exit(31);
if (fs.existsSync(process.env.DATA_DIR)) process.exit(32);
fs.writeFileSync(process.env.PLAYWRIGHT_TEST_MARKER, JSON.stringify({
  parentMode: fs.statSync(parent).mode & 0o777,
  dataDirExists: fs.existsSync(process.env.DATA_DIR),
}));
'
`);
  fs.chmodSync(fakeNode, 0o755);

  execFileSync('bash', [path.join(rootDir, 'scripts/playwright-server.sh')], {
    cwd: rootDir,
    env: {
      ...process.env,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH || ''}`,
      REAL_NODE: process.execPath,
      DATA_DIR: dataDir,
      ENTRY_E2E_ARTIFACT_DIR: artifactDir,
      PLAYWRIGHT_TEST_MARKER: markerPath,
    },
    stdio: 'pipe',
  });

  assert.deepEqual(JSON.parse(fs.readFileSync(markerPath, 'utf8')), {
    parentMode: 0o700,
    dataDirExists: false,
  });
  assert.equal(fs.existsSync(dataParent), true);
  assert.equal(fs.existsSync(artifactDir), true);
});
