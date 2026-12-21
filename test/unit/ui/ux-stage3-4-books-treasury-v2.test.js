import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getModuleTargetPath, MODULE_UI_MANIFESTS } from '../../../packages/shared-ui/module-manifest.js';
import { MODULE_MANIFESTS } from '../../../src/models/shared/compatibility.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('UX Stage 3.4: Entry.Books and Entry.Treasury graduate to v2.0 Daintree workbenches with CSP-safe modules', () => {
  assert.equal(MODULE_MANIFESTS.books.uiVersion, '2.0');
  assert.equal(MODULE_MANIFESTS.treasury.uiVersion, '2.0');
  assert.equal(MODULE_UI_MANIFESTS.books.v2Ready, true);
  assert.equal(MODULE_UI_MANIFESTS.treasury.v2Ready, true);
  assert.equal(getModuleTargetPath('books', 'FULL_ACCOUNTING', { preferV2: true }), '/v2/#books');
  assert.equal(getModuleTargetPath('treasury', 'FULL_ACCOUNTING', { preferV2: true }), '/v2/#treasury');
  assert.equal(getModuleTargetPath('books', 'FULL_ACCOUNTING', { preferV2: false }), '/');

  const booksJs = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/workbenches/books-workbench.js'),
    'utf8'
  );
  const treasuryJs = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/workbenches/treasury-workbench.js'),
    'utf8'
  );
  const v2ShellJs = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/v2-shell.js'),
    'utf8'
  );
  const v2Css = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/v2-shell.css'),
    'utf8'
  );

  // Books workbench: Everyday Transactions, Split-Pane CoA, Accounting Operations, Review-Before-Commit drawer
  assert.match(booksJs, /Everyday Transactions/);
  assert.match(booksJs, /v2-split-pane/);
  assert.match(booksJs, /Accounting Operations/);
  assert.match(booksJs, /openDrawer/);
  assert.doesNotMatch(booksJs, /onclick=/i);

  // Treasury workbench: Physical vs. Virtual allocations, Bank-Feed Matching Queue, Reconciliations
  assert.match(treasuryJs, /Physical Accounts & Virtual Allocations/);
  assert.match(treasuryJs, /v2-nested-buckets/);
  assert.match(treasuryJs, /Bank-Feed Matching Queue/);
  assert.match(treasuryJs, /openDrawer/);
  assert.doesNotMatch(treasuryJs, /onclick=/i);

  // Router wires #books and #treasury
  assert.match(v2ShellJs, /renderBooksWorkbench/);
  assert.match(v2ShellJs, /renderTreasuryWorkbench/);

  // Zero #000000 and zero em font-size in v2-shell.css rules
  const v2CssRules = v2Css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(v2CssRules, /#000000\b/i);
  assert.doesNotMatch(v2CssRules, /font-size:\s*[0-9.]+em\b/);
});
