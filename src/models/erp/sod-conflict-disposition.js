/**
 * Identity-Aware SoD Conflict Disposition Engine, Versioned Non-Waivable
 * Critical Conflict Catalogue, 4-Level Residual-Risk Scale, Bounded Risk
 * Acceptance, and Sole-Operator Accountable-Owner Acknowledgement (`#1070`).
 *
 * Implements `docs/specs/entry-ux-dag-projection-dsl-spec.md` §5.3.4, §6.2, §6.4
 * and §7.3 (Scenarios A–E):
 * - Separates conflict detection from conflict disposition across ALL governance
 *   modes (`SINGLE_OWNER`, `TWO_PARTY_FOUR_EYES`, `DUAL_DUTY_MAKER_CHECKER`,
 *   `SOD_DISABLED`) with ZERO `SINGLE_OWNER` conflict-detection bypass.
 * - Evaluates `G_sod` per natural person (collapsing multiple accounts, logins,
 *   sessions, API tokens and service principals via `#1069`), while evaluating
 *   organisation-wide grant aggregates across distinct natural persons as `PREVENTED`.
 * - Enforces the exact four conflict dispositions: `PREVENTED`, `MITIGATED`,
 *   `ACCEPTED`, and `UNCONTROLLED` (fail-closed default).
 * - Maintains an explicit, versioned, testable non-waivable critical conflict
 *   catalogue (never inferred from UI labels).
 * - Enforces a documented 4-level residual-risk scale (`low`, `moderate`, `high`,
 *   `critical`) with likelihood/impact criteria and escalation thresholds
 *   (rejecting numeric-only risk scores without defined criteria).
 * - Enforces bounded non-self risk acceptance, multi-principal related-party
 *   conflict prevention and all-principals-conflicted / deadlock unresolved
 *   governance escalation, distinct sole-operator accountable-owner
 *   acknowledgement (never claiming independent approval/review or SoD
 *   compliance), and automatic reversion to `UNCONTROLLED` upon expiry,
 *   revocation, or supersession.
 */

import {
  buildSodEdges,
  computeTransitiveClosure,
  mapModuleGrantToCapabilities,
} from '../auth/permission-graph.js';
import {
  evaluateSodConflicts,
  MODULE_ROLE_CATALOG,
} from './sod-conflict-matrix.js';
import {
  resolveNaturalPersonId,
  validateNaturalPersonBindings,
} from './natural-person-independence.js';
import {
  GOVERNANCE_MODES,
  OPERATING_ARRANGEMENTS,
} from './operating-arrangements.js';

export const CONFLICT_DISPOSITIONS = Object.freeze([
  'PREVENTED',
  'MITIGATED',
  'ACCEPTED',
  'UNCONTROLLED',
]);

export const ACCEPTANCE_KINDS = Object.freeze([
  'INDEPENDENT_APPROVAL',
  'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT',
]);

export const RESIDUAL_RISK_SCALE_VERSION = '1.0.0';

export const RESIDUAL_RISK_LEVELS = Object.freeze([
  'low',
  'moderate',
  'high',
  'critical',
]);

export const RESIDUAL_RISK_SCALE = Object.freeze({
  low: Object.freeze({
    level: 'low',
    label: 'Low',
    likelihoodCriteria: 'Rare or unlikely under routine operations; requires unusual coincidence or low-value exposure.',
    impactCriteria: 'Immaterial financial or operational impact; readily detected and reversible within routine close.',
    escalationThreshold: 'Accountable owner or authorised principal; annual review (<= 365 days).',
    maxReviewIntervalDays: 365,
    requiresExternalReview: false,
    acceptableByIndependentApproval: true,
    acceptableByOwnerAcknowledgement: true,
  }),
  moderate: Object.freeze({
    level: 'moderate',
    label: 'Moderate',
    likelihoodCriteria: 'Possible during normal operations where duties overlap across bounded workflows.',
    impactCriteria: 'Noticeable financial error, misstatement, or policy breach that is recoverable via detective controls.',
    escalationThreshold: 'Unconflicted principal approval or sole-operator acknowledgement with detective review (<= 180 days).',
    maxReviewIntervalDays: 180,
    requiresExternalReview: false,
    acceptableByIndependentApproval: true,
    acceptableByOwnerAcknowledgement: true,
  }),
  high: Object.freeze({
    level: 'high',
    label: 'High',
    likelihoodCriteria: 'Likely or readily exploitable without independent oversight (e.g., cash, supplier bank, payroll, or GL control overlap).',
    impactCriteria: 'Material financial loss, fraud exposure, statutory reporting error, or unrecoverable misappropriation.',
    escalationThreshold: 'Unconflicted principal approval (or explicit sole-operator acknowledgement where no independent principal exists) plus documented compensating control / external review (<= 90 days).',
    maxReviewIntervalDays: 90,
    requiresExternalReview: true,
    acceptableByIndependentApproval: true,
    acceptableByOwnerAcknowledgement: true,
  }),
  critical: Object.freeze({
    level: 'critical',
    label: 'Critical',
    likelihoodCriteria: 'Direct bypass of core identity, privilege, audit-integrity, or non-waivable security boundaries.',
    impactCriteria: 'Severe systemic compromise, self-escalation, audit tampering, or unattributed financial control bypass.',
    escalationThreshold: 'Hard-blocked (non-waivable). Cannot be accepted, waived, or owner-acknowledged in any governance mode.',
    maxReviewIntervalDays: 0,
    requiresExternalReview: true,
    acceptableByIndependentApproval: false,
    acceptableByOwnerAcknowledgement: false,
  }),
});

export const NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION = '1.0.0';

function canonicalPairKey(a, b) {
  const left = String(a || '').trim();
  const right = String(b || '').trim();
  return left < right ? `${left}|${right}` : `${right}|${left}`;
}

/**
 * Explicit, versioned, testable catalogue of critical non-waivable conflicts.
 * Non-waivability MUST NEVER be inferred from UI labels, titles, or severity strings alone.
 */
export const NON_WAIVABLE_CONFLICT_CATALOGUE = Object.freeze([
  Object.freeze({
    id: 'NW-001',
    code: 'SOD-CRIT-01',
    title: 'Privileged Administrator Self-Escalation',
    rationale: 'An administrator must never grant themselves ERP Admin, Module Admin, or Approver/Owner privileges.',
    ruleCodes: Object.freeze(['SOD-CRIT-01']),
    capabilityPairs: Object.freeze([]),
    activityPairs: Object.freeze([]),
    waivable: false,
    ownerAcknowledgeable: false,
  }),
  Object.freeze({
    id: 'NW-002',
    code: 'SOD-CRIT-02',
    title: 'Same-Module Administrator and Operational Approver/Owner',
    rationale: 'Combining module configuration administration with operational approval/owner authority on the same module lets one person alter controls and approve their own postings.',
    ruleCodes: Object.freeze(['SOD-CRIT-02']),
    capabilityPairs: Object.freeze([]),
    activityPairs: Object.freeze([
      Object.freeze(['privileged_administration', 'business_authorisation']),
    ]),
    waivable: false,
    ownerAcknowledgeable: false,
  }),
  Object.freeze({
    id: 'NW-003',
    code: 'SOD-CRIT-03',
    title: 'Shared Credential or Unattributed Identity Bypass',
    rationale: 'Shared credentials or unbound identities destroy natural-person attribution and can never satisfy SoD or independence checks.',
    ruleCodes: Object.freeze(['SOD-CRIT-03']),
    capabilityPairs: Object.freeze([]),
    activityPairs: Object.freeze([]),
    waivable: false,
    ownerAcknowledgeable: false,
  }),
  Object.freeze({
    id: 'NW-004',
    code: 'SOD-CRIT-04',
    title: 'IAM Privilege Administration Combined with Operational Approval/Release or Security Oversight',
    rationale: 'Combining tenant IAM management with high-impact financial approval/release or independent security oversight compromises the entire control boundary.',
    ruleCodes: Object.freeze(['SOD-CRIT-04']),
    capabilityPairs: Object.freeze([
      Object.freeze(['settings:iam:manage', 'books:journal:approve']),
      Object.freeze(['settings:iam:manage', 'payables:batch:release']),
      Object.freeze(['settings:iam:manage', 'payroll:run:approve']),
      Object.freeze(['settings:iam:manage', 'treasury:transfer:release']),
    ]),
    activityPairs: Object.freeze([
      Object.freeze(['privileged_administration', 'security_oversight']),
    ]),
    waivable: false,
    ownerAcknowledgeable: false,
  }),
]);

