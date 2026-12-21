import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOnboardingReadinessHeuristic,
  evaluateCutoverReadiness,
  buildProvisionalReconciliationAdjustment,
} from '../../../src/models/accounting/cutover-controls.js';

test('#58: 100% onboarding readiness heuristic CANNOT override an unverified or provisional bank balance', () => {
  const heuristic = computeOnboardingReadinessHeuristic({
    recurringObligationsCapturedPct: 95,
    observationDays: 75,
    uncategorisedTransactionsPct: 2,
  });
  assert.equal(heuristic.score, 100);
  assert.equal(heuristic.isAdvisoryHeuristicOnly, true);
  assert.equal(heuristic.grantsCutoverAuthority, false);

  const res = evaluateCutoverReadiness({
    cutoverDate: '2026-07-01',
    readinessHeuristic: heuristic,
    openingBalances: [
      {
        accountCode: '1000',
        category: 'BANK_CASH',
        amountCents: 1500000,
        source: 'Estimated from memory',
        asOfDate: '2026-07-01',
        verificationStatus: 'UNVERIFIED',
        responsibleUserId: 'matthew',
      },
    ],
  });

  assert.equal(res.allowed, false);
  assert.equal(res.code, 'CUTOVER_VERIFICATION_BLOCKED');
  assert.ok(res.blockers.some((b) => b.code === 'UNVERIFIED_OPENING_BALANCE'));
});

test('#58: Provisional loan/lease balances are allowed, preserved into live book, and reconciled via dated linked adjustment', () => {
  const res = evaluateCutoverReadiness({
    cutoverDate: '2026-07-01',
    openingBalances: [
      {
        accountCode: '1000',
        category: 'BANK_CASH',
        amountCents: 1000000,
        source: 'CBA Statement #2026-06',
        asOfDate: '2026-07-01',
        verificationStatus: 'VERIFIED',
        responsibleUserId: 'matthew',
      },
      {
        accountCode: '2450',
        category: 'LEASE_LIABILITY',
        amountCents: 4200000,
        source: 'Provisional financier schedule pending deed',
        asOfDate: '2026-07-01',
        verificationStatus: 'PROVISIONAL',
        responsibleUserId: 'matthew',
      },
    ],
  });

  assert.equal(res.allowed, true);
  assert.equal(res.code, 'CUTOVER_ALLOWED');
  assert.equal(res.provisionalItems.length, 1);
  assert.equal(res.provisionalItems[0].accountCode, '2450');
  assert.ok(res.downstreamWarnings.length >= 1);

  // Reconcile provisional lease liability via dated linked adjustment (never mutates history)
  const adj = buildProvisionalReconciliationAdjustment({
    provisionalItem: res.provisionalItems[0],
    verifiedAmountCents: 4350000,
    adjustmentDate: '2026-07-14',
    offsetAccountCode: '3900',
    reason: 'Signed lease deed confirmed opening PV liability of $43,500.00',
    actorId: 'matthew',
  });
  assert.equal(adj.isDatedAdjustment, true);
  assert.equal(adj.mutatesPostedHistory, false);
  assert.equal(adj.deltaCents, 150000);
  assert.equal(adj.nextVerificationStatus, 'VERIFIED');
});

test('#58: Cutover override path requires books:cutover_override permission and reason, and emits audit + warnings', () => {
  const unverifiedInput = {
    cutoverDate: '2026-07-01',
    openingBalances: [
      {
        accountCode: '1000',
        category: 'BANK_CASH',
        amountCents: 500000,
        source: 'Pending bank confirmation letter',
        asOfDate: '2026-07-01',
        verificationStatus: 'PROVISIONAL',
        responsibleUserId: 'matthew',
      },
    ],
  };

  // Denied without permission
  const denied = evaluateCutoverReadiness({
    ...unverifiedInput,
    override: {
      actorId: 'clerk_bob',
      actorPermissions: ['journal.create'],
      reason: 'Want to go live today anyway',
    },
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'CUTOVER_OVERRIDE_FORBIDDEN');

  // Allowed with explicit books:cutover_override permission and reason >= 10 chars
  const approved = evaluateCutoverReadiness({
    ...unverifiedInput,
    override: {
      actorId: 'controller_jane',
      actorPermissions: ['books:cutover_override'],
      reason: 'Controller approved provisional bank cutover pending bank letter arriving tomorrow',
    },
  });
  assert.equal(approved.allowed, true);
  assert.equal(approved.code, 'CUTOVER_ALLOWED_WITH_OVERRIDE');
  assert.equal(approved.overrideApplied, true);
  assert.equal(approved.overrideAudit.eventType, 'books.cutover.override_approved');
  assert.ok(approved.downstreamWarnings.some((w) => /audited override/i.test(w)));
});
