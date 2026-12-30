import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterSearchCatalog,
  evaluateBulkActionSelection,
  createDirtyFormGuard,
  createAsyncActionController,
  exportRowsToCsv,
  UNIFIED_KEYBOARD_SHORTCUTS,
} from '../../../packages/shared-ui/v2-shell-primitives.js';
import {
  validateBalancedJournalPreview,
  openLiveReviewBeforeCommitDrawer,
} from '../../../packages/shared-ui/drawer.js';

test('#1051: global Search (Cmd+K) enforces both capability and access_tier scoping', () => {
  const catalog = [
    { label: 'Bills', module: 'payables', requiredCapability: 'payables:bill:read', accessTier: 'general' },
    { label: 'Payroll Runs', module: 'payroll', requiredCapability: 'payroll:run:read', accessTier: 'payroll' },
    { label: 'Bank Feeds', module: 'treasury', requiredCapability: 'treasury:statement:read', accessTier: 'banking' },
    { label: 'Board Dashboard', module: 'books', requiredCapability: 'books:journal:read', accessTier: 'executive' },
  ];

  // User has payroll:run:read capability but only 'general' access_tier -> Payroll Runs MUST be hidden
  const generalOnly = filterSearchCatalog(catalog, {
    query: '',
    capabilities: ['payables:bill:read', 'payroll:run:read', 'books:journal:read'],
    accessTiers: ['general'],
  });
  assert.deepEqual(generalOnly.map((i) => i.label), ['Bills']);

  // Adding 'payroll' access_tier reveals Payroll Runs while still excluding treasury (missing cap) and executive (missing tier)
  const withPayroll = filterSearchCatalog(catalog, {
    query: 'pay',
    capabilities: ['payables:bill:read', 'payroll:run:read'],
    accessTiers: ['general', 'payroll'],
  });
  assert.deepEqual(withPayroll.map((i) => i.label), ['Bills', 'Payroll Runs']);
});

test('#1051: Bulk-Action Bar computes soft-SoD self-authored skip counts under maker-checker', () => {
  const items = [
    { id: 1, createdBy: 'user-a' },
    { id: 2, createdBy: 'user-b' },
    { id: 3, createdBy: 'user-a' },
    { id: 4, createdBy: 'user-c' },
  ];
  const res = evaluateBulkActionSelection(items, {
    currentActorId: 'user-a',
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    action: 'approve',
  });
  assert.deepEqual(res.eligibleIds, [2, 4]);
  assert.deepEqual(res.skippedSelfAuthoredIds, [1, 3]);
  assert.equal(res.canExecute, true);
  assert.equal(res.summaryLabel, '2 eligible · 2 skipped (self-authored)');
});

test('#1051: dirty-form guard and async action controller handle lock-submit and stale-409 conflicts', async () => {
  const guard = createDirtyFormGuard({ memo: 'initial', amount: 100 });
  assert.equal(guard.isDirty(), false);
  assert.equal(guard.canNavigateAway().allowed, true);
  guard.update({ memo: 'edited', amount: 100 });
  assert.equal(guard.isDirty(), true);
  assert.equal(guard.canNavigateAway().allowed, false);
  guard.markClean();
  assert.equal(guard.isDirty(), false);

  const ctrl = createAsyncActionController({ loadingThresholdMs: 250, toastDurationMs: 4000 });
  const staleRes = await ctrl.run(async () => {
    const err = new Error('Version mismatch');
    err.status = 409;
    throw err;
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.banner.code, 'STALE_CONFLICT_409');
  assert.equal(staleRes.banner.requiresReload, true);

  const okRes = await ctrl.run(async () => ({ id: 1 }), { successMessage: 'Posted.' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.toast.durationMs, 4000);
});

test('#1051: live Review-Before-Commit drawer validates balanced Dr/Cr preview and blocks unbalanced dry-runs', async () => {
  const balanced = validateBalancedJournalPreview([
    { accountCode: '1100', debitCents: 5000, creditCents: 0 },
    { accountCode: '2000', debitCents: 0, creditCents: 5000 },
  ]);
  assert.equal(balanced.valid, true);
  assert.equal(balanced.totalDebitCents, 5000);

  const unbalanced = await openLiveReviewBeforeCommitDrawer({
    fetchPreview: async () => ({
      journalLines: [{ accountCode: '1100', debitCents: 5000, creditCents: 0 }],
    }),
  });
  assert.equal(unbalanced.validation.valid, false);
  assert.equal(unbalanced.validation.reason, 'UNBALANCED_JOURNAL_PREVIEW');

  const csv = exportRowsToCsv([{ key: 'name', label: 'Name' }], [{ name: '=CMD()' }]);
  assert.match(csv, /'=CMD\(\)/);
  assert.ok(UNIFIED_KEYBOARD_SHORTCUTS.some((s) => s.key.includes('Cmd+K')));
});
