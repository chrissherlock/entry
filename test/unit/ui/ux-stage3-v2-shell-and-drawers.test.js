import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MODULE_UI_MANIFESTS,
  getModuleDisplayLabel,
  getModuleTargetPath,
  registerExtensionDrawerCard,
  getExtensionDrawerCards,
} from '../../../packages/shared-ui/module-manifest.js';
import { buildJournalPreviewHtml } from '../../../packages/shared-ui/drawer.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('UX Stage 3.3: MODULE_UI_MANIFESTS covers all 12 ERP modules with Personal/Business labels and target paths', () => {
  const keys = Object.keys(MODULE_UI_MANIFESTS);
  assert.equal(keys.length, 12);
  assert.equal(getModuleDisplayLabel('books', 'FULL_ACCOUNTING'), 'Entry.Books');
  assert.equal(getModuleDisplayLabel('books', 'SIMPLIFIED_PERSONAL'), 'Everyday Ledger');
  assert.equal(getModuleTargetPath('leases', 'FULL_ACCOUNTING'), '/leasing/');
  assert.equal(getModuleTargetPath('leases', 'SIMPLIFIED_PERSONAL'), '/leases/');

  registerExtensionDrawerCard('stock', { namespace: 'ext.test_aqua', title: 'Aquarium Details' });
  assert.ok(getExtensionDrawerCards('stock').some((c) => c.namespace === 'ext.test_aqua'));
});

test('UX Stage 3.3: buildJournalPreviewHtml renders balanced Dr/Cr preview table with HTML escaping and tabular numerals', () => {
  const html = buildJournalPreviewHtml(
    [
      { accountName: '<script>Expense</script>', debitCents: 10000, creditCents: 0 },
      { accountName: 'Accounts Payable', debitCents: 0, creditCents: 10000 },
    ],
    'AUD'
  );
  assert.doesNotMatch(html, /<script>/, 'Account names must be HTML-escaped');
  assert.match(html, /Total \(Balanced\)/);
  assert.match(html, /class="entry-num"/);
});

test('UX Stage 3.3: Parallel /v2/ shell mounts cleanly with Try New Workspace toggle, CSP-safe modules, and no Catalog Admin bleed', () => {
  const v2Html = fs.readFileSync(path.join(ROOT, 'apps', 'shell', 'public', 'v2', 'index.html'), 'utf8');
  const v2Css = fs.readFileSync(path.join(ROOT, 'apps', 'shell', 'public', 'v2', 'v2-shell.css'), 'utf8');
  const v2Js = fs.readFileSync(path.join(ROOT, 'apps', 'shell', 'public', 'v2', 'v2-shell.js'), 'utf8');
  const shellRouter = fs.readFileSync(path.join(ROOT, 'apps', 'shell', 'index.js'), 'utf8');
  const legacyShell = fs.readFileSync(path.join(ROOT, 'packages', 'shared-ui', 'erp-shell.js'), 'utf8');

  assert.match(v2Html, /href="\/erp-shared\/tokens\.css"/);
  assert.match(v2Html, /href="\/erp-shared\/components\.css"/);
  assert.match(v2Html, /src="\/erp-shared\/entry-logo\.svg"/);
  assert.match(v2Html, /id="v2-classic-toggle"/);
  assert.match(v2Html, /type="module" src="\/v2\/v2-shell\.js"/);
  assert.doesNotMatch(v2Html, /systems\.html/, 'Tenant /v2/ sidebar must never mount Platform Catalog Admin (ADR-0005/0021)');

  const strippedCss = v2Css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(strippedCss, /#000000\b/i);
  assert.doesNotMatch(strippedCss, /font-size\s*:\s*[\d.]+em\b/i);
  assert.match(v2Css, /width:\s*256px/);

  assert.match(v2Js, /\/api\/v1\/me\/capabilities/);
  assert.match(v2Js, /\/api\/v1\/workbench\/summary/);
  assert.match(shellRouter, /router\.use\('\/v2'/);
  assert.match(legacyShell, /id="erp-try-v2-toggle"/);
});

test('New ERP System wizard exposes all 11 operational modules alongside mandatory Entry.Books', () => {
  const newSysHtml = fs.readFileSync(path.join(ROOT, 'public', 'new-system.html'), 'utf8');
  const expectedOperational = [
    'treasury',
    'payables',
    'receivables',
    'leases',
    'loans',
    'stock',
    'payroll',
    'tax',
    'assets',
    'projects',
    'investments',
  ];
  for (const modKey of expectedOperational) {
    assert.match(
      newSysHtml,
      new RegExp(`name="wizModKey"\\s+value="${modKey}"`),
      `public/new-system.html is missing wizModKey checkbox for "${modKey}"`
    );
  }
});
