import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { openLoanDatabase } from '../../../../apps/loans/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { createLoanAudit } from '../../../../apps/loans/loan-audit-service.js';



test('Loan Audit Service: end-to-end SQLite facility, schedule persistence, what-if, and statement reconciliation', (t) => {
  const booksDb = createDatabase(':memory:');
  const loanDb = openLoanDatabase(':memory:');
  t.after(() => {
    loanDb.close();
    booksDb.close();
  });
  const ledger = createLedger(booksDb);

  const homeLoan = ledger.createAccount({ code: '2200', name: 'Home Loan', type: 'liability' }, 1);
  const offsetAcc = ledger.createAccount({ code: '1150', name: 'Offset Account', type: 'asset' }, 1);
  const intExp = ledger.createAccount({ code: '5210', name: 'Home Loan Interest', type: 'expense' }, 1);
  const salary = ledger.createAccount({ code: '4010', name: 'Salary', type: 'income' }, 1);

  // Opening balances on 2026-07-01: $350,000 Home Loan, $50,000 Offset
  ledger.saveOpeningBalances(
    {
      entryDate: '2026-07-01',
      description: 'Opening Balances',
      balances: [
        { accountId: homeLoan.id, balanceCents: 35000000 },
        { accountId: offsetAcc.id, balanceCents: 5000000 },
      ],
    },
    1,
    null
  );

  // Mid-month salary deposit of $10,000 into Offset on 2026-07-16
  ledger.createJournalEntry(
    {
      entryDate: '2026-07-16',
      description: 'Salary deposit into offset',
      lines: [
        { accountId: offsetAcc.id, debit: '10000.00', credit: '' },
        { accountId: salary.id, debit: '', credit: '10000.00' },
      ],
    },
    1,
    null
  );

  const journalCountBefore = booksDb.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get().cnt;
  const loanAudit = createLoanAudit(loanDb, ledger, {
    accounts: ledger.listAccounts(1),
    journalEntries: ledger.listJournalEntries(1),
  });

  const facility = loanAudit.createFacility(1, {
    name: 'Home Loan Variable',
    loanAccountId: homeLoan.id,
    interestExpenseAccountId: intExp.id,
    dayCountBasis: '365',
    cutoffMode: 'same_day',
    offsetCapMode: 'cap_at_loan',
    varianceToleranceCents: 2,
    initialRatePct: 6.0,
    initialRateEffectiveDate: '2026-07-01',
    initialOffsetAccountId: offsetAcc.id,
    initialOffsetRatio: 1.0,
  });

  // Add a future rate period and an effective-dated secondary offset link (AC-02.1 / AC-03.2).
  const rateTwo = loanAudit.addRatePeriod(1, facility.id, {
    effectiveDate: '2026-08-01', annualRatePct: 6.5, rateType: 'variable', notes: 'August repricing',
  });
  assert.equal(rateTwo.facility.ratePeriods.length, 2);
  const linkTwo = loanAudit.addOffsetLink(1, facility.id, {
    offsetAccountId: offsetAcc.id, offsetRatio: 0.5, activeFrom: '2026-08-01', activeTo: '2026-08-31', isPrimary: false,
  });
  assert.equal(linkTwo.facility.offsetLinks.length, 2);
  assert.equal(linkTwo.facility.offsetLinks.some((l) => l.activeFrom === '2026-08-01' && l.activeTo === '2026-08-31'), true);

  // Compute & persist July schedule (31 days)
  const sched = loanAudit.computeSchedule(1, facility.id, {
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    persist: true,
  });

  assert.equal(sched.rows.length, 31);
  assert.equal(sched.rows[0].netPrincipal, 300000);
  assert.equal(sched.rows[15].scheduleDate, '2026-07-16');
  assert.equal(sched.rows[15].closingOffsetBalance, 60000);
  assert.equal(sched.rows[15].netPrincipal, 290000);
  assert.equal(sched.rows[15].sourceEntryIds.length, 1);

  const persistedCount = loanDb
    .prepare('SELECT COUNT(*) AS cnt FROM loan_daily_schedules WHERE facility_id = ?')
    .get(facility.id).cnt;
  assert.equal(persistedCount, 31);

  // What-if comparison (366 divisor) does NOT alter persisted rows
  const whatIf = loanAudit.computeSchedule(1, facility.id, {
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    persist: false,
    overrides: { dayCountBasis: '366' },
  });
  assert.equal(whatIf.isWhatIf, true);
  assert.ok(whatIf.summary.expectedInterestUnrounded < sched.summary.expectedInterestUnrounded);

  // Record & reconcile statement matching expected interest
  const rec = loanAudit.recordStatementAndReconcile(1, facility.id, {
    periodStart: '2026-07-01',
    periodEnd: '2026-07-31',
    statementDate: '2026-07-31',
    actualInterestCharged: sched.summary.expectedInterestUnroundedHalfUpCent,
    notes: 'July statement',
  });
  assert.equal(rec.reconciliation.status, 'matched');
  assert.equal(rec.reconciliation.varianceAmount, 0);

  // Statement correction persists prior and updated evidence instead of silently overwriting.
  const corrected = loanAudit.recordStatementAndReconcile(1, facility.id, {
    id: rec.statement.id,
    periodStart: '2026-07-01',
    periodEnd: '2026-07-31',
    statementDate: '2026-07-31',
    actualInterestCharged: rec.statement.actualInterestCharged + 0.05,
    notes: 'Corrected statement charge',
    correctionReason: 'Lender reissued statement',
  });
  assert.ok(corrected.statementCorrectionId > 0);
  assert.equal(corrected.correctionHistory.length, 1);
  assert.equal(JSON.parse(corrected.correctionHistory[0].previousJson).actual_interest_charged, rec.statement.actualInterestCharged);
  assert.equal(JSON.parse(corrected.correctionHistory[0].updatedJson).actual_interest_charged, corrected.statement.actualInterestCharged);
  assert.equal(corrected.correctionHistory[0].reason, 'Lender reissued statement');

  // Authoritative ledger must be completely untouched
  const journalCountAfter = booksDb.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get().cnt;
  assert.equal(journalCountAfter, journalCountBefore);

});
