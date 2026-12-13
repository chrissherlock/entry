/**
 * Leasing Accounting Profiles, Configurable Exemption Thresholds & Residual
 * Measurement Separation (`apps/leasing/accounting-profiles.js`, Issue #62).
 *
 * Constrains Entry.Lease to independently deliverable, testable accounting
 * profiles and rejects unsupported/ambiguous lease structures explicitly rather
 * than silently approximating them.
 */

export class LeaseProfileError extends Error {
  constructor(message, status = 422, code = 'UNSUPPORTED_LEASE_PROFILE', details = null) {
    super(message);
    this.name = 'LeaseProfileError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const LEASING_ACCOUNTING_PROFILES = Object.freeze({
  AU_COMMERCIAL_LESSEE_AASB16: Object.freeze({
    id: 'AU_COMMERCIAL_LESSEE_AASB16',
    name: 'Australian Commercial Lessee (AASB 16 / IFRS 16)',
    status: 'SUPPORTED',
    role: 'LESSEE',
    accountingStandard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    currency: 'AUD',
    taxRegime: 'AU_GST_10',
  }),
  AU_NOVATED_PACKAGING: Object.freeze({
    id: 'AU_NOVATED_PACKAGING',
    name: 'Australian Novated Lease Packaging (ECM / FBT)',
    status: 'SUPPORTED',
    role: 'NOVATING_EMPLOYER',
    accountingStandard: 'AU_NOVATED_PACKAGING',
    jurisdiction: 'AU',
    currency: 'AUD',
    taxRegime: 'AU_GST_FBT_ECM',
  }),
  LESSOR_FINANCE_OPERATING: Object.freeze({
    id: 'LESSOR_FINANCE_OPERATING',
    name: 'Lessor Finance / Operating Lease Accounting',
    status: 'DEFERRED',
    deferredPhase: 'Phase 2 (Lessor Accounting)',
  }),
  LEVERAGED_LEASE: Object.freeze({
    id: 'LEVERAGED_LEASE',
    name: 'Leveraged Lease Structures',
    status: 'DEFERRED',
    deferredPhase: 'Phase 3 (Structured Finance)',
  }),
  SYNTHETIC_LEASE: Object.freeze({
    id: 'SYNTHETIC_LEASE',
    name: 'Synthetic Leases',
    status: 'DEFERRED',
    deferredPhase: 'Phase 3 (Structured Finance)',
  }),
  SECURITISATION_DISCOUNTING: Object.freeze({
    id: 'SECURITISATION_DISCOUNTING',
    name: 'Securitisation & Receivables Discounting',
    status: 'DEFERRED',
    deferredPhase: 'Phase 3 (Structured Finance)',
  }),
  CROSS_BORDER_MULTI_CURRENCY: Object.freeze({
    id: 'CROSS_BORDER_MULTI_CURRENCY',
    name: 'Cross-Border Multi-Currency Lease Structures',
    status: 'DEFERRED',
    deferredPhase: 'Phase 4 (Multi-Currency & Cross-Border)',
  }),
});

/**
 * Policy- and jurisdiction-specific low-value asset exemption thresholds
 * (effective-dated — never a hardcoded universal USD constant).
 */
export const DEFAULT_LOW_VALUE_EXEMPTION_POLICIES = Object.freeze([
  Object.freeze({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    effectiveFrom: '2019-01-01',
    currency: 'AUD',
    thresholdCents: 750000, // AUD $7,500 guidance equivalent
    shortTermMaxMonths: 12,
    source: 'AASB 16.B3–B8 (Australian entity materiality policy)',
  }),
  Object.freeze({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'US',
    effectiveFrom: '2019-01-01',
    currency: 'USD',
    thresholdCents: 500000, // USD $5,000 IASB Basis for Conclusions illustrative benchmark
    shortTermMaxMonths: 12,
    source: 'IFRS 16.BC100 illustrative threshold',
  }),
  Object.freeze({
    standard: 'ASC842',
    jurisdiction: 'US',
    effectiveFrom: '2019-01-01',
    currency: 'USD',
    thresholdCents: 0, // ASC 842 has no explicit low-value exemption (materiality policy only)
    shortTermMaxMonths: 12,
    source: 'ASC 842 (no explicit low-value exemption)',
  }),
]);

/**
 * ATO TD 93/142 indicative minimum residual percentages by lease term (years).
 * Strictly advisory estimates — NEVER authoritative contractual terms.
 */
const ATO_MINIMUM_RESIDUAL_PCT_BY_YEARS = Object.freeze({
  1: 65.63,
  2: 56.25,
  3: 46.88,
  4: 37.5,
  5: 28.13,
});

