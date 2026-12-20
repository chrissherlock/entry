import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase, createEntryCoreService } from '../../../src/models/core/index.js';
import { createOnboardingService } from '../../../src/models/core/onboarding.js';

function setupCore(t) {
  const db = openCoreDatabase(':memory:');
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    db.close();
  };
  t.after(cleanup);
  const core = createEntryCoreService(db);
  core.governance.createBook({ bookId: 'book_p', name: 'Household', profileMode: 'PERSONAL_BOOK' });
  core.governance.createBook({ bookId: 'book_b', name: 'Mazo Pty Ltd', profileMode: 'MULTI_USER_SOD' });
  const onboarding = createOnboardingService(db);
  return { db, onboarding, cleanup };
}

test('Layer 1 Slice 3: Staging ingestion auto-transitions to CALIBRATING and detects recurring "Did We Catch This?" cards', (t) => {
  const { db, onboarding, cleanup } = setupCore(t);
  try {
    onboarding.startOrResumeOnboarding({ bookId: 'book_p', bookProfile: 'PERSONAL' });

    const res = onboarding.ingestStagingTransactions({
      bookId: 'book_p',
      transactions: [
        { txDate: '2026-10-01', merchant: 'Netflix.com Sydney', amountCents: -2299, category: 'streaming' },
        { txDate: '2026-11-01', merchant: 'NETFLIX.COM SYDNEY', amountCents: -2299, category: 'streaming' },
        { txDate: '2026-10-05', merchant: 'Woolworths Metro', amountCents: -14500, category: 'groceries' },
        { txDate: '2026-10-12', merchant: 'Woolworths Metro', amountCents: -15500, category: 'groceries' },
      ],
    });

    assert.equal(res.session.onboardingState, 'CALIBRATING');
    assert.equal(res.ingestedCount, 4);

    const netflix = res.detectedPatterns.find((p) => p.merchant === 'NETFLIX COM SYDNEY');
    assert.ok(netflix);
    assert.equal(netflix.cardType, 'DID_WE_CATCH_THIS');
    assert.equal(netflix.inferredCadence, 'MONTHLY');
    assert.equal(netflix.avgAmountCents, 2299);

    const woolies = res.detectedPatterns.find((p) => p.merchant === 'WOOLWORTHS METRO');
    assert.ok(woolies);
    assert.equal(woolies.inferredCadence, 'WEEKLY');
  } finally {
    cleanup();
  }
});

test('Layer 1 Slice 3: 4-Pillar Sufficiency Gate evaluates RESEARCH_REQUIRED -> KEEP_OBSERVING -> READY_FOR_CUTOVER & BUSINESS owner-drawings', (t) => {
  const { db, onboarding, cleanup } = setupCore(t);
  try {
    onboarding.startOrResumeOnboarding({ bookId: 'book_b', bookProfile: 'BUSINESS' });

    // Initially anchors are NEEDS_RESEARCH -> RESEARCH_REQUIRED
    let gate = onboarding.evaluateSufficiencyGate('book_b');
    assert.equal(gate.recommendation, 'RESEARCH_REQUIRED');
    assert.equal(gate.canUseKnownGapsOverride, false);
    assert.equal(gate.pillars.coreAnchors.blockingResearchCount, 2);

    // Confirm both blocking anchors -> now Pillar 1 passes, but no statements observed yet -> KEEP_OBSERVING
    onboarding.upsertDiscoveryItem({
      bookId: 'book_b',
      promptKey: 'business_operating_bank',
      confidenceStatus: 'VERIFIED',
      amountCents: 2500000,
      cadence: 'ONE_OFF',
    });
    onboarding.upsertDiscoveryItem({
      bookId: 'book_b',
      promptKey: 'open_ap_ar_balances',
      confidenceStatus: 'VERIFIED',
      amountCents: 0,
      cadence: 'ONE_OFF',
    });
    gate = onboarding.evaluateSufficiencyGate('book_b');
    assert.equal(gate.recommendation, 'KEEP_OBSERVING');
    assert.equal(gate.canUseKnownGapsOverride, true);

    // Satisfy Pillar 2 (material recurring) and ingest 21 days of categorized statements with 1 untagged owner-drawing suspect
    onboarding.upsertDiscoveryItem({
      bookId: 'book_b',
      promptKey: 'premises_and_overheads',
      confidenceStatus: 'VERIFIED',
      amountCents: 300000,
      cadence: 'MONTHLY',
    });
    onboarding.upsertDiscoveryItem({
      bookId: 'book_b',
      promptKey: 'bas_payg_super_obligations',
      confidenceStatus: 'ESTIMATED',
      amountCents: 450000,
      cadence: 'QUARTERLY',
    });

    onboarding.ingestStagingTransactions({
      bookId: 'book_b',
      transactions: [
        { txDate: '2026-10-01', merchant: 'AWS Cloud', amountCents: -12000, category: 'saas' },
        { txDate: '2026-10-22', merchant: 'Personal Cafe', amountCents: -2500, category: 'drawings', isOwnerDrawingSuspect: true },
      ],
    });

    // Pillar 4 blocks because untaggedOwnerDrawings = 1
    gate = onboarding.evaluateSufficiencyGate('book_b');
    assert.equal(gate.pillars.businessCatchUp.passed, false);
    assert.equal(gate.pillars.businessCatchUp.untaggedOwnerDrawings, 1);
    assert.equal(gate.recommendation, 'RESEARCH_REQUIRED');

    // Tag the suspect transaction -> all 4 pillars pass -> READY_FOR_CUTOVER!
    const suspectRow = db
      .prepare('SELECT staging_tx_id AS id FROM onboarding_staging_transactions WHERE book_id = ? AND is_owner_drawing_suspect = 1')
      .get('book_b');
    onboarding.tagStagingTransaction({
      bookId: 'book_b',
      stagingTxId: suspectRow.id,
      ownerTagStatus: 'PERSONAL_DRAWING',
    });

    gate = onboarding.evaluateSufficiencyGate('book_b');
    assert.equal(gate.pillars.coreAnchors.passed, true);
    assert.equal(gate.pillars.recurringObligations.passed, true);
    assert.equal(gate.pillars.observationCoverage.passed, true);
    assert.equal(gate.pillars.businessCatchUp.passed, true);
    assert.equal(gate.recommendation, 'READY_FOR_CUTOVER');
  } finally {
    cleanup();
  }
});
