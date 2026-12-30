/**
 * #630 system-scoped identity claim, evidence provenance and verification runtime.
 * Opaque references and non-sensitive provenance only; no payload, URI,
 * protected identifier value, credential or cross-tenant search surface.
 */
import { createHash, randomUUID } from 'node:crypto';
import { actorHasPermission } from '../auth/permissions.js';
import { assertIdentityVerificationSchemaV1 } from './identity-verification-schema.js';
import { withTransaction } from '../../../packages/shared-runtime/index.js';

const SUBJECTS = new Set(['LEGAL_PERSON','LEGAL_ARRANGEMENT','ACCOUNTING_ENTITY','CAPACITY_RELATIONSHIP']);
const ORIGINS = new Set(['CUSTOMER_ASSERTED','THIRD_PARTY_ASSERTED','AUTHORITY_SOURCED','LEGACY_IMPORTED','INTERNAL_DERIVED']);
const VALUES = new Set(['REFERENCE','BOOLEAN','DATE','ENUM']);
const EVIDENCE_KINDS = new Set(['DOCUMENT','SOURCE_RECORD','AUTHORITY_RESPONSE','OTHER_REFERENCE']);
const METHODS = new Set(['CLAIMANT_UPLOAD','CUSTOMER_SUPPLIED','CERTIFIED_COPY','OFFICIAL_PORTAL_RETRIEVAL','OFFICIAL_API_RETRIEVAL','DIRECT_AUTHORITY_CONFIRMATION','OTHER_APPROVED_METHOD']);
const ROLES = new Set(['urn:entry:evidence-role:SUPPORTS','urn:entry:evidence-role:CONTRADICTS','urn:entry:evidence-role:CONTEXTUAL','urn:entry:evidence-role:SUPERSEDED']);
const FINDINGS = new Set(['SUPPORTED','NOT_SUPPORTED','INCONCLUSIVE']);
const ASSESSMENTS = new Set(['DOCUMENT_REVIEW','INDEPENDENT_AUTHORITY_CONFIRMATION']);
const PURPOSES = new Set(['LEGAL_ENTITY_OWNER_ASSIGNMENT','IDENTITY_REVIEW','CLAIM_MAINTENANCE']);