export function assertSupportedLeaseProfile(profileId) {
  const key = String(profileId || '').trim().toUpperCase();
  const profile = LEASING_ACCOUNTING_PROFILES[key];
  if (!profile) {
    throw new LeaseProfileError(
      `Unknown or ambiguous lease accounting profile "${profileId}". Entry.Lease refuses to silently approximate unsupported structures.`,
      422,
      'UNSUPPORTED_LEASE_PROFILE',
      {
        requestedProfile: profileId,
        supportedProfiles: Object.values(LEASING_ACCOUNTING_PROFILES)
          .filter((p) => p.status === 'SUPPORTED')
          .map((p) => p.id),
      }
    );
  }
  if (profile.status !== 'SUPPORTED') {
    throw new LeaseProfileError(
      `Lease profile "${profile.id}" (${profile.name}) is deferred to ${profile.deferredPhase} and not yet enabled for accounting postings.`,
      422,
      'DEFERRED_LEASE_PROFILE',
      {
        requestedProfile: profile.id,
        deferredPhase: profile.deferredPhase,
      }
    );
  }
  return profile;
}

export function resolveLowValueExemptionThreshold({
  standard = 'AASB16_IFRS16',
  jurisdiction = 'AU',
  effectiveDate = new Date().toISOString().slice(0, 10),
  customPolicies = [],
} = {}) {
  const std = String(standard || 'AASB16_IFRS16').toUpperCase();
  const jur = String(jurisdiction || 'AU').toUpperCase();
  const asOf = String(effectiveDate || new Date().toISOString().slice(0, 10)).slice(0, 10);

  const pool = [...customPolicies, ...DEFAULT_LOW_VALUE_EXEMPTION_POLICIES]
    .filter(
      (p) =>
        String(p.standard).toUpperCase() === std &&
        String(p.jurisdiction).toUpperCase() === jur &&
        String(p.effectiveFrom).slice(0, 10) <= asOf
    )
    .sort((a, b) => String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)));

  if (!pool.length) {
    throw new LeaseProfileError(
      `No low-value exemption threshold policy configured for standard=${std}, jurisdiction=${jur}, asOf=${asOf}.`,
      422,
      'EXEMPTION_POLICY_NOT_CONFIGURED',
      { standard: std, jurisdiction: jur, effectiveDate: asOf }
    );
  }
  return pool[0];
}

/**
 * Compute an indicative ATO minimum residual estimate (strictly marked `isEstimate: true`).
 */
export function estimateAtoMinimumResidual({ vehicleCostCents, termYears }) {
  const years = Math.round(Number(termYears || 0));
  const ratePct = ATO_MINIMUM_RESIDUAL_PCT_BY_YEARS[years] ?? null;
  if (ratePct === null) {
    throw new LeaseProfileError(
      `ATO indicative minimum residual table covers 1–5 year terms; received ${termYears}.`,
      422,
      'UNSUPPORTED_RESIDUAL_TERM'
    );
  }
  const amountCents = Math.round((Number(vehicleCostCents || 0) * ratePct) / 100);
  return Object.freeze({
    isEstimate: true,
    basis: 'ATO_TD_93_142_INDICATIVE',
    termYears: years,
    ratePct,
    amountCents,
    disclaimer: 'Indicative ATO minimum residual estimate only — does not constitute contractual residual or tax advice.',
  });
}

/**
 * Maintain strict separation between contractual facts, advisory ATO estimates,
 * early payout quotes, and accounting residual assumptions.
 * An ATO estimate can NEVER overwrite `contractualResidualCents`.
 */
export function buildResidualMeasurementRecord({
  contractualResidualCents = null,
  atoEstimate = null,
  earlyPayoutQuoteCents = null,
  accountingResidualAssumptionCents = null,
} = {}) {
  if (atoEstimate && atoEstimate.isEstimate !== true) {
    throw new LeaseProfileError(
      'ATO residual estimate must explicitly carry isEstimate: true.',
      400,
      'INVALID_RESIDUAL_ESTIMATE'
    );
  }
  return Object.freeze({
    contractualResidualCents:
      contractualResidualCents === null || contractualResidualCents === undefined
        ? null
        : Math.round(Number(contractualResidualCents)),
    atoEstimatedResidual: atoEstimate ? Object.freeze({ ...atoEstimate, isEstimate: true }) : null,
    earlyPayoutQuoteCents:
      earlyPayoutQuoteCents === null || earlyPayoutQuoteCents === undefined
        ? null
        : Math.round(Number(earlyPayoutQuoteCents)),
    accountingResidualAssumptionCents:
      accountingResidualAssumptionCents === null || accountingResidualAssumptionCents === undefined
        ? null
        : Math.round(Number(accountingResidualAssumptionCents)),
  });
}