const CACHED_GSOD_EDGES = Object.freeze(buildSodEdges());

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function parseIsoMs(value) {
  if (!value || typeof value !== 'string') return NaN;
  return Date.parse(value.trim());
}

export function getNonWaivableCatalogue() {
  return Object.freeze({
    version: NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
    entries: NON_WAIVABLE_CONFLICT_CATALOGUE,
  });
}

/**
 * Checks whether a conflict matches the explicit, versioned non-waivable
 * catalogue. Never infers non-waivability from UI labels or display text.
 */
export function matchNonWaivableConflict({
  conflictId = '',
  ruleCode = '',
  capabilities = [],
  activities = [],
} = {}) {
  const cleanId = String(conflictId || '').trim().toUpperCase();
  const cleanRule = String(ruleCode || '').trim().toUpperCase();
  const capSet = new Set(normalizeStringArray(capabilities));
  const actSet = new Set(normalizeStringArray(activities).map((a) => a.toLowerCase()));

  for (const entry of NON_WAIVABLE_CONFLICT_CATALOGUE) {
    if (cleanId && (cleanId === entry.id || cleanId === entry.code)) {
      return entry;
    }
    if (cleanRule && entry.ruleCodes.includes(cleanRule)) {
      return entry;
    }
    for (const [a, b] of entry.capabilityPairs) {
      if (capSet.has(a) && capSet.has(b)) return entry;
      if (cleanId && cleanId === `GSOD:${canonicalPairKey(a, b)}`.toUpperCase()) return entry;
    }
    for (const [a, b] of entry.activityPairs) {
      if (actSet.has(a) && actSet.has(b)) return entry;
    }
  }
  return null;
}

export function isNonWaivableConflict(input) {
  return Boolean(matchNonWaivableConflict(input));
}

/**
 * Validates a residual-risk rating against the documented 4-level scale
 * (`low`, `moderate`, `high`, `critical`). Explicitly rejects numeric-only
 * scores lacking defined likelihood/impact criteria.
 */
export function validateResidualRiskRating(ratingInput) {
  if (typeof ratingInput === 'number' || (typeof ratingInput === 'string' && /^\d+(\.\d+)?$/.test(ratingInput.trim()))) {
    return {
      valid: false,
      code: 'NUMERIC_ONLY_RISK_SCORE_REJECTED',
      errors: ['Numeric-only risk scores without defined likelihood/impact criteria are insufficient; use the documented 4-level residual-risk scale (low, moderate, high, critical).'],
      normalized: null,
    };
  }

  let level = '';
  let likelihood = '';
  let impact = '';
  if (typeof ratingInput === 'string') {
    level = ratingInput.trim().toLowerCase();
  } else if (ratingInput && typeof ratingInput === 'object') {
    const hasNumericOnly =
      (ratingInput.score !== undefined || ratingInput.numericScore !== undefined) &&
      !String(ratingInput.level || '').trim() &&
      !String(ratingInput.likelihood || '').trim() &&
      !String(ratingInput.impact || '').trim();
    if (hasNumericOnly) {
      return {
        valid: false,
        code: 'NUMERIC_ONLY_RISK_SCORE_REJECTED',
        errors: ['Numeric-only risk scores without defined likelihood/impact criteria are insufficient; provide a documented scale level (low, moderate, high, critical) with likelihood and impact criteria.'],
        normalized: null,
      };
    }
    level = String(ratingInput.level || '').trim().toLowerCase();
    likelihood = String(ratingInput.likelihood || '').trim();
    impact = String(ratingInput.impact || '').trim();
  }

  if (!RESIDUAL_RISK_LEVELS.includes(level)) {
    return {
      valid: false,
      code: 'INVALID_RESIDUAL_RISK_LEVEL',
      errors: [`Residual-risk level "${level}" is invalid; expected one of: ${RESIDUAL_RISK_LEVELS.join(', ')}.`],
      normalized: null,
    };
  }

  const spec = RESIDUAL_RISK_SCALE[level];
  return {
    valid: true,
    code: 'VALID_RESIDUAL_RISK_RATING',
    errors: [],
    normalized: Object.freeze({
      scaleVersion: RESIDUAL_RISK_SCALE_VERSION,
      level: spec.level,
      label: spec.label,
      likelihood: likelihood || spec.likelihoodCriteria,
      impact: impact || spec.impactCriteria,
      escalationThreshold: spec.escalationThreshold,
      maxReviewIntervalDays: spec.maxReviewIntervalDays,
      requiresExternalReview: spec.requiresExternalReview,
    }),
  };
}

/**
 * Evaluates the live lifecycle status of a risk acceptance or accountable-owner
 * acknowledgement record at `nowIso`. Expired, revoked, superseded, or
 * not-yet-effective records fail closed and revert to `UNCONTROLLED`.
 */
export function evaluateRiskAcceptanceStatus(record, nowIso = new Date().toISOString()) {
  const nowMs = parseIsoMs(nowIso);
  if (!Number.isFinite(nowMs)) {
    return {
      active: false,
      status: 'INVALID_TIMESTAMP',
      revertedDisposition: 'UNCONTROLLED',
      reason: 'Evaluation timestamp is invalid; failing closed to UNCONTROLLED.',
    };
  }
  if (!record || typeof record !== 'object') {
    return {
      active: false,
      status: 'MISSING',
      revertedDisposition: 'UNCONTROLLED',
      reason: 'No risk acceptance record provided.',
    };
  }
  if (record.revokedAt) {
    const revokedMs = parseIsoMs(record.revokedAt);
    if (!Number.isFinite(revokedMs) || revokedMs <= nowMs) {
      return {
        active: false,
        status: 'REVOKED',
        revertedDisposition: 'UNCONTROLLED',
        reason: `Risk acceptance was revoked at ${record.revokedAt}; disposition reverted to UNCONTROLLED.`,
      };
    }
  }
  if (String(record.supersededBy || '').trim()) {
    return {
      active: false,
      status: 'SUPERSEDED',
      revertedDisposition: 'UNCONTROLLED',
      reason: `Risk acceptance was superseded by "${record.supersededBy}"; disposition reverted to UNCONTROLLED.`,
    };
  }
  const startMs = parseIsoMs(record.startDate);
  const endMs = parseIsoMs(record.endDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return {
      active: false,
      status: 'INVALID_DATES',
      revertedDisposition: 'UNCONTROLLED',
      reason: 'Risk acceptance has invalid start/end dates; disposition reverted to UNCONTROLLED.',
    };
  }
  if (nowMs < startMs) {
    return {
      active: false,
      status: 'NOT_YET_EFFECTIVE',
      revertedDisposition: 'UNCONTROLLED',
      reason: `Risk acceptance is not effective until ${record.startDate}.`,
    };
  }
  if (nowMs >= endMs) {
    return {
      active: false,
      status: 'EXPIRED',
      revertedDisposition: 'UNCONTROLLED',
      reason: `Risk acceptance expired at ${record.endDate}; disposition automatically reverted to UNCONTROLLED.`,
    };
  }
  return {
    active: true,
    status: 'ACTIVE',
    revertedDisposition: null,
    reason: 'Risk acceptance is active and within its bounded effective window.',
  };
}

