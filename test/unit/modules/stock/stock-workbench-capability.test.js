import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const stockWorkbench = fs.readFileSync(path.join(repoRoot, 'apps/stock/public/stock-app.js'), 'utf8');
const stockHtml = fs.readFileSync(path.join(repoRoot, 'apps/stock/public/index.html'), 'utf8');

test('Stock reversal action is hidden unless the caller has Stock movement void capability', () => {
  assert.match(stockWorkbench, /capabilitySet\.has\('stock:movement:void'\)/);
  assert.match(stockWorkbench, /data-reverse-movement=/);
});

test('Stock reversal action is limited to the latest acknowledged posted movement', () => {
  assert.match(stockWorkbench, /Number\(m\.id\) === latestMovementId/);
  assert.match(stockWorkbench, /m\.postingStatus === 'posted'/);
  assert.match(stockWorkbench, /m\.journalEntryId/);
  assert.match(stockWorkbench, /!m\.originalMovementId/);
});

test('Stock workbench loads server-resolved capabilities before projecting controls', () => {
  assert.match(stockWorkbench, /fetch\('\/api\/v1\/me\/capabilities'/);
  assert.match(stockWorkbench, /await loadCapabilities\(\)/);
  assert.match(stockHtml, /Books independently validates the original posting/);
});


test('Stock correction uses an accessible in-page form rather than raw browser dialogs', () => {
  assert.match(stockHtml, /id="stock-reversal-form"/);
  assert.match(stockHtml, /id="stock-reversal-date"/);
  assert.match(stockHtml, /id="stock-reversal-reason"/);
  assert.match(stockHtml, /does not create or void a Books journal/);
  assert.doesNotMatch(stockWorkbench, /window\.(?:prompt|confirm)\(/);
  assert.match(stockWorkbench, /stock-cancel-reversal-btn/);
});


test('Stock posting controls require Stock action capabilities, not legacy Books journal permission', () => {
  assert.match(stockHtml, /id="stock-toggle-item-btn"[^>]*hidden/);
  assert.match(stockHtml, /id="stock-toggle-move-btn"[^>]*hidden/);
  assert.match(stockHtml, /stock-legacy-posting-help/);
  assert.match(stockWorkbench, /capabilitySet\.has\('stock:item:manage'\)/);
  assert.match(stockWorkbench, /capabilitySet\.has\('stock:movement:create'\)/);
  assert.match(stockWorkbench, /itemToggleButton\.hidden = !canManageItems/);
  assert.match(stockWorkbench, /movementToggleButton\.hidden = !canRecordMovement/);
  assert.match(stockWorkbench, /if \(canManageStock\) \{/);
  assert.doesNotMatch(stockWorkbench, /books:journal:create/);
});
