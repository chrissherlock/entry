import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const mazoPath = path.join(rootDir, 'tutorials', 'mazo-resells-y1.tutorial');
const shellPath = path.join(rootDir, 'public', 'tutorial-shell.js');

test('#34: Step 0.2 uses Entry.ERP / Entry.Books terminology and has no duplicate concept block', () => {
  const mazo = fs.readFileSync(mazoPath, 'utf8');
  const step02Match = mazo.match(/SETUP 0\.2[\s\S]*?(?=\nSETUP 0\.3)/);
  assert.ok(step02Match, 'SETUP 0.2 block should exist');
  const step02 = step02Match[0];

  assert.doesNotMatch(step02, /bookkeeping system database/i);
  assert.doesNotMatch(step02, /operational bookkeeping/i);
  assert.match(step02, /ERP system/i);
  assert.match(step02, /Entry\.Books/);
  assert.match(step02, /erp\.db/);

  const conceptLines = step02.split('\n').filter((l) => /^\s*concept:/.test(l));
  assert.equal(conceptLines.length, 1, 'SETUP 0.2 should define exactly one concept callout');

  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.doesNotMatch(shell, /New Bookkeeping System Wizard/);
  assert.match(shell, /New ERP System Wizard/);
});
