/**
 * Australian Taxation Office (ATO) Minimum Residual Value Estimator
 * (`src/models/finance/ato-residual.js`).
 *
 * Uses exact BigInt half-up integer-cent arithmetic for 1-5 year novated lease
 * terms (ATO minimum balloon percentages) and linked 10% GST Ex/Inc conversions.
 */

export const ATO_MINIMUM_RESIDUAL_BPS = Object.freeze({
  1: 6563, // 65.63%
  2: 5625, // 56.25%
  3: 4688, // 46.88%
  4: 3750, // 37.50%
  5: 2813, // 28.13%
});

function roundHalfUpBigInt(num, den) {
  if (den <= 0n) return 0n;
  const q = num / den;
  const r = num % den;
  return r * 2n >= den ? q + 1n : q;
}

export function exGstToIncGstCents(exGstCents) {
  const c = Math.max(0, Math.round(Number(exGstCents || 0)));
  return Number(roundHalfUpBigInt(BigInt(c) * 11n, 10n));
}

export function incGstToExGstCents(incGstCents) {
  const c = Math.max(0, Math.round(Number(incGstCents || 0)));
  return Number(roundHalfUpBigInt(BigInt(c) * 10n, 11n));
}

export function computeLeaseTermYears(leaseStartDate, leaseEndDate) {
  const a = Date.parse(`${String(leaseStartDate || '').slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(leaseEndDate || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 3;
  const days = (b - a) / 86_400_000;
  const years = Math.round(days / 365.25);
  return Math.max(1, Math.min(5, years || 1));
}

/**
 * Computes the ATO minimum contractual end-of-term residual (balloon) value
 * in integer cents (both Ex-GST and Inc-GST) from lease dates and FBT base cost.
 */
export function estimateAtoMinimumResidual({
  leaseStartDate,
  leaseEndDate,
  fbtBaseCostCents = 0,
  fbtBaseCost = null,
  termYears = null,
} = {}) {
  const years =
    termYears !== null && termYears !== undefined
      ? Math.max(1, Math.min(5, Math.round(Number(termYears))))
      : computeLeaseTermYears(leaseStartDate, leaseEndDate);
  const bps = ATO_MINIMUM_RESIDUAL_BPS[years] || ATO_MINIMUM_RESIDUAL_BPS[5];
  const baseCents =
    fbtBaseCost !== null && fbtBaseCost !== undefined && fbtBaseCostCents === 0
      ? Math.max(0, Math.round(Number(fbtBaseCost) * 100))
      : Math.max(0, Math.round(Number(fbtBaseCostCents || 0)));

  // ATO minimum residual percentage applies to the GST-exclusive base cost (or financed base)
  const residualExGstCents = Number(roundHalfUpBigInt(BigInt(baseCents) * BigInt(bps), 10000n));
  const residualIncGstCents = exGstToIncGstCents(residualExGstCents);

  return {
    termYears: years,
    atoMinimumResidualBps: bps,
    atoMinimumResidualPct: Number((bps / 100).toFixed(2)),
    fbtBaseCostCents: baseCents,
    residualExGstCents,
    residualIncGstCents,
    residualExGst: Number((residualExGstCents / 100).toFixed(2)),
    residualIncGst: Number((residualIncGstCents / 100).toFixed(2)),
  };
}
