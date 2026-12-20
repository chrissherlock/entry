import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';

test('entry.core Domain A (Spec Test 1): MULTI_USER_SOD blocks self-approval, SOLE_TRADER sets selfAttested=true, PERSONAL_BOOK allows cleanly', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const gov = createCoreGovernanceService(db);
    // 1. MULTI_USER_SOD
    gov.createBook({ bookId: 'b_sod', name: 'Acme Pty Ltd', baseCurrency: 'AUD', profileMode: 'MULTI_USER_SOD' });
    gov.upsertMembership({ bookId: 'b_sod', actorId: 'alice', roleKey: 'APPROVER', canPrepare: true, canApprove: true });
    gov.upsertMembership({ bookId: 'b_sod', actorId: 'bob', roleKey: 'PREPARER', canPrepare: true, canApprove: false });
    gov.upsertSodPolicy({ bookId: 'b_sod', actionScope: 'LOAN_ADJUSTMENT', enforceMakerChecker: true });

    // Maker != Approver succeeds
    const ok = gov.authorizeGovernanceContext({
      bookId: 'b_sod',
      actorId: 'alice',
      actionScope: 'LOAN_ADJUSTMENT',
      makerActorId: 'bob',
      amountCents: 2408,
      requestId: 'req_1',
    });
    assert.equal(ok.authorized, true);
    assert.equal(ok.selfAttested, false);

    // Maker == Approver fails with 409 SOD_MAKER_CHECKER_VIOLATION
    assert.throws(
      () =>
        gov.authorizeGovernanceContext({
          bookId: 'b_sod',
          actorId: 'alice',
          actionScope: 'LOAN_ADJUSTMENT',
          makerActorId: 'alice',
          amountCents: 2408,
          requestId: 'req_2',
        }),
      (err) => err.status === 409 && err.code === 'SOD_MAKER_CHECKER_VIOLATION'
    );

    // Preparer without can_approve fails with 403 GOVERNANCE_FORBIDDEN
    assert.throws(
      () =>
        gov.authorizeGovernanceContext({
          bookId: 'b_sod',
          actorId: 'bob',
          actionScope: 'LOAN_ADJUSTMENT',
          makerActorId: 'alice',
          requestId: 'req_3',
        }),
      (err) => err.status === 403 && err.code === 'GOVERNANCE_FORBIDDEN'
    );

    // 2. SOLE_TRADER sets selfAttested = true on self-approval
    gov.createBook({ bookId: 'b_sole', name: 'Mazo Resells', baseCurrency: 'AUD', profileMode: 'SOLE_TRADER' });
    gov.upsertMembership({ bookId: 'b_sole', actorId: 'matthew', roleKey: 'OWNER', canPrepare: true, canApprove: true });
    const soleRes = gov.authorizeGovernanceContext({
      bookId: 'b_sole',
      actorId: 'matthew',
      actionScope: 'LOAN_ADJUSTMENT',
      makerActorId: 'matthew',
      requestId: 'req_4',
    });
    assert.equal(soleRes.authorized, true);
    assert.equal(soleRes.selfAttested, true);

    // 3. PERSONAL_BOOK allows single-user actions with selfAttested = false
    gov.createBook({ bookId: 'b_pers', name: 'Household', baseCurrency: 'AUD', profileMode: 'PERSONAL_BOOK' });
    const persRes = gov.authorizeGovernanceContext({
      bookId: 'b_pers',
      actorId: 'chris',
      actionScope: 'LOAN_ADJUSTMENT',
      makerActorId: 'chris',
      requestId: 'req_5',
    });
    assert.equal(persRes.authorized, true);
    assert.equal(persRes.selfAttested, false);
  } finally {
    db?.close();
  }
});
