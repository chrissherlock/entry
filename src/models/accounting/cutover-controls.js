/**
 * Discovery Readiness Heuristics vs. Accounting Cutover Controls
 * (`src/models/accounting/cutover-controls.js`, Issue #58).
 *
 * Strictly separates advisory onboarding readiness heuristics (recurring
 * obligation capture %, observation duration, uncategorised transaction %)
 * from hard accounting cutover controls (per-account opening-balance evidence,
 * verification status, as-of date, responsible user, provisional lifecycle, and
 * dated linked adjustments).
 */

export const VERIFICATION_STATUSES = Object.freeze([
  'VERIFIED',
  'PROVISIONAL',
  'UNVERIFIED',
]);

export const OPENING_BALANCE_CATEGORIES = Object.freeze({
  BANK_CASH: Object.freeze({ category: 'BANK_CASH', mustVerifyBeforeCutover: true }),
  TAX_CLEARING: Object.freeze({ category: 'TAX_CLEARING', mustVerifyBeforeCutover: true }),
  LOAN_PRINCIPAL: Object.freeze({ category: 'LOAN_PRINCIPAL', mustVerifyBeforeCutover: false }),
  LEASE_LIABILITY: Object.freeze({ category: 'LEASE_LIABILITY', mustVerifyBeforeCutover: false }),
  FIXED_ASSET_ESTIMATE: Object.freeze({ category: 'FIXED_ASSET_ESTIMATE', mustVerifyBeforeCutover: false }),
  INVENTORY_COUNT: Object.freeze({ category: 'INVENTORY_COUNT', mustVerifyBeforeCutover: false }),
  OTHER_BALANCE_SHEET: Object.freeze({ category: 'OTHER_BALANCE_SHEET', mustVerifyBeforeCutover: false }),
});

/**
 * Advisory onboarding readiness heuristic ONLY.
 * Explicitly tagged `isAdvisoryHeuristicOnly: true` and `grantsCutoverAuthority: false`.
 */
export function computeOnboardingReadinessHeuristic({
  recurringObligationsCapturedPct = 0,
  observationDays = 0,
  uncategorisedTransactionsPct = 100,
} = {}) {
  const recurringMet = Number(recurringObligationsCapturedPct) >= 85;
  const observationMet = Number(observationDays) >= 60;
  const uncategorisedMet = Number(uncategorisedTransactionsPct) < 10;

  const metCount = [recurringMet, observationMet, uncategorisedMet].filter(Boolean).length;
  const score = Math.round((metCount / 3) * 100);

  return Object.freeze({
    isAdvisoryHeuristicOnly: true,
    grantsCutoverAuthority: false,
    score,
    meetsOnboardingHeuristics: recurringMet && observationMet && uncategorisedMet,
    heuristics: Object.freeze({
      recurringObligationsCapturedPct: Number(recurringObligationsCapturedPct),
      observationDays: Number(observationDays),
      uncategorisedTransactionsPct: Number(uncategorisedTransactionsPct),
    }),
  });
}

/**
 * Evaluate hard accounting cutover controls for opening balances.
 * A 100% onboarding readiness heuristic can NEVER override missing,
 * contradictory, or unverified required opening-balance evidence.
 */
