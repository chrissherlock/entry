import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LeaseProfileError,
  assertSupportedLeaseProfile,
  resolveLowValueExemptionThreshold,
  estimateAtoMinimumResidual,
  buildResidualMeasurementRecord,
} from '../../../../apps/leasing/accounting-profiles.js';

test('#62: Supported profiles pass while deferred and unknown lease structures are explicitly rejected', () => {
  const comm = assertSupportedLeaseProfile('AU_COMMERCIAL_LESSEE_AASB16');
  assert.equal(comm.status, 'SUPPORTED');
  assert.equal(comm.jurisdiction, 'AU');

  const nov = assertSupportedLeaseProfile('AU_NOVATED_PACKAGING');
  assert.equal(nov.status, 'SUPPORTED');

  for (const deferred of [
    'LESSOR_FINANCE_OPERATING',
    'LEVERAGED_LEASE',
    'SYNTHETIC_LEASE',
    'SECURITISATION_DISCOUNTING',
    'CROSS_BORDER_MULTI_CURRENCY',
  ]) {
    assert.throws(
      () => assertSupportedLeaseProfile(deferred),
      (err) => err instanceof LeaseProfileError && err.code === 'DEFERRED_LEASE_PROFILE'
    );
  }

  assert.throws(
    () => assertSupportedLeaseProfile('AMBIGUOUS_HYBRID_LEASE'),
    (err) => err instanceof LeaseProfileError && err.code === 'UNSUPPORTED_LEASE_PROFILE'
  );
});

test('#62: ATO residual estimates are strictly marked isEstimate: true and never overwrite contractual residual', () => {
  const ato = estimateAtoMinimumResidual({ vehicleCostCents: 5000000, termYears: 3 });
  assert.equal(ato.isEstimate, true);
  assert.equal(ato.ratePct, 46.88);
  assert.equal(ato.amountCents, 2344000);

  // Contractual residual is null when unset — ATO estimate must NOT populate or overwrite it
  const recUnset = buildResidualMeasurementRecord({
    contractualResidualCents: null,
    atoEstimate: ato,
  });
  assert.equal(recUnset.contractualResidualCents, null);
  assert.equal(recUnset.atoEstimatedResidual.isEstimate, true);
  assert.equal(recUnset.atoEstimatedResidual.amountCents, 2344000);

  // When contractual residual is set, all four measurement fields stay distinct
  const recSet = buildResidualMeasurementRecord({
    contractualResidualCents: 2500000,
    atoEstimate: ato,
    earlyPayoutQuoteCents: 3120000,
    accountingResidualAssumptionCents: 2500000,
  });
  assert.equal(recSet.contractualResidualCents, 2500000);
  assert.equal(recSet.earlyPayoutQuoteCents, 3120000);
  assert.equal(recSet.atoEstimatedResidual.amountCents, 2344000);
});

test('#62: Low-value exemption thresholds resolve by standard, jurisdiction, and effective date (never hardcoded USD)', () => {
  const auPolicy = resolveLowValueExemptionThreshold({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    effectiveDate: '2026-07-01',
  });
  assert.equal(auPolicy.currency, 'AUD');
  assert.equal(auPolicy.thresholdCents, 750000);

  const ascPolicy = resolveLowValueExemptionThreshold({
    standard: 'ASC842',
    jurisdiction: 'US',
    effectiveDate: '2026-07-01',
  });
  assert.equal(ascPolicy.thresholdCents, 0);

  // Custom effective-dated policy override wins over older default
  const custom = resolveLowValueExemptionThreshold({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    effectiveDate: '2027-01-01',
    customPolicies: [
      {
        standard: 'AASB16_IFRS16',
        jurisdiction: 'AU',
        effectiveFrom: '2026-07-01',
        currency: 'AUD',
        thresholdCents: 1000000,
        shortTermMaxMonths: 12,
        source: 'Board policy FY27',
      },
    ],
  });
  assert.equal(custom.thresholdCents, 1000000);
});
