import { actorHasPermission } from '../auth/permissions.js';
import { withTransaction } from '../../../packages/shared-runtime/index.js';
import { ensureLegalEntityAdminSchemaV1 } from './legal-entity-admin-schema.js';

function cleanText(value, field, max, { required = false } = {}) {
  const text = String(value ?? '').trim();
  if (required && !text) throw new TypeError(field + ' is required.');
  if (text.length > max) throw new TypeError(field + ' must be ' + max + ' characters or fewer.');
  return text;
}

function assertActorAuthority(actor, principalRef, capability) {
  const id = Number(actor?.id);
  if (!Number.isSafeInteger(id) || id <= 0 || actor?.isDisabled !== false ||
      actor?.role === 'admin' || actor?.activeDuty !== 'operator' ||
      String(principalRef) !== 'human:' + String(id) ||
      !actorHasPermission(actor, capability)) {
    const error = new Error('The authenticated operational human principal lacks the required legal-entity governance capability.');
    error.status = 403;
    error.code = 'LEGAL_ENTITY_SERVICE_AUTHORITY_DENIED';
    throw error;
  }
}

function nextMonotonicTimestamp(previousValue) {
  const previous = Date.parse(previousValue || '') || 0;
  return new Date(Math.max(Date.now(), previous + 1)).toISOString();
}

function mapEntity(row) {
  if (!row) return null;
  return {
    accountingEntityRef: row.accountingEntityRef,
    createdAt: row.createdAt,
    displayLabel: row.displayLabel ?? null,
    description: row.description ?? '',
    metadataVersion: row.metadataVersion === null || row.metadataVersion === undefined
      ? 0 : Number(row.metadataVersion),
    metadataEventRef: row.metadataEventRef ?? null,
    metadataRecordedAt: row.metadataRecordedAt ?? null,
  };
}

