import test from 'node:test';
import assert from 'node:assert/strict';
import { openLoanDatabase } from '../apps/loans/db.js';
import { createCorporateLoanService } from '../apps/loans/corporate-debt-service.js';

test('Entry.Loan Remediation §3.2: Master Facility revolving headroom, syndicate splits, and undrawn commitment fees', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'RCF-SYND-01',
      name: 'Syndicated Working Capital Facility',
      facilityType: 'REVOLVING',
      totalCommitmentCents: 10_000_000_00, // $10M
      expiryDate: '2030-06-30',
      undrawnCommitmentFeeBps: 75, // 0.75% p.a.
      dayCountBasis: 'ACT_365',
      syndicateLenders: [
        { lenderName: 'CBA (Agent)', shareBps: 5000, isAgent: true },
        { lenderName: 'NAB', shareBps: 3000 },
        { lenderName: 'ANZ', shareBps: 2000 },
      ],
    });
    assert.equal(fac.availableLimitCents, 10_000_000_00);

    // Draw Tranche 1 ($4M)
    const t1 = svc.drawTranche(fac.id, {
      trancheCode: 'RCF-T1',
      drawdownDate: '2026-07-01',
      principalCents: 4_000_000_00,
      establishmentFeeCents: 40_000_00, // $40k fee -> EIR > 6.00%
      annualRateBps: 600,
      termMonths: 36,
      repaymentType: 'AMORTIZING',
    });
    assert.equal(t1.facility.availableLimitCents, 6_000_000_00);
    assert.ok(t1.originalEirAnnual > 0.06, 'EIR must reflect upfront establishment fee');
    assert.equal(t1.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), 4_000_000_00);

    // Exceeding available limit ($7M > $6M available) must fail with 409 FACILITY_LIMIT_EXCEEDED
    assert.throws(
      () =>
        svc.drawTranche(fac.id, {
          trancheCode: 'RCF-OVER',
          drawdownDate: '2026-07-02',
          principalCents: 7_000_000_00,
          annualRateBps: 600,
          termMonths: 12,
        }),
      (err) => err.status === 409 && err.code === 'FACILITY_LIMIT_EXCEEDED'
    );

    // Undrawn commitment fee over 30 days on $6M at 75 bps (ACT/365)
    const fee = svc.accrueUndrawnCommitmentFee(fac.id, {
      fromDate: '2026-07-01',
      toDate: '2026-07-30',
      emitOutbox: true,
    });
    const expectedFee = Math.round((6_000_000_00 * 75 * 30) / (10000 * 365));
    assert.equal(fee.days, 30);
    assert.equal(fee.commitmentFeeCents, expectedFee);
    assert.equal(fee.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), expectedFee);

    // Repay $1M -> headroom restores from $6M to $7M
    const rep = svc.repayTranchePrincipal(t1.tranche.id, {
      repaymentDate: '2026-08-01',
      principalCents: 1_000_000_00,
      interestCents: 20_000_00,
    });
    assert.equal(rep.facility.availableLimitCents, 7_000_000_00);
    assert.equal(rep.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), 1_020_000_00);
  } finally {
    db.close();
  }
});
