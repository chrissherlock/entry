import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const stockWorkbench = fs.readFileSync(path.join(repoRoot, 'apps/stock/public/stock-app.js'), 'utf8');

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
  assert.match(stockWorkbench, /Books will independently validate/);
});