function fail(code, message, status = 409) { const e = new Error(message); e.code = code; e.status = status; throw e; }
function clean(value, field, max = 160) {
  const s = String(value ?? '').trim();
  if (!s || s.length > max || /^\d{6,}$/.test(s) || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(s)) throw new TypeError(field + ' must be a non-empty opaque reference or controlled code.');
  return s;
}
function cleanOpaqueRef(value, field, max = 160) {
  const result = clean(value, field, max);
  if (result.includes('://') || !/^[A-Za-z][A-Za-z0-9._-]*:/.test(result)) {
    throw new TypeError(field + ' must be a namespaced opaque reference, not a raw identifier value.');
  }
  return result;
}
function typedValue(kind, value) {
  if (kind === 'REFERENCE') return cleanOpaqueRef(value, 'valueRef');
  if (kind === 'BOOLEAN') {
    if (value !== true && value !== false && value !== 'true' && value !== 'false') throw new TypeError('BOOLEAN claim values must be true or false.');
    return String(value);
  }
  if (kind === 'DATE') {
    const date = String(value ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z'))) throw new TypeError('DATE claim values must be ISO calendar dates.');
    return date;
  }
  if (kind === 'ENUM') {
    const code = String(value ?? '').trim();
    if (!/^[A-Z][A-Z0-9_]{0,79}$/.test(code)) throw new TypeError('ENUM claim values must be controlled uppercase codes.');
    return code;
  }
  throw new TypeError('Unsupported typed claim value kind.');
}
function time(value, field, optional = false) {
  if ((value === null || value === undefined || value === '') && optional) return null;
  const s = String(value ?? '').trim();
  if (!/(Z|[+-][0-9]{2}:[0-9]{2})$/i.test(s) || !Number.isFinite(Date.parse(s))) throw new TypeError(field + ' must be an ISO-8601 timestamp with an explicit timezone.');
  return new Date(s).toISOString();
}
function rationale(value, field = 'reason') {
  const s = String(value ?? '').trim();
  if (!s || s.length > 500 || /https?:\/\/|bearer\s|password|secret|token|-----BEGIN|\b\d{6,}\b|[\\/][^ ]+/.test(s)) {
    throw new TypeError(field + ' must be concise non-sensitive text without identifiers, credentials, URLs or paths.');
  }
  return s;
}
function newRef(prefix) { return prefix + '_' + randomUUID().replace(/-/g, ''); }
function hash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function assertActor(actor, principalRef, capability, systemRef) {
  const principal = clean(principalRef, 'actorPrincipalRef');
  const context = actor?.identityContext || {};
  const id = Number(actor?.id);
  const human = Number.isSafeInteger(id) && id > 0 && principal === 'human:' + id &&
    context.principalType === 'human' && actor.role !== 'admin' &&
    actor.activeDuty === 'operator' && actorHasPermission(actor, capability);
  const system = actor?.principalType === 'system' && principal === 'system:' + systemRef &&
    actor.systemRef === systemRef && Array.isArray(actor.capabilities) && actor.capabilities.includes(capability);
  if (actor?.isDisabled !== false || context.tenantErpGuid !== systemRef || (!human && !system)) {
    fail('IDENTITY_GOVERNANCE_ACCESS_DENIED', 'The authenticated principal is not authorised for this system-scoped identity operation.', 403);
  }
  return principal;
}
function adapter(fn, name) {
  if (typeof fn !== 'function') fail('IDENTITY_REFERENCE_RESOLVER_UNAVAILABLE', 'The authoritative ' + name + ' resolver is unavailable; the operation fails closed.', 503);
  return fn;
}
function resolved(result, expected, name) {
  if (!result || result.valid !== true || result.systemRef !== expected.systemRef ||
      Object.entries(expected).some(([k,v]) => v !== undefined && result[k] !== v) || result.active === false) {
    fail('IDENTITY_REFERENCE_NOT_ACCEPTABLE', 'The exact ' + name + ' reference is missing, stale, inactive or incompatible.');
  }
  return result;
}
function hasOpenDispute(events, includeTarget = false) {
  const open = new Set();
  for (const event of events) {
    const key = (includeTarget ? event.targetKind + '|' + event.targetRef + '|' : '') + String(event.affectedPurpose || '');
    if (event.eventType === 'DISPUTE_OPENED') open.add(key);
    if (event.eventType === 'DISPUTE_RESOLVED') open.delete(key);
  }
  return open.size > 0;
}
function effective(result, at, name) {
  const t = Date.parse(at);
  if ((result.validFrom && t < Date.parse(result.validFrom)) || (result.validTo && t >= Date.parse(result.validTo))) {
    fail('IDENTITY_REFERENCE_OUTSIDE_VALIDITY', 'The ' + name + ' reference is not effective at the requested business time.');
  }
}

export function createIdentityVerificationService(db, {
  systemRef, recordAudit, resolveSubject, resolveClaimPredicate,
  resolveIdentifierAssignment, resolveIdentifierType, resolveAuthority,
  resolveJurisdictionProfile, resolveVerificationChannel, resolveVerifierEligibility,
} = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new TypeError('An ERP SQLite database connection is required.');
  if (typeof recordAudit !== 'function') throw new TypeError('A same-database durable ERP audit writer is required.');
  const system = clean(systemRef, 'systemRef', 64).toLowerCase();
  assertIdentityVerificationSchemaV1(db, { systemRef: system });

  function audit(actor, action, type, target, details) { recordAudit(actor, action, type, target, details); }
  function idempotent(operation, requestRef, payload, work, read) {
    const request = clean(requestRef, 'requestRef');
    const requestDigest = hash(payload);
    return withTransaction(db, () => {
      const prior = db.prepare('SELECT operation,request_digest AS requestDigest,result_ref AS resultRef FROM erp_identity_idempotency WHERE system_ref=? AND request_ref=?').get(system, request);
      if (prior) {
        if (prior.operation !== operation || prior.requestDigest !== requestDigest) fail('IDENTITY_IDEMPOTENCY_CONFLICT', 'The request reference was reused with a different operation or payload.');
        return read(prior.resultRef);
      }
      const result = work();
      db.prepare('INSERT INTO erp_identity_idempotency (system_ref,request_ref,operation,request_digest,result_ref,created_at) VALUES (?,?,?,?,?,?)')
        .run(system, request, operation, requestDigest, result.resultRef, new Date().toISOString());
      return result.value;
    });
  }
  function existingIdempotent(operation, requestRef, payload, read) {
    const request = clean(requestRef, 'requestRef');
    const prior = db.prepare('SELECT operation,request_digest AS requestDigest,result_ref AS resultRef FROM erp_identity_idempotency WHERE system_ref=? AND request_ref=?').get(system, request);
    if (!prior) return null;
    if (prior.operation !== operation || prior.requestDigest !== hash(payload)) {
      fail('IDENTITY_IDEMPOTENCY_CONFLICT', 'The request reference was reused with a different operation or payload.');
    }
    return read(prior.resultRef);
  }

  function claimVersion(claimRef, version) {
    return db.prepare('SELECT claim_ref AS claimRef,version,system_ref AS systemRef,subject_kind AS subjectKind,subject_ref AS subjectRef,predicate_ref AS predicateRef,predicate_version AS predicateVersion,value_kind AS valueKind,value_ref AS valueRef,value_version AS valueVersion,identifier_type_ref AS identifierTypeRef,identifier_type_version AS identifierTypeVersion,origin,asserting_principal_ref AS assertingPrincipalRef,asserted_at AS assertedAt,recorded_at AS recordedAt FROM erp_identity_claim_versions WHERE system_ref=? AND claim_ref=? AND version=?')
      .get(system, claimRef, version);
  }
  function resolveTyped(input, at) {
    if (!SUBJECTS.has(input.subjectKind) || !VALUES.has(input.valueKind)) throw new TypeError('Unsupported typed claim subject or value kind.');
    const subject = resolved(adapter(resolveSubject, '#628 subject')({
      systemRef: system, subjectKind: input.subjectKind, subjectRef: input.subjectRef, effectiveAt: at,
    }), { systemRef: system, subjectKind: input.subjectKind, subjectRef: input.subjectRef }, '#628 subject');
    const predicate = resolved(adapter(resolveClaimPredicate, '#630 predicate')({
      systemRef: system, predicateRef: input.predicateRef, predicateVersion: input.predicateVersion,
      subjectKind: input.subjectKind, valueKind: input.valueKind, effectiveAt: at,
    }), { systemRef: system, predicateRef: input.predicateRef, predicateVersion: input.predicateVersion }, '#630 predicate');
    if (Array.isArray(predicate.allowedSubjectKinds) && !predicate.allowedSubjectKinds.includes(input.subjectKind)) fail('IDENTITY_CLAIM_SUBJECT_PREDICATE_MISMATCH', 'The predicate is not permitted for this typed subject.');
    if (Array.isArray(predicate.allowedValueKinds) && !predicate.allowedValueKinds.includes(input.valueKind)) fail('IDENTITY_CLAIM_VALUE_TYPE_INVALID', 'The predicate does not permit this typed claim value.');
    if (input.valueKind !== 'REFERENCE' && predicate.valueStorage !== 'NON_SENSITIVE_INLINE') fail('IDENTITY_CLAIM_INLINE_VALUE_FORBIDDEN', 'Inline claim values require an explicit non-sensitive predicate storage classification.');
    effective(subject, at, '#628 subject'); effective(predicate, at, '#630 predicate');
    let identifier = false;
    if (predicate.requiresIdentifierAssignment === true) {
      if (input.valueKind !== 'REFERENCE' || !input.identifierTypeRef || !input.identifierTypeVersion) fail('IDENTITY_IDENTIFIER_ASSIGNMENT_REQUIRED', 'This predicate requires an opaque #629 assignment and exact type version.');
      resolved(adapter(resolveIdentifierAssignment, '#629 identifier assignment')({
        systemRef: system, identifierAssignmentRef: input.valueRef, identifierTypeRef: input.identifierTypeRef,
        identifierTypeVersion: input.identifierTypeVersion, effectiveAt: at,
      }), { systemRef: system, identifierAssignmentRef: input.valueRef, identifierTypeRef: input.identifierTypeRef, identifierTypeVersion: input.identifierTypeVersion }, '#629 identifier assignment');
      resolved(adapter(resolveIdentifierType, '#629 identifier type')({
        systemRef: system, identifierTypeRef: input.identifierTypeRef, identifierTypeVersion: input.identifierTypeVersion, effectiveAt: at,
      }), { systemRef: system, identifierTypeRef: input.identifierTypeRef, identifierTypeVersion: input.identifierTypeVersion }, '#629 identifier type');
      identifier = true;
    } else if (input.identifierTypeRef || input.identifierTypeVersion) throw new TypeError('Identifier type references are valid only for identifier-assignment predicates.');
    return { subject, predicate, identifier };
  }

  function createClaim(input = {}) {
    const origin = String(input.origin || '').toUpperCase();
    if (!ORIGINS.has(origin)) throw new TypeError('Unsupported claim origin.');
    const at = time(input.assertedAt, 'assertedAt');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.claim.create', system);
    const data = {
      subjectKind: clean(input.subjectKind, 'subjectKind', 40), subjectRef: cleanOpaqueRef(input.subjectRef, 'subjectRef'),
      predicateRef: cleanOpaqueRef(input.predicateRef, 'predicateRef'), predicateVersion: clean(input.predicateVersion, 'predicateVersion', 40),
      valueKind: clean(input.valueKind, 'valueKind', 20), valueRef: typedValue(String(input.valueKind || '').toUpperCase(), input.valueRef),
      valueVersion: clean(input.valueVersion, 'valueVersion', 40),
      identifierTypeRef: input.identifierTypeRef ? cleanOpaqueRef(input.identifierTypeRef, 'identifierTypeRef') : null,
      identifierTypeVersion: input.identifierTypeVersion ? clean(input.identifierTypeVersion, 'identifierTypeVersion', 40) : null,
      origin, assertedAt: at, actorPrincipalRef: principal,
      reasonCode: clean(input.reasonCode, 'reasonCode', 80), reason: rationale(input.reason),
    };
    return idempotent('CLAIM_CREATE', input.requestRef, data, () => {
      resolveTyped(data, at);
      const claim = newRef('ic'), recorded = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_claims (claim_ref,system_ref,current_version,created_at) VALUES (?,?,1,?)').run(claim, system, recorded);
      db.prepare('INSERT INTO erp_identity_claim_versions (claim_ref,version,system_ref,subject_kind,subject_ref,predicate_ref,predicate_version,value_kind,value_ref,value_version,identifier_type_ref,identifier_type_version,origin,asserting_principal_ref,asserted_at,recorded_at,reason_code,reason,supersedes_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(claim, 1, system, data.subjectKind, data.subjectRef, data.predicateRef, data.predicateVersion, data.valueKind, data.valueRef, data.valueVersion, data.identifierTypeRef, data.identifierTypeVersion, origin, principal, at, recorded, data.reasonCode, data.reason, null);
      audit(input.actor, 'erp.identity.claim.created', 'identity_claim', claim, {
        systemRef: system, claimVersion: 1, subjectKind: data.subjectKind, subjectRef: data.subjectRef,
        predicateRef: data.predicateRef, predicateVersion: data.predicateVersion, origin, actorPrincipalRef: principal, reasonCode: data.reasonCode,
      });
      return { resultRef: claim + '#1', value: { claimRef: claim, version: 1, recordedAt: recorded } };
    }, (key) => {
      const [claim, version] = key.split('#'), row = claimVersion(claim, Number(version));
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior claim result is unavailable.', 503);
      return { claimRef: claim, version: Number(row.version), recordedAt: row.recordedAt };
    });
  }

  function correctClaim(input = {}) {
    const claim = clean(input.claimRef, 'claimRef'), expected = Number(input.expectedVersion);
    if (!Number.isSafeInteger(expected) || expected < 1) throw new TypeError('A positive expectedVersion is required.');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.claim.correct', system);
    const at = time(input.assertedAt, 'assertedAt'), reasonCode = clean(input.reasonCode, 'reasonCode', 80), reason = rationale(input.reason);
    const value = {
      valueKind: clean(input.valueKind, 'valueKind', 20), valueRef: typedValue(String(input.valueKind || '').toUpperCase(), input.valueRef),
      valueVersion: clean(input.valueVersion, 'valueVersion', 40),
      identifierTypeRef: input.identifierTypeRef ? cleanOpaqueRef(input.identifierTypeRef, 'identifierTypeRef') : null,
      identifierTypeVersion: input.identifierTypeVersion ? clean(input.identifierTypeVersion, 'identifierTypeVersion', 40) : null,
    };
    if (!VALUES.has(value.valueKind)) throw new TypeError('Unsupported claim value kind.');
    return idempotent('CLAIM_CORRECT', input.requestRef, { claim, expected, ...value, at, principal, reasonCode, reason }, () => {
      const current = db.prepare('SELECT current_version AS currentVersion FROM erp_identity_claims WHERE system_ref=? AND claim_ref=?').get(system, claim);
      if (!current) fail('IDENTITY_CLAIM_NOT_FOUND', 'Identity claim not found.', 404);
      if (Number(current.currentVersion) !== expected) fail('IDENTITY_CLAIM_VERSION_CONFLICT', 'Identity claim changed; reload before correcting it.');
      const prior = claimVersion(claim, expected), next = expected + 1;
      resolveTyped({ ...prior, ...value }, at);
      const recorded = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_claim_versions (claim_ref,version,system_ref,subject_kind,subject_ref,predicate_ref,predicate_version,value_kind,value_ref,value_version,identifier_type_ref,identifier_type_version,origin,asserting_principal_ref,asserted_at,recorded_at,reason_code,reason,supersedes_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(claim,next,system,prior.subjectKind,prior.subjectRef,prior.predicateRef,prior.predicateVersion,value.valueKind,value.valueRef,value.valueVersion,value.identifierTypeRef,value.identifierTypeVersion,prior.origin,principal,at,recorded,reasonCode,reason,expected);
      db.prepare('UPDATE erp_identity_claims SET current_version=? WHERE system_ref=? AND claim_ref=? AND current_version=?').run(next,system,claim,expected);
      audit(input.actor, 'erp.identity.claim.corrected', 'identity_claim', claim, { systemRef: system, priorVersion: expected, currentVersion: next, actorPrincipalRef: principal, reasonCode });
      return { resultRef: claim + '#' + next, value: { claimRef: claim, version: next, recordedAt: recorded } };
    }, (key) => {
      const [resolvedClaim, version] = key.split('#'), row = claimVersion(resolvedClaim, Number(version));
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior correction result is unavailable.', 503);
      return { claimRef: resolvedClaim, version: Number(row.version), recordedAt: row.recordedAt };
    });
  }

  function registerEvidence(input = {}) {
    const kind = String(input.evidenceKind || '').toUpperCase(), method = String(input.acquisitionMethod || '').toUpperCase();
    if (!EVIDENCE_KINDS.has(kind) || !METHODS.has(method)) throw new TypeError('Unsupported evidence kind or acquisition method.');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.evidence.register', system);
    const acquiredBy = clean(input.acquiredByPrincipalRef, 'acquiredByPrincipalRef');
    if (acquiredBy !== principal) fail('IDENTITY_ACQUISITION_ACTOR_MISMATCH', 'The authenticated acquiring actor must match the recorded acquisition principal.', 403);
    const authorityRef = input.sourceAuthorityRef ? cleanOpaqueRef(input.sourceAuthorityRef, 'sourceAuthorityRef') : null;
    const authorityVersion = input.sourceAuthorityVersion ? clean(input.sourceAuthorityVersion, 'sourceAuthorityVersion', 40) : null;
    const channelRef = input.verificationChannelRef ? cleanOpaqueRef(input.verificationChannelRef, 'verificationChannelRef') : null;
    const channelVersion = input.channelVersion ? clean(input.channelVersion, 'channelVersion', 40) : null;
    if ((authorityRef === null) !== (authorityVersion === null) || (channelRef === null) !== (channelVersion === null)) throw new TypeError('Authority/channel refs must be paired with exact versions.');
    const acquired = time(input.acquiredAt, 'acquiredAt');
    const issued = time(input.sourceIssuedAt, 'sourceIssuedAt', true), validFrom = time(input.sourceValidFrom, 'sourceValidFrom', true), validTo = time(input.sourceValidTo, 'sourceValidTo', true);
    if (validFrom && validTo && validTo <= validFrom) throw new TypeError('sourceValidTo must be later than sourceValidFrom.');

    const digestAlgorithm = input.digestAlgorithm ? String(input.digestAlgorithm).toLowerCase() : null;
    const contentDigest = input.contentDigest ? String(input.contentDigest).toLowerCase() : null;
    if ((digestAlgorithm === null) !== (contentDigest === null) || (digestAlgorithm && !['sha256','sha512'].includes(digestAlgorithm)) ||
        (contentDigest && !new RegExp('^[a-f0-9]{' + (digestAlgorithm === 'sha256' ? 64 : 128) + '}$').test(contentDigest))) throw new TypeError('Only an optional SHA-256/SHA-512 content-digest pair is accepted.');
    const data = {
      evidenceKind: kind, sourceRecordRef: cleanOpaqueRef(input.sourceRecordRef, 'sourceRecordRef'),
      sourceAuthorityRef: authorityRef, sourceAuthorityVersion: authorityVersion,
      verificationChannelRef: channelRef, channelVersion, acquisitionMethod: method,
      acquiredByPrincipalRef: acquiredBy, submitterPrincipalRef: input.submitterPrincipalRef ? clean(input.submitterPrincipalRef, 'submitterPrincipalRef') : null,
      acquiredAt: acquired, sourceIssuedAt: issued, sourceValidFrom: validFrom, sourceValidTo: validTo,
      digestAlgorithm, contentDigest, actorPrincipalRef: principal,
      reasonCode: clean(input.reasonCode, 'reasonCode', 80), reason: rationale(input.reason),
    };
    return idempotent('EVIDENCE_REGISTER', input.requestRef, data, () => {
      if (['OFFICIAL_PORTAL_RETRIEVAL','OFFICIAL_API_RETRIEVAL','DIRECT_AUTHORITY_CONFIRMATION'].includes(method)) {
        if (!authorityRef || !channelRef) fail('IDENTITY_SOURCE_AUTHORITY_REQUIRED', 'Independent source acquisition requires exact authority and permitted channel references.');
        const authorityResult = resolved(adapter(resolveAuthority, '#627 authority')({ systemRef: system, authorityRef, authorityVersion, effectiveAt: acquired }), { systemRef: system, authorityRef, authorityVersion }, '#627 authority');
        const channelResult = resolved(adapter(resolveVerificationChannel, '#627 channel')({ systemRef: system, verificationChannelRef: channelRef, channelVersion, authorityRef, authorityVersion, effectiveAt: acquired }), { systemRef: system, verificationChannelRef: channelRef, channelVersion, authorityRef, authorityVersion }, '#627 channel');
        effective(authorityResult, acquired, '#627 authority'); effective(channelResult, acquired, '#627 channel');
      }
      const evidence = newRef('ied'), recorded = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_evidence_documents (evidence_document_ref,system_ref,evidence_kind,source_record_ref,source_authority_ref,source_authority_version,verification_channel_ref,channel_version,acquisition_method,acquired_by_principal_ref,submitter_principal_ref,acquired_at,source_issued_at,source_valid_from,source_valid_to,digest_algorithm,content_digest,recorded_at,reason_code,reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(evidence,system,kind,data.sourceRecordRef,authorityRef,authorityVersion,channelRef,channelVersion,method,acquiredBy,data.submitterPrincipalRef,acquired,issued,validFrom,validTo,digestAlgorithm,contentDigest,recorded,data.reasonCode,data.reason);
      audit(input.actor, 'erp.identity.evidence.registered', 'identity_evidence_document', evidence, {
        systemRef: system, evidenceKind: kind, sourceAuthorityRef: authorityRef, sourceAuthorityVersion: authorityVersion,
        verificationChannelRef: channelRef, channelVersion, acquisitionMethod: method, acquiredByPrincipalRef: acquiredBy,
        submitterPrincipalRef: data.submitterPrincipalRef, hasContentDigest: Boolean(contentDigest), reasonCode: data.reasonCode,
      });
      return { resultRef: evidence, value: { evidenceDocumentRef: evidence, recordedAt: recorded } };
    }, (key) => {
      const row = db.prepare('SELECT evidence_document_ref AS evidenceDocumentRef,recorded_at AS recordedAt FROM erp_identity_evidence_documents WHERE system_ref=? AND evidence_document_ref=?').get(system,key);
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior evidence result is unavailable.', 503);
      return row;
    });
  }

  function linkEvidence(input = {}) {
    const claim = clean(input.claimRef, 'claimRef'), version = Number(input.claimVersion);
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('A positive claimVersion is required.');
    const evidence = clean(input.evidenceDocumentRef, 'evidenceDocumentRef'), role = clean(input.evidenceRoleRef, 'evidenceRoleRef');
    const roleVersion = clean(input.evidenceRoleVersion || '1', 'evidenceRoleVersion', 40);
    if (!ROLES.has(role)) throw new TypeError('Unsupported #630 evidence role.');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.evidence.link', system);
    const reasonCode = clean(input.reasonCode, 'reasonCode', 80), reason = rationale(input.reason);
    const data = { claim, version, evidence, role, roleVersion, principal, reasonCode, reason };
    return idempotent('EVIDENCE_LINK', input.requestRef, data, () => {
      if (!claimVersion(claim, version)) fail('IDENTITY_CLAIM_NOT_FOUND', 'Identity claim version not found.', 404);
      if (!db.prepare('SELECT 1 FROM erp_identity_evidence_documents WHERE system_ref=? AND evidence_document_ref=?').get(system,evidence)) fail('IDENTITY_EVIDENCE_NOT_FOUND', 'Evidence document not found.', 404);
      const link = newRef('iel'), linked = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_claim_evidence_links (evidence_link_ref,system_ref,claim_ref,claim_version,evidence_document_ref,evidence_version,evidence_role_ref,evidence_role_version,linked_by_principal_ref,linked_at,reason_code,reason) VALUES (?,?,?,?,?,1,?,?,?,?,?,?)')
        .run(link,system,claim,version,evidence,role,roleVersion,principal,linked,reasonCode,reason);
      audit(input.actor, 'erp.identity.evidence.linked', 'identity_claim', claim, { systemRef: system, claimVersion: version, evidenceDocumentRef: evidence, evidenceRoleRef: role, evidenceRoleVersion: roleVersion, actorPrincipalRef: principal, reasonCode });
      return { resultRef: link, value: { evidenceLinkRef: link, claimRef: claim, claimVersion: version, evidenceDocumentRef: evidence, evidenceRoleRef: role, evidenceRoleVersion: roleVersion } };
    }, (key) => {
      const row = db.prepare('SELECT evidence_link_ref AS evidenceLinkRef FROM erp_identity_claim_evidence_links WHERE system_ref=? AND evidence_link_ref=?').get(system,key);
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior evidence link result is unavailable.', 503);
      return { ...row, claimRef: claim, claimVersion: version, evidenceDocumentRef: evidence, evidenceRoleRef: role, evidenceRoleVersion: roleVersion };
    });
  }

  function createVerificationDecision(input = {}) {
    const claim = clean(input.claimRef, 'claimRef'), version = Number(input.claimVersion);
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('A positive claimVersion is required.');
    const finding = String(input.finding || '').toUpperCase();
    const method = String(input.assessmentMethod || '').toUpperCase();
    if (!FINDINGS.has(finding) || !ASSESSMENTS.has(method)) throw new TypeError('Unsupported verification finding or assessment method.');
    if (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.length === 0) fail('IDENTITY_DECISION_EVIDENCE_REQUIRED', 'A decision must bind a non-empty exact evidence set.');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.verification.decide', system);
    const from = time(input.effectiveFrom, 'effectiveFrom'), to = time(input.effectiveTo, 'effectiveTo', true);
    if (to && to <= from) throw new TypeError('effectiveTo must be later than effectiveFrom.');
    const profileRef = cleanOpaqueRef(input.jurisdictionProfileRef, 'jurisdictionProfileRef');
    const profileVer = clean(input.profileVersion, 'profileVersion', 40);
    const authorityRef = cleanOpaqueRef(input.authorityRef, 'authorityRef');
    const authorityVer = clean(input.authorityVersion, 'authorityVersion', 40);
    const channelRef = cleanOpaqueRef(input.verificationChannelRef, 'verificationChannelRef');
    const channelVer = clean(input.channelVersion, 'channelVersion', 40);
    const ruleRef = cleanOpaqueRef(input.verifierEligibilityRuleRef, 'verifierEligibilityRuleRef');
    const ruleVer = clean(input.verifierRuleVersion, 'verifierRuleVersion', 40);
    const legalFormRef = input.legalFormRef ? cleanOpaqueRef(input.legalFormRef, 'legalFormRef') : null;
    const legalFormVer = input.legalFormVersion ? clean(input.legalFormVersion, 'legalFormVersion', 40) : null;
    if ((legalFormRef === null) !== (legalFormVer === null)) throw new TypeError('Legal-form reference and version must be paired.');
    const reasonCode = clean(input.reasonCode, 'reasonCode', 80);
    const reason = rationale(input.reason);
    const evidence = [];
    const seen = new Set();
    for (const item of input.evidenceRefs) {
      const evidenceDocumentRef = clean(item?.evidenceDocumentRef, 'evidenceDocumentRef');
      const evidenceRoleRef = clean(item?.evidenceRoleRef, 'evidenceRoleRef');
      const evidenceRoleVersion = clean(item?.evidenceRoleVersion, 'evidenceRoleVersion', 40);
      if (!ROLES.has(evidenceRoleRef)) throw new TypeError('Unsupported #630 evidence role.');
      const key = evidenceDocumentRef + '|' + evidenceRoleRef + '|' + evidenceRoleVersion;
      if (seen.has(key)) throw new TypeError('Duplicate evidence reference in decision set.');
      seen.add(key);
      evidence.push({ evidenceDocumentRef, evidenceRoleRef, evidenceRoleVersion });
    }
    const assurance = method === 'DOCUMENT_REVIEW' ? 'DOCUMENT_REVIEWED' : 'INDEPENDENTLY_AUTHORITY_CONFIRMED';
    const supersedes = input.supersedesDecisionRef ? clean(input.supersedesDecisionRef, 'supersedesDecisionRef') : null;
    const payload = {
      claim, version, evidence, finding, method, assurance, profileRef, profileVer,
      authorityRef, authorityVer, channelRef, channelVer, ruleRef, ruleVer,
      principal, from, to, legalFormRef, legalFormVer, supersedes, reasonCode, reason,
    };
    const readDecision = (key) => {
      const row = db.prepare('SELECT decision_ref AS verificationDecisionRef,claim_ref AS claimRef,claim_version AS claimVersion,finding,assurance_level AS assuranceLevel,recorded_at AS recordedAt FROM erp_identity_verification_decisions WHERE system_ref=? AND decision_ref=?')
        .get(system, key);
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior decision result is unavailable.', 503);
      return { ...row, claimVersion: Number(row.claimVersion) };
    };
    const prior = existingIdempotent('DECISION_CREATE', input.requestRef, payload, readDecision);
    if (prior) return prior;

    const claimRecord = db.prepare('SELECT current_version AS currentVersion FROM erp_identity_claims WHERE system_ref=? AND claim_ref=?')
      .get(system, claim);
    if (!claimRecord) fail('IDENTITY_CLAIM_NOT_FOUND', 'Identity claim not found.', 404);
    if (Number(claimRecord.currentVersion) !== version) fail('IDENTITY_CLAIM_VERSION_STALE', 'A decision cannot be created for a superseded claim version.');
    const claimRow = claimVersion(claim, version);
    const claimLifecycle = db.prepare("SELECT event_type AS eventType,affected_purpose AS affectedPurpose FROM erp_identity_lifecycle_events WHERE system_ref=? AND target_kind='CLAIM' AND target_ref=? AND affected_purpose IN ('IDENTITY_REVIEW','LEGAL_ENTITY_OWNER_ASSIGNMENT') AND effective_at<=? ORDER BY effective_at,recorded_at,rowid")
      .all(system, claim, from);
    if (claimLifecycle.some((e) => ['WITHDRAWN','SUPERSEDED','INVALIDATED'].includes(e.eventType))) fail('IDENTITY_CLAIM_NOT_RELIABLE', 'A withdrawn, superseded or invalidated claim cannot receive a new decision.');
    if (hasOpenDispute(claimLifecycle)) fail('IDENTITY_CLAIM_DISPUTED', 'A claim with an unresolved dispute cannot receive a new decision.');

    const ctx = { systemRef: system, effectiveAt: from };
    const profile = resolved(adapter(resolveJurisdictionProfile, '#627 jurisdiction profile')({
      ...ctx, jurisdictionProfileRef: profileRef, profileVersion: profileVer,
      legalFormRef, legalFormVersion: legalFormVer,
    }), { systemRef: system, jurisdictionProfileRef: profileRef, profileVersion: profileVer, legalFormRef: legalFormRef || undefined, legalFormVersion: legalFormVer || undefined }, '#627 profile');
    const authority = resolved(adapter(resolveAuthority, '#627 authority')({
      ...ctx, authorityRef, authorityVersion: authorityVer,
      jurisdictionProfileRef: profileRef, profileVersion: profileVer,
    }), { systemRef: system, authorityRef, authorityVersion: authorityVer, jurisdictionProfileRef: profileRef, profileVersion: profileVer }, '#627 authority');
    const channel = resolved(adapter(resolveVerificationChannel, '#627 channel')({
      ...ctx, verificationChannelRef: channelRef, channelVersion: channelVer,
      authorityRef, authorityVersion: authorityVer,
      jurisdictionProfileRef: profileRef, profileVersion: profileVer,
    }), { systemRef: system, verificationChannelRef: channelRef, channelVersion: channelVer,
      authorityRef, authorityVersion: authorityVer, jurisdictionProfileRef: profileRef, profileVersion: profileVer }, '#627 channel');
    const eligibility = resolved(adapter(resolveVerifierEligibility, '#627 verifier eligibility')({
      ...ctx, verifierPrincipalRef: principal, verifierEligibilityRuleRef: ruleRef,
      verifierRuleVersion: ruleVer, jurisdictionProfileRef: profileRef, profileVersion: profileVer,
      authorityRef, authorityVersion: authorityVer, verificationChannelRef: channelRef,
      channelVersion: channelVer, predicateRef: claimRow.predicateRef,
      predicateVersion: claimRow.predicateVersion,
    }), { systemRef: system, verifierPrincipalRef: principal,
      verifierEligibilityRuleRef: ruleRef, verifierRuleVersion: ruleVer,
      jurisdictionProfileRef: profileRef, profileVersion: profileVer, authorityRef, authorityVersion: authorityVer,
      verificationChannelRef: channelRef, channelVersion: channelVer }, '#627 verifier eligibility');
    if (eligibility.eligible !== true) fail('IDENTITY_VERIFIER_NOT_ELIGIBLE', 'The authoritative verifier-eligibility rule does not qualify this principal.', 403);
    for (const [result, name] of [[profile,'#627 profile'],[authority,'#627 authority'],[channel,'#627 channel'],[eligibility,'#627 verifier eligibility']]) {
      effective(result, from, name);
    }
    if (eligibility.makerVerifierMustDiffer === true && principal === claimRow.assertingPrincipalRef) {
      fail('IDENTITY_VERIFIER_MAKER_CONFLICT', 'The verifier must be independent from the claim asserting actor.', 403);
    }

    for (const item of evidence) {
      const evidenceRef = item.evidenceDocumentRef;
      const link = db.prepare('SELECT d.source_authority_ref AS sourceAuthorityRef,d.source_authority_version AS sourceAuthorityVersion,d.verification_channel_ref AS verificationChannelRef,d.channel_version AS channelVersion,d.source_valid_from AS sourceValidFrom,d.source_valid_to AS sourceValidTo FROM erp_identity_claim_evidence_links l JOIN erp_identity_evidence_documents d ON d.system_ref=l.system_ref AND d.evidence_document_ref=l.evidence_document_ref WHERE l.system_ref=? AND l.claim_ref=? AND l.claim_version=? AND l.evidence_document_ref=? AND l.evidence_role_ref=? AND l.evidence_role_version=?')
        .get(system, claim, version, evidenceRef, item.evidenceRoleRef, item.evidenceRoleVersion);
      if (!link) fail('IDENTITY_DECISION_EVIDENCE_MISMATCH', 'The exact evidence set contains an unlinked, wrong-system or wrong-claim reference.');
      if ((link.sourceValidFrom && from < link.sourceValidFrom) || (link.sourceValidTo && from >= link.sourceValidTo)) {
        fail('IDENTITY_EVIDENCE_OUTSIDE_VALIDITY', 'An evidence source is not valid at the decision effective time.');
      }
      const evidenceLifecycle = db.prepare("SELECT event_type AS eventType,affected_purpose AS affectedPurpose FROM erp_identity_lifecycle_events WHERE system_ref=? AND target_kind='EVIDENCE' AND target_ref=? AND affected_purpose IN ('IDENTITY_REVIEW','LEGAL_ENTITY_OWNER_ASSIGNMENT') AND effective_at<=? ORDER BY effective_at,recorded_at,rowid")
        .all(system, evidenceRef, from);
      if (evidenceLifecycle.some((e) => ['INVALIDATED','REVOKED','EXPIRED'].includes(e.eventType))) {
        fail('IDENTITY_EVIDENCE_NOT_CURRENT', 'The evidence set contains an invalidated, revoked or expired source.');
      }
      if (hasOpenDispute(evidenceLifecycle)) fail('IDENTITY_EVIDENCE_DISPUTED', 'Disputed evidence cannot support a new decision until the dispute is resolved.');
      if (method === 'INDEPENDENT_AUTHORITY_CONFIRMATION' &&
          (link.sourceAuthorityRef !== authorityRef || link.sourceAuthorityVersion !== authorityVer ||
           link.verificationChannelRef !== channelRef || link.channelVersion !== channelVer)) {
        fail('IDENTITY_EVIDENCE_SOURCE_CONTEXT_MISMATCH', 'Independent confirmation requires evidence from the exact decision authority and channel.');
      }
    }
    const supports = evidence.some((e) => e.evidenceRoleRef.endsWith(':SUPPORTS'));
    const contradicts = evidence.some((e) => e.evidenceRoleRef.endsWith(':CONTRADICTS'));
    if (finding === 'SUPPORTED' && (!supports || contradicts)) {
      fail('IDENTITY_DECISION_FINDING_EVIDENCE_CONFLICT', 'SUPPORTED requires supporting evidence and no unresolved contradicting evidence.');
    }

    return idempotent('DECISION_CREATE', input.requestRef, payload, () => {
      const current = db.prepare('SELECT decision_ref AS decisionRef,version FROM erp_identity_current_decisions WHERE system_ref=? AND claim_ref=? AND claim_version=?')
        .get(system, claim, version);
      if ((current?.decisionRef || null) !== supersedes) {
        fail('IDENTITY_DECISION_VERSION_CONFLICT', 'The current decision changed; explicitly supersede it.');
      }
      const decision = newRef('ivd'), recorded = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_verification_decisions (decision_ref,system_ref,claim_ref,claim_version,finding,assessment_method,assurance_level,jurisdiction_profile_ref,profile_version,legal_form_ref,legal_form_version,authority_ref,authority_version,verification_channel_ref,channel_version,verifier_eligibility_rule_ref,verifier_rule_version,verifier_principal_ref,rationale_code,rationale,effective_from,effective_to,recorded_at,supersedes_decision_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(decision,system,claim,version,finding,method,assurance,profileRef,profileVer,legalFormRef,legalFormVer,authorityRef,authorityVer,channelRef,channelVer,ruleRef,ruleVer,principal,reasonCode,reason,from,to,recorded,supersedes);
      const addEvidence = db.prepare('INSERT INTO erp_identity_decision_evidence (decision_ref,system_ref,claim_ref,claim_version,evidence_document_ref,evidence_version,evidence_role_ref,evidence_role_version) VALUES (?,?,?,?,?,1,?,?)');
      for (const item of evidence) {
        addEvidence.run(decision,system,claim,version,item.evidenceDocumentRef,item.evidenceRoleRef,item.evidenceRoleVersion);
      }
      if (current) {
        db.prepare('UPDATE erp_identity_current_decisions SET decision_ref=?,version=version+1,updated_at=? WHERE system_ref=? AND claim_ref=? AND claim_version=? AND version=?')
          .run(decision,recorded,system,claim,version,Number(current.version));
        db.prepare("INSERT INTO erp_identity_lifecycle_events (event_ref,system_ref,target_kind,target_ref,event_type,affected_purpose,effective_at,recorded_at,actor_principal_ref,reason_code,reason,correlation_ref) VALUES (?,?,'DECISION',?,'SUPERSEDED','IDENTITY_REVIEW',?,?,?,?,?,?)")
          .run(newRef('ile'),system,current.decisionRef,from,recorded,principal,reasonCode,reason,clean(input.requestRef,'requestRef'));
      } else {
        db.prepare('INSERT INTO erp_identity_current_decisions (system_ref,claim_ref,claim_version,decision_ref,version,updated_at) VALUES (?,?,?,?,1,?)')
          .run(system,claim,version,decision,recorded);
      }
      audit(input.actor, 'erp.identity.verification.decision.created', 'identity_verification_decision', decision, {
        systemRef: system,claimRef: claim,claimVersion: version,finding,assessmentMethod: method,
        assuranceLevel: assurance,evidenceRefs: evidence,verifierPrincipalRef: principal,
        jurisdictionProfileRef: profileRef,profileVersion: profileVer,authorityRef,authorityVersion: authorityVer,
        verificationChannelRef: channelRef,channelVersion: channelVer,verifierEligibilityRuleRef: ruleRef,
        verifierRuleVersion: ruleVer,effectiveFrom: from,effectiveTo: to,
        supersedesDecisionRef: supersedes,reasonCode,
      });
      return { resultRef: decision, value: { verificationDecisionRef: decision,claimRef: claim,claimVersion: version,finding,assuranceLevel: assurance,recordedAt: recorded } };
    }, readDecision);
  }

  function recordLifecycleEvent(input = {}) {
    const kind = String(input.targetKind || '').toUpperCase(), event = String(input.eventType || '').toUpperCase();
    const target = clean(input.targetRef, 'targetRef'), purpose = clean(input.affectedPurpose || 'IDENTITY_REVIEW', 'affectedPurpose', 80);
    const allowed = {
      CLAIM: new Set(['WITHDRAWN','SUPERSEDED','INVALIDATED','DISPUTE_OPENED','DISPUTE_RESOLVED']),
      EVIDENCE: new Set(['INVALIDATED','REVOKED','EXPIRED','DISPUTE_OPENED','DISPUTE_RESOLVED']),
      DECISION: new Set(['REVOKED','EXPIRED','SUPERSEDED','DISPUTE_OPENED','DISPUTE_RESOLVED']),
    };
    if (!allowed[kind]?.has(event) || !PURPOSES.has(purpose)) throw new TypeError('Unsupported lifecycle target, event or purpose.');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.lifecycle.manage', system);
    const at = time(input.effectiveAt, 'effectiveAt'), reasonCode = clean(input.reasonCode, 'reasonCode', 80), reason = rationale(input.reason);
    const correlation = clean(input.correlationRef, 'correlationRef');
    const payload = { kind,target,event,purpose,principal,at,reasonCode,reason,correlation };
    return idempotent('LIFECYCLE_EVENT', correlation, payload, () => {
      const exists = kind === 'CLAIM'
        ? db.prepare('SELECT 1 FROM erp_identity_claims WHERE system_ref=? AND claim_ref=?').get(system,target)
        : kind === 'EVIDENCE'
          ? db.prepare('SELECT 1 FROM erp_identity_evidence_documents WHERE system_ref=? AND evidence_document_ref=?').get(system,target)
          : db.prepare('SELECT 1 FROM erp_identity_verification_decisions WHERE system_ref=? AND decision_ref=?').get(system,target);
      if (!exists) fail('IDENTITY_LIFECYCLE_TARGET_NOT_FOUND', 'Identity lifecycle target not found.', 404);
      const events = db.prepare('SELECT event_type AS eventType,actor_principal_ref AS actorPrincipalRef FROM erp_identity_lifecycle_events WHERE system_ref=? AND target_kind=? AND target_ref=? AND affected_purpose=? AND effective_at<=? ORDER BY effective_at,recorded_at,rowid')
        .all(system,kind,target,purpose,at);
      const open = events.reduce((state,e) => e.eventType === 'DISPUTE_OPENED' ? true : e.eventType === 'DISPUTE_RESOLVED' ? false : state,false);
      if (event === 'DISPUTE_OPENED' && open) fail('IDENTITY_DISPUTE_ALREADY_OPEN', 'A dispute is already open.');
      if (event === 'DISPUTE_RESOLVED' && !open) fail('IDENTITY_DISPUTE_NOT_OPEN', 'No open dispute exists.');
      if (event === 'DISPUTE_RESOLVED') {
        const opener = [...events].reverse().find((item) => item.eventType === 'DISPUTE_OPENED');
        if (opener?.actorPrincipalRef === principal) fail('IDENTITY_DISPUTE_RESOLVER_NOT_INDEPENDENT', 'A dispute must be resolved by a principal independent from its opener.', 403);
      }
      if (['REVOKED','EXPIRED','INVALIDATED','WITHDRAWN'].includes(event) && events.some((e) => e.eventType === event)) fail('IDENTITY_LIFECYCLE_EVENT_DUPLICATE', 'This lifecycle event already exists.');
      const eventRef = newRef('ile'), recorded = new Date().toISOString();
      db.prepare('INSERT INTO erp_identity_lifecycle_events (event_ref,system_ref,target_kind,target_ref,event_type,affected_purpose,effective_at,recorded_at,actor_principal_ref,reason_code,reason,correlation_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(eventRef,system,kind,target,event,purpose,at,recorded,principal,reasonCode,reason,correlation);
      audit(input.actor, 'erp.identity.lifecycle.recorded', 'identity_lifecycle_event', eventRef, {
        systemRef: system,targetKind: kind,targetRef: target,eventType: event,affectedPurpose: purpose,
        effectiveAt: at,actorPrincipalRef: principal,reasonCode,correlationRef: correlation,
      });
      return { resultRef: eventRef, value: { eventRef,targetKind: kind,targetRef: target,eventType: event,effectiveAt: at,recordedAt: recorded } };
    }, (key) => {
      const row = db.prepare('SELECT event_ref AS eventRef,target_kind AS targetKind,target_ref AS targetRef,event_type AS eventType,effective_at AS effectiveAt,recorded_at AS recordedAt FROM erp_identity_lifecycle_events WHERE system_ref=? AND event_ref=?').get(system,key);
      if (!row) fail('IDENTITY_IDEMPOTENCY_RESULT_MISSING', 'The prior lifecycle event result is unavailable.', 503);
      return row;
    });
  }

  function getCurrentDecisionInternal(input = {}) {
    const claim = clean(input.claimRef, 'claimRef'), decisionRef = clean(input.verificationDecisionRef, 'verificationDecisionRef');
    const purpose = clean(input.purpose || 'IDENTITY_REVIEW', 'purpose', 80);
    if (!PURPOSES.has(purpose)) throw new TypeError('Unsupported resolver purpose.');
    const at = time(input.effectiveAt, 'effectiveAt');
    const principal = assertActor(input.actor, input.actorPrincipalRef, 'identity.verification.resolve', system);
    const row = db.prepare('SELECT d.*,c.current_version AS currentClaimVersion,p.decision_ref AS currentDecisionRef FROM erp_identity_verification_decisions d JOIN erp_identity_claims c ON c.system_ref=d.system_ref AND c.claim_ref=d.claim_ref JOIN erp_identity_current_decisions p ON p.system_ref=d.system_ref AND p.claim_ref=d.claim_ref AND p.claim_version=d.claim_version WHERE d.system_ref=? AND d.claim_ref=? AND d.decision_ref=?')
      .get(system,claim,decisionRef);
    if (!row || Number(row.currentClaimVersion) !== Number(row.claim_version) || row.currentDecisionRef !== decisionRef) {
      fail('IDENTITY_DECISION_NOT_CURRENT', 'The exact claim or verification decision is missing, stale or superseded.');
    }
    if (row.finding !== 'SUPPORTED') fail('IDENTITY_DECISION_NOT_SUPPORTED', 'Only a current SUPPORTED decision can satisfy this resolver.');
    if (at < row.effective_from || (row.effective_to && at >= row.effective_to)) fail('IDENTITY_DECISION_OUTSIDE_VALIDITY', 'The decision is not effective at the requested business time.');
    const lifecycle = db.prepare('SELECT target_kind AS targetKind,target_ref AS targetRef,event_type AS eventType,affected_purpose AS affectedPurpose FROM erp_identity_lifecycle_events WHERE system_ref=? AND affected_purpose IN (?,\'IDENTITY_REVIEW\') AND effective_at<=? AND ((target_kind=\'CLAIM\' AND target_ref=?) OR (target_kind=\'DECISION\' AND target_ref=?) OR (target_kind=\'EVIDENCE\' AND target_ref IN (SELECT evidence_document_ref FROM erp_identity_decision_evidence WHERE system_ref=? AND decision_ref=?))) ORDER BY effective_at,recorded_at,rowid')
      .all(system,purpose,at,claim,decisionRef,system,decisionRef);
    const terminal = lifecycle.find((e) =>
      (e.targetKind === 'CLAIM' && ['WITHDRAWN','SUPERSEDED','INVALIDATED'].includes(e.eventType)) ||
      (e.targetKind === 'DECISION' && ['REVOKED','EXPIRED','SUPERSEDED'].includes(e.eventType)) ||
      (e.targetKind === 'EVIDENCE' && ['INVALIDATED','REVOKED','EXPIRED'].includes(e.eventType)));
    if (terminal) fail('IDENTITY_DECISION_NOT_RELIABLE', 'The claim, decision or evidence set has a lifecycle event preventing reliance.');
    if (hasOpenDispute(lifecycle, true)) fail('IDENTITY_DECISION_DISPUTED', 'The claim, decision or evidence set is subject to an unresolved dispute.');
    const profile = resolved(adapter(resolveJurisdictionProfile, '#627 profile')({ systemRef: system,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version,legalFormRef: row.legal_form_ref,legalFormVersion: row.legal_form_version,effectiveAt: at }), { systemRef: system,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version,legalFormRef: row.legal_form_ref || undefined,legalFormVersion: row.legal_form_version || undefined }, '#627 profile');
    const authority = resolved(adapter(resolveAuthority, '#627 authority')({ systemRef: system,authorityRef: row.authority_ref,authorityVersion: row.authority_version,effectiveAt: at,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version }), { systemRef: system,authorityRef: row.authority_ref,authorityVersion: row.authority_version,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version }, '#627 authority');
    const channel = resolved(adapter(resolveVerificationChannel, '#627 channel')({ systemRef: system,verificationChannelRef: row.verification_channel_ref,channelVersion: row.channel_version,authorityRef: row.authority_ref,authorityVersion: row.authority_version,effectiveAt: at,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version }), { systemRef: system,verificationChannelRef: row.verification_channel_ref,channelVersion: row.channel_version,authorityRef: row.authority_ref,authorityVersion: row.authority_version,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version }, '#627 channel');
    const eligibility = resolved(adapter(resolveVerifierEligibility, '#627 verifier eligibility')({ systemRef: system,verifierPrincipalRef: row.verifier_principal_ref,verifierEligibilityRuleRef: row.verifier_eligibility_rule_ref,verifierRuleVersion: row.verifier_rule_version,effectiveAt: at,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version,authorityRef: row.authority_ref,authorityVersion: row.authority_version,verificationChannelRef: row.verification_channel_ref,channelVersion: row.channel_version }), { systemRef: system,verifierPrincipalRef: row.verifier_principal_ref,verifierEligibilityRuleRef: row.verifier_eligibility_rule_ref,verifierRuleVersion: row.verifier_rule_version,jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version,authorityRef: row.authority_ref,authorityVersion: row.authority_version,verificationChannelRef: row.verification_channel_ref,channelVersion: row.channel_version }, '#627 verifier eligibility');
    if (eligibility.eligible !== true) fail('IDENTITY_VERIFIER_NOT_ELIGIBLE', 'The verifier is no longer eligible at the requested business time.', 403);
    for (const [r,n] of [[profile,'#627 profile'],[authority,'#627 authority'],[channel,'#627 channel'],[eligibility,'#627 verifier eligibility']]) effective(r,at,n);
    const claimRow = claimVersion(claim,Number(row.claim_version));
    resolveTyped(claimRow,at);
    const evidenceRefs = db.prepare('SELECT de.evidence_document_ref AS evidenceDocumentRef,de.evidence_role_ref AS evidenceRoleRef,de.evidence_role_version AS evidenceRoleVersion,d.source_valid_from AS sourceValidFrom,d.source_valid_to AS sourceValidTo FROM erp_identity_decision_evidence de JOIN erp_identity_evidence_documents d ON d.system_ref=de.system_ref AND d.evidence_document_ref=de.evidence_document_ref WHERE de.system_ref=? AND de.decision_ref=? ORDER BY de.evidence_document_ref,de.evidence_role_ref')
      .all(system,decisionRef);
    if (!evidenceRefs.length) fail('IDENTITY_DECISION_EVIDENCE_REQUIRED', 'The current decision has no evidence set.');
    if (evidenceRefs.some((item) => (item.sourceValidFrom && at < item.sourceValidFrom) || (item.sourceValidTo && at >= item.sourceValidTo))) fail('IDENTITY_EVIDENCE_OUTSIDE_VALIDITY', 'The decision evidence set is not valid at the requested business time.');
    audit(input.actor, 'erp.identity.verification.resolution.allowed', 'identity_verification_decision', decisionRef, {
      systemRef: system,claimRef: claim,purpose,effectiveAt: at,actorPrincipalRef: principal,evidenceCount: evidenceRefs.length,
    });
    return {
      valid: true,systemRef: system,claimRef: claim,claimVersion: Number(row.claim_version),
      verificationDecisionRef: decisionRef,finding: row.finding,assuranceLevel: row.assurance_level,
      subjectKind: claimRow.subjectKind,subjectRef: claimRow.subjectRef,predicateRef: claimRow.predicateRef,
      predicateVersion: claimRow.predicateVersion,valueKind: claimRow.valueKind,valueRef: claimRow.valueRef,
      identifierAssignmentRef: claimRow.identifierTypeRef ? claimRow.valueRef : null,
      identifierTypeRef: claimRow.identifierTypeRef,identifierTypeVersion: claimRow.identifierTypeVersion,
      jurisdictionProfileRef: row.jurisdiction_profile_ref,profileVersion: row.profile_version,
      legalFormRef: row.legal_form_ref,legalFormVersion: row.legal_form_version,
      authorityRef: row.authority_ref,authorityVersion: row.authority_version,
      verificationChannelRef: row.verification_channel_ref,channelVersion: row.channel_version,
      verifierEligibilityRuleRef: row.verifier_eligibility_rule_ref,verifierRuleVersion: row.verifier_rule_version,
      verifierPrincipalRef: row.verifier_principal_ref,effectiveFrom: row.effective_from,effectiveTo: row.effective_to,
      evidenceRefs,
    };
  }

  function getCurrentDecision(input = {}) {
    try {
      return getCurrentDecisionInternal(input);
    } catch (error) {
      try {
        audit(input.actor, 'erp.identity.verification.resolution.denied', 'identity_verification_decision',
          String(input.verificationDecisionRef || 'unresolved'), {
            systemRef: system,
            purpose: String(input.purpose || 'IDENTITY_REVIEW'),
            actorPrincipalRef: String(input.actorPrincipalRef || 'unresolved'),
            reasonCode: String(error?.code || 'RESOLUTION_DENIED'),
          });
      } catch {
        // The resolver already failed closed; preserve that denial if audit is unavailable.
      }
      throw error;
    }
  }

  function resolveForAccountingEntity(input = {}) {
    const entity = clean(input.accountingEntityRef, 'accountingEntityRef', 80);
    const relatedEntity = input.relatedAccountingEntityRef ? clean(input.relatedAccountingEntityRef, 'relatedAccountingEntityRef', 80) : null;
    if (relatedEntity === entity) throw new TypeError('A legal entity cannot supersede itself.');
    const resolvedDecision = getCurrentDecision({
      claimRef: input.claimRef,verificationDecisionRef: input.verificationDecisionRef,
      purpose: 'LEGAL_ENTITY_OWNER_ASSIGNMENT',effectiveAt: input.effectiveAt,
      actorPrincipalRef: input.actorPrincipalRef,actor: input.actor,
    });
    if (!['LEGAL_PERSON','LEGAL_ARRANGEMENT'].includes(resolvedDecision.subjectKind)) fail('IDENTITY_BASIS_SUBJECT_KIND_INVALID', 'Legal-entity ownership requires a legal-person or legal-arrangement basis subject.');
    if (!resolvedDecision.legalFormRef || !resolvedDecision.legalFormVersion) fail('IDENTITY_BASIS_LEGAL_FORM_REQUIRED', 'Legal-entity ownership requires an exact legal-form reference and version.');
    const basisRelationship = {
      accountingEntityRef: entity,subjectKind: resolvedDecision.subjectKind,subjectRef: resolvedDecision.subjectRef,
      jurisdictionProfileRef: resolvedDecision.jurisdictionProfileRef,profileVersion: resolvedDecision.profileVersion,
      legalFormRef: resolvedDecision.legalFormRef,legalFormVersion: resolvedDecision.legalFormVersion,
      authorityRef: resolvedDecision.authorityRef,authorityVersion: resolvedDecision.authorityVersion,
      verificationChannelRef: resolvedDecision.verificationChannelRef,channelVersion: resolvedDecision.channelVersion,
      verifierEligibilityRuleRef: resolvedDecision.verifierEligibilityRuleRef,ruleVersion: resolvedDecision.verifierRuleVersion,
      identifierAssignmentRef: resolvedDecision.identifierAssignmentRef,identifierTypeRef: resolvedDecision.identifierTypeRef,
      identifierTypeVersion: resolvedDecision.identifierTypeVersion,claimRef: resolvedDecision.claimRef,
      claimVersion: String(resolvedDecision.claimVersion),verificationDecisionRef: resolvedDecision.verificationDecisionRef,
      validFrom: resolvedDecision.effectiveFrom,validTo: resolvedDecision.effectiveTo,
      actorPrincipalRef: resolvedDecision.verifierPrincipalRef,
      reason: 'Current supported identity verification decision resolved for legal-entity ownership purpose.',
    };
    const lineageRelationship = relatedEntity ? {
      predecessorAccountingEntityRef: entity,
      successorAccountingEntityRef: relatedEntity,
      relationshipTypeRef: 'urn:entry:entity-lineage:SUCCESSOR',
      relationshipTypeVersion: '1',
    } : null;
    return { valid: true,systemRef: system,claimRef: resolvedDecision.claimRef,
      verificationDecisionRef: resolvedDecision.verificationDecisionRef,accountingEntityRef: entity,
      relatedAccountingEntityRef: relatedEntity, finding: resolvedDecision.finding,
      basisRelationship,lineageRelationship,evidenceRefs: resolvedDecision.evidenceRefs };
  }

  return Object.freeze({ createClaim,correctClaim,registerEvidence,linkEvidence,createVerificationDecision,recordLifecycleEvent,getCurrentDecision,resolveForAccountingEntity });
}
