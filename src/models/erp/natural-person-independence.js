/**
 * Natural-person independence and external reviewer/provider contracts (`#1069`).
 *
 * Implements `docs/specs/entry-ux-dag-projection-dsl-spec.md` §5.3.3:
 * - Multiple accounts/logins, sessions, API tokens and service principals
 *   controlled by one natural person collapse to that single natural-person ID.
 * - Shared credentials never satisfy independence as evidence.
 * - External reviewers/providers are represented by an explicit contract
 *   (firm, named contact, scope, minimum access boundary, conflict disclosures,
 *   cadence/trigger, evidence returned, escalation route), never gain automatic
 *   business approval/director/partner/bank-signatory authority, and outsourced
 *   processing never counts as independent review of that same processing.
 */

export const IDENTITY_TYPES = Object.freeze([
  'user',
  'login',
  'account',
  'session',
  'api_token',
  'service_principal',
]);

export const EXTERNAL_PARTY_KINDS = Object.freeze([
  'external_accountant',
  'external_bookkeeper',
  'payroll_provider',
  'bank',
  'other_service_provider',
]);

export const FORBIDDEN_EXTERNAL_ACTIONS = Object.freeze([
  'business:approve',
  'business_authorisation',
  'payroll:approve',
  'payroll:release',
  'wages:approve',
  'wages:release',
  'payables:approve',
  'payables:release',
  'payment:approve',
  'payment:release',
  'payment_release_custody',
  'bank_signatory',
  'director',
  'partner',
  'delegated_authority',
  'privileged_administration',
]);

function normalizedRef(value) {
  return String(value ?? '').trim().toLowerCase();
}

function parseIsoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeArray(value, { lowerCase = false } = {}) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean)
      .map((item) => (lowerCase ? item.toLowerCase() : item)))];
  }
  if (typeof value === 'string' && value.trim()) {
    const item = value.trim();
    return [lowerCase ? item.toLowerCase() : item];
  }
  return [];
}

export function validateNaturalPersonBinding(binding) {
  const errors = [];
  if (!binding || typeof binding !== 'object') {
    return { valid: false, errors: ['Natural-person binding must be an object.'] };
  }
  const naturalPersonId = String(binding.naturalPersonId || '').trim();
  const identityType = String(binding.identityType || '').trim().toLowerCase();
  const identityRef = String(binding.identityRef || '').trim();
  if (!naturalPersonId) errors.push('naturalPersonId is required.');
  if (!IDENTITY_TYPES.includes(identityType)) {
    errors.push(`Unsupported identityType "${identityType}".`);
  }
  if (!identityRef) errors.push('identityRef is required.');
  if (binding.isSharedCredential === true || binding.sharedCredential === true) {
    errors.push('Shared credentials cannot be registered as natural-person independence evidence.');
  }
  return {
    valid: errors.length === 0,
    errors,
    normalized: errors.length === 0
      ? Object.freeze({
          naturalPersonId,
          identityType,
          identityRef,
          isSharedCredential: false,
        })
      : null,
  };
}

function bindingKey(binding) {
  return `${normalizedRef(binding.identityType)}:${normalizedRef(binding.identityRef)}`;
}

export function validateNaturalPersonBindings(bindings = []) {
  const errors = [];
  const byKey = new Map();
  if (!Array.isArray(bindings)) return { valid: false, errors: ['bindings must be an array.'], map: new Map() };
  for (const binding of bindings) {
    const checked = validateNaturalPersonBinding(binding);
    if (!checked.valid) {
      errors.push(...checked.errors);
      continue;
    }
    const key = bindingKey(checked.normalized);
    const existing = byKey.get(key);
    if (existing && existing.naturalPersonId !== checked.normalized.naturalPersonId) {
      errors.push(`Identity binding conflict for "${checked.normalized.identityRef}": maps to both "${existing.naturalPersonId}" and "${checked.normalized.naturalPersonId}".`);
    } else if (!existing) {
      byKey.set(key, checked.normalized);
    }
  }
  return { valid: errors.length === 0, errors, map: byKey };
}

