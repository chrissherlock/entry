import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFrequencyAndSinkingFund } from '../../../src/models/core/onboarding.js';

test('Layer 1 Slice 2: Exact integer-cent Frequency Normalizer & Sinking-Fund Reserve Engine', () => {
  // $107/day mortgage -> $39,055/yr, $1,502.12/fn, $3,254.58/mo
  const daily = normalizeFrequencyAndSinkingFund({ amountCents: 10700, cadence: 'DAILY' });
  assert.equal(daily.annualCents, 3905500);
  assert.equal(daily.monthlyCents, 325458);
  assert.equal(daily.requiresSinkingFund, false);

  // $1,200 annual car rego -> $100/mo sinking fund, $46.15/fn sinking fund
  const annual = normalizeFrequencyAndSinkingFund({ amountCents: 120000, cadence: 'ANNUAL' });
  assert.equal(annual.annualCents, 120000);
  assert.equal(annual.requiresSinkingFund, true);
  assert.equal(annual.sinkingFundMonthlyCents, 10000);
  assert.equal(annual.sinkingFundFortnightlyCents, 4615);

  // $450 quarterly council rates -> $1,800/yr, $150/mo sinking fund
  const quarterly = normalizeFrequencyAndSinkingFund({ amountCents: 45000, cadence: 'QUARTERLY' });
  assert.equal(quarterly.annualCents, 180000);
  assert.equal(quarterly.requiresSinkingFund, true);
  assert.equal(quarterly.sinkingFundMonthlyCents, 15000);
});
