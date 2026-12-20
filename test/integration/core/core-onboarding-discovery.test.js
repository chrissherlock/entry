import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase, createEntryCoreService } from '../../../src/models/core/index.js';
import {
  createOnboardingService,
} from '../../../src/models/core/onboarding.js';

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
  core.governance.createBook({ bookId: 'book_personal', name: 'Household', profileMode: 'PERSONAL_BOOK' });
  core.governance.createBook({ bookId: 'book_biz', name: 'Mazo Pty Ltd', profileMode: 'MULTI_USER_SOD' });
  const onboarding = createOnboardingService(db);
  return { db, onboarding, cleanup };
}


test('Layer 1 Slice 2: Dual-profile question packs seed PERSONAL and BUSINESS sessions with valid state transitions', (t) => {
  const { db, onboarding, cleanup } = setupCore(t);
  try {
    const p = onboarding.startOrResumeOnboarding({ bookId: 'book_personal', bookProfile: 'PERSONAL' });
    assert.equal(p.session.onboardingState, 'DISCOVERY');
    assert.equal(p.session.questionPackId, 'personal_au_household_v1');
    assert.equal(p.items.length, 5);
    assert.ok(p.items.every((i) => i.confidenceStatus === 'NEEDS_RESEARCH' && i.whereToLookHint.length > 10));

    const b = onboarding.startOrResumeOnboarding({ bookId: 'book_biz', bookProfile: 'BUSINESS' });
    assert.equal(b.session.questionPackId, 'business_au_small_enterprise_v1');
    assert.equal(b.items.length, 5);

    // State machine: DISCOVERY -> CALIBRATING -> READY_FOR_CUTOVER -> LIVE
    assert.equal(onboarding.transitionOnboardingState({ bookId: 'book_personal', targetState: 'CALIBRATING' }).onboardingState, 'CALIBRATING');
    // Cannot jump straight from CALIBRATING -> LIVE without READY_FOR_CUTOVER
    assert.throws(
      () => onboarding.transitionOnboardingState({ bookId: 'book_personal', targetState: 'LIVE' }),
      /Invalid onboarding transition/i
    );
    assert.equal(onboarding.transitionOnboardingState({ bookId: 'book_personal', targetState: 'READY_FOR_CUTOVER' }).onboardingState, 'READY_FOR_CUTOVER');
    assert.equal(onboarding.transitionOnboardingState({ bookId: 'book_personal', targetState: 'LIVE' }).onboardingState, 'LIVE');

    // Experienced user skip: DISCOVERY -> LIVE is allowed directly
    assert.equal(onboarding.transitionOnboardingState({ bookId: 'book_biz', targetState: 'LIVE' }).onboardingState, 'LIVE');
  } finally {
    cleanup();
  }
});

test('Layer 1 Slice 2: Discovery items transition across NEEDS_RESEARCH, ESTIMATED, and VERIFIED with normalized math', (t) => {
  const { db, onboarding, cleanup } = setupCore(t);
  try {
    onboarding.startOrResumeOnboarding({ bookId: 'book_personal', bookProfile: 'PERSONAL' });
    const updated = onboarding.upsertDiscoveryItem({
      bookId: 'book_personal',
      promptKey: 'council_rates_and_utilities',
      confidenceStatus: 'ESTIMATED',
      amountCents: 60000,
      cadence: 'QUARTERLY',
      notes: 'Rough estimate until next bill',
    });
    assert.equal(updated.confidenceStatus, 'ESTIMATED');
    assert.equal(updated.isProvisional, true);
    assert.equal(updated.normalized.sinkingFundMonthlyCents, 20000);
  } finally {
    cleanup();
  }
});