/**
 * Validates a bounded risk-acceptance or sole-operator accountable-owner
 * acknowledgement record (AC-01.2 & §5.3.4).
 *
 * Enforces:
 * - Non-waivable critical conflicts cannot be accepted or owner-acknowledged.
 * - All required fields (conflict, affected persons, activities, scope, rationale,
 *   alternatives, 4-level residual-risk rating, accountable owner, acceptance
 *   basis, evidence, start/end/review dates, revocation conditions).
 * - Multi-principal entities: blocks conflicted beneficiaries from self-approving;
 *   exposes explicit unresolved governance escalation (`UNRESOLVED_GOVERNANCE_ESCALATION`)
 *   when all principals are conflicted or deadlocked.
 * - Sole operator: distinct `ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT` recording
 *   `noIndependentApproverAvailable: true`, `isIndependentApproval: false`,
 *   `isIndependentReview: false`, `claimsSodCompliance: false`.
 */
export function validateRiskAcceptanceRecord(record, context = {}) {
  const errors = [];
  if (!record || typeof record !== 'object') {
    return {
      valid: false,
      code: 'INVALID_RISK_ACCEPTANCE',
      errors: ['Risk acceptance record must be an object.'],
      escalationRequired: false,
      normalized: null,
    };
  }

  const conflictId = String(record.conflictId || '').trim();
  const ruleCode = String(record.ruleCode || '').trim().toUpperCase();
  const capabilities = normalizeStringArray(record.capabilities);
  const activities = normalizeStringArray(record.activities);
  const affectedNaturalPersonIds = normalizeStringArray(record.affectedNaturalPersonIds);
  const alternativesConsidered = normalizeStringArray(record.alternativesConsidered);
  const revocationConditions = normalizeStringArray(record.revocationConditions);
  const rationale = String(record.rationale || '').trim();
  const accountableRiskOwnerId = String(record.accountableRiskOwnerId || '').trim();
  const acceptanceBasis = String(record.acceptanceBasis || '').trim();
  const evidence = typeof record.evidence === 'string'
    ? record.evidence.trim()
    : record.evidence && typeof record.evidence === 'object'
      ? record.evidence
      : '';

  if (!conflictId) errors.push('conflictId is required.');

  // Hard block non-waivable critical conflicts regardless of size, partnership agreement, or risk acceptance
  const nonWaivableMatch = matchNonWaivableConflict({
    conflictId,
    ruleCode,
    capabilities,
    activities,
  });
  if (nonWaivableMatch) {
    return {
      valid: false,
      code: 'NON_WAIVABLE_CONFLICT_FORBIDDEN',
      errors: [`Conflict "${nonWaivableMatch.code}" (${nonWaivableMatch.title}) is in the non-waivable catalogue (${NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION}) and cannot be accepted or owner-acknowledged.`],
      nonWaivableEntry: nonWaivableMatch,
      escalationRequired: false,
      normalized: null,
    };
  }

  if (affectedNaturalPersonIds.length === 0) errors.push('affectedNaturalPersonIds must identify at least one natural person.');
  if (activities.length === 0 && capabilities.length === 0) errors.push('activities (or capabilities) must be specified.');
  if (!record.scope || typeof record.scope !== 'object' || !String(record.scope.entityId || '').trim()) {
    errors.push('scope with a non-empty entityId is required.');
  }
  if (rationale.length < 15) errors.push('rationale must be at least 15 characters.');
  if (alternativesConsidered.length === 0) errors.push('alternativesConsidered must list at least one evaluated control/alternative.');
  if (!accountableRiskOwnerId) errors.push('accountableRiskOwnerId is required.');
  if (!acceptanceBasis) errors.push('acceptanceBasis is required.');
  if (!evidence || (typeof evidence === 'object' && Object.keys(evidence).length === 0)) {
    errors.push('evidence (approval/acknowledgement evidence reference) is required.');
  }
  if (revocationConditions.length === 0) errors.push('revocationConditions must list at least one revocation trigger.');

  // Validate 4-level residual-risk rating (rejects numeric-only scores)
  const riskCheck = validateResidualRiskRating(record.residualRisk);
  if (!riskCheck.valid) {
    return {
      valid: false,
      code: riskCheck.code,
      errors: [...errors, ...riskCheck.errors],
      escalationRequired: false,
      normalized: null,
    };
  }
  if (riskCheck.normalized.level === 'critical') {
    return {
      valid: false,
      code: 'CRITICAL_RESIDUAL_RISK_FORBIDDEN',
      errors: ['Critical residual risk cannot be accepted or owner-acknowledged; the conflict must be prevented or remediated.'],
      escalationRequired: false,
      normalized: null,
    };
  }

  // Validate bounded dates
  const startMs = parseIsoMs(record.startDate);
  const endMs = parseIsoMs(record.endDate);
  const reviewMs = parseIsoMs(record.reviewDate);
  if (!Number.isFinite(startMs)) errors.push('startDate must be a valid ISO-8601 timestamp.');
  if (!Number.isFinite(endMs)) errors.push('endDate must be a valid ISO-8601 timestamp.');
  if (!Number.isFinite(reviewMs)) errors.push('reviewDate must be a valid ISO-8601 timestamp.');
  if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
    if (endMs <= startMs) errors.push('endDate must be after startDate.');
    const durationDays = (endMs - startMs) / (24 * 60 * 60 * 1000);
    const maxDays = riskCheck.normalized.maxReviewIntervalDays || 365;
    if (durationDays > maxDays + 1) {
      errors.push(`Acceptance window (${Math.ceil(durationDays)} days) exceeds maximum ${maxDays} days for "${riskCheck.normalized.level}" residual risk.`);
    }
    if (Number.isFinite(reviewMs) && (reviewMs < startMs || reviewMs > endMs)) {
      errors.push('reviewDate must fall between startDate and endDate.');
    }
  }

  // Never allow any acceptance record to claim SoD compliance or independent review
  if (record.claimsSodCompliance === true) {
    errors.push('Risk acceptance or owner acknowledgement MUST NOT claim SoD compliance.');
  }
  if (record.isIndependentReview === true) {
    errors.push('Risk acceptance or owner acknowledgement MUST NOT be represented as independent review.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      code: 'INVALID_RISK_ACCEPTANCE',
      errors,
      escalationRequired: false,
      normalized: null,
    };
  }

  // Resolve principals, related parties, and approver via natural-person bindings if provided
  const bindings = Array.isArray(context.naturalPersonBindings) ? context.naturalPersonBindings : [];
  const resolveId = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    if (bindings.length > 0) {
      return resolveNaturalPersonId(clean, bindings) || clean;
    }
    return clean;
  };

  const principals = normalizeStringArray(context.principals || record.principals).map(resolveId);
  const uniquePrincipals = [...new Set(principals)];
  const relatedParties = new Set(
    normalizeStringArray(context.relatedPartyPersonIds || record.relatedPartyPersonIds).map(resolveId)
  );
  const affectedSet = new Set(affectedNaturalPersonIds.map(resolveId));
  const conflictedBeneficiaries = new Set([...affectedSet, ...relatedParties]);
  const approverId = resolveId(record.approverPersonId || context.approverPersonId || '');
  const ownerId = resolveId(accountableRiskOwnerId);
  const deadlockActive = Boolean(context.deadlockActive || record.deadlockActive);
  const arrangement = String(context.operatingArrangement || record.operatingArrangement || '').trim();
  const requestedKind = String(record.acceptanceKind || '').trim().toUpperCase();

  const isSoleOperatorContext =
    arrangement === 'SINGLE_OPERATOR' ||
    (uniquePrincipals.length === 1 && uniquePrincipals[0] === ownerId) ||
    (uniquePrincipals.length === 0 && requestedKind === 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT');

  // Multi-principal governance path (Scenarios B, C, structured teams)
  if (!isSoleOperatorContext && uniquePrincipals.length >= 2) {
    if (deadlockActive) {
      return {
        valid: false,
        code: 'UNRESOLVED_GOVERNANCE_ESCALATION',
        escalationRequired: true,
        escalationReason: 'PRINCIPAL_DEADLOCK',
        disposition: 'UNCONTROLLED',
        errors: ['Principal deadlock is active; Entry exposes the unresolved governance decision rather than inventing an approver.'],
        normalized: null,
      };
    }

    const unconflictedPrincipals = uniquePrincipals.filter((p) => !conflictedBeneficiaries.has(p));
    if (unconflictedPrincipals.length === 0) {
      return {
        valid: false,
        code: 'UNRESOLVED_GOVERNANCE_ESCALATION',
        escalationRequired: true,
        escalationReason: 'ALL_PRINCIPALS_CONFLICTED',
        disposition: 'UNCONTROLLED',
        errors: ['All authorised principals are conflicted beneficiaries; Entry exposes the unresolved governance decision and requires external governance escalation rather than inventing an approver.'],
        normalized: null,
      };
    }

    if (requestedKind === 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT') {
      return {
        valid: false,
        code: 'OWNER_ACKNOWLEDGEMENT_NOT_PERMITTED_WITH_INDEPENDENT_PRINCIPALS',
        escalationRequired: false,
        errors: ['Accountable-owner acknowledgement is only for sole operators / sole authorised principals when no independent approver is available.'],
        normalized: null,
      };
    }

    if (!approverId) {
      return {
        valid: false,
        code: 'APPROVER_REQUIRED',
        escalationRequired: false,
        errors: ['An unconflicted authorised principal approverPersonId is required in multi-principal entities.'],
        normalized: null,
      };
    }

    if (conflictedBeneficiaries.has(approverId)) {
      return {
        valid: false,
        code: 'CONFLICTED_BENEFICIARY_SELF_APPROVAL_FORBIDDEN',
        escalationRequired: false,
        errors: [`Principal "${approverId}" is a conflicted beneficiary and cannot approve their own or related-party exception.`],
        normalized: null,
      };
    }

    if (!uniquePrincipals.includes(approverId)) {
      return {
        valid: false,
        code: 'UNAUTHORISED_APPROVER',
        escalationRequired: false,
        errors: [`Approver "${approverId}" is not an authorised principal for this entity.`],
        normalized: null,
      };
    }

    return {
      valid: true,
      code: 'INDEPENDENT_RISK_ACCEPTANCE_VALID',
      escalationRequired: false,
      errors: [],
      normalized: Object.freeze({
        id: String(record.id || `ra-${conflictId}`).trim(),
        conflictId,
        ruleCode: ruleCode || null,
        acceptanceKind: 'INDEPENDENT_APPROVAL',
        label: 'Bounded Risk Acceptance (Independent Principal Approval)',
        affectedNaturalPersonIds: [...affectedSet],
        activities,
        capabilities,
        scope: Object.freeze({ ...record.scope }),
        rationale,
        alternativesConsidered,
        residualRisk: riskCheck.normalized,
        accountableRiskOwnerId: ownerId,
        approverPersonId: approverId,
        acceptanceBasis,
        evidence,
        startDate: new Date(startMs).toISOString(),
        endDate: new Date(endMs).toISOString(),
        reviewDate: new Date(reviewMs).toISOString(),
        revocationConditions,
        revokedAt: record.revokedAt || null,
        supersededBy: record.supersededBy || null,
        noIndependentApproverAvailable: false,
        isIndependentApproval: true,
        isIndependentReview: false,
        claimsSodCompliance: false,
        residualRiskDisclosed: true,
        externalGovernanceReviewRequired: riskCheck.normalized.requiresExternalReview,
      }),
    };
  }

  // Sole-operator / sole-authorised-principal path (Scenario A)
  if (record.isIndependentApproval === true) {
    return {
      valid: false,
      code: 'OWNER_ACKNOWLEDGEMENT_CANNOT_CLAIM_INDEPENDENCE',
      escalationRequired: false,
      errors: ['A sole-operator accountable-owner acknowledgement MUST NOT be represented as independent approval.'],
      normalized: null,
    };
  }

  return {
    valid: true,
    code: 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT_VALID',
    escalationRequired: false,
    errors: [],
    normalized: Object.freeze({
      id: String(record.id || `aoa-${conflictId}`).trim(),
      conflictId,
      ruleCode: ruleCode || null,
      acceptanceKind: 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT',
      label: 'Accountable-Owner Risk Acknowledgement (No Independent Approver Available)',
      affectedNaturalPersonIds: [...affectedSet],
      activities,
      capabilities,
      scope: Object.freeze({ ...record.scope }),
      rationale,
      alternativesConsidered,
      residualRisk: riskCheck.normalized,
      accountableRiskOwnerId: ownerId,
      approverPersonId: null,
      acceptanceBasis,
      evidence,
      startDate: new Date(startMs).toISOString(),
      endDate: new Date(endMs).toISOString(),
      reviewDate: new Date(reviewMs).toISOString(),
      revocationConditions,
      revokedAt: record.revokedAt || null,
      supersededBy: record.supersededBy || null,
      noIndependentApproverAvailable: true,
      isIndependentApproval: false,
      isIndependentReview: false,
      claimsSodCompliance: false,
      residualRiskDisclosed: true,
      externalGovernanceReviewRequired: riskCheck.normalized.requiresExternalReview,
    }),
  };
}