function lookupIdentityBinding(actor, byKey) {
  if (actor && typeof actor === 'object') {
    const type = normalizedRef(actor.identityType || actor.type);
    const ref = normalizedRef(actor.identityRef || actor.ref || actor.id);
    if (type && ref) return byKey.get(`${type}:${ref}`) || null;
    if (ref) {
      for (const binding of byKey.values()) if (normalizedRef(binding.identityRef) === ref) return binding;
    }
    return null;
  }
  const ref = normalizedRef(actor);
  if (!ref) return null;
  if (ref.includes(':')) {
    const [prefix, ...rest] = ref.split(':');
    const typed = byKey.get(`${prefix}:${rest.join(':')}`);
    if (typed) return typed;
  }
  for (const binding of byKey.values()) {
    if (normalizedRef(binding.identityRef) === ref) return binding;
  }
  return null;
}

export function resolveNaturalPersonId(actor, bindings = []) {
  const validation = validateNaturalPersonBindings(bindings);
  if (!validation.valid) return null;
  return lookupIdentityBinding(actor, validation.map)?.naturalPersonId || null;
}

/**
 * Evaluates if actor identities belong to genuinely distinct natural persons.
 * Shared credentials and unbound identities fail closed.
 */
export function evaluateNaturalPersonIndependence({
  actors = [],
  bindings = [],
  sharedCredentialRefs = [],
} = {}) {
  const actorList = Array.isArray(actors) ? actors : [];
  if (actorList.length < 2) {
    return {
      independent: false,
      code: 'INSUFFICIENT_ACTORS',
      reason: 'At least two actors are required for an independence check.',
      naturalPersonIds: [],
      distinctPersonCount: 0,
    };
  }
  const sharedSet = new Set(normalizeArray(sharedCredentialRefs, { lowerCase: true }));
  for (const actor of actorList) {
    const ref = normalizedRef(typeof actor === 'object' ? (actor.identityRef || actor.ref || actor.id) : actor);
    const fullRef = normalizedRef(typeof actor === 'object'
      ? `${actor.identityType || actor.type || ''}:${actor.identityRef || actor.ref || actor.id || ''}`
      : actor);
    if (sharedSet.has(ref) || sharedSet.has(fullRef)) {
      return {
        independent: false,
        code: 'SHARED_CREDENTIAL_REJECTED',
        reason: 'Shared credentials are not accepted as evidence of natural-person independence.',
        naturalPersonIds: [],
        distinctPersonCount: 0,
      };
    }
  }

  const validation = validateNaturalPersonBindings(bindings);
  if (!validation.valid) {
    return {
      independent: false,
      code: 'IDENTITY_BINDING_INVALID',
      reason: validation.errors[0],
      naturalPersonIds: [],
      distinctPersonCount: 0,
      errors: validation.errors,
    };
  }

  const naturalPersonIds = [];
  for (const actor of actorList) {
    const binding = lookupIdentityBinding(actor, validation.map);
    if (!binding) {
      return {
        independent: false,
        code: 'MISSING_NATURAL_PERSON_BINDING',
        reason: 'Actor identity is not bound to a natural person; independence fails closed.',
        naturalPersonIds,
        distinctPersonCount: 0,
      };
    }
    naturalPersonIds.push(binding.naturalPersonId);
  }
  const distinct = [...new Set(naturalPersonIds)];
  if (distinct.length < actorList.length) {
    return {
      independent: false,
      code: 'SAME_NATURAL_PERSON',
      reason: 'Multiple accounts, sessions, tokens or service principals resolve to the same natural person.',
      naturalPersonIds,
      distinctPersonCount: distinct.length,
    };
  }
  return {
    independent: true,
    code: 'DISTINCT_NATURAL_PERSONS',
    reason: 'Actors resolve to distinct natural persons.',
    naturalPersonIds,
    distinctPersonCount: distinct.length,
  };
}

