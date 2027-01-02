/**
 * Organisation Operating Arrangements, Canonical 13-Activity Responsibility
 * Catalogue, and Delegated / Joint Authority Model (`#1068`).
 *
 * Implements `docs/specs/entry-ux-dag-projection-dsl-spec.md` §§5.3.1–5.3.2 & §5.3.6:
 * - Decouples `operatingArrangement` from `governanceMode` and headcount.
 * - Descriptive arrangement labels NEVER grant permissions or act as role templates.
 * - No universal minimum employee count is enforced.
 * - Defines the 13 canonical responsibilities/activities and accountable assignment
 *   contracts (natural person or external party, scope, value/quantity thresholds,
 *   effective dates, delegator, delegation basis).
 * - Enforces partnership individual/joint/reserved thresholds, related-party rules,
 *   deadlock/absence suspension (never auto-falling back to self-approval), and
 *   objective restricted-employee boundaries.
 */

import {
  evaluateNaturalPersonIndependence,
  resolveNaturalPersonId,
  validateNaturalPersonBindings,
} from './natural-person-independence.js';

export const OPERATING_ARRANGEMENTS = Object.freeze([
  'SINGLE_OPERATOR',
  'TWO_PERSON',
  'PARTNERSHIP',
  'OWNER_MANAGED_RESTRICTED_STAFF',
  'EXTERNAL_REVIEW_SUPPORTED',
  'STRUCTURED_TEAM',
]);

export const GOVERNANCE_MODES = Object.freeze([
  'SINGLE_OWNER',
  'DUAL_DUTY_MAKER_CHECKER',
  'TWO_PARTY_FOUR_EYES',
  'SOD_DISABLED',
]);

export const CANONICAL_RESPONSIBILITIES = Object.freeze({
  initiation: Object.freeze({
    id: 'initiation',
    label: 'Initiation',
    description: 'Drafting or originating operational records, orders, bills, or requests.',
    restrictedEmployeePermitted: true,
  }),
  business_authorisation: Object.freeze({
    id: 'business_authorisation',
    label: 'Business Authorisation',
    description: 'Approving commercial spend, credit exceptions, payroll runs, or financial commitments.',
    restrictedEmployeePermitted: false,
  }),
  master_data_maintenance: Object.freeze({
    id: 'master_data_maintenance',
    label: 'Master-Data Maintenance',
    description: 'Creating or changing suppliers, supplier bank details, customer terms, or employee pay profiles.',
    restrictedEmployeePermitted: false,
  }),
  verification: Object.freeze({
    id: 'verification',
    label: 'Verification',
    description: 'Three-way matching, evidence checking, or independent pre-posting validation.',
    restrictedEmployeePermitted: true,
  }),
  transaction_processing: Object.freeze({
    id: 'transaction_processing',
    label: 'Transaction Processing',
    description: 'Recording routine operational movements, receipts, or timesheets within bounded scope.',
    restrictedEmployeePermitted: true,
  }),
  posting_commitment: Object.freeze({
    id: 'posting_commitment',
    label: 'Posting / Commitment',
    description: 'Committing final accounting postings, period locks, or irreversible financial journals.',
    restrictedEmployeePermitted: false,
  }),
  payment_preparation: Object.freeze({
    id: 'payment_preparation',
    label: 'Payment Preparation',
    description: 'Assembling ABA/EFT payment batches or remittance instructions prior to release.',
    restrictedEmployeePermitted: false,
  }),
  payment_release_custody: Object.freeze({
    id: 'payment_release_custody',
    label: 'Payment Release & Physical Custody',
    description: 'Authorising bank release of funds or exercising physical custody of cash/inventory assets.',
    restrictedEmployeePermitted: false,
  }),
  reconciliation: Object.freeze({
    id: 'reconciliation',
    label: 'Reconciliation',
    description: 'Independent bank, subledger-to-GL, and clearing-account reconciliation.',
    restrictedEmployeePermitted: false,
  }),
  register_maintenance: Object.freeze({
    id: 'register_maintenance',
    label: 'Register Maintenance',
    description: 'Maintaining fixed-asset, lease, loan, or investment registers and schedules.',
    restrictedEmployeePermitted: true,
  }),
  privileged_administration: Object.freeze({
    id: 'privileged_administration',
    label: 'Privileged Administration',
    description: 'Managing users, roles, system configuration, API keys, or tenant security boundaries.',
    restrictedEmployeePermitted: false,
  }),
  security_oversight: Object.freeze({
    id: 'security_oversight',
    label: 'Security Oversight',
    description: 'Reviewing audit trails, SoD conflict dispositions, compensating controls, and access reviews.',
    restrictedEmployeePermitted: false,
  }),
  independent_review: Object.freeze({
    id: 'independent_review',
    label: 'Independent Review',
    description: 'Periodic independent review performed by an unconflicted internal or external reviewer.',
    restrictedEmployeePermitted: false,
  }),
});