function isControlEffectiveForConflict(control, { conflictId, naturalPersonId, nowMs }) {
  if (!control || typeof control !== 'object') return false;
  if (String(control.status || '').toLowerCase() !== 'active') return false;
  if (control.evidencePresent !== true) return false;
  if (control.scopeCoversExposure !== true) return false;
  if (control.reviewerIndependent !== true) return false;
  if (control.overdue === true || control.failed === true) return false;

  const ids = normalizeStringArray(control.conflictIds);
  if (!ids.includes(conflictId) && !ids.includes('*')) return false;

  if (Array.isArray(control.naturalPersonIds) && control.naturalPersonIds.length > 0) {
    if (!control.naturalPersonIds.includes(naturalPersonId)) return false;
  }

  if (control.effectiveFrom) {
    const startMs = parseIsoMs(control.effectiveFrom);
    if (!Number.isFinite(startMs) || nowMs < startMs) return false;
  }
  if (control.expiresAt) {
    const endMs = parseIsoMs(control.expiresAt);
    if (!Number.isFinite(endMs) || nowMs >= endMs) return false;
  }
  return true;
}

/**
 * Resolves the exact 4-state disposition (`PREVENTED`, `MITIGATED`, `ACCEPTED`,
 * `UNCONTROLLED`) for a single conflict witness. Fail-closed default is `UNCONTROLLED`.
 */