export function validateExternalPartyContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== 'object') {
    return { valid: false, errors: ['External party contract must be an object.'] };
  }
  const externalPartyId = String(contract.externalPartyId || '').trim();
  const partyKind = String(contract.partyKind || '').trim();
  const accountableOrganisation = String(contract.accountableOrganisation || contract.firmName || '').trim();
  const namedContact = String(contract.namedContact || '').trim();
  const engagementScope = normalizeArray(contract.engagementScope, { lowerCase: true });
  const minimumAccessBoundary = normalizeArray(contract.minimumAccessBoundary, { lowerCase: true });
  const conflictDisclosures = normalizeArray(contract.conflictDisclosures);
  const reviewFrequencyOrTrigger = String(contract.reviewFrequencyOrTrigger || '').trim();
  const evidenceReturned = normalizeArray(contract.evidenceReturned);
  const escalationRoute = String(contract.escalationRoute || '').trim();
  const processedActivities = normalizeArray(contract.processedActivities, { lowerCase: true });
  const independentReviewScope = normalizeArray(contract.independentReviewScope, { lowerCase: true });

  if (!externalPartyId) errors.push('externalPartyId is required.');
  if (!EXTERNAL_PARTY_KINDS.includes(partyKind)) errors.push(`Unsupported partyKind "${partyKind}".`);
  if (!accountableOrganisation) errors.push('accountableOrganisation is required.');
  if (!namedContact) errors.push('namedContact is required.');
  if (engagementScope.length === 0) errors.push('engagementScope must identify at least one scoped activity.');
  if (minimumAccessBoundary.length === 0) errors.push('minimumAccessBoundary must identify least-privilege permissions.');
  if (!Array.isArray(contract.conflictDisclosures)) errors.push('conflictDisclosures must be an array (empty when none disclosed).');
  if (!reviewFrequencyOrTrigger) errors.push('reviewFrequencyOrTrigger is required.');
  if (evidenceReturned.length === 0) errors.push('evidenceReturned is required.');
  if (!escalationRoute) errors.push('escalationRoute is required.');
  for (const forbidden of [
    'grantsBusinessApproval',
    'grantsBankSignatory',
    'grantsDirectorAuthority',
    'grantsPartnerAuthority',
    'grantsDelegatedAuthority',
  ]) {
    if (contract[forbidden] === true) errors.push(`${forbidden}: external parties never gain automatic business approval, director/partner or bank-signatory authority.`);
  }
  if (contract.engagementAloneEstablishesIndependence === true) {
    errors.push('Engagement alone never establishes independence or completed review.');
  }
  return {
    valid: errors.length === 0,
    errors,
    normalized: errors.length === 0
      ? Object.freeze({
          externalPartyId,
          partyKind,
          accountableOrganisation,
          namedContact,
          engagementScope,
          minimumAccessBoundary,
          conflictDisclosures,
          reviewFrequencyOrTrigger,
          evidenceReturned,
          escalationRoute,
          processedActivities,
          independentReviewScope,
        })
      : null,
  };
}

function isForbiddenExternalAction(action) {
  const normalized = normalizedRef(action);
  if (!normalized) return true;
  if (FORBIDDEN_EXTERNAL_ACTIONS.includes(normalized)) return true;
  if (/(?:^|:)(?:approve|approval|release|post|admin)$/.test(normalized)) return true;
  if (/^(?:director|partner|bank_signatory|delegated_authority)(?:$|:)/.test(normalized)) return true;
  return false;
}

export function evaluateExternalReviewerIndependence({
  contract,
  reviewActivity = '',
  reviewScope = [],
} = {}) {
  const checked = validateExternalPartyContract(contract);
  if (!checked.valid) {
    return { independent: false, code: 'EXTERNAL_PARTY_CONTRACT_INVALID', errors: checked.errors };
  }
  const c = checked.normalized;
  const requestedScope = normalizeArray(reviewScope.length ? reviewScope : reviewActivity, { lowerCase: true });
  const targetActivities = requestedScope.length ? requestedScope : [normalizedRef(reviewActivity)].filter(Boolean);
  if (targetActivities.length === 0) {
    return { independent: false, code: 'REVIEW_SCOPE_REQUIRED', reason: 'A review activity or scope is required.' };
  }
  const processed = new Set(c.processedActivities);
  for (const activity of targetActivities) {
    if (processed.has(activity)) {
      return {
        independent: false,
        code: 'OUTSOURCED_PROCESSING_SELF_REVIEW',
        reason: 'Outsourced processing is not independent review of that same processing.',
      };
    }
  }
  const allowedScope = new Set([...c.engagementScope, ...c.independentReviewScope]);
  for (const activity of targetActivities) {
    if (!allowedScope.has(activity)) {
      return {
        independent: false,
        code: 'REVIEW_OUTSIDE_ENGAGEMENT_SCOPE',
        reason: `Review activity "${activity}" is outside the recorded engagement/independent review scope.`,
      };
    }
  }
  return { independent: true, code: 'EXTERNAL_REVIEW_INDEPENDENT', reviewScope: targetActivities };
}