export const CANONICAL_RESPONSIBILITY_IDS = Object.freeze(Object.keys(CANONICAL_RESPONSIBILITIES));

export const RESTRICTED_EMPLOYEE_FORBIDDEN_ACTIVITIES = Object.freeze(
  CANONICAL_RESPONSIBILITY_IDS.filter((id) => !CANONICAL_RESPONSIBILITIES[id].restrictedEmployeePermitted)
);

export const AUTHORITY_TYPES = Object.freeze(['individual', 'joint', 'reserved', 'delegated']);
export const PARTY_KINDS = Object.freeze(['natural_person', 'external_party']);

/**
 * Validates an organisation control-context profile decoupled from governanceMode and headcount (AC-01.1).
 * Explicitly rejects any attempt to use an operatingArrangement label as a permission grant or role template.
 */
export function validateOrganisationControlProfile(profile) {
  const errors = [];
  if (!profile || typeof profile !== 'object') {
    return { valid: false, errors: ['Organisation control profile must be an object.'] };
  }
  const arrangement = String(profile.operatingArrangement || '').trim();
  if (!OPERATING_ARRANGEMENTS.includes(arrangement)) {
    errors.push(`Unsupported operatingArrangement "${arrangement}".`);
  }
  const govMode = String(profile.governanceMode || '').trim();
  if (!GOVERNANCE_MODES.includes(govMode)) {
    errors.push(`Unsupported governanceMode "${govMode}".`);
  }
  if (profile.grantsImplicitPermissions === true || profile.actsAsRoleTemplate === true) {
    errors.push('Operating-arrangement labels are descriptive only and MUST NOT grant permissions or act as role templates.');
  }
  if (profile.minimumEmployeeCount !== undefined && profile.minimumEmployeeCount !== null) {
    errors.push('Universal minimum employee counts are prohibited; evaluate actual natural-person assignments instead.');
  }
  if (!Array.isArray(profile.responsibleNaturalPersons) || profile.responsibleNaturalPersons.length === 0) {
    errors.push('At least one responsible natural person must be identified.');
  }
  if (!String(profile.assessmentDate || '').trim() || !Number.isFinite(Date.parse(String(profile.assessmentDate)))) {
    errors.push('Valid ISO assessmentDate is required.');
  }
  if (!String(profile.assessorId || '').trim()) {
    errors.push('assessorId is required.');
  }
  if (!String(profile.reviewTrigger || '').trim()) {
    errors.push('reviewTrigger is required.');
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized: errors.length === 0
      ? Object.freeze({
          entityId: String(profile.entityId || 'default').trim(),
          operatingArrangement: arrangement,
          governanceMode: govMode,
          responsibleNaturalPersons: [...new Set(profile.responsibleNaturalPersons.map((p) => String(p).trim()).filter(Boolean))],
          unavailableInternalSeparations: Array.isArray(profile.unavailableInternalSeparations)
            ? [...new Set(profile.unavailableInternalSeparations.map((s) => String(s).trim()).filter(Boolean))]
            : [],
          assessmentDate: new Date(Date.parse(String(profile.assessmentDate))).toISOString(),
          assessorId: String(profile.assessorId).trim(),
          reviewTrigger: String(profile.reviewTrigger).trim(),
          grantsImplicitPermissions: false,
          actsAsRoleTemplate: false,
        })
      : null,
  };
}

/**
 * Validates an accountable responsibility assignment against the 13-activity catalogue (AC-01.2).
 */
