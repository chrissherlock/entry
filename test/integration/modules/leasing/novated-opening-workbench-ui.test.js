import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../../../../apps/leasing/public/index.html', import.meta.url), 'utf8');
const script = fs.readFileSync(new URL('../../../../apps/leasing/public/novated-workbench.js', import.meta.url), 'utf8');

test('canonical Novated workbench exposes Books account selectors and opening posting lifecycle controls', () => {
  assert.doesNotThrow(() => new vm.Script(script), 'workbench module source must parse as JavaScript');
  for (const id of [
    'nvp-pool-asset-account',
    'nvp-opening-equity-account',
    'nvp-edit-residual-asset-account',
    'nvp-opening-balance-panel',
    'nvp-opening-balance-status',
    'nvp-post-opening',
    'nvp-reverse-opening',
    'nvp-opening-reversal-date',
    'nvp-opening-reversal-reason',
    'nvp-confirm-opening-pool-review',
  ]) {
    assert.match(html, new RegExp('id="' + id + '"'), 'missing workbench control #' + id);
  }
  assert.match(script, /api\('\/api\/v1\/accounts'\)/, 'Books accounts must be loaded from the authoritative ledger API');
  assert.match(script, /account\.type === 'equity' && !account\.isControlAccount/, 'Opening Balance Equity may be the Books system account');
  assert.match(script, /account\.ownerModuleKey === 'entry\.lease'/, 'asset selectors must be scoped to Entry.Lease-owned control accounts');
  assert.match(script, /confirmOpeningPoolMigrationReview:/, 'ambiguous legacy pool data requires explicit review confirmation');
  assert.match(script, /poolAssetAccountId:/, 'profile updates must send the canonical pool asset account ID');
  assert.match(script, /openingBalanceEquityAccountId:/, 'profile updates must send the explicit balancing account ID');
  assert.match(script, /residualAssetAccountId:/, 'deed updates must send the deed-specific residual asset account ID');
  assert.match(script, /\/opening-balance\/reverse/, 'workbench must call the linked reversal endpoint');
  assert.doesNotMatch(script, /poolLiabilityAccountId/, 'workbench must not use the retired liability field name');
  assert.match(script, /lifecycle_reconciliation_status === 'REVIEW_REQUIRED'/,
    'unresolved legacy deed lifecycle must be visible in the canonical workbench');
  assert.match(script, /data-confirm-active-deed/,
    'quoted/terminating legacy deeds must expose the audited active-reconciliation action');
  assert.match(script, /reconcile-lifecycle/,
    'the workbench must call the lifecycle reconciliation API');
  assert.match(script, /Settlement evidence review required/,
    'terminal legacy states must remain visibly blocked for settlement-evidence review');
});