export function evaluateCutoverReadiness({
  cutoverDate,
  openingBalances = [],
  readinessHeuristic = null,
  override = null,
} = {}) {
  const cleanCutoverDate = String(cutoverDate || '').slice(0, 10);
  const blockers = [];
  const provisionalItems = [];
  const downstreamWarnings = [];

  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanCutoverDate)) {
    blockers.push({
      code: 'INVALID_CUTOVER_DATE',
      message: 'A valid ISO cutoverDate (YYYY-MM-DD) is required.',
    });
  }

  if (!Array.isArray(openingBalances) || openingBalances.length === 0) {
    blockers.push({
      code: 'NO_OPENING_BALANCES',
      message: 'At least one reviewed opening balance is required before cutover.',
    });
  }

  for (const item of openingBalances || []) {
    const code = String(item.accountCode || '').trim();
    const catMeta = OPENING_BALANCE_CATEGORIES[String(item.category || '').toUpperCase()] || null;
    const status = String(item.verificationStatus || 'UNVERIFIED').toUpperCase();

    if (!code || !catMeta) {
      blockers.push({
        code: 'INVALID_OPENING_ITEM',
        accountCode: code || null,
        message: `Opening balance item "${code || '(missing)'}" has missing or unsupported category "${item.category}".`,
      });
      continue;
    }
    if (!String(item.source || '').trim()) {
      blockers.push({
        code: 'MISSING_EVIDENCE_SOURCE',
        accountCode: code,
        message: `Opening balance for ${code} is missing its evidence source (e.g., bank statement, loan schedule).`,
      });
    }
    if (!String(item.responsibleUserId || '').trim()) {
      blockers.push({
        code: 'MISSING_RESPONSIBLE_USER',
        accountCode: code,
        message: `Opening balance for ${code} must record a responsibleUserId.`,
      });
    }
    const itemAsOf = String(item.asOfDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(itemAsOf) || (cleanCutoverDate && itemAsOf !== cleanCutoverDate)) {
      blockers.push({
        code: 'AS_OF_DATE_MISMATCH',
        accountCode: code,
        message: `Opening balance for ${code} has asOfDate "${itemAsOf}" which does not match cutoverDate "${cleanCutoverDate}".`,
      });
    }
    if (!VERIFICATION_STATUSES.includes(status)) {
      blockers.push({
        code: 'INVALID_VERIFICATION_STATUS',
        accountCode: code,
        message: `Invalid verificationStatus "${status}" for ${code}.`,
      });
      continue;
    }

    if (status === 'UNVERIFIED') {
      blockers.push({
        code: 'UNVERIFIED_OPENING_BALANCE',
        accountCode: code,
        category: catMeta.category,
        message: `Opening balance for ${code} (${catMeta.category}) is UNVERIFIED and blocks cutover.`,
      });
    } else if (status === 'PROVISIONAL') {
      if (catMeta.mustVerifyBeforeCutover) {
        blockers.push({
          code: 'MANDATORY_VERIFICATION_REQUIRED',
          accountCode: code,
          category: catMeta.category,
          message: `${code} (${catMeta.category}) must be VERIFIED before cutover; provisional status is not allowed for bank/tax balances.`,
        });
      } else {
        provisionalItems.push({
          accountCode: code,
          category: catMeta.category,
          amountCents: Math.round(Number(item.amountCents || 0)),
          asOfDate: itemAsOf,
          source: String(item.source || ''),
          responsibleUserId: String(item.responsibleUserId || ''),
          verificationStatus: 'PROVISIONAL',
        });
        downstreamWarnings.push(
          `Account ${code} (${catMeta.category}) entered live book as PROVISIONAL and requires post-cutover reconciliation.`
        );
      }
    }
  }

  let overrideApplied = false;
  let overrideAudit = null;

  if (blockers.length > 0 && override) {
    const perms = new Set(Array.isArray(override.actorPermissions) ? override.actorPermissions : []);
    const hasPerm = perms.has('books:cutover_override') || perms.has('*');
    const cleanReason = String(override.reason || '').trim();
    const actorId = String(override.actorId || '').trim();

    if (!hasPerm) {
      return {
        allowed: false,
        code: 'CUTOVER_OVERRIDE_FORBIDDEN',
        blockers,
        provisionalItems,
        downstreamWarnings,
        advisoryReadiness: readinessHeuristic || null,
      };
    }
    if (cleanReason.length < 10 || !actorId) {
      return {
        allowed: false,
        code: 'CUTOVER_OVERRIDE_REASON_REQUIRED',
        blockers,
        provisionalItems,
        downstreamWarnings,
        advisoryReadiness: readinessHeuristic || null,
      };
    }

    overrideApplied = true;
    overrideAudit = {
      eventType: 'books.cutover.override_approved',
      actorId,
      reason: cleanReason,
      overriddenBlockerCodes: blockers.map((b) => b.code),
      timestamp: new Date().toISOString(),
    };
    downstreamWarnings.push(
      `Cutover proceeded under audited override by ${actorId} (${blockers.length} blocker(s) overridden): ${cleanReason}`
    );
  }

  const allowed = blockers.length === 0 || overrideApplied;
  return {
    allowed,
    code: allowed ? (overrideApplied ? 'CUTOVER_ALLOWED_WITH_OVERRIDE' : 'CUTOVER_ALLOWED') : 'CUTOVER_VERIFICATION_BLOCKED',
    cutoverDate: cleanCutoverDate,
    blockers,
    provisionalItems,
    downstreamWarnings,
    overrideApplied,
    overrideAudit,
    advisoryReadiness: readinessHeuristic || null,
  };
}

/**
 * Reconcile a post-cutover PROVISIONAL opening balance through a dated, linked
 * adjustment journal draft rather than silently rewriting posted opening history.
 */
export function buildProvisionalReconciliationAdjustment({
  provisionalItem,
  verifiedAmountCents,
  adjustmentDate,
  offsetAccountCode = '3900',
  reason = '',
  actorId = '',
} = {}) {
  if (!provisionalItem || provisionalItem.verificationStatus !== 'PROVISIONAL') {
    throw new Error('Adjustment requires a PROVISIONAL opening balance item.');
  }
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    throw new Error('A reconciliation adjustment reason is required.');
  }
  const prev = Math.round(Number(provisionalItem.amountCents || 0));
  const next = Math.round(Number(verifiedAmountCents || 0));
  const deltaCents = next - prev;

  return Object.freeze({
    isDatedAdjustment: true,
    mutatesPostedHistory: false,
    adjustmentDate: String(adjustmentDate || new Date().toISOString().slice(0, 10)).slice(0, 10),
    linksToOpeningAccountCode: provisionalItem.accountCode,
    offsetAccountCode,
    previousProvisionalCents: prev,
    verifiedAmountCents: next,
    deltaCents,
    nextVerificationStatus: 'VERIFIED',
    reason: cleanReason,
    actorId: String(actorId || 'system'),
  });
}