export function validateResponsibilityAssignment(assignment) {
  const errors = [];
  if (!assignment || typeof assignment !== 'object') {
    return { valid: false, errors: ['Responsibility assignment must be an object.'] };
  }
  const activityId = String(assignment.activityId || '').trim();
  if (!CANONICAL_RESPONSIBILITIES[activityId]) {
    errors.push(`Unknown canonical responsibility "${activityId}".`);
  }
  const partyKind = String(assignment.partyKind || 'natural_person').trim();
  if (!PARTY_KINDS.includes(partyKind)) {
    errors.push(`Unsupported partyKind "${partyKind}".`);
  }
  const accountablePartyId = String(assignment.accountablePartyId || '').trim();
  if (!accountablePartyId) {
    errors.push('accountablePartyId is required.');
  }
  const authorityType = String(assignment.authorityType || 'individual').trim();
  if (!AUTHORITY_TYPES.includes(authorityType)) {
    errors.push(`Unsupported authorityType "${authorityType}".`);
  }
  if (authorityType === 'delegated') {
    if (!String(assignment.delegatorId || '').trim()) errors.push('delegatorId is required for delegated authority.');
    if (!String(assignment.delegationBasis || '').trim()) errors.push('delegationBasis is required for delegated authority.');
  }
  if (assignment.isRestrictedEmployee === true && RESTRICTED_EMPLOYEE_FORBIDDEN_ACTIVITIES.includes(activityId)) {
    errors.push(`Restricted employee "${accountablePartyId}" cannot hold forbidden financial/privileged responsibility "${activityId}".`);
  }
  if (assignment.maxValueCents !== undefined && assignment.maxValueCents !== null) {
    const v = Number(assignment.maxValueCents);
    if (!Number.isSafeInteger(v) || v < 0) errors.push('maxValueCents must be a non-negative safe integer.');
  }
  if (assignment.jointThresholdCents !== undefined && assignment.jointThresholdCents !== null) {
    const jt = Number(assignment.jointThresholdCents);
    if (!Number.isSafeInteger(jt) || jt < 0) errors.push('jointThresholdCents must be a non-negative safe integer.');
  }
  if (assignment.effectiveFrom && !Number.isFinite(Date.parse(String(assignment.effectiveFrom)))) {
    errors.push('effectiveFrom must be a valid ISO date.');
  }
  if (assignment.effectiveTo && !Number.isFinite(Date.parse(String(assignment.effectiveTo)))) {
    errors.push('effectiveTo must be a valid ISO date.');
  }
  if (
    assignment.effectiveFrom &&
    assignment.effectiveTo &&
    Date.parse(String(assignment.effectiveTo)) < Date.parse(String(assignment.effectiveFrom))
  ) {
    errors.push('effectiveTo cannot precede effectiveFrom.');
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Evaluates whether a set of approving natural persons holds valid, unexpired,
 * non-deadlocked authority for a concrete action under the organisation's
 * responsibility assignments (Scenarios B, C, D, F).
 */
export function evaluateAuthorityForAction({
  activityId,
  entityId = 'default',
  moduleKey = '*',
  amountCents = 0,
  asOfDate = new Date().toISOString(),
  initiatorPersonId = '',
  approverPersonIds = [],
  relatedPartyPersonIds = [],
  deadlockActive = false,
  assignments = [],
  naturalPersonBindings = [],
  sharedCredentialRefs = [],
} = {}) {
  if (!CANONICAL_RESPONSIBILITIES[activityId]) {
    return { allowed: false, code: 'UNKNOWN_RESPONSIBILITY', reason: `Unknown responsibility "${activityId}".` };
  }
  if (deadlockActive) {
    return {
      allowed: false,
      code: 'PARTNERSHIP_DEADLOCK_SUSPENDED',
      reason: 'Release/approval is suspended while a principal/partner deadlock is active.',
    };
  }

  const nowMs = Date.parse(String(asOfDate));
  const relatedSet = new Set((relatedPartyPersonIds || []).map((id) => String(id).trim()).filter(Boolean));
  const rawApprovers = [...new Set((approverPersonIds || []).map((id) => String(id).trim()).filter(Boolean))];
  const rawInitiator = String(initiatorPersonId || '').trim();

  const sharedSet = new Set((sharedCredentialRefs || []).map((id) => String(id).trim().toLowerCase()).filter(Boolean));
  let approvers = rawApprovers;
  let initiator = rawInitiator;
  if (Array.isArray(naturalPersonBindings) && naturalPersonBindings.length > 0) {
    const bindingCheck = validateNaturalPersonBindings(naturalPersonBindings);
    if (!bindingCheck.valid) {
      return { allowed: false, code: 'IDENTITY_BINDING_INVALID', reason: bindingCheck.errors[0] };
    }
    for (const actor of [...rawApprovers, ...(rawInitiator ? [rawInitiator] : [])]) {
      if (sharedSet.has(actor.toLowerCase())) {
        return {
          allowed: false,
          code: 'SHARED_CREDENTIAL_REJECTED',
          reason: 'Shared credentials are not accepted as evidence of natural-person independence.',
        };
      }
    }
    const resolvedApprovers = [];
    for (const actor of rawApprovers) {
      const personId = resolveNaturalPersonId(actor, naturalPersonBindings);
      if (!personId) {
        return {
          allowed: false,
          code: 'MISSING_NATURAL_PERSON_BINDING',
          reason: `Approver identity "${actor}" is not bound to a natural person.`,
        };
      }
      if (!resolvedApprovers.includes(personId)) resolvedApprovers.push(personId);
    }
    if (rawInitiator) {
      const resolvedInitiator = resolveNaturalPersonId(rawInitiator, naturalPersonBindings);
      if (!resolvedInitiator) {
        return {
          allowed: false,
          code: 'MISSING_NATURAL_PERSON_BINDING',
          reason: `Initiator identity "${rawInitiator}" is not bound to a natural person.`,
        };
      }
      initiator = resolvedInitiator;
    }
    approvers = resolvedApprovers;
  }

  // Filter active, in-scope, non-expired, non-restricted-violation assignments for this activity
  const activeAssignments = (assignments || []).filter((a) => {
    if (a.activityId !== activityId) return false;
    if (a.entityId && a.entityId !== '*' && a.entityId !== entityId) return false;
    if (a.moduleKey && a.moduleKey !== '*' && a.moduleKey !== moduleKey) return false;
    if (a.isRestrictedEmployee === true && RESTRICTED_EMPLOYEE_FORBIDDEN_ACTIVITIES.includes(activityId)) return false;
    if (a.effectiveFrom && Date.parse(String(a.effectiveFrom)) > nowMs) return false;
    if (a.effectiveTo && Date.parse(String(a.effectiveTo)) < nowMs) return false;
    return true;
  });

  if (activeAssignments.length === 0) {
    return {
      allowed: false,
      code: 'NO_ACTIVE_AUTHORITY_ASSIGNMENT',
      reason: 'No active, unexpired responsibility assignment exists (expired delegations never fall back to self-approval).',
    };
  }

  // Check if any matching assignment requires joint/dual-principal authority at or above threshold
  const requiresJoint = activeAssignments.some(
    (a) =>
      a.authorityType === 'joint' ||
      (a.jointThresholdCents !== undefined && a.jointThresholdCents !== null && Number(amountCents) >= Number(a.jointThresholdCents))
  );

  const validApprovers = [];
  for (const personId of approvers) {
    if (relatedSet.has(personId)) continue; // Related-party conflict disqualifies independent approval
    const matching = activeAssignments.find(
      (a) =>
        a.accountablePartyId === personId &&
        (a.maxValueCents === undefined || a.maxValueCents === null || Number(amountCents) <= Number(a.maxValueCents))
    );
    if (matching) validApprovers.push(personId);
  }

  if (requiresJoint) {
    if (validApprovers.length < 2) {
      return {
        allowed: false,
        code: 'JOINT_AUTHORITY_REQUIRED',
        reason: `Action at ${amountCents} cents requires at least 2 unconflicted authorised principals; partner absence never auto-falls back to single/self-approval.`,
        validApprovers,
      };
    }
    return { allowed: true, code: 'JOINT_AUTHORITY_SATISFIED', validApprovers };
  }

  // Single-approver path: check that at least one valid, unconflicted approver (distinct from initiator when another is required) signed off
  const nonSelfApprovers = validApprovers.filter((p) => !initiator || p !== initiator);
  if (validApprovers.length === 0) {
    return {
      allowed: false,
      code: 'INSUFFICIENT_OR_CONFLICTED_AUTHORITY',
      reason: 'No unconflicted approver holds active authority within value threshold for this action.',
      validApprovers,
    };
  }

  return {
    allowed: true,
    code: nonSelfApprovers.length > 0 ? 'INDEPENDENT_AUTHORITY_SATISFIED' : 'SELF_AUTHORITY_ONLY',
    independentApproval: nonSelfApprovers.length > 0,
    validApprovers,
  };
}

/**
 * Ensures SQLite persistence tables for organisation control profiles and
 * accountable responsibility assignments.
 */
export function ensureOperatingArrangementsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_operating_arrangements (
      entity_id TEXT PRIMARY KEY,
      operating_arrangement TEXT NOT NULL,
      governance_mode TEXT NOT NULL,
      responsible_persons_json TEXT NOT NULL,
      unavailable_separations_json TEXT NOT NULL DEFAULT '[]',
      assessment_date TEXT NOT NULL,
      assessor_id TEXT NOT NULL,
      review_trigger TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS erp_responsibility_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      module_key TEXT NOT NULL DEFAULT '*',
      account_scope TEXT NOT NULL DEFAULT '*',
      activity_id TEXT NOT NULL,
      party_kind TEXT NOT NULL DEFAULT 'natural_person',
      accountable_party_id TEXT NOT NULL,
      authority_type TEXT NOT NULL DEFAULT 'individual',
      is_restricted_employee INTEGER NOT NULL DEFAULT 0,
      max_value_cents INTEGER,
      joint_threshold_cents INTEGER,
      effective_from TEXT,
      effective_to TEXT,
      delegator_id TEXT NOT NULL DEFAULT '',
      delegation_basis TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}
