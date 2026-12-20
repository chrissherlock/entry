import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase, createEntryCoreService } from '../../../src/models/core/index.js';

test('Layer 1 Slice 4: Atomic Starter Cutover enforces Sufficiency Gate, supports Known-Gaps override, seeds Refinement Queue, and posts linked true-up', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const core = createEntryCoreService(db);
    core.governance.createBook({ bookId: 'book_cut', name: 'Household Cutover', profileMode: 'PERSONAL_BOOK' });
    core.onboarding.startOrResumeOnboarding({ bookId: 'book_cut', bookProfile: 'PERSONAL' });

    // 1. Cutover blocked when Pillar 1 anchors are still NEEDS_RESEARCH (even with override)
    assert.throws(
      () =>
        core.onboarding.commitStarterCutover({
          bookId: 'book_cut',
          cutoverDate: '2026-12-01',
          allowKnownGapsOverride: true,
        }),
      (err) => err.status === 422 && err.code === 'SUFFICIENCY_GATE_NOT_MET'
    );

    // 2. Confirm Pillar 1 anchors: $45,000 offset bank (VERIFIED) and $380,000 mortgage (ESTIMATED)
    core.onboarding.upsertDiscoveryItem({
      bookId: 'book_cut',
      promptKey: 'primary_bank_balance',
      confidenceStatus: 'VERIFIED',
      amountCents: 4500000,
      cadence: 'ONE_OFF',
    });
    core.onboarding.upsertDiscoveryItem({
      bookId: 'book_cut',
      promptKey: 'home_loan_mortgage',
      confidenceStatus: 'ESTIMATED',
      amountCents: 38000000,
      cadence: 'FORTNIGHTLY',
    });

    // Without allowKnownGapsOverride, still blocked because Pillar 2/3 not met
    assert.throws(
      () =>
        core.onboarding.commitStarterCutover({
          bookId: 'book_cut',
          cutoverDate: '2026-12-01',
          allowKnownGapsOverride: false,
        }),
      (err) => err.status === 422 && err.code === 'SUFFICIENCY_GATE_NOT_MET'
    );

    // 3. Commit with "Start Now With Known Gaps" override -> posts opening journal & seeds Refinement Queue
    let postedOpening = null;
    const cutover = core.onboarding.commitStarterCutover({
      bookId: 'book_cut',
      cutoverDate: '2026-12-01',
      allowKnownGapsOverride: true,
      actorId: 'chris',
      requestId: 'req-cut-1',
      postOpeningJournal: (payload) => {
        postedOpening = payload;
        return { journalEntryId: 901 };
      },
    });

    assert.equal(cutover.session.onboardingState, 'LIVE');
    assert.equal(cutover.session.knownGapsOverride, true);
    assert.equal(cutover.openingBaseline.openingJournalId, 901);
    assert.equal(cutover.openingBaseline.totalOpeningAssetsCents, 4500000);
    assert.equal(cutover.openingBaseline.totalOpeningLiabilitiesCents, 38000000);
    assert.equal(cutover.openingBaseline.openingEquityNetWorthCents, -33500000);
    assert.equal(postedOpening.provisionalTag, 'PROVISIONAL_BASELINE');

    // Remaining ESTIMATED + NEEDS_RESEARCH items moved into Post-Cutover Refinement Queue (4 items)
    const openQueue = core.onboarding.listRefinementQueue('book_cut');
    assert.equal(openQueue.length, 4);
    const mortgageRef = openQueue.find((q) => q.targetEntityRef === 'home_loan_mortgage');
    assert.ok(mortgageRef);
    assert.equal(mortgageRef.confidenceStatus, 'ESTIMATED');

    // 4. Resolve mortgage estimate ($380,000 -> $382,500) via linked Opening Balance Adjustment (+$2,500 delta)
    let postedTrueUp = null;
    const resolved = core.onboarding.resolveRefinementItem({
      bookId: 'book_cut',
      baselineItemId: mortgageRef.baselineItemId,
      confirmedAmountCents: 38250000,
      effectiveDate: '2026-12-10',
      actorId: 'chris',
      requestId: 'req-ref-1',
      notes: 'Confirmed against November lender statement',
      postTrueUpJournal: (payload) => {
        postedTrueUp = payload;
        return { journalEntryId: 902 };
      },
    });

    assert.equal(resolved.deltaCents, 250000);
    assert.equal(resolved.trueUpJournalId, 902);
    assert.equal(resolved.item.confidenceStatus, 'VERIFIED');
    assert.equal(postedTrueUp.deltaCents, 250000);

    // Open refinement queue shrinks by 1, and Entry.Core hash-chained audit trail verifies cleanly
    assert.equal(core.onboarding.listRefinementQueue('book_cut').length, 3);
    const chainCheck = core.audit.verifyAuditChain('book_cut');
    assert.equal(chainCheck.valid, true);
    assert.ok(chainCheck.checkedCount >= 2);
  } finally {
    db?.close();
  }
});
