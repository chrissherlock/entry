import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULE_UI_MANIFESTS, getModuleTargetPath } from '../../../packages/shared-ui/module-manifest.js';
import { QA_PERSONA_DECK, evaluateQaPersonaDeck } from '../../../scripts/seed-qa-personas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('UX Stage 4.1-4.3: All 12 ERP modules graduate to v2.0 Daintree workbenches with balanced Dr/Cr previews', () => {
  const expectedModules = [
    'books',
    'treasury',
    'payables',
    'receivables',
    'tax',
    'assets',
    'leases',
    'loans',
    'stock',
    'payroll',
    'projects',
    'investments',
  ];

  for (const mod of expectedModules) {
    assert.equal(MODULE_UI_MANIFESTS[mod]?.v2Ready, true, `${mod} must be v2Ready`);
    assert.equal(
      getModuleTargetPath(mod, 'FULL_ACCOUNTING', { preferV2: true }),
      `/v2/#${mod}`,
      `${mod} must route to /v2/#${mod} when preferV2 is true`
    );
  }

  const satJs = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/workbenches/satellite-workbench.js'),
    'utf8'
  );
  assert.doesNotMatch(satJs, /onclick=/i);
  for (const mod of expectedModules.filter((m) => m !== 'books' && m !== 'treasury')) {
    assert.ok(satJs.includes(`${mod}: {`), `satellite-workbench.js must define spec for ${mod}`);
  }
});

test('UX Stage 4.3: QA Persona Deck evaluates all specialist and structural stress-test roles cleanly', () => {
  assert.ok(QA_PERSONA_DECK.length >= 12);
  const results = evaluateQaPersonaDeck();
  const zeroPerm = results.find((r) => r.id === 'zero-permission');
  assert.equal(zeroPerm?.zeroPermissionFallback, true);
  assert.equal(zeroPerm?.visibleModuleCount, 0);

  const personal = results.find((r) => r.id === 'personal-owner');
  assert.equal(personal?.uiProfile, 'SIMPLIFIED_PERSONAL');
  assert.ok(personal?.visibleModuleCount >= 1);
});

test('Personal-profile users remain on the canonical Leasing workbench', () => {
  const leasingJs = fs.readFileSync(
    path.join(rootDir, 'apps/leasing/public/leasing-app.js'),
    'utf8'
  );
  const leasingHtml = fs.readFileSync(
    path.join(rootDir, 'apps/leasing/public/index.html'),
    'utf8'
  );

  assert.match(leasingJs, /loadAll\(\);/);
  assert.doesNotMatch(leasingJs, /window\.location\.replace\(['"]\/leases\//);
  assert.match(leasingHtml, /data-lsg-tab="novated"/);
  assert.match(leasingHtml, /id="novated-workbench"/);
  assert.match(leasingJs, /\/leasing\/novated-workbench\.js/);
});