export function resolveConflictDisposition({
  conflict,
  separated = false,
  compensatingControls = [],
  riskAcceptances = [],
  acceptanceContext = {},
  nowIso = new Date().toISOString(),
} = {}) {
  if (separated) {
    return {
      disposition: 'PREVENTED',
      blocked: false,
      blockingCode: null,
      segregated: true,
      selfReviewIsIndependent: false,
      detail: 'Incompatible capabilities are held by genuinely distinct natural persons.',
      mitigatingControls: [],
      acceptance: null,
      escalation: null,
    };
  }

  const nonWaivableEntry = matchNonWaivableConflict({
    conflictId: conflict?.conflictId,
    ruleCode: conflict?.ruleCode,
    capabilities: conflict?.capabilities,
    activities: conflict?.activities,
  });

  if (nonWaivableEntry) {
    return {
      disposition: 'UNCONTROLLED',
      blocked: true,
      blockingCode: 'NON_WAIVABLE_CONFLICT_BLOCKED',
      nonWaivable: true,
      nonWaivableEntry,
      segregated: false,
      selfReviewIsIndependent: false,
      detail: `Critical non-waivable conflict (${nonWaivableEntry.code}: ${nonWaivableEntry.title}) remains blocked regardless of organisation size, governance mode, partnership agreement, or risk acceptance.`,
      mitigatingControls: [],
      acceptance: null,
      escalation: null,
    };
  }

  const nowMs = parseIsoMs(nowIso);
  const matchingControls = (compensatingControls || []).filter((c) =>
    isControlEffectiveForConflict(c, {
      conflictId: conflict.conflictId,
      naturalPersonId: conflict.naturalPersonId,
      nowMs,
    })
  );
  if (matchingControls.length > 0) {
    return {
      disposition: 'MITIGATED',
      blocked: false,
      blockingCode: null,
      nonWaivable: false,
      segregated: false,
      selfReviewIsIndependent: false,
      detail: 'Conflict remains visible; active, independent, evidenced compensating control(s) cover the exposure.',
      mitigatingControls: matchingControls.map((c) => c.id || 'control'),
      acceptance: null,
      escalation: null,
    };
  }

  // Evaluate candidate risk acceptances / accountable-owner acknowledgements
  let lastEscalation = null;
  let lastReversionReason = null;
  for (const candidate of riskAcceptances || []) {
    if (!candidate || candidate.conflictId !== conflict.conflictId) continue;
    const affected = normalizeStringArray(candidate.affectedNaturalPersonIds);
    if (conflict.naturalPersonId && affected.length > 0 && !affected.includes(conflict.naturalPersonId)) {
      continue;
    }

    const validation = validateRiskAcceptanceRecord(candidate, acceptanceContext);
    if (!validation.valid) {
      if (validation.escalationRequired) {
        lastEscalation = {
          code: validation.code,
          reason: validation.escalationReason,
          message: validation.errors[0],
        };
      }
      continue;
    }

    const lifecycle = evaluateRiskAcceptanceStatus(validation.normalized, nowIso);
    if (!lifecycle.active) {
      lastReversionReason = lifecycle.reason;
      continue;
    }

    return {
      disposition: 'ACCEPTED',
      blocked: false,
      blockingCode: null,
      nonWaivable: false,
      segregated: false,
      selfReviewIsIndependent: false,
      detail: validation.normalized.acceptanceKind === 'ACCOUNTABLE_OWNER_ACKNOWLEDGEMENT'
        ? 'Residual risk acknowledged by accountable owner (no independent approver available; not independent approval/review or SoD compliance).'
        : 'Residual risk accepted by unconflicted authorised principal for a bounded scope and period (not SoD compliance).',
      mitigatingControls: [],
      acceptance: validation.normalized,
      escalation: null,
    };
  }

  return {
    disposition: 'UNCONTROLLED',
    blocked: false,
    blockingCode: lastEscalation ? lastEscalation.code : null,
    nonWaivable: false,
    segregated: false,
    selfReviewIsIndependent: false,
    detail: lastEscalation
      ? lastEscalation.message
      : lastReversionReason || 'Conflict exists without active evidenced compensating control or valid bounded risk acceptance.',
    mitigatingControls: [],
    acceptance: null,
    escalation: lastEscalation,
  };
}

function mergeModuleGrants(target, incoming) {
  const rank = { none: 0, viewer: 1, operator: 2, approver: 3, owner: 4 };
  const merged = {
    isErpAdmin: Boolean(target.isErpAdmin || incoming.isErpAdmin),
    modules: { ...(target.modules || {}) },
  };
  for (const mod of Object.keys(MODULE_ROLE_CATALOG)) {
    const cur = merged.modules[mod] || { operationalRole: 'none', domainRole: '', isModuleAdmin: false };
    const inc = incoming?.modules?.[mod];
    if (!inc) continue;
    const curRole = String(cur.operationalRole || 'none').toLowerCase();
    const incRole = String(inc.operationalRole || 'none').toLowerCase();
    const higherRole = (rank[incRole] || 0) >= (rank[curRole] || 0) ? incRole : curRole;
    const domainRoles = new Set([
      ...(cur.domainRole ? [String(cur.domainRole).toLowerCase()] : []),
      ...(inc.domainRole ? [String(inc.domainRole).toLowerCase()] : []),
      ...(Array.isArray(cur.domainRoles) ? cur.domainRoles : []),
      ...(Array.isArray(inc.domainRoles) ? inc.domainRoles : []),
    ]);
    // If one person holds two distinct specialist roles in the same module,
    // clear narrow single-specialist masking so both duties remain visible.
    const combinedDomainRole = domainRoles.size === 1 ? [...domainRoles][0] : '';
    merged.modules[mod] = {
      operationalRole: higherRole,
      domainRole: combinedDomainRole,
      domainRoles: [...domainRoles],
      isModuleAdmin: Boolean(cur.isModuleAdmin || inc.isModuleAdmin),
    };
  }
  return merged;
}

