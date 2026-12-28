import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFinancialSetupSession,
  registerSetupTask,
  assignSetupTask,
  submitSetupTaskEvidence,
  approveSetupTask,
  executeFinancialCutover,
  FinancialSetupError,
} from '../../../src/models/core/financial-setup-engine.js';

test('#1026: Financial Check-In enforces capability-gated assignability, SoD approval, balanced opening lines, and idempotent cutover', () => {
  const session = createFinancialSetupSession({
    edition: 'BUSINESS',
    bookId: 'book-01',
    enabledModules: ['entry.books', 'entry.treasury', 'entry.tax'],
  });
  registerSetupTask(session, {
    taskId: 'opening-bank',
    domain: 'entry.treasury',
    title: 'Verify bank opening balance statement',
    requiredCapability: 'treasury:statement:manage',
    requiresIndependentApproval: true,
  });

  // Permission escalation denied when actor lacks required capability
  assert.throws(
    () => assignSetupTask(session, { taskId: 'opening-bank', assigneeActorId: 'user-viewer', assigneeCapabilities: ['books:read'] }),
    (err) => err instanceof FinancialSetupError && err.code === 'PERMISSION_ESCALATION_DENIED'
  );

  // Authorized assignment succeeds
  assignSetupTask(session, { taskId: 'opening-bank', assigneeActorId: 'user-prep', assigneeCapabilities: ['treasury:statement:manage'] });
  submitSetupTaskEvidence(session, { taskId: 'opening-bank', actorId: 'user-prep', evidenceIds: ['ev-stmt-001'] });

  // Self-approval blocked by maker-checker SoD
  assert.throws(
    () => approveSetupTask(session, { taskId: 'opening-bank', approverActorId: 'user-prep' }),
    (err) => err instanceof FinancialSetupError && err.code === 'SOD_VIOLATION'
  );

  // Independent approver succeeds
  approveSetupTask(session, { taskId: 'opening-bank', approverActorId: 'user-approver' });

  // Unbalanced opening lines rejected
  assert.throws(
    () => executeFinancialCutover(session, {
      cutoverBy: 'user-approver',
      openingLines: [
        { accountId: 1, debitCents: 100000, creditCents: 0 },
        { accountId: 2, debitCents: 0, creditCents: 99999 },
      ],
    }),
    (err) => err instanceof FinancialSetupError && err.code === 'OPENING_BALANCE_UNBALANCED'
  );

  // Balanced cutover commits and replays idempotently
  const cutover = executeFinancialCutover(session, {
    cutoverBy: 'user-approver',
    openingLines: [
      { accountId: 1, debitCents: 100000, creditCents: 0 },
      { accountId: 2, debitCents: 0, creditCents: 100000 },
    ],
  });
  assert.equal(cutover.idempotentReplay, false);
  assert.equal(cutover.totals.totalDebitCents, 100000);

  const replay = executeFinancialCutover(session, { cutoverBy: 'user-approver', openingLines: [] });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.cutoverLockedAt, cutover.cutoverLockedAt);
});