export function authorizeExternalReviewerAction({ contract, action } = {}) {
  const checked = validateExternalPartyContract(contract);
  if (!checked.valid) {
    return { allowed: false, code: 'EXTERNAL_PARTY_CONTRACT_INVALID', errors: checked.errors };
  }
  const normalizedAction = normalizedRef(action);
  if (isForbiddenExternalAction(normalizedAction)) {
    return {
      allowed: false,
      code: 'EXTERNAL_REVIEWER_AUTHORITY_FORBIDDEN',
      reason: 'External reviewers never receive automatic business approval, payment release, director/partner or bank-signatory authority.',
    };
  }
  if (!checked.normalized.minimumAccessBoundary.includes(normalizedAction)) {
    return {
      allowed: false,
      code: 'ACCESS_OUTSIDE_MINIMUM_BOUNDARY',
      reason: `Action "${action}" is outside the external party minimum access boundary.`,
    };
  }
  return { allowed: true, code: 'MINIMUM_ACCESS_ALLOWED' };
}

export function evaluateExternalReviewCompletion({ contract, evidence } = {}) {
  const checked = validateExternalPartyContract(contract);
  if (!checked.valid) {
    return { completed: false, code: 'EXTERNAL_PARTY_CONTRACT_INVALID', errors: checked.errors };
  }
  if (!evidence || typeof evidence !== 'object' || evidence.completed !== true) {
    return { completed: false, code: 'REVIEW_NOT_COMPLETED', reason: 'Engagement alone does not count as completed review.' };
  }
  const completedAt = parseIsoOrNull(evidence.completedAt);
  const evidenceReference = String(evidence.evidenceReference || '').trim();
  const reviewerContact = String(evidence.reviewerContact || '').trim();
  const scope = normalizeArray(evidence.scope, { lowerCase: true });
  if (!completedAt || !evidenceReference || !reviewerContact || scope.length === 0) {
    return {
      completed: false,
      code: 'REVIEW_EVIDENCE_INCOMPLETE',
      reason: 'Completion requires completedAt, reviewerContact, evidenceReference and reviewed scope.',
    };
  }
  if (normalizedRef(reviewerContact) !== normalizedRef(checked.normalized.namedContact)) {
    return { completed: false, code: 'REVIEWER_CONTACT_MISMATCH', reason: 'Reviewer contact does not match the recorded named contact.' };
  }
  const allowedScope = new Set([...checked.normalized.engagementScope, ...checked.normalized.independentReviewScope]);
  if (scope.some((activity) => !allowedScope.has(activity))) {
    return { completed: false, code: 'REVIEW_OUTSIDE_ENGAGEMENT_SCOPE', reason: 'Completed review scope exceeds the recorded engagement scope.' };
  }
  const independence = evaluateExternalReviewerIndependence({
    contract: checked.normalized,
    reviewScope: scope,
  });
  if (!independence.independent) return { completed: false, ...independence };
  return {
    completed: true,
    code: 'EXTERNAL_REVIEW_COMPLETED',
    completedAt,
    reviewerContact,
    evidenceReference,
    reviewScope: scope,
  };
}

export function ensureNaturalPersonIndependenceSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_natural_person_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      natural_person_id TEXT NOT NULL,
      identity_type TEXT NOT NULL,
      identity_ref TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (identity_type, identity_ref)
    );
    CREATE TABLE IF NOT EXISTS erp_shared_credentials (
      credential_ref TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT '',
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS erp_external_party_contracts (
      external_party_id TEXT PRIMARY KEY,
      party_kind TEXT NOT NULL,
      contract_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

export function registerNaturalPersonBinding(db, binding) {
  ensureNaturalPersonIndependenceSchema(db);
  const checked = validateNaturalPersonBinding(binding);
  if (!checked.valid) {
    const error = new Error(checked.errors.join(' '));
    error.status = 400;
    error.code = 'NATURAL_PERSON_BINDING_INVALID';
    throw error;
  }
  const b = checked.normalized;
  const existing = db.prepare(
    'SELECT natural_person_id AS naturalPersonId FROM erp_natural_person_bindings WHERE identity_type = ? AND lower(identity_ref) = lower(?)'
  ).get(b.identityType, b.identityRef);
  if (existing && existing.naturalPersonId !== b.naturalPersonId) {
    const error = new Error(`Identity "${b.identityRef}" is already bound to a different natural person.`);
    error.status = 409;
    error.code = 'IDENTITY_BINDING_CONFLICT';
    throw error;
  }
  db.prepare(`
    INSERT INTO erp_natural_person_bindings (natural_person_id, identity_type, identity_ref)
    VALUES (?, ?, ?)
    ON CONFLICT(identity_type, identity_ref) DO UPDATE SET natural_person_id = excluded.natural_person_id
  `).run(b.naturalPersonId, b.identityType, b.identityRef);
  return db.prepare(
    'SELECT id, natural_person_id AS naturalPersonId, identity_type AS identityType, identity_ref AS identityRef, created_at AS createdAt FROM erp_natural_person_bindings WHERE identity_type = ? AND lower(identity_ref) = lower(?)'
  ).get(b.identityType, b.identityRef);
}

export function recordSharedCredential(db, { credentialRef, reason = '' } = {}) {
  ensureNaturalPersonIndependenceSchema(db);
  const ref = String(credentialRef || '').trim();
  if (!ref) {
    const error = new Error('credentialRef is required.');
    error.status = 400;
    error.code = 'SHARED_CREDENTIAL_REF_REQUIRED';
    throw error;
  }
  db.prepare(`
    INSERT INTO erp_shared_credentials (credential_ref, reason) VALUES (?, ?)
    ON CONFLICT(credential_ref) DO UPDATE SET reason = excluded.reason
  `).run(ref, String(reason || '').trim());
  return { credentialRef: ref, reason: String(reason || '').trim(), independenceEvidenceAllowed: false };
}

export function listNaturalPersonBindings(db) {
  ensureNaturalPersonIndependenceSchema(db);
  return db.prepare(
    'SELECT id, natural_person_id AS naturalPersonId, identity_type AS identityType, identity_ref AS identityRef, created_at AS createdAt FROM erp_natural_person_bindings ORDER BY natural_person_id, identity_type, identity_ref'
  ).all();
}

export function listSharedCredentials(db) {
  ensureNaturalPersonIndependenceSchema(db);
  return db.prepare('SELECT credential_ref AS credentialRef, reason, recorded_at AS recordedAt FROM erp_shared_credentials ORDER BY credential_ref').all();
}

export function saveExternalPartyContract(db, contract) {
  ensureNaturalPersonIndependenceSchema(db);
  const checked = validateExternalPartyContract(contract);
  if (!checked.valid) {
    const error = new Error(checked.errors.join(' '));
    error.status = 400;
    error.code = 'EXTERNAL_PARTY_CONTRACT_INVALID';
    throw error;
  }
  const c = checked.normalized;
  db.prepare(`
    INSERT INTO erp_external_party_contracts (external_party_id, party_kind, contract_json, updated_at)
    VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    ON CONFLICT(external_party_id) DO UPDATE SET
      party_kind = excluded.party_kind,
      contract_json = excluded.contract_json,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(c.externalPartyId, c.partyKind, JSON.stringify(c));
  return c;
}

export function listExternalPartyContracts(db) {
  ensureNaturalPersonIndependenceSchema(db);
  return db.prepare(
    'SELECT external_party_id AS externalPartyId, party_kind AS partyKind, contract_json AS contractJson, updated_at AS updatedAt FROM erp_external_party_contracts ORDER BY external_party_id'
  ).all().map((row) => ({
    externalPartyId: row.externalPartyId,
    partyKind: row.partyKind,
    contract: JSON.parse(row.contractJson),
    updatedAt: row.updatedAt,
  }));
}

export function getExternalPartyContract(db, externalPartyId) {
  ensureNaturalPersonIndependenceSchema(db);
  const row = db.prepare(
    'SELECT external_party_id AS externalPartyId, party_kind AS partyKind, contract_json AS contractJson, updated_at AS updatedAt FROM erp_external_party_contracts WHERE external_party_id = ?'
  ).get(String(externalPartyId || '').trim());
  if (!row) return null;
  return {
    externalPartyId: row.externalPartyId,
    partyKind: row.partyKind,
    contract: JSON.parse(row.contractJson),
    updatedAt: row.updatedAt,
  };
}