function collectCapabilitiesForActorGrant(grant) {
  const raw = new Set(normalizeStringArray(grant.capabilities));
  if (grant.moduleGrants && typeof grant.moduleGrants === 'object') {
    for (const [modKey, modGrant] of Object.entries(grant.moduleGrants)) {
      for (const cap of mapModuleGrantToCapabilities(modKey, modGrant)) {
        raw.add(cap);
      }
    }
  }
  if (grant.isErpAdmin) {
    raw.add('settings:iam:read');
    raw.add('settings:iam:manage');
    raw.add('settings:dag:read');
  }
  return computeTransitiveClosure([...raw]);
}

/**
 * Identity-aware `G_sod` & SoD rule conflict evaluator and 4-state disposition
 * resolver (AC-01.1 & AC-01.2).
 *
 * - Runs across ALL governance modes with ZERO `SINGLE_OWNER` bypass.
 * - Collapses multiple accounts/logins/sessions/API tokens/service principals
 *   to one natural person before evaluating `G_sod` and `SOD_CONFLICT_RULES`.
 * - Evaluates organisation-wide grant aggregates across distinct natural persons
 *   as `PREVENTED`.
 */
export function evaluateIdentityAwareSod({
  actorGrants = [],
  naturalPersonBindings = [],
  sharedCredentialRefs = [],
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  operatingArrangement = null,
  principals = [],
  relatedPartyPersonIds = [],
  deadlockActive = false,
  compensatingControls = [],
  riskAcceptances = [],
  nowIso = new Date().toISOString(),
} = {}) {
  const mode = String(governanceMode || '').trim().toUpperCase();
  if (!GOVERNANCE_MODES.includes(mode)) {
    return {
      governanceMode: mode || 'UNKNOWN',
      operatingArrangement,
      catalogueVersion: NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
      riskScaleVersion: RESIDUAL_RISK_SCALE_VERSION,
      blocked: true,
      blockingCode: 'GOVERNANCE_MODE_INVALID',
      blockingReason: `Unsupported governanceMode "${governanceMode}"; failing closed.`,
      selfReviewIsIndependent: false,
      byNaturalPerson: [],
      conflicts: [],
      preventedConflicts: [],
      summary: { PREVENTED: 0, MITIGATED: 0, ACCEPTED: 0, UNCONTROLLED: 0, nonWaivable: 0, totalDetected: 0 },
    };
  }

  if (operatingArrangement && !OPERATING_ARRANGEMENTS.includes(operatingArrangement)) {
    return {
      governanceMode: mode,
      operatingArrangement,
      catalogueVersion: NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
      riskScaleVersion: RESIDUAL_RISK_SCALE_VERSION,
      blocked: true,
      blockingCode: 'OPERATING_ARRANGEMENT_INVALID',
      blockingReason: `Unsupported operatingArrangement "${operatingArrangement}"; failing closed.`,
      selfReviewIsIndependent: false,
      byNaturalPerson: [],
      conflicts: [],
      preventedConflicts: [],
      summary: { PREVENTED: 0, MITIGATED: 0, ACCEPTED: 0, UNCONTROLLED: 0, nonWaivable: 0, totalDetected: 0 },
    };
  }

  const hasBindings = Array.isArray(naturalPersonBindings) && naturalPersonBindings.length > 0;
  if (hasBindings) {
    const bindingCheck = validateNaturalPersonBindings(naturalPersonBindings);
    if (!bindingCheck.valid) {
      return {
        governanceMode: mode,
        operatingArrangement,
        catalogueVersion: NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
        riskScaleVersion: RESIDUAL_RISK_SCALE_VERSION,
        blocked: true,
        blockingCode: 'IDENTITY_BINDING_INVALID',
        blockingReason: bindingCheck.errors.join(' '),
        selfReviewIsIndependent: false,
        byNaturalPerson: [],
        conflicts: [],
        preventedConflicts: [],
        summary: { PREVENTED: 0, MITIGATED: 0, ACCEPTED: 0, UNCONTROLLED: 0, nonWaivable: 0, totalDetected: 0 },
      };
    }
  }

  const sharedSet = new Set(normalizeStringArray(sharedCredentialRefs).map((s) => s.toLowerCase()));
  const personBuckets = new Map();
  const unboundActors = [];
  const sharedActorHits = [];

  for (const grant of actorGrants || []) {
    if (!grant || typeof grant !== 'object') continue;
    const actorRef = String(grant.actorId || grant.identityRef || grant.userId || '').trim();
    const typedRef = grant.identityType && actorRef ? `${String(grant.identityType).toLowerCase()}:${actorRef.toLowerCase()}` : '';

    if (actorRef && (sharedSet.has(actorRef.toLowerCase()) || (typedRef && sharedSet.has(typedRef)))) {
      sharedActorHits.push(actorRef);
      continue;
    }

    let personId = null;
    if (hasBindings) {
      const lookupArg = grant.identityType
        ? { identityType: grant.identityType, identityRef: actorRef }
        : actorRef;
      personId = resolveNaturalPersonId(lookupArg, naturalPersonBindings);
      if (!personId) {
        unboundActors.push(actorRef || '(unnamed)');
        continue;
      }
    } else {
      personId = String(grant.naturalPersonId || actorRef).trim();
    }
    if (!personId) {
      unboundActors.push('(unnamed)');
      continue;
    }

    if (!personBuckets.has(personId)) {
      personBuckets.set(personId, {
        naturalPersonId: personId,
        actorIds: [],
        capabilities: new Set(),
        activities: new Set(),
        moduleGrants: { isErpAdmin: false, modules: {} },
        previousGrants: null,
        selfEscalationChecks: [],
      });
    }
    const bucket = personBuckets.get(personId);
    if (actorRef && !bucket.actorIds.includes(actorRef)) bucket.actorIds.push(actorRef);
    for (const cap of collectCapabilitiesForActorGrant(grant)) bucket.capabilities.add(cap);
    for (const act of normalizeStringArray(grant.activities)) bucket.activities.add(act.toLowerCase());
    if (grant.moduleGrants || grant.isErpAdmin) {
      bucket.moduleGrants = mergeModuleGrants(bucket.moduleGrants, {
        isErpAdmin: Boolean(grant.isErpAdmin),
        modules: grant.moduleGrants || {},
      });
    }
    if (grant.previousGrants && grant.actorUserId !== undefined && grant.targetUserId !== undefined) {
      bucket.selfEscalationChecks.push({
        targetUserId: grant.targetUserId,
        actorUserId: grant.actorUserId,
        grants: { isErpAdmin: Boolean(grant.isErpAdmin), modules: grant.moduleGrants || {} },
        previousGrants: grant.previousGrants,
      });
    }
  }

  const acceptanceContext = {
    operatingArrangement,
    principals,
    relatedPartyPersonIds,
    deadlockActive,
    naturalPersonBindings,
  };

  const conflicts = [];
  const preventedConflicts = [];

  // Record shared-credential non-waivable critical conflicts
  for (const sharedActor of sharedActorHits) {
    const baseConflict = {
      conflictId: 'SOD-CRIT-03',
      ruleCode: 'SOD-CRIT-03',
      source: 'non_waivable_catalogue',
      naturalPersonId: null,
      actorIds: [sharedActor],
      capabilities: [],
      activities: [],
      reason: `Shared credential "${sharedActor}" cannot establish natural-person attribution or independence.`,
    };
    const resolved = resolveConflictDisposition({
      conflict: baseConflict,
      compensatingControls,
      riskAcceptances,
      acceptanceContext,
      nowIso,
    });
    conflicts.push({ ...baseConflict, ...resolved });
  }

  // Record unbound identity fail-closed conflicts
  for (const unbound of unboundActors) {
    conflicts.push({
      conflictId: `UNBOUND_IDENTITY:${unbound}`,
      ruleCode: 'MISSING_NATURAL_PERSON_BINDING',
      source: 'identity_binding',
      naturalPersonId: null,
      actorIds: [unbound],
      capabilities: [],
      activities: [],
      reason: `Actor identity "${unbound}" is not bound to a natural person; failing closed to UNCONTROLLED.`,
      disposition: 'UNCONTROLLED',
      blocked: true,
      blockingCode: 'MISSING_NATURAL_PERSON_BINDING',
      nonWaivable: false,
      segregated: false,
      selfReviewIsIndependent: false,
      mitigatingControls: [],
      acceptance: null,
      escalation: null,
    });
  }

  // Track which natural persons hold each capability across the entire organisation
  const capHolders = new Map();
  for (const bucket of personBuckets.values()) {
    for (const cap of bucket.capabilities) {
      if (!capHolders.has(cap)) capHolders.set(cap, new Set());
      capHolders.get(cap).add(bucket.naturalPersonId);
    }
  }

  // 1. Evaluate all G_sod edges per natural person (and org-wide PREVENTED pairs)
  const personSameEdgeKeys = new Set();
  for (const edge of CACHED_GSOD_EDGES) {
    const holdersA = capHolders.get(edge.a);
    const holdersB = capHolders.get(edge.b);
    if (!holdersA || !holdersB) continue;

    const pairKey = canonicalPairKey(edge.a, edge.b);
    const conflictId = `GSOD:${pairKey}`;
    let anySamePerson = false;

    for (const personId of holdersA) {
      if (!holdersB.has(personId)) continue;
      anySamePerson = true;
      personSameEdgeKeys.add(`${personId}:${pairKey}`);
      const bucket = personBuckets.get(personId);
      const baseConflict = {
        conflictId,
        ruleCode: null,
        source: 'G_sod',
        naturalPersonId: personId,
        actorIds: [...bucket.actorIds],
        capabilities: [edge.a, edge.b],
        activities: [...bucket.activities],
        reason: edge.reason,
      };
      const resolved = resolveConflictDisposition({
        conflict: baseConflict,
        compensatingControls,
        riskAcceptances,
        acceptanceContext,
        nowIso,
      });
      conflicts.push({ ...baseConflict, ...resolved });
    }

    // Organisation-wide grant aggregate where distinct natural persons hold a vs b => PREVENTED
    if (!anySamePerson && holdersA.size > 0 && holdersB.size > 0) {
      const baseConflict = {
        conflictId,
        ruleCode: null,
        source: 'G_sod',
        naturalPersonId: null,
        capabilities: [edge.a, edge.b],
        separatedByNaturalPersons: {
          [edge.a]: [...holdersA].sort(),
          [edge.b]: [...holdersB].sort(),
        },
        reason: edge.reason,
      };
      const resolved = resolveConflictDisposition({
        conflict: baseConflict,
        separated: true,
        nowIso,
      });
      preventedConflicts.push({ ...baseConflict, ...resolved });
    }
  }

  // 2. Evaluate explicit non-waivable catalogue capability/activity pairs & SOD_CONFLICT_RULES per natural person
  for (const bucket of personBuckets.values()) {
    // 2a. Explicit non-waivable capability pairs (e.g., NW-004 IAM manage + operational approve/release)
    for (const entry of NON_WAIVABLE_CONFLICT_CATALOGUE) {
      for (const [a, b] of entry.capabilityPairs) {
        if (bucket.capabilities.has(a) && bucket.capabilities.has(b)) {
          const baseConflict = {
            conflictId: entry.code,
            ruleCode: entry.code,
            source: 'non_waivable_catalogue',
            naturalPersonId: bucket.naturalPersonId,
            actorIds: [...bucket.actorIds],
            capabilities: [a, b],
            activities: [...bucket.activities],
            reason: `${entry.title}: ${a} combined with ${b}.`,
          };
          const resolved = resolveConflictDisposition({
            conflict: baseConflict,
            compensatingControls,
            riskAcceptances,
            acceptanceContext,
            nowIso,
          });
          conflicts.push({ ...baseConflict, ...resolved });
        }
      }
      for (const [a, b] of entry.activityPairs) {
        if (bucket.activities.has(a) && bucket.activities.has(b)) {
          const alreadyRecorded = conflicts.some(
            (c) => c.naturalPersonId === bucket.naturalPersonId && c.ruleCode === entry.code
          );
          if (!alreadyRecorded) {
            const baseConflict = {
              conflictId: entry.code,
              ruleCode: entry.code,
              source: 'non_waivable_catalogue',
              naturalPersonId: bucket.naturalPersonId,
              actorIds: [...bucket.actorIds],
              capabilities: [],
              activities: [a, b],
              reason: `${entry.title}: activities "${a}" and "${b}" combined by one natural person.`,
            };
            const resolved = resolveConflictDisposition({
              conflict: baseConflict,
              compensatingControls,
              riskAcceptances,
              acceptanceContext,
              nowIso,
            });
            conflicts.push({ ...baseConflict, ...resolved });
          }
        }
      }
    }

    // 2b. Module-grant rule checks (SOD-CRIT-01, SOD-CRIT-02, SOD-HIGH-*, etc.)
    const hasAnyModuleGrant =
      bucket.moduleGrants.isErpAdmin ||
      Object.values(bucket.moduleGrants.modules || {}).some(
        (m) => (m?.operationalRole && m.operationalRole !== 'none') || m?.isModuleAdmin
      );
    if (hasAnyModuleGrant) {
      const matrixEval = evaluateSodConflicts({
        grants: bucket.moduleGrants,
        governanceMode: mode,
        nowIso,
      });
      for (const ruleHit of matrixEval.conflicts) {
        const alreadyRecorded = conflicts.some(
          (c) => c.naturalPersonId === bucket.naturalPersonId && c.ruleCode === ruleHit.ruleCode
        );
        if (alreadyRecorded) continue;
        const baseConflict = {
          conflictId: ruleHit.ruleCode,
          ruleCode: ruleHit.ruleCode,
          source: 'sod_conflict_matrix',
          naturalPersonId: bucket.naturalPersonId,
          actorIds: [...bucket.actorIds],
          capabilities: [],
          activities: [...bucket.activities],
          involvedModules: ruleHit.involvedModules,
          reason: ruleHit.detail,
        };
        const resolved = resolveConflictDisposition({
          conflict: baseConflict,
          compensatingControls,
          riskAcceptances,
          acceptanceContext,
          nowIso,
        });
        conflicts.push({ ...baseConflict, ...resolved });
      }
    }

    // 2c. Admin self-escalation checks (SOD-CRIT-01)
    for (const check of bucket.selfEscalationChecks) {
      const escEval = evaluateSodConflicts({
        targetUserId: check.targetUserId,
        actorUserId: check.actorUserId,
        grants: check.grants,
        previousGrants: check.previousGrants,
        governanceMode: mode,
        nowIso,
      });
      for (const ruleHit of escEval.conflicts.filter((c) => c.ruleCode === 'SOD-CRIT-01')) {
        const baseConflict = {
          conflictId: ruleHit.ruleCode,
          ruleCode: ruleHit.ruleCode,
          source: 'sod_conflict_matrix',
          naturalPersonId: bucket.naturalPersonId,
          actorIds: [...bucket.actorIds],
          capabilities: [],
          activities: ['privileged_administration'],
          involvedModules: ruleHit.involvedModules,
          reason: ruleHit.detail,
        };
        const resolved = resolveConflictDisposition({
          conflict: baseConflict,
          compensatingControls,
          riskAcceptances,
          acceptanceContext,
          nowIso,
        });
        conflicts.push({ ...baseConflict, ...resolved });
      }
    }
  }

  const byNaturalPerson = [...personBuckets.values()].map((bucket) => ({
    naturalPersonId: bucket.naturalPersonId,
    actorIds: [...bucket.actorIds],
    effectiveCapabilities: [...bucket.capabilities].sort(),
    activities: [...bucket.activities].sort(),
    conflicts: conflicts.filter((c) => c.naturalPersonId === bucket.naturalPersonId),
  }));

  const summary = {
    PREVENTED: preventedConflicts.length,
    MITIGATED: conflicts.filter((c) => c.disposition === 'MITIGATED').length,
    ACCEPTED: conflicts.filter((c) => c.disposition === 'ACCEPTED').length,
    UNCONTROLLED: conflicts.filter((c) => c.disposition === 'UNCONTROLLED').length,
    nonWaivable: conflicts.filter((c) => c.nonWaivable === true).length,
    totalDetected: conflicts.length,
  };

  const hasNonWaivable = summary.nonWaivable > 0;
  const hasBlockedConflict = conflicts.some((c) => c.blocked === true);
  const strictUncontrolledBlock = mode === 'DUAL_DUTY_MAKER_CHECKER' && summary.UNCONTROLLED > 0;
  const blocked = hasNonWaivable || hasBlockedConflict || strictUncontrolledBlock;

  let blockingCode = null;
  let blockingReason = null;
  if (hasNonWaivable) {
    blockingCode = 'NON_WAIVABLE_CONFLICT_BLOCKED';
    blockingReason = `${summary.nonWaivable} critical non-waivable conflict(s) detected; blocked regardless of governance mode, organisation size, or risk acceptance.`;
  } else if (hasBlockedConflict) {
    const firstBlocked = conflicts.find((c) => c.blocked === true);
    blockingCode = firstBlocked.blockingCode || 'SOD_CONFLICT_BLOCKED';
    blockingReason = firstBlocked.reason;
  } else if (strictUncontrolledBlock) {
    blockingCode = 'UNCONTROLLED_SOD_CONFLICT_BLOCKED';
    blockingReason = `${summary.UNCONTROLLED} uncontrolled SoD conflict(s) detected under ${mode}.`;
  }

  return {
    governanceMode: mode,
    operatingArrangement,
    catalogueVersion: NON_WAIVABLE_CONFLICT_CATALOGUE_VERSION,
    riskScaleVersion: RESIDUAL_RISK_SCALE_VERSION,
    blocked,
    blockingCode,
    blockingReason,
    selfReviewIsIndependent: false,
    byNaturalPerson,
    conflicts,
    preventedConflicts,
    summary,
  };
}