export function createLegalEntityAdministrationService(db, { recordAudit, bookkeepingSystemRef } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('An ERP SQLite database connection is required.');
  }
  if (typeof recordAudit !== 'function') {
    throw new TypeError('A same-database durable ERP audit writer is required.');
  }
  const systemRef = cleanText(bookkeepingSystemRef, 'bookkeepingSystemRef', 160, { required: true });
  ensureLegalEntityAdminSchemaV1(db);

  function assertEntityAssignable(accountingEntityRef) {
    const lifecycle = db.prepare(`
      SELECT event_type AS eventType
      FROM accounting_entity_lifecycle_events
      WHERE accounting_entity_ref = ?
      ORDER BY rowid DESC LIMIT 1
    `).get(accountingEntityRef);
    if (lifecycle?.eventType === 'ARCHIVED' || lifecycle?.eventType === 'SUPERSEDED') {
      const error = new Error('Archived or superseded accounting entities cannot receive system ownership.');
      error.status = 409;
      error.code = 'ACCOUNTING_ENTITY_NOT_ACTIVE';
      throw error;
    }
  }

  function getAccountingEntity(accountingEntityRef) {
    const ref = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    return mapEntity(db.prepare(`
      SELECT e.accounting_entity_ref AS accountingEntityRef,
             e.created_at AS createdAt,
             m.display_label AS displayLabel,
             m.description AS description,
             m.version AS metadataVersion,
             m.metadata_event_ref AS metadataEventRef,
             m.recorded_at AS metadataRecordedAt
      FROM accounting_entities e
      LEFT JOIN accounting_entity_descriptive_metadata_current m
        ON m.accounting_entity_ref = e.accounting_entity_ref
      WHERE e.accounting_entity_ref = ?
    `).get(ref));
  }

  function listAccountingEntities() {
    return db.prepare(`
      SELECT e.accounting_entity_ref AS accountingEntityRef,
             e.created_at AS createdAt,
             m.display_label AS displayLabel,
             m.description AS description,
             m.version AS metadataVersion,
             m.metadata_event_ref AS metadataEventRef,
             m.recorded_at AS metadataRecordedAt
      FROM accounting_entities e
      LEFT JOIN accounting_entity_descriptive_metadata_current m
        ON m.accounting_entity_ref = e.accounting_entity_ref
      ORDER BY e.created_at, e.accounting_entity_ref
    `).all().map(mapEntity);
  }

  function createAccountingEntity({
    displayLabel,
    description = '',
    actorPrincipalRef,
    actor,
    reason,
  } = {}) {
    const label = cleanText(displayLabel, 'displayLabel', 120, { required: true });
    const detail = cleanText(description, 'description', 2000);
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    assertActorAuthority(actor, principal, 'legal_entity.manage');
    return withTransaction(db, () => {
      const inserted = db.prepare('INSERT INTO accounting_entities DEFAULT VALUES RETURNING accounting_entity_ref, created_at')
        .get();
      db.prepare(`
        INSERT INTO accounting_entity_descriptive_metadata
          (accounting_entity_ref, display_label, description, version, actor_principal_ref, reason)
        VALUES (?, ?, ?, 1, ?, ?)
      `).run(inserted.accounting_entity_ref, label, detail, principal, rationale);
      const metadata = db.prepare(`
        SELECT metadata_event_ref FROM accounting_entity_descriptive_metadata
        WHERE accounting_entity_ref = ? AND version = 1
      `).get(inserted.accounting_entity_ref);
      recordAudit(actor, 'erp.accounting_entity.created', 'accounting_entity',
        inserted.accounting_entity_ref, {
          metadataEventRef: metadata.metadata_event_ref,
          metadataVersion: 1,
          actorPrincipalRef: principal,
          reason: rationale,
        });
      return getAccountingEntity(inserted.accounting_entity_ref);
    });
  }

  function updateDescriptiveMetadata({
    accountingEntityRef,
    displayLabel,
    description = '',
    expectedVersion,
    actorPrincipalRef,
    actor,
    reason,
  } = {}) {
    const ref = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    const label = cleanText(displayLabel, 'displayLabel', 120, { required: true });
    const detail = cleanText(description, 'description', 2000);
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    assertActorAuthority(actor, principal, 'legal_entity.manage');
    const expected = Number(expectedVersion);
    if (expectedVersion === undefined || expectedVersion === null ||
        !Number.isSafeInteger(expected) || expected < 0) {
      throw new TypeError('A non-negative expectedVersion is required.');
    }
    return withTransaction(db, () => {
      const current = db.prepare(`
        SELECT metadata_event_ref AS metadataEventRef, version
        FROM accounting_entity_descriptive_metadata_current
        WHERE accounting_entity_ref = ?
      `).get(ref);
      if (!db.prepare('SELECT 1 FROM accounting_entities WHERE accounting_entity_ref = ?').get(ref)) {
        const error = new Error('Accounting entity not found.');
        error.status = 404;
        error.code = 'ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      if (!current || Number(current.version) !== expected) {
        const error = new Error('Entity descriptive metadata changed; reload before retrying.');
        error.status = 409;
        error.code = 'ENTITY_METADATA_VERSION_CONFLICT';
        throw error;
      }
      const nextVersion = Number(current.version) + 1;
      db.prepare(`
        INSERT INTO accounting_entity_descriptive_metadata
          (accounting_entity_ref, display_label, description, version, actor_principal_ref, reason, supersedes_event_ref)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(ref, label, detail, nextVersion, principal, rationale, current.metadataEventRef);
      const metadata = db.prepare(`
        SELECT metadata_event_ref FROM accounting_entity_descriptive_metadata
        WHERE accounting_entity_ref = ? AND version = ?
      `).get(ref, nextVersion);
      recordAudit(actor, 'erp.accounting_entity.metadata.updated', 'accounting_entity', ref, {
        metadataEventRef: metadata.metadata_event_ref,
        supersedesEventRef: current.metadataEventRef,
        metadataVersion: nextVersion,
        actorPrincipalRef: principal,
        reason: rationale,
      });
      return getAccountingEntity(ref);
    });
  }

  function createOwnerProposal({
    accountingEntityRef,
    expectedOwnerVersion,
    expectedOwnerEventRef = null,
    expectedOwnerRef = null,
    effectiveAt,
    claimRef,
    verificationDecisionRef,
    actorPrincipalRef,
    actor,
    reason,
    requestId,
  } = {}) {
    const entityRef = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    const expected = Number(expectedOwnerVersion);
    if (!Number.isSafeInteger(expected) || expected < 0) throw new TypeError('A non-negative expectedOwnerVersion is required.');
    const eventRef = expected === 0 ? null : cleanText(expectedOwnerEventRef, 'expectedOwnerEventRef', 80, { required: true });
    const priorOwnerRef = expected === 0 || !expectedOwnerRef ? null : cleanText(expectedOwnerRef, 'expectedOwnerRef', 80, { required: true });
    if (expected === 0 && (expectedOwnerEventRef || expectedOwnerRef)) throw new TypeError('An initial owner proposal cannot include an existing owner binding.');
    const effective = cleanText(effectiveAt, 'effectiveAt', 40, { required: true });
    if (!Number.isFinite(Date.parse(effective))) throw new TypeError('effectiveAt must be a valid timestamp.');
    const claim = cleanText(claimRef, 'claimRef', 160, { required: true });
    const decision = cleanText(verificationDecisionRef, 'verificationDecisionRef', 160, { required: true });
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    const request = cleanText(requestId, 'requestId', 160, { required: true });
    const makerRole = cleanText(actor?.role, 'makerRole', 80, { required: true });
    const makerDuty = cleanText(actor?.activeDuty, 'makerDuty', 40, { required: true });
    const makerCapability = 'legal_entity.owner.propose';
    assertActorAuthority(actor, principal, makerCapability);
    if (makerRole === 'admin' || makerDuty !== 'operator') {
      const error = new Error('Owner proposals require an operational-duty non-admin maker.');
      error.status = 403;
      error.code = 'OWNER_PROPOSAL_AUTHORITY_INVALID';
      throw error;
    }
    return withTransaction(db, () => {
      if (!db.prepare('SELECT 1 FROM accounting_entities WHERE accounting_entity_ref = ?').get(entityRef)) {
        const error = new Error('Accounting entity not found.');
        error.status = 404;
        error.code = 'ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      assertEntityAssignable(entityRef);
      const current = db.prepare('SELECT version,owner_event_ref AS ownerEventRef,accounting_entity_ref AS ownerRef FROM bookkeeping_system_accounting_entity WHERE id = 1').get();
      const latestHistory = db.prepare(`
        SELECT owner_event_ref AS ownerEventRef,event_type AS eventType
        FROM bookkeeping_system_owner_history
        WHERE NOT EXISTS (
          SELECT 1 FROM bookkeeping_system_owner_history successor
          WHERE successor.supersedes_event_ref = bookkeeping_system_owner_history.owner_event_ref
        )
        ORDER BY rowid DESC LIMIT 1
      `).get();
      const historyCount = Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count);
      if ((!current && latestHistory && latestHistory.eventType !== 'REVOCATION') ||
          (current && (latestHistory?.ownerEventRef !== current.ownerEventRef || historyCount !== Number(current.version)))) {
        const error = new Error('System owner projection and append-only ownership history are inconsistent.');
        error.status = 409;
        error.code = 'SYSTEM_OWNER_PROJECTION_CONFLICT';
        throw error;
      }
      const currentVersion = current ? Number(current.version) : historyCount;
      const currentEventRef = current?.ownerEventRef || latestHistory?.ownerEventRef || null;
      if (latestHistory && Date.parse(effective) <= Date.parse(db.prepare('SELECT effective_at AS effectiveAt FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?').get(latestHistory.ownerEventRef).effectiveAt)) {
        const error = new Error('A new owner proposal must be effective after the latest ownership event.');
        error.status = 409;
        error.code = 'OWNER_EVENT_EFFECTIVE_TIME_CONFLICT';
        throw error;
      }
      if (currentVersion !== expected || currentEventRef !== eventRef ||
          (current?.ownerRef || null) !== priorOwnerRef) {
        const error = new Error('System ownership changed; reload before proposing an assignment.');
        error.status = 409;
        error.code = 'SYSTEM_OWNER_VERSION_CONFLICT';
        throw error;
      }
      const row = db.prepare(`
        INSERT INTO bookkeeping_system_owner_proposals
          (bookkeeping_system_ref,accounting_entity_ref,expected_owner_version,expected_owner_event_ref,expected_owner_ref,
           effective_at,claim_ref,verification_decision_ref,reason,maker_principal_ref,maker_role,maker_duty,
           maker_capability,request_id,correlation_id,idempotency_ref)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        RETURNING proposal_ref,created_at
      `).get(systemRef, entityRef, expected, eventRef, priorOwnerRef, effective, claim, decision,
        rationale, principal, makerRole, makerDuty, makerCapability, request, request, request);
      recordAudit(actor, 'erp.accounting_entity.owner.proposed', 'bookkeeping_system_owner_proposal',
        row.proposal_ref, {
          bookkeepingSystemRef: systemRef,
          priorOwnerRef: current?.ownerRef || null,
          nextOwnerRef: entityRef,
          expectedOwnerVersion: expected,
          ownershipDecisionVersion: expected + 1,
          claimRef: claim,
          verificationDecisionRef: decision,
          actorPrincipalRef: principal,
          makerRole,
          makerDuty,
          makerCapability,
          reason: rationale,
          requestId: request,
          correlationId: request,
          idempotencyRef: request,
        });
      return {
        proposalRef: row.proposal_ref,
        accountingEntityRef: entityRef,
        expectedOwnerVersion: expected,
        expectedOwnerEventRef: eventRef,
        expectedOwnerRef: priorOwnerRef,
        bookkeepingSystemRef: systemRef,
        makerRole,
        makerDuty,
        makerCapability,
        effectiveAt: effective,
        claimRef: claim,
        verificationDecisionRef: decision,
        makerPrincipalRef: principal,
        createdAt: row.created_at,
        decision: null,
      };
    });
  }

  function listOwnerProposals() {
    return db.prepare(`
      SELECT proposal_ref AS proposalRef, bookkeeping_system_ref AS bookkeepingSystemRef,
             accounting_entity_ref AS accountingEntityRef, expected_owner_version AS expectedOwnerVersion,
             expected_owner_event_ref AS expectedOwnerEventRef, expected_owner_ref AS expectedOwnerRef,
             maker_role AS makerRole, maker_duty AS makerDuty, maker_capability AS makerCapability,
             correlation_id AS correlationId, idempotency_ref AS idempotencyRef,
             effective_at AS effectiveAt, claim_ref AS claimRef,
             verification_decision_ref AS verificationDecisionRef, reason,
             maker_principal_ref AS makerPrincipalRef, request_id AS requestId,
             created_at AS createdAt, decision, checker_principal_ref AS checkerPrincipalRef,
             checker_role AS checkerRole, checker_duty AS checkerDuty,
             checker_capability AS checkerCapability, decided_at AS decidedAt,
             decision_reason AS decisionReason
      FROM bookkeeping_system_owner_proposals_current
      ORDER BY created_at DESC, proposal_ref
    `).all();
  }

  function decideOwnerProposal({
    proposalRef,
    decision: decisionType,
    actorPrincipalRef,
    actor,
    reason,
    resolveVerificationDecision = null,
    hasPostedHistory = null,
  } = {}) {
    const proposal = cleanText(proposalRef, 'proposalRef', 80, { required: true });
    const decision = String(decisionType || '').trim().toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new TypeError('decision must be APPROVED or REJECTED.');
    const checker = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    const pending = db.prepare('SELECT * FROM bookkeeping_system_owner_proposals_current WHERE proposal_ref = ?').get(proposal);
    if (!pending) {
      const error = new Error('Owner proposal not found.');
      error.status = 404;
      error.code = 'OWNER_PROPOSAL_NOT_FOUND';
      throw error;
    }
    if (pending.decision) {
      const error = new Error('Owner proposal has already been decided.');
      error.status = 409;
      error.code = 'OWNER_PROPOSAL_ALREADY_DECIDED';
      throw error;
    }
    const checkerRole = cleanText(actor?.role, 'checkerRole', 80, { required: true });
    const checkerDuty = cleanText(actor?.activeDuty, 'checkerDuty', 40, { required: true });
    const checkerCapability = 'legal_entity.owner.approve';
    assertActorAuthority(actor, checker, checkerCapability);
    if (checkerRole === 'admin' || checkerDuty !== 'operator') {
      const error = new Error('Owner proposal decisions require an operational-duty non-admin checker.');
      error.status = 403;
      error.code = 'OWNER_PROPOSAL_CHECKER_AUTHORITY_INVALID';
      throw error;
    }
    if (String(pending.maker_principal_ref) === checker) {
      const error = new Error('The proposal maker cannot approve or reject their own ownership proposal.');
      error.status = 403;
      error.code = 'OWNER_PROPOSAL_SELF_APPROVAL';
      throw error;
    }

    let verification = null;
    if (decision === 'APPROVED') {
      if (typeof resolveVerificationDecision !== 'function') {
        const error = new Error('A live #630 verification-decision resolver is unavailable; ownership approval is blocked.');
        error.status = 503;
        error.code = 'VERIFICATION_RUNTIME_UNAVAILABLE';
        throw error;
      }
      verification = resolveVerificationDecision({
        claimRef: pending.claim_ref,
        verificationDecisionRef: pending.verification_decision_ref,
        accountingEntityRef: pending.accounting_entity_ref,
        effectiveAt: pending.effective_at,
        actorPrincipalRef: checker,
        actor,
        purpose: 'LEGAL_ENTITY_OWNER_ASSIGNMENT',
      });
      if (!verification || verification.valid !== true ||
          verification.claimRef !== pending.claim_ref ||
          verification.verificationDecisionRef !== pending.verification_decision_ref ||
          verification.accountingEntityRef !== pending.accounting_entity_ref ||
          verification.finding !== 'SUPPORTED' ||
          !verification.basisRelationship ||
          !Array.isArray(verification.evidenceRefs) ||
          verification.evidenceRefs.length === 0) {
        const error = new Error('The exact claim and verification decision could not be independently resolved as current and supported.');
        error.status = 409;
        error.code = 'VERIFICATION_DECISION_NOT_ACCEPTABLE';
        throw error;
      }
    }

    return withTransaction(db, () => {
      const latest = db.prepare('SELECT * FROM bookkeeping_system_owner_proposals_current WHERE proposal_ref = ?').get(proposal);
      if (!latest || latest.decision) {
        const error = new Error('Owner proposal changed before the decision could be committed.');
        error.status = 409;
        error.code = 'OWNER_PROPOSAL_VERSION_CONFLICT';
        throw error;
      }
      if (Date.parse(latest.effective_at) > Date.now()) {
        const error = new Error('A future-effective owner proposal cannot update the current-owner projection before its effective time.');
        error.status = 409;
        error.code = 'FUTURE_OWNER_EFFECTIVE_DATE_NOT_ACTIVATABLE';
        throw error;
      }
      if (typeof hasPostedHistory !== 'function') {
        const error = new Error('Posted-history resolution is unavailable; ownership approval is blocked.');
        error.status = 503;
        error.code = 'POSTED_HISTORY_RESOLVER_UNAVAILABLE';
        throw error;
      }
      const postedHistory = hasPostedHistory();
      if (postedHistory !== false) {
        const error = new Error(postedHistory === true
          ? 'Ownership assignment or correction is blocked after posted accounting history unless a separately accepted exceptional-correction authority is supplied.'
          : 'Posted-history state is unknown; ownership approval is blocked.');
        error.status = postedHistory === true ? 409 : 503;
        error.code = postedHistory === true
          ? 'POSTED_HISTORY_OWNERSHIP_CHANGE_FORBIDDEN'
          : 'POSTED_HISTORY_RESOLVER_UNAVAILABLE';
        throw error;
      }
      const current = db.prepare('SELECT version,owner_event_ref AS ownerEventRef,accounting_entity_ref AS ownerRef FROM bookkeeping_system_accounting_entity WHERE id = 1').get();
      const latestHistory = db.prepare(`
        SELECT owner_event_ref AS ownerEventRef,event_type AS eventType
        FROM bookkeeping_system_owner_history
        WHERE NOT EXISTS (
          SELECT 1 FROM bookkeeping_system_owner_history successor
          WHERE successor.supersedes_event_ref = bookkeeping_system_owner_history.owner_event_ref
        )
        ORDER BY rowid DESC LIMIT 1
      `).get();
      const historyCount = Number(db.prepare('SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history').get().count);
      if ((!current && latestHistory && latestHistory.eventType !== 'REVOCATION') ||
          (current && (latestHistory?.ownerEventRef !== current.ownerEventRef || historyCount !== Number(current.version)))) {
        const error = new Error('System owner projection and append-only ownership history are inconsistent.');
        error.status = 409;
        error.code = 'SYSTEM_OWNER_PROJECTION_CONFLICT';
        throw error;
      }
      const currentVersion = current ? Number(current.version) : historyCount;
      const currentEventRef = current?.ownerEventRef || latestHistory?.ownerEventRef || null;
      if (latestHistory && Date.parse(latest.effective_at) <= Date.parse(db.prepare('SELECT effective_at AS effectiveAt FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?').get(latestHistory.ownerEventRef).effectiveAt)) {
        const error = new Error('A new owner event must be effective after the latest ownership event.');
        error.status = 409;
        error.code = 'OWNER_EVENT_EFFECTIVE_TIME_CONFLICT';
        throw error;
      }
      if (currentVersion !== Number(latest.expected_owner_version) ||
          currentEventRef !== (latest.expected_owner_event_ref || null) ||
          (current?.ownerRef || null) !== (latest.expected_owner_ref || null)) {
        const error = new Error('System ownership changed after this proposal was created.');
        error.status = 409;
        error.code = 'SYSTEM_OWNER_VERSION_CONFLICT';
        throw error;
      }

      let ownerEventRef = null;
      let basisRelationshipRef = null;
      if (decision === 'APPROVED') {
        assertEntityAssignable(latest.accounting_entity_ref);
        const basis = verification.basisRelationship;
        const required = [
          'subjectKind', 'subjectRef', 'jurisdictionProfileRef', 'profileVersion',
          'legalFormRef', 'legalFormVersion', 'authorityRef', 'authorityVersion',
          'verificationChannelRef', 'channelVersion', 'verifierEligibilityRuleRef',
          'ruleVersion', 'claimVersion', 'validFrom', 'actorPrincipalRef', 'reason',
        ];
        for (const key of required) {
          if (typeof basis[key] !== 'string' || !basis[key].trim()) {
            const error = new Error('Verified legal-basis resolution is incomplete.');
            error.status = 409;
            error.code = 'VERIFICATION_BASIS_INCOMPLETE';
            throw error;
          }
        }
        if (basis.claimRef !== latest.claim_ref ||
            basis.verificationDecisionRef !== latest.verification_decision_ref ||
            basis.accountingEntityRef !== latest.accounting_entity_ref) {
          const error = new Error('Verified legal-basis resolution does not match the proposal references.');
          error.status = 409;
          error.code = 'VERIFICATION_BASIS_MISMATCH';
          throw error;
        }
        db.prepare(`
          INSERT INTO accounting_entity_basis_relationships
            (accounting_entity_ref,subject_kind,subject_ref,jurisdiction_profile_ref,profile_version,
             legal_form_ref,legal_form_version,authority_ref,authority_version,verification_channel_ref,
             channel_version,verifier_eligibility_rule_ref,rule_version,identifier_assignment_ref,
             identifier_type_ref,identifier_type_version,claim_ref,claim_version,verification_decision_ref,
             valid_from,valid_to,actor_principal_ref,reason,supersedes_relationship_ref)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          basis.accountingEntityRef, basis.subjectKind, basis.subjectRef,
          basis.jurisdictionProfileRef, basis.profileVersion, basis.legalFormRef,
          basis.legalFormVersion, basis.authorityRef, basis.authorityVersion,
          basis.verificationChannelRef, basis.channelVersion, basis.verifierEligibilityRuleRef,
          basis.ruleVersion, basis.identifierAssignmentRef || null, basis.identifierTypeRef || null,
          basis.identifierTypeVersion || null, basis.claimRef, basis.claimVersion,
          basis.verificationDecisionRef, basis.validFrom, basis.validTo || null,
          basis.actorPrincipalRef, basis.reason, basis.supersedesRelationshipRef || null
        );
        basisRelationshipRef = db.prepare('SELECT basis_relationship_ref FROM accounting_entity_basis_relationships ORDER BY rowid DESC LIMIT 1').get().basis_relationship_ref;
        for (const evidence of verification.evidenceRefs) {
          if (!evidence || ['evidenceDocumentRef', 'evidenceRoleRef', 'evidenceRoleVersion']
            .some((key) => typeof evidence[key] !== 'string' || !evidence[key].trim())) {
            const error = new Error('Verified evidence-reference set is incomplete.');
            error.status = 409;
            error.code = 'VERIFICATION_EVIDENCE_REFERENCE_INCOMPLETE';
            throw error;
          }
          db.prepare(`
            INSERT INTO accounting_entity_basis_evidence_refs
              (basis_relationship_ref,evidence_document_ref,evidence_role_ref,evidence_role_version)
            VALUES (?,?,?,?)
          `).run(basisRelationshipRef, evidence.evidenceDocumentRef, evidence.evidenceRoleRef, evidence.evidenceRoleVersion);
        }
        const eventType = current ? 'CORRECTION' : 'ASSIGNMENT';
        const event = db.prepare(`
          INSERT INTO bookkeeping_system_owner_history
            (event_type,accounting_entity_ref,effective_at,recorded_at,actor_principal_ref,approver_principal_ref,
             reason,claim_ref,verification_decision_ref,supersedes_event_ref)
          VALUES (?,?,?,?,?,?,?,?,?,?)
          RETURNING owner_event_ref
        `).get(
          eventType, latest.accounting_entity_ref, latest.effective_at,
          nextMonotonicTimestamp(db.prepare('SELECT recorded_at FROM bookkeeping_system_owner_history ORDER BY rowid DESC LIMIT 1').get()?.recorded_at),
          latest.maker_principal_ref, checker, rationale,
          latest.claim_ref, latest.verification_decision_ref, currentEventRef
        );
        ownerEventRef = event.owner_event_ref;
        if (current) {
          db.prepare(`
            UPDATE bookkeeping_system_accounting_entity
            SET accounting_entity_ref = ?, owner_event_ref = ?, version = version + 1,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = 1 AND version = ?
          `).run(latest.accounting_entity_ref, event.owner_event_ref, currentVersion);
        } else {
          db.prepare(`
            INSERT INTO bookkeeping_system_accounting_entity (id,accounting_entity_ref,owner_event_ref,version)
            VALUES (1,?,?,?)
          `).run(latest.accounting_entity_ref, event.owner_event_ref, currentVersion + 1);
        }
      }

      const decisionRow = db.prepare(`
        INSERT INTO bookkeeping_system_owner_proposal_decisions
          (proposal_ref,decision,checker_principal_ref,checker_role,checker_duty,checker_capability,reason)
        VALUES (?,?,?,?,?,?,?)
        RETURNING proposal_decision_ref,decided_at
      `).get(proposal, decision, checker, checkerRole, checkerDuty, checkerCapability, rationale);
      recordAudit(actor, 'erp.accounting_entity.owner.proposal.' + decision.toLowerCase(),
        'bookkeeping_system_owner_proposal', proposal, {
          proposalDecisionRef: decisionRow.proposal_decision_ref,
          bookkeepingSystemRef: systemRef,
          priorOwnerRef: latest.expected_owner_ref || null,
          nextOwnerRef: decision === 'APPROVED' ? latest.accounting_entity_ref : null,
          ownershipDecisionVersion: Number(latest.expected_owner_version) + (decision === 'APPROVED' ? 1 : 0),
          effectiveAt: latest.effective_at,
          recordedAt: decisionRow.decided_at,
          makerPrincipalRef: latest.maker_principal_ref,
          makerRole: latest.maker_role,
          makerDuty: latest.maker_duty,
          makerCapability: latest.maker_capability,
          checkerPrincipalRef: checker,
          checkerRole,
          checkerDuty,
          checkerCapability,
          claimRef: latest.claim_ref,
          verificationDecisionRef: latest.verification_decision_ref,
          evidenceRefs: verification?.evidenceRefs?.map((item) => ({
            evidenceDocumentRef: item.evidenceDocumentRef,
            evidenceRoleRef: item.evidenceRoleRef,
            evidenceRoleVersion: item.evidenceRoleVersion,
          })) || [],
          requestId: latest.request_id,
          correlationId: latest.correlation_id,
          idempotencyRef: latest.idempotency_ref,
          decision,
          reason: rationale,
          ownerEventCreated: decision === 'APPROVED',
          ownerEventRef,
          basisRelationshipRef,
        });
      return {
        proposalRef: proposal,
        decision,
        proposalDecisionRef: decisionRow.proposal_decision_ref,
        checkerPrincipalRef: checker,
        decidedAt: decisionRow.decided_at,
      };
    });
  }

  function createLifecycleProposal({
    accountingEntityRef,
    eventType,
    relatedAccountingEntityRef = null,
    expectedLifecycleEventRef = null,
    effectiveAt,
    claimRef,
    verificationDecisionRef,
    actorPrincipalRef,
    actor,
    reason,
    requestId,
  } = {}) {
    const entityRef = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    const type = String(eventType || '').trim().toUpperCase();
    if (!['ARCHIVED', 'REACTIVATED', 'SUPERSEDED'].includes(type)) throw new TypeError('eventType must be ARCHIVED, REACTIVATED or SUPERSEDED.');
    const relatedRef = type === 'SUPERSEDED'
      ? cleanText(relatedAccountingEntityRef, 'relatedAccountingEntityRef', 80, { required: true })
      : null;
    if (type !== 'SUPERSEDED' && relatedAccountingEntityRef) throw new TypeError('Only a SUPERSEDED lifecycle proposal may name a related entity.');
    if (relatedRef === entityRef) throw new TypeError('An entity cannot supersede itself.');
    const expectedLifecycle = expectedLifecycleEventRef
      ? cleanText(expectedLifecycleEventRef, 'expectedLifecycleEventRef', 80, { required: true })
      : null;
    const effective = cleanText(effectiveAt, 'effectiveAt', 40, { required: true });
    if (!Number.isFinite(Date.parse(effective))) throw new TypeError('effectiveAt must be a valid timestamp.');
    const claim = cleanText(claimRef, 'claimRef', 160, { required: true });
    const verificationDecision = cleanText(verificationDecisionRef, 'verificationDecisionRef', 160, { required: true });
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    const request = cleanText(requestId, 'requestId', 160, { required: true });
    assertActorAuthority(actor, principal, 'legal_entity.owner.propose');
    return withTransaction(db, () => {
      if (!db.prepare('SELECT 1 FROM accounting_entities WHERE accounting_entity_ref = ?').get(entityRef)) {
        const error = new Error('Accounting entity not found.');
        error.status = 404;
        error.code = 'ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      if (relatedRef && !db.prepare('SELECT 1 FROM accounting_entities WHERE accounting_entity_ref = ?').get(relatedRef)) {
        const error = new Error('Related successor entity not found.');
        error.status = 404;
        error.code = 'RELATED_ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      const latest = db.prepare(`
        SELECT lifecycle_event_ref AS lifecycleEventRef,event_type AS eventType
        FROM accounting_entity_lifecycle_events
        WHERE accounting_entity_ref = ?
        ORDER BY rowid DESC LIMIT 1
      `).get(entityRef);
      if ((latest?.lifecycleEventRef || null) !== expectedLifecycle) {
        const error = new Error('Entity lifecycle changed; reload before proposing another transition.');
        error.status = 409;
        error.code = 'ENTITY_LIFECYCLE_VERSION_CONFLICT';
        throw error;
      }
      if ((type === 'ARCHIVED' || type === 'SUPERSEDED') &&
          (latest?.eventType === 'ARCHIVED' || latest?.eventType === 'SUPERSEDED')) {
        const error = new Error('An archived or superseded entity cannot be transitioned again without reactivation.');
        error.status = 409;
        error.code = 'ENTITY_LIFECYCLE_TRANSITION_INVALID';
        throw error;
      }
      if (type === 'REACTIVATED' && latest?.eventType !== 'ARCHIVED') {
        const error = new Error('Only an archived entity can be reactivated.');
        error.status = 409;
        error.code = 'ENTITY_LIFECYCLE_TRANSITION_INVALID';
        throw error;
      }
      if (relatedRef) assertEntityAssignable(relatedRef);
      const row = db.prepare(`
        INSERT INTO accounting_entity_lifecycle_proposals
          (bookkeeping_system_ref,accounting_entity_ref,event_type,related_accounting_entity_ref,effective_at,claim_ref,
           verification_decision_ref,expected_lifecycle_event_ref,reason,maker_principal_ref,
           maker_role,maker_duty,maker_capability,request_id,correlation_id,idempotency_ref)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        RETURNING lifecycle_proposal_ref,created_at
      `).get(systemRef, entityRef, type, relatedRef, effective, claim, verificationDecision, expectedLifecycle,
        rationale, principal, actor.role, actor.activeDuty, 'legal_entity.owner.propose', request, request, request);
      recordAudit(actor, 'erp.accounting_entity.lifecycle.proposed', 'accounting_entity_lifecycle_proposal',
        row.lifecycle_proposal_ref, {
          bookkeepingSystemRef: systemRef,
          accountingEntityRef: entityRef,
          eventType: type,
          relatedAccountingEntityRef: relatedRef,
          expectedLifecycleEventRef: expectedLifecycle,
          claimRef: claim,
          verificationDecisionRef: verificationDecision,
          makerPrincipalRef: principal,
          makerRole: actor.role,
          makerDuty: actor.activeDuty,
          makerCapability: 'legal_entity.owner.propose',
          effectiveAt: effective,
          requestId: request,
          correlationId: request,
          idempotencyRef: request,
          reason: rationale,
        });
      return {
        lifecycleProposalRef: row.lifecycle_proposal_ref,
        accountingEntityRef: entityRef,
        eventType: type,
        relatedAccountingEntityRef: relatedRef,
        effectiveAt: effective,
        claimRef: claim,
        verificationDecisionRef: verificationDecision,
        expectedLifecycleEventRef: expectedLifecycle,
        makerPrincipalRef: principal,
        createdAt: row.created_at,
      };
    });
  }

  function listLifecycleProposals() {
    return db.prepare(`
      SELECT lifecycle_proposal_ref AS lifecycleProposalRef,bookkeeping_system_ref AS bookkeepingSystemRef,
             accounting_entity_ref AS accountingEntityRef,event_type AS eventType,
             related_accounting_entity_ref AS relatedAccountingEntityRef,effective_at AS effectiveAt,
             claim_ref AS claimRef,verification_decision_ref AS verificationDecisionRef,
             expected_lifecycle_event_ref AS expectedLifecycleEventRef,reason,
             maker_principal_ref AS makerPrincipalRef,maker_role AS makerRole,maker_duty AS makerDuty,
             maker_capability AS makerCapability,request_id AS requestId,
             correlation_id AS correlationId,idempotency_ref AS idempotencyRef,
             created_at AS createdAt,decision,checker_principal_ref AS checkerPrincipalRef,
             checker_role AS checkerRole,checker_duty AS checkerDuty,
             checker_capability AS checkerCapability,decided_at AS decidedAt,
             decision_reason AS decisionReason
      FROM accounting_entity_lifecycle_proposals_current
      ORDER BY created_at DESC,lifecycle_proposal_ref
    `).all();
  }

  function decideLifecycleProposal({
    lifecycleProposalRef,
    decision: decisionType,
    actorPrincipalRef,
    actor,
    reason,
    resolveVerificationDecision = null,
    hasPostedHistory = null,
  } = {}) {
    const proposalRef = cleanText(lifecycleProposalRef, 'lifecycleProposalRef', 80, { required: true });
    const decision = String(decisionType || '').trim().toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new TypeError('decision must be APPROVED or REJECTED.');
    const checker = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    assertActorAuthority(actor, checker, 'legal_entity.owner.approve');
    const pending = db.prepare('SELECT * FROM accounting_entity_lifecycle_proposals_current WHERE lifecycle_proposal_ref = ?').get(proposalRef);
    if (!pending) {
      const error = new Error('Entity lifecycle proposal not found.');
      error.status = 404;
      error.code = 'ENTITY_LIFECYCLE_PROPOSAL_NOT_FOUND';
      throw error;
    }
    if (pending.decision) {
      const error = new Error('Entity lifecycle proposal has already been decided.');
      error.status = 409;
      error.code = 'ENTITY_LIFECYCLE_PROPOSAL_ALREADY_DECIDED';
      throw error;
    }
    if (pending.maker_principal_ref === checker) {
      const error = new Error('The lifecycle proposal maker cannot decide their own proposal.');
      error.status = 403;
      error.code = 'ENTITY_LIFECYCLE_SELF_APPROVAL';
      throw error;
    }
    let verification = null;
    if (decision === 'APPROVED') {
      if (typeof resolveVerificationDecision !== 'function') {
        const error = new Error('The #630 identity verification runtime is unavailable; lifecycle approval is blocked.');
        error.status = 503;
        error.code = 'VERIFICATION_RUNTIME_UNAVAILABLE';
        throw error;
      }
      verification = resolveVerificationDecision({
        claimRef: pending.claim_ref,
        verificationDecisionRef: pending.verification_decision_ref,
        accountingEntityRef: pending.accounting_entity_ref,
        relatedAccountingEntityRef: pending.related_accounting_entity_ref,
        effectiveAt: pending.effective_at,
        actorPrincipalRef: checker,
        actor,
        purpose: 'LEGAL_ENTITY_OWNER_ASSIGNMENT',
      });
      if (!verification || verification.valid !== true ||
          verification.claimRef !== pending.claim_ref ||
          verification.verificationDecisionRef !== pending.verification_decision_ref ||
          verification.accountingEntityRef !== pending.accounting_entity_ref ||
          (verification.relatedAccountingEntityRef ?? null) !== (pending.related_accounting_entity_ref ?? null) ||
          verification.finding !== 'SUPPORTED' ||
          !Array.isArray(verification.evidenceRefs) || verification.evidenceRefs.length === 0 ||
          verification.evidenceRefs.some((evidence) => !evidence ||
            ['evidenceDocumentRef','evidenceRoleRef','evidenceRoleVersion']
              .some((key) => typeof evidence[key] !== 'string' || !evidence[key].trim()))) {
        const error = new Error('The exact lifecycle claim and verification decision could not be independently resolved as current and supported.');
        error.status = 409;
        error.code = 'VERIFICATION_DECISION_NOT_ACCEPTABLE';
        throw error;
      }
      if (Date.parse(pending.effective_at) > Date.now()) {
        const error = new Error('Future-effective lifecycle transitions cannot be activated without a governed scheduler.');
        error.status = 409;
        error.code = 'FUTURE_LIFECYCLE_EVENT_NOT_ACTIVATABLE';
        throw error;
      }
      if (pending.event_type === 'SUPERSEDED' &&
          (!verification.lineageRelationship ||
           verification.lineageRelationship.predecessorAccountingEntityRef !== pending.accounting_entity_ref ||
           verification.lineageRelationship.successorAccountingEntityRef !== pending.related_accounting_entity_ref)) {
        const error = new Error('The verified lineage relationship does not match the supersession proposal.');
        error.status = 409;
        error.code = 'ENTITY_LINEAGE_REFERENCE_MISMATCH';
        throw error;
      }
    }
    return withTransaction(db, () => {
      const latest = db.prepare('SELECT * FROM accounting_entity_lifecycle_proposals_current WHERE lifecycle_proposal_ref = ?').get(proposalRef);
      if (!latest || latest.decision) {
        const error = new Error('Lifecycle proposal changed before the decision could be committed.');
        error.status = 409;
        error.code = 'ENTITY_LIFECYCLE_PROPOSAL_VERSION_CONFLICT';
        throw error;
      }
      const lifecycle = db.prepare(`
        SELECT lifecycle_event_ref AS lifecycleEventRef,event_type AS eventType
        FROM accounting_entity_lifecycle_events
        WHERE accounting_entity_ref = ?
        ORDER BY rowid DESC LIMIT 1
      `).get(latest.accounting_entity_ref);
      if ((lifecycle?.lifecycleEventRef || null) !== (latest.expected_lifecycle_event_ref || null)) {
        const error = new Error('Entity lifecycle changed after this proposal was created.');
        error.status = 409;
        error.code = 'ENTITY_LIFECYCLE_VERSION_CONFLICT';
        throw error;
      }
      let lifecycleEventRef = null;
      let lineageRelationshipRef = null;
      let ownerRevocationEventRef = null;
      let priorOwnerRef = null;
      let priorOwnerEventRef = null;
      let ownershipDecisionVersion = null;
      if (decision === 'APPROVED') {
        const currentOwner = db.prepare('SELECT owner_event_ref AS ownerEventRef,accounting_entity_ref AS accountingEntityRef,version FROM bookkeeping_system_accounting_entity WHERE id = 1').get();
        if (currentOwner?.accountingEntityRef === latest.accounting_entity_ref) {
          priorOwnerRef = currentOwner.accountingEntityRef;
          priorOwnerEventRef = currentOwner.ownerEventRef;
          ownershipDecisionVersion = Number(currentOwner.version) + 1;
        }
        if (currentOwner?.accountingEntityRef === latest.accounting_entity_ref &&
            (latest.event_type === 'ARCHIVED' || latest.event_type === 'SUPERSEDED')) {
          if (typeof hasPostedHistory !== 'function') {
            const error = new Error('Posted-history resolution is unavailable; lifecycle revocation is blocked.');
            error.status = 503;
            error.code = 'POSTED_HISTORY_RESOLVER_UNAVAILABLE';
            throw error;
          }
          const postedHistory = hasPostedHistory();
          if (postedHistory !== false) {
            const error = new Error(postedHistory === true
              ? 'Archiving or superseding the current owner after posted history requires separately accepted exceptional authority.'
              : 'Posted-history state is unknown; lifecycle revocation is blocked.');
            error.status = postedHistory === true ? 409 : 503;
            error.code = postedHistory === true
              ? 'POSTED_HISTORY_OWNERSHIP_CHANGE_FORBIDDEN'
              : 'POSTED_HISTORY_RESOLVER_UNAVAILABLE';
            throw error;
          }
          const latestOwner = db.prepare('SELECT effective_at AS effectiveAt FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?').get(currentOwner.ownerEventRef);
          if (latestOwner && Date.parse(latest.effective_at) <= Date.parse(latestOwner.effectiveAt)) {
            const error = new Error('Lifecycle revocation must follow the current owner event; backdated correction requires separate authority.');
            error.status = 409;
            error.code = 'OWNER_REVOCATION_BACKDATE_FORBIDDEN';
            throw error;
          }
        }
        const event = db.prepare(`
          INSERT INTO accounting_entity_lifecycle_events
            (accounting_entity_ref,event_type,effective_at,actor_principal_ref,approver_principal_ref,
             reason,claim_ref,verification_decision_ref,related_accounting_entity_ref,supersedes_event_ref)
          VALUES (?,?,?,?,?,?,?,?,?,?)
          RETURNING lifecycle_event_ref
        `).get(
          latest.accounting_entity_ref, latest.event_type, latest.effective_at,
          latest.maker_principal_ref, checker, rationale,
          latest.claim_ref, latest.verification_decision_ref,
          latest.related_accounting_entity_ref, latest.expected_lifecycle_event_ref
        );
        lifecycleEventRef = event.lifecycle_event_ref;
        if (latest.event_type === 'SUPERSEDED') {
          assertEntityAssignable(latest.related_accounting_entity_ref);
          const lineage = verification.lineageRelationship;
          const required = ['relationshipTypeRef','relationshipTypeVersion'];
          for (const key of required) {
            if (typeof lineage[key] !== 'string' || !lineage[key].trim()) {
              const error = new Error('Verified lineage relationship metadata is incomplete.');
              error.status = 409;
              error.code = 'ENTITY_LINEAGE_METADATA_INCOMPLETE';
              throw error;
            }
          }
          const lineageRow = db.prepare(`
            INSERT INTO accounting_entity_lineage
              (predecessor_accounting_entity_ref,successor_accounting_entity_ref,
               relationship_type_ref,relationship_type_version,effective_at,
               actor_principal_ref,approver_principal_ref,reason,verification_decision_ref)
            VALUES (?,?,?,?,?,?,?,?,?)
            RETURNING lineage_relationship_ref
          `).get(
            latest.accounting_entity_ref, latest.related_accounting_entity_ref,
            lineage.relationshipTypeRef, lineage.relationshipTypeVersion, latest.effective_at,
            latest.maker_principal_ref, checker, rationale, latest.verification_decision_ref
          );
          lineageRelationshipRef = lineageRow.lineage_relationship_ref;
        }
        if (currentOwner?.accountingEntityRef === latest.accounting_entity_ref &&
            (latest.event_type === 'ARCHIVED' || latest.event_type === 'SUPERSEDED')) {
          const revocation = db.prepare(`
            INSERT INTO bookkeeping_system_owner_history
              (event_type,accounting_entity_ref,effective_at,recorded_at,actor_principal_ref,approver_principal_ref,
               reason,claim_ref,verification_decision_ref,supersedes_event_ref)
            VALUES ('REVOCATION',NULL,?,?,?,?,?,?,?,?)
            RETURNING owner_event_ref
          `).get(
            latest.effective_at,
            nextMonotonicTimestamp(db.prepare('SELECT recorded_at FROM bookkeeping_system_owner_history ORDER BY rowid DESC LIMIT 1').get()?.recorded_at),
            latest.maker_principal_ref, checker, rationale,
            latest.claim_ref, latest.verification_decision_ref, currentOwner.ownerEventRef
          );
          ownerRevocationEventRef = revocation.owner_event_ref;
          db.prepare('DELETE FROM bookkeeping_system_accounting_entity WHERE id = 1 AND owner_event_ref = ?')
            .run(currentOwner.ownerEventRef);
        }
      }
      const decisionRow = db.prepare(`
        INSERT INTO accounting_entity_lifecycle_proposal_decisions
          (lifecycle_proposal_ref,decision,checker_principal_ref,checker_role,checker_duty,checker_capability,reason)
        VALUES (?,?,?,?,?,?,?)
        RETURNING lifecycle_decision_ref,decided_at
      `).get(proposalRef, decision, checker, actor.role, actor.activeDuty,
        'legal_entity.owner.approve', rationale);
      recordAudit(actor, 'erp.accounting_entity.lifecycle.proposal.' + decision.toLowerCase(),
        'accounting_entity_lifecycle_proposal', proposalRef, {
          bookkeepingSystemRef: systemRef,
          lifecycleEventRef,
          lineageRelationshipRef,
          ownerRevocationEventRef,
          priorOwnerRef,
          priorOwnerEventRef,
          ownershipDecisionVersion,
          accountingEntityRef: latest.accounting_entity_ref,
          relatedAccountingEntityRef: latest.related_accounting_entity_ref,
          eventType: latest.event_type,
          makerPrincipalRef: latest.maker_principal_ref,
          makerRole: latest.maker_role,
          makerDuty: latest.maker_duty,
          makerCapability: latest.maker_capability,
          checkerPrincipalRef: checker,
          checkerRole: actor.role,
          checkerDuty: actor.activeDuty,
          checkerCapability: 'legal_entity.owner.approve',
          claimRef: latest.claim_ref,
          verificationDecisionRef: latest.verification_decision_ref,
          evidenceRefs: verification?.evidenceRefs?.map((item) => ({
            evidenceDocumentRef: item.evidenceDocumentRef,
            evidenceRoleRef: item.evidenceRoleRef,
            evidenceRoleVersion: item.evidenceRoleVersion,
          })) || [],
          effectiveAt: latest.effective_at,
          recordedAt: decisionRow.decided_at,
          requestId: latest.request_id,
          correlationId: latest.correlation_id,
          idempotencyRef: latest.idempotency_ref,
          decision,
          reason: rationale,
        });
      return {
        lifecycleProposalRef: proposalRef,
        decision,
        lifecycleDecisionRef: decisionRow.lifecycle_decision_ref,
        lifecycleEventRef,
        lineageRelationshipRef,
        ownerRevocationEventRef,
        decidedAt: decisionRow.decided_at,
      };
    });
  }

  function getOwnershipDiagnostics({ now = new Date().toISOString() } = {}) {
    const instant = new Date(now);
    if (!Number.isFinite(instant.getTime())) throw new TypeError('now must be a valid timestamp.');
    const at = instant.toISOString();
    const current = db.prepare(`
      SELECT accounting_entity_ref AS accountingEntityRef,
             owner_event_ref AS ownerEventRef, version, updated_at AS updatedAt
      FROM bookkeeping_system_accounting_entity WHERE id = 1
    `).get();
    const pending = db.prepare(`
      SELECT proposal_ref AS proposalRef, accounting_entity_ref AS accountingEntityRef,
             effective_at AS effectiveAt, expected_owner_version AS expectedOwnerVersion,
             created_at AS createdAt
      FROM bookkeeping_system_owner_proposals_current
      WHERE decision IS NULL
      ORDER BY created_at, proposal_ref
    `).all();
    const future = pending.filter((proposal) => Date.parse(proposal.effectiveAt) > instant.getTime());
    const lifecyclePending = db.prepare(`
      SELECT lifecycle_proposal_ref AS proposalRef,accounting_entity_ref AS accountingEntityRef,
             event_type AS eventType,effective_at AS effectiveAt
      FROM accounting_entity_lifecycle_proposals_current
      WHERE decision IS NULL
      ORDER BY created_at,lifecycle_proposal_ref
    `).all();
    const futureLifecycle = lifecyclePending.filter((proposal) => Date.parse(proposal.effectiveAt) > instant.getTime());
    const reasons = [];
    let status = 'VALID';
    let basisRelationshipRef = null;
    let lifecycleState = 'ACTIVE';

    if (!current) {
      status = 'UNASSIGNED';
      reasons.push('SYSTEM_OWNER_MISSING');
      const latestOwnerEvent = db.prepare(`
        SELECT owner_event_ref AS ownerEventRef,event_type AS eventType,
               accounting_entity_ref AS accountingEntityRef,supersedes_event_ref AS supersedesEventRef
        FROM bookkeeping_system_owner_history
        WHERE NOT EXISTS (
          SELECT 1 FROM bookkeeping_system_owner_history successor
          WHERE successor.supersedes_event_ref = bookkeeping_system_owner_history.owner_event_ref
        )
        ORDER BY rowid DESC LIMIT 1
      `).get();
      if (latestOwnerEvent?.eventType === 'REVOCATION' && latestOwnerEvent.supersedesEventRef) {
        const previous = db.prepare('SELECT accounting_entity_ref AS accountingEntityRef FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?')
          .get(latestOwnerEvent.supersedesEventRef);
        const lifecycle = previous?.accountingEntityRef ? db.prepare(`
          SELECT event_type AS eventType FROM accounting_entity_lifecycle_events
          WHERE accounting_entity_ref = ? ORDER BY rowid DESC LIMIT 1
        `).get(previous.accountingEntityRef) : null;
        lifecycleState = lifecycle?.eventType || 'ACTIVE';
        reasons.push('SYSTEM_OWNER_REVOKED');
        if (lifecycleState === 'ARCHIVED' || lifecycleState === 'SUPERSEDED') {
          reasons.push(lifecycleState === 'ARCHIVED' ? 'ENTITY_ARCHIVED' : 'ENTITY_SUPERSEDED');
        }
      }
    } else {
      const event = db.prepare(`
        SELECT owner_event_ref AS ownerEventRef, event_type AS eventType,
               accounting_entity_ref AS accountingEntityRef, effective_at AS effectiveAt,
               claim_ref AS claimRef, verification_decision_ref AS verificationDecisionRef
        FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?
      `).get(current.ownerEventRef);
      if (!event || event.accountingEntityRef !== current.accountingEntityRef) {
        status = 'CONFLICT';
        reasons.push('OWNER_PROJECTION_HISTORY_MISMATCH');
      } else {
        if (Date.parse(event.effectiveAt) > instant.getTime()) {
          status = 'FUTURE_DATED';
          reasons.push('OWNER_EVENT_NOT_YET_EFFECTIVE');
        }
        const basis = db.prepare(`
          SELECT basis_relationship_ref AS basisRelationshipRef,
                 valid_from AS validFrom, valid_to AS validTo
          FROM accounting_entity_basis_relationships
          WHERE accounting_entity_ref = ? AND claim_ref = ?
            AND verification_decision_ref = ?
            AND valid_from <= ?
            AND (valid_to IS NULL OR valid_to > ?)
          ORDER BY valid_from DESC, rowid DESC LIMIT 1
        `).get(current.accountingEntityRef, event.claimRef, event.verificationDecisionRef, event.effectiveAt, event.effectiveAt);
        if (!basis) {
          status = 'CONFLICT';
          reasons.push('OWNER_EVENT_BASIS_MISSING');
        } else {
          basisRelationshipRef = basis.basisRelationshipRef;
          if (Date.parse(basis.validFrom) > instant.getTime()) {
            status = 'FUTURE_DATED';
            reasons.push('LEGAL_BASIS_NOT_YET_EFFECTIVE');
          } else if (basis.validTo && Date.parse(basis.validTo) <= instant.getTime()) {
            status = 'EXPIRED';
            reasons.push('LEGAL_BASIS_EXPIRED');
          }
        }
        const lifecycle = db.prepare(`
          SELECT event_type AS eventType
          FROM accounting_entity_lifecycle_events
          WHERE accounting_entity_ref = ?
          ORDER BY rowid DESC LIMIT 1
        `).get(current.accountingEntityRef);
        if (lifecycle?.eventType === 'ARCHIVED' || lifecycle?.eventType === 'SUPERSEDED') {
          lifecycleState = lifecycle.eventType;
          status = 'INACTIVE';
          reasons.push(lifecycle.eventType === 'ARCHIVED' ? 'ENTITY_ARCHIVED' : 'ENTITY_SUPERSEDED');
        }
        const historyCount = Number(db.prepare(
          'SELECT COUNT(*) AS count FROM bookkeeping_system_owner_history'
        ).get().count);
        if (historyCount !== Number(current.version)) {
          status = 'CONFLICT';
          reasons.push('OWNER_HISTORY_VERSION_MISMATCH');
        }
      }
    }

    if (lifecyclePending.length) reasons.push('ENTITY_LIFECYCLE_REVIEW_PENDING');
    if (futureLifecycle.length) reasons.push('FUTURE_LIFECYCLE_EVENT_PENDING');
    if (pending.length > 1) {
      reasons.push('MULTIPLE_PENDING_OWNER_PROPOSALS');
      if (status === 'VALID' || status === 'UNASSIGNED') status = 'CONFLICT';
    }
    if (future.length && status === 'VALID') {
      status = 'FUTURE_DATED';
      reasons.push('FUTURE_OWNER_PROPOSAL_PENDING');
    }
    if (pending.length && status === 'VALID') {
      status = 'PENDING_REVIEW';
      reasons.push('OWNER_PROPOSAL_PENDING');
    }

    const legacyReviewCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM legacy_ownership_review_records WHERE bookkeeping_system_ref = ?')
        .get(systemRef).count,
    );
    const latestLegacyReview = db.prepare(`
      SELECT review_ref AS reviewRef, classification, disposition, recorded_at AS recordedAt
      FROM legacy_ownership_review_records
      WHERE bookkeeping_system_ref = ?
      ORDER BY rowid DESC LIMIT 1
    `).get(systemRef) || null;

    return {
      bookkeepingSystemRef: systemRef,
      status,
      accountingEntityRef: current?.accountingEntityRef || null,
      ownerEventRef: current?.ownerEventRef || null,
      ownerVersion: Number(current?.version || 0),
      effectiveAt: current
        ? db.prepare('SELECT effective_at AS effectiveAt FROM bookkeeping_system_owner_history WHERE owner_event_ref = ?')
          .get(current.ownerEventRef)?.effectiveAt || null
        : null,
      basisRelationshipRef,
      lifecycleState,
      pendingProposalCount: pending.length,
      pendingProposalRefs: pending.map((proposal) => proposal.proposalRef),
      futureProposalRefs: future.map((proposal) => proposal.proposalRef),
      pendingLifecycleProposalCount: lifecyclePending.length,
      pendingLifecycleProposalRefs: lifecyclePending.map((proposal) => proposal.proposalRef),
      futureLifecycleProposalRefs: futureLifecycle.map((proposal) => proposal.proposalRef),
      legacyReviewCount,
      latestLegacyReview,
      reasonCodes: [...new Set(reasons)],
      evaluatedAt: at,
    };
  }

  const LEGACY_CLASSIFICATIONS = new Set([
    'UNASSIGNED',
    'CONFLICTING',
    'AMBIGUOUS',
    'DUPLICATE_CANDIDATE',
    'MISSING_EVIDENCE',
    'REJECTED_MAPPING',
    'EVIDENCE_BACKED_CANDIDATE',
  ]);
  const LEGACY_DISPOSITIONS = new Set([
    'REMAIN_UNASSIGNED',
    'BLOCKED_CONFLICT',
    'NEEDS_INDEPENDENT_EVIDENCE',
    'REJECTED',
    'READY_FOR_OWNER_PROPOSAL',
  ]);
  const FORBIDDEN_PLACEHOLDERS = new Set(['default', 'entity-1', 'null', 'none', 'unknown']);

  function mapLegacyReview(row) {
    if (!row) return null;
    return {
      reviewRef: row.review_ref,
      bookkeepingSystemRef: row.bookkeeping_system_ref,
      legacyScopeRef: row.legacy_scope_ref,
      classification: row.classification,
      disposition: row.disposition,
      candidateAccountingEntityRef: row.candidate_accounting_entity_ref ?? null,
      claimRef: row.claim_ref ?? null,
      verificationDecisionRef: row.verification_decision_ref ?? null,
      mappingDecisionRef: row.mapping_decision_ref ?? null,
      reviewerPrincipalRef: row.reviewer_principal_ref,
      reviewerRole: row.reviewer_role,
      reviewerDuty: row.reviewer_duty,
      reviewerCapability: row.reviewer_capability,
      reason: row.reason,
      requestId: row.request_id,
      correlationId: row.correlation_id,
      idempotencyRef: row.idempotency_ref,
      recordedAt: row.recorded_at,
    };
  }

  function listLegacyOwnershipReviews() {
    return db.prepare(`
      SELECT * FROM legacy_ownership_review_records
      WHERE bookkeeping_system_ref = ?
      ORDER BY recorded_at ASC, rowid ASC
    `).all(systemRef).map(mapLegacyReview);
  }

  function recordLegacyOwnershipReview({
    legacyScopeRef,
    classification,
    disposition,
    candidateAccountingEntityRef = null,
    claimRef = null,
    verificationDecisionRef = null,
    mappingDecisionRef = null,
    effectiveAt = null,
    actorPrincipalRef,
    actor,
    reason,
    requestId = '',
    correlationId = '',
    idempotencyRef = '',
    resolveVerificationDecision = null,
  } = {}) {
    const scopeRef = cleanText(legacyScopeRef, 'legacyScopeRef', 160, { required: true });
    const cls = cleanText(classification, 'classification', 40, { required: true });
    const disp = cleanText(disposition, 'disposition', 40, { required: true });
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    assertActorAuthority(actor, principal, 'legal_entity.owner.approve');

    if (!LEGACY_CLASSIFICATIONS.has(cls)) {
      throw new TypeError('Unsupported legacy ownership review classification.');
    }
    if (!LEGACY_DISPOSITIONS.has(disp)) {
      throw new TypeError('Unsupported legacy ownership review disposition.');
    }
    if (disp === 'READY_FOR_OWNER_PROPOSAL' && cls !== 'EVIDENCE_BACKED_CANDIDATE') {
      const error = new Error('Only an evidence-backed candidate can be marked ready for an owner proposal; unassigned, conflicting, ambiguous, duplicate-looking, missing-evidence and rejected cases must fail closed.');
      error.status = 409;
      error.code = 'LEGACY_REVIEW_DISPOSITION_MISMATCH';
      throw error;
    }

    const candidateRef = candidateAccountingEntityRef
      ? cleanText(candidateAccountingEntityRef, 'candidateAccountingEntityRef', 80)
      : null;
    const claim = claimRef ? cleanText(claimRef, 'claimRef', 160) : null;
    const decisionRef = verificationDecisionRef
      ? cleanText(verificationDecisionRef, 'verificationDecisionRef', 160)
      : null;
    const mappingRef = mappingDecisionRef
      ? cleanText(mappingDecisionRef, 'mappingDecisionRef', 160)
      : null;

    for (const [label, value] of [
      ['claimRef', claim],
      ['verificationDecisionRef', decisionRef],
      ['mappingDecisionRef', mappingRef],
    ]) {
      if (value && (FORBIDDEN_PLACEHOLDERS.has(value.toLowerCase()) || value.toLowerCase() === systemRef.toLowerCase())) {
        const error = new Error(label + ' cannot be inferred from a legacy placeholder or system identifier.');
        error.status = 409;
        error.code = 'LEGACY_REVIEW_INFERRED_PLACEHOLDER_REJECTED';
        throw error;
      }
    }

    if (disp === 'READY_FOR_OWNER_PROPOSAL') {
      if (!candidateRef || !claim || !decisionRef || !mappingRef) {
        const error = new Error('Evidence-backed legacy approval requires candidateAccountingEntityRef, claimRef, verificationDecisionRef and mappingDecisionRef.');
        error.status = 409;
        error.code = 'LEGACY_REVIEW_EVIDENCE_REQUIRED';
        throw error;
      }
      const entity = getAccountingEntity(candidateRef);
      if (!entity) {
        const error = new Error('Candidate accounting entity does not exist.');
        error.status = 404;
        error.code = 'ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      assertEntityAssignable(candidateRef);
      if (typeof resolveVerificationDecision !== 'function') {
        const error = new Error('The #630/#1000 identity-verification runtime resolver is unavailable; legacy mapping approval fails closed.');
        error.status = 503;
        error.code = 'VERIFICATION_RUNTIME_UNAVAILABLE';
        throw error;
      }
      const verifiedAt = effectiveAt ? cleanText(effectiveAt, 'effectiveAt', 64) : new Date().toISOString();
      const resolved = resolveVerificationDecision({
        claimRef: claim,
        verificationDecisionRef: decisionRef,
        accountingEntityRef: candidateRef,
        effectiveAt: verifiedAt,
      });
      if (!resolved || resolved.finding !== 'SUPPORTED' ||
          resolved.claimRef !== claim ||
          resolved.verificationDecisionRef !== decisionRef ||
          resolved.accountingEntityRef !== candidateRef ||
          !Array.isArray(resolved.evidenceRefs) || resolved.evidenceRefs.length === 0) {
        const error = new Error('The #1000 identity verification resolver did not confirm an exact current SUPPORTED decision for the candidate entity.');
        error.status = 409;
        error.code = 'LEGACY_REVIEW_VERIFICATION_REJECTED';
        throw error;
      }
    } else if (disp === 'REJECTED' && !mappingRef) {
      const error = new Error('A rejected legacy mapping review must record an opaque mappingDecisionRef.');
      error.status = 409;
      error.code = 'LEGACY_REVIEW_MAPPING_REF_REQUIRED';
      throw error;
    }

    const reqId = cleanText(requestId || 'req:legacy-review', 'requestId', 160, { required: true });
    const corrId = cleanText(correlationId || reqId, 'correlationId', 160, { required: true });
    const idemRef = cleanText(idempotencyRef || ('idem:' + reqId + ':' + scopeRef), 'idempotencyRef', 160, { required: true });

    return withTransaction(db, () => {
      const row = db.prepare(`
        INSERT INTO legacy_ownership_review_records (
          bookkeeping_system_ref, legacy_scope_ref, classification, disposition,
          candidate_accounting_entity_ref, claim_ref, verification_decision_ref, mapping_decision_ref,
          reviewer_principal_ref, reviewer_role, reviewer_duty, reviewer_capability,
          reason, request_id, correlation_id, idempotency_ref
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'legal_entity.owner.approve', ?, ?, ?, ?)
        RETURNING *
      `).get(
        systemRef,
        scopeRef,
        cls,
        disp,
        candidateRef,
        claim,
        decisionRef,
        mappingRef,
        principal,
        String(actor.role),
        String(actor.activeDuty),
        rationale,
        reqId,
        corrId,
        idemRef,
      );
      recordAudit(actor, 'legal_entity.legacy_review.record', 'legacy_ownership_review', row.review_ref, {
        bookkeepingSystemRef: systemRef,
        legacyScopeRef: scopeRef,
        classification: cls,
        disposition: disp,
        candidateAccountingEntityRef: candidateRef,
        claimRef: claim,
        verificationDecisionRef: decisionRef,
        mappingDecisionRef: mappingRef,
        reviewerPrincipalRef: principal,
        requestId: reqId,
        correlationId: corrId,
      });
      return mapLegacyReview(row);
    });
  }

  function resolveAuthoritativeLedgerOwner({
    ledgerId,
    bookkeepingSystemRef = systemRef,
    expectedOwnerVersion = null,
    now = null,
  } = {}) {
    const cleanLedgerId = cleanText(ledgerId, 'ledgerId', 160, { required: true });
    const requestedSystem = cleanText(bookkeepingSystemRef, 'bookkeepingSystemRef', 160, { required: true });
    if (requestedSystem.toLowerCase() !== systemRef.toLowerCase()) {
      const error = new Error('Requested ledger belongs to a different Bookkeeping System.');
      error.status = 409;
      error.code = 'LEGAL_ENTITY_SYSTEM_IDENTITY_MISMATCH';
      throw error;
    }

    const diagnostics = getOwnershipDiagnostics({ now: now || new Date().toISOString() });
    if (diagnostics.status === 'UNASSIGNED' || !diagnostics.accountingEntityRef) {
      const error = new Error('Active Books ledger has no verified legal-entity owner; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_UNASSIGNED';
      throw error;
    }
    if (diagnostics.lifecycleState === 'ARCHIVED' || diagnostics.lifecycleState === 'SUPERSEDED') {
      const error = new Error('Assigned legal entity is archived or superseded; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_INACTIVE';
      throw error;
    }
    if (diagnostics.status === 'CONFLICT') {
      const error = new Error('Conflicting system-level legal-entity ownership state; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_CONFLICT';
      throw error;
    }
    if (diagnostics.status === 'EXPIRED' || diagnostics.reasonCodes.includes('LEGAL_BASIS_EXPIRED')) {
      const error = new Error('Legal-entity ownership basis has expired; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_BASIS_EXPIRED';
      throw error;
    }
    if (diagnostics.status === 'FUTURE_DATED') {
      const error = new Error('Legal-entity ownership is future-dated and not yet effective; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_NOT_YET_EFFECTIVE';
      throw error;
    }
    if (diagnostics.status !== 'VALID' && diagnostics.status !== 'PENDING_REVIEW') {
      const error = new Error('Active Books ledger legal-entity ownership is unresolved; posting fails closed.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_UNRESOLVED';
      throw error;
    }
    if (expectedOwnerVersion !== null && expectedOwnerVersion !== undefined &&
        Number(expectedOwnerVersion) !== diagnostics.ownerVersion) {
      const error = new Error('Session legal-entity owner version is stale; re-authenticate posting scope.');
      error.status = 409;
      error.code = 'LEDGER_OWNER_STALE_SESSION';
      throw error;
    }

    return {
      bookkeepingSystemRef: systemRef,
      ledgerId: cleanLedgerId,
      accountingEntityRef: diagnostics.accountingEntityRef,
      ownerEventRef: diagnostics.ownerEventRef,
      ownerVersion: diagnostics.ownerVersion,
      effectiveAt: diagnostics.effectiveAt,
      basisRelationshipRef: diagnostics.basisRelationshipRef,
      lifecycleState: diagnostics.lifecycleState,
      evaluatedAt: diagnostics.evaluatedAt,
    };
  }

  return Object.freeze({
    bookkeepingSystemRef: systemRef,
    getAccountingEntity,
    listAccountingEntities,
    createAccountingEntity,
    updateDescriptiveMetadata,
    createOwnerProposal,
    listOwnerProposals,
    decideOwnerProposal,
    getOwnershipDiagnostics,
    createLifecycleProposal,
    listLifecycleProposals,
    decideLifecycleProposal,
    listLegacyOwnershipReviews,
    recordLegacyOwnershipReview,
    resolveAuthoritativeLedgerOwner,
  });
}
