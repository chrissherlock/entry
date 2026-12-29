import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createTutorial } from '../../../src/models/tutorials/tutorial.js';
import { MAZO_ACCOUNTS, MAZO_FISCAL_YEAR_END, MAZO_FISCAL_YEAR_START, MAZO_QUIZZES, MAZO_STEPS } from '../../../src/models/tutorials/tutorial-mazo.js';

test('Interactive Tutorial: Mazo Resells (Year 1) full 12-month curriculum, Try-It-Yourself validation, quizzes, replay, and year-end close', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const tutorial = createTutorial(db, ledger, auth);
  const admin = auth.listUsers()[0];

  // Start tutorial: provisions dedicated AUD FY2026-27 ledger with all 45 Mazo accounts
  const started = tutorial.startOrResume(admin);
  assert.equal(started.started, true);
  assert.equal(started.totalSteps, MAZO_STEPS.length);
  assert.equal(started.completedCount, 0);
  assert.equal(started.setupSteps.length, 5);

  // Month 0 Australian Business Setup (Steps 0.1–0.5)
  for (const sid of ['0.1', '0.2', '0.3', '0.4', '0.5']) {
    const sRes = tutorial.completeSetupStep(admin, { stepId: sid });
    assert.equal(sRes.ok, true);
  }
  const sysAfterSetup = auth.getSystemSettings();
  assert.equal(sysAfterSetup.country, 'AU');
  assert.equal(sysAfterSetup.defaultCurrency, 'AUD');
  assert.equal(sysAfterSetup.timezone, 'Australia/Sydney');
  const matthewUser = auth.listUsers().find((u) => u.username === 'matthew');
  assert.ok(matthewUser);
  assert.equal(matthewUser.role, 'owner');
  assert.equal(matthewUser.allSystemsAccess, false);
  assert.deepEqual(matthewUser.allowedLedgerIds, [started.ledgerId]);

  const accounts = ledger.listAccounts(started.ledgerId);
  assert.equal(accounts.length, MAZO_ACCOUNTS.length);

  const byCode = new Map(accounts.map((a) => [a.code, a]));

  // Step 1.1 via Try-It-Yourself (manual) mode: wrong side rejected with clear validation hints
  assert.throws(
    () =>
      tutorial.postStep(admin, {
        stepId: '1.1',
        mode: 'manual',
        lines: [
          { accountId: byCode.get('3000').id, debitCents: 1000000, creditCents: 0 },
          { accountId: byCode.get('1000').id, debitCents: 0, creditCents: 1000000 },
        ],
      }),
    (err) => err instanceof LedgerError && err.status === 400 && Array.isArray(err.validationErrors)
  );

  // Step 1.1 via Try-It-Yourself with exact right Debit/Credit succeeds
  const s11 = tutorial.postStep(admin, {
    stepId: '1.1',
    mode: 'manual',
    lines: [
      { accountId: byCode.get('1000').id, debitCents: 1000000, creditCents: 0 },
      { accountId: byCode.get('3000').id, debitCents: 0, creditCents: 1000000 },
    ],
  });
  assert.equal(s11.ok, true);
  assert.equal(s11.affectedAccountIds.length, 2);

  // Walk through the rest of Q1 (steps 1.2 through 3.5)
  const q1Rest = MAZO_STEPS.filter((s) => s.quarter === 1 && s.id !== '1.1');
  let lastQ1Res = null;
  for (const s of q1Rest) {
    lastQ1Res = tutorial.postStep(admin, { stepId: s.id, mode: 'auto' });
    assert.equal(lastQ1Res.ok, true);
  }
  assert.equal(lastQ1Res.quizRequired, 1);

  // Month 4 is blocked until Q1 Quiz is passed
  assert.throws(
    () => tutorial.postStep(admin, { stepId: '4.1', mode: 'auto' }),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Wrong answer on Q1 Quiz does not unlock Q2
  const q1Wrong = tutorial.submitQuiz(admin, { quarter: 1, selectedKey: 'A' });
  assert.equal(q1Wrong.correct, false);
  assert.equal(q1Wrong.badgeTitle, null);

  // Correct answer on Q1 Quiz awards badge & unlocks Q2
  const q1Right = tutorial.submitQuiz(admin, { quarter: 1, selectedKey: MAZO_QUIZZES[0].correctKey });
  assert.equal(q1Right.correct, true);
  assert.equal(q1Right.badgeTitle, 'Q1 Mastered');

  // Complete Q2, Q3, and Q4 (all remaining steps + quizzes)
  for (const q of [2, 3, 4]) {
    const qSteps = MAZO_STEPS.filter((s) => s.quarter === q);
    let lastRes = null;
    for (const s of qSteps) {
      lastRes = tutorial.postStep(admin, { stepId: s.id, mode: 'auto' });
      assert.equal(lastRes.ok, true);
    }
    assert.equal(lastRes.quizRequired, q);
    const quizDef = MAZO_QUIZZES.find((item) => item.quarter === q);
    const qRes = tutorial.submitQuiz(admin, { quarter: q, selectedKey: quizDef.correctKey });
    assert.equal(qRes.correct, true);
    assert.equal(qRes.badgeTitle, `Q${q} Mastered`);

    const summary = ledger.getSummary(started.ledgerId);
    assert.equal(summary.totals.isTrialBalanceBalanced, true);
    assert.equal(summary.totals.isAccountingEquationBalanced, true);
  }

  // Verify Year 1 Completion & Scorecard
  const finished = tutorial.getTutorialState(admin);
  assert.equal(finished.isFinished, true);
  assert.equal(finished.completedCount, MAZO_STEPS.length);
  assert.deepEqual(finished.passedQuizzes, [1, 2, 3, 4]);
  assert.ok(finished.scorecard);
  assert.equal(finished.scorecard.totalRevenueCents, 3245000);
  assert.equal(finished.scorecard.cogsCents, 1715000);
  assert.equal(finished.scorecard.grossProfitCents, 1530000);
  assert.equal(finished.scorecard.operatingExpensesCents, 1647700);
  assert.equal(finished.scorecard.netProfitCents, -117700);
  assert.equal(finished.scorecard.securityBondCents, 450000);

  // Replay Month 10 rolls back M10–M12 + Q4 quiz cleanly while preserving Q1–Q3
  const replayed = tutorial.replayFromMonth(admin, 10);
  assert.equal(replayed.isFinished, false);
  assert.deepEqual(replayed.passedQuizzes, [1, 2, 3]);
  assert.equal(replayed.steps.find((s) => s.id === '9.4').completed, true);
  assert.equal(replayed.steps.find((s) => s.id === '10.1').completed, false);
  const replayedLedger = ledger.resolveLedger(started.ledgerId);
  assert.equal(replayedLedger.fiscalYearStart.slice(0, 10), MAZO_FISCAL_YEAR_START.slice(0, 10));
  assert.equal(replayedLedger.fiscalYearEnd.slice(0, 10), MAZO_FISCAL_YEAR_END.slice(0, 10));

  // Replay preserves immutable journal history and records a reversal for the year-end close.
  const closingHistory = db.prepare(
    "SELECT id, voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE ledger_id = ? AND entry_type = 'closing'"
  ).get(started.ledgerId);
  assert.ok(closingHistory, 'the original year-end closing entry remains in the journal');
  assert.ok(closingHistory.voidedByEntryId, 'the original closing entry is linked to its reversal');
  const closingReversal = db.prepare(
    'SELECT reverses_entry_id AS reversesEntryId FROM journal_entries WHERE id = ?'
  ).get(closingHistory.voidedByEntryId);
  assert.equal(closingReversal.reversesEntryId, closingHistory.id);

  // Full Reset brings tutorial back to 0/48 and $0.00 ledger
  const reset = tutorial.resetTutorial(admin);
  assert.equal(reset.completedCount, 0);
  assert.deepEqual(reset.passedQuizzes, []);
  const zeroSummary = ledger.getSummary(started.ledgerId);
  assert.equal(zeroSummary.totals.assetsCents, 0);
  assert.ok(zeroSummary.totals.totalDebitCents > 0, 'posted journal history remains present after reversal-based reset');
  assert.equal(zeroSummary.totals.totalDebitCents, zeroSummary.totals.totalCreditCents);
  assert.equal(zeroSummary.totals.isTrialBalanceBalanced, true);
});

test('Tutorial provisioning rejects a curriculum that differs from the owning Books functional currency', (t) => {
  const db = createDatabase(':memory:', {
    seedDefaultAdmin: true,
    bookkeepingSystemIdentity: {
      systemSlug: 'tutorial-usd',
      erpGuid: '123e4567-e89b-42d3-a456-426614174020',
      pathGenerationId: '123e4567-e89b-42d3-a456-426614174021',
      functionalCurrency: 'USD',
    },
  });
  t.after(() => db.close());
  db.prepare(
    "UPDATE books_system_currency_anchor SET provisioning_state = 'ACTIVE', updated_at = CURRENT_TIMESTAMP WHERE id = 1"
  ).run();

  const ledger = createLedger(db);
  const auth = createAuth(db);
  const tutorial = createTutorial(db, ledger, auth);
  const admin = auth.listUsers()[0];

  assert.throws(
    () => tutorial.startOrResume(admin),
    (error) => error instanceof LedgerError && error.code === 'TUTORIAL_CURRENCY_MISMATCH'
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tutorial_progress').get().count, 0);
});