/**
 * Ensures SQLite persistence tables for bounded risk acceptances and
 * sole-operator accountable-owner acknowledgements.
 */
export function ensureSodDispositionSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_sod_risk_acceptances (
      id TEXT PRIMARY KEY,
      conflict_id TEXT NOT NULL,
      acceptance_kind TEXT NOT NULL,
      residual_risk_level TEXT NOT NULL,
      accountable_risk_owner_id TEXT NOT NULL,
      approver_person_id TEXT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      review_date TEXT NOT NULL,
      revoked_at TEXT,
      superseded_by TEXT,
      record_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

export function saveRiskAcceptance(db, record, context = {}) {
  ensureSodDispositionSchema(db);
  const checked = validateRiskAcceptanceRecord(record, context);
  if (!checked.valid) {
    const error = new Error(checked.errors.join(' '));
    error.status = checked.escalationRequired ? 409 : 400;
    error.code = checked.code;
    error.escalationRequired = checked.escalationRequired;
    error.escalationReason = checked.escalationReason || null;
    throw error;
  }
  const r = checked.normalized;
  db.prepare(`
    INSERT INTO erp_sod_risk_acceptances (
      id, conflict_id, acceptance_kind, residual_risk_level,
      accountable_risk_owner_id, approver_person_id,
      start_date, end_date, review_date, revoked_at, superseded_by, record_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    ON CONFLICT(id) DO UPDATE SET
      conflict_id = excluded.conflict_id,
      acceptance_kind = excluded.acceptance_kind,
      residual_risk_level = excluded.residual_risk_level,
      accountable_risk_owner_id = excluded.accountable_risk_owner_id,
      approver_person_id = excluded.approver_person_id,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      review_date = excluded.review_date,
      revoked_at = excluded.revoked_at,
      superseded_by = excluded.superseded_by,
      record_json = excluded.record_json,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(
    r.id,
    r.conflictId,
    r.acceptanceKind,
    r.residualRisk.level,
    r.accountableRiskOwnerId,
    r.approverPersonId,
    r.startDate,
    r.endDate,
    r.reviewDate,
    r.revokedAt,
    r.supersededBy,
    JSON.stringify(r)
  );
  return r;
}

export function revokeRiskAcceptance(db, id, revokedAt = new Date().toISOString()) {
  ensureSodDispositionSchema(db);
  const row = db.prepare('SELECT record_json AS recordJson FROM erp_sod_risk_acceptances WHERE id = ?').get(String(id || '').trim());
  if (!row) return null;
  const parsed = JSON.parse(row.recordJson);
  const updated = { ...parsed, revokedAt };
  db.prepare(`
    UPDATE erp_sod_risk_acceptances
    SET revoked_at = ?, record_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
    WHERE id = ?
  `).run(revokedAt, JSON.stringify(updated), String(id).trim());
  return updated;
}

export function supersedeRiskAcceptance(db, id, supersededBy) {
  ensureSodDispositionSchema(db);
  const row = db.prepare('SELECT record_json AS recordJson FROM erp_sod_risk_acceptances WHERE id = ?').get(String(id || '').trim());
  if (!row) return null;
  const parsed = JSON.parse(row.recordJson);
  const updated = { ...parsed, supersededBy: String(supersededBy || '').trim() };
  db.prepare(`
    UPDATE erp_sod_risk_acceptances
    SET superseded_by = ?, record_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
    WHERE id = ?
  `).run(updated.supersededBy, JSON.stringify(updated), String(id).trim());
  return updated;
}

export function listRiskAcceptances(db) {
  ensureSodDispositionSchema(db);
  return db
    .prepare('SELECT record_json AS recordJson FROM erp_sod_risk_acceptances ORDER BY start_date, id')
    .all()
    .map((row) => JSON.parse(row.recordJson));
}
