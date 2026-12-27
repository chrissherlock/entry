/**
 * Versioned Books-to-ERP Governance Audit Receiver (#609, #604, #607).
 *
 * Validates schemaVersion 2 envelopes discriminated by targetKind:
 * - ACCOUNT_CONTROL_CONFIGURATION (ADR-0006 generic control-account metadata; roleId prohibited)
 * - CONTROL_ACCOUNT_ROLE_ASSIGNMENT (canonical #608/#610 role assignment; roleId mandatory)
 *
 * Preserves idempotency via erp_governance_audit_receipts, preserves occurredAt on
 * erp_audit_logs, and keeps legacy untyped v1 audit rows readable without inference.
 */

import crypto from 'node:crypto';
import { CANONICAL_MODULE_REGISTRY } from '../shared/module-registry.js';
import { getCanonicalRoleDefinition } from '../ledger/control-account-role-registry.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRUCTURED_SCOPE_KEY_REGEX = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const GOVERNANCE_AUDIT_TARGET_KINDS = Object.freeze({
  ACCOUNT_CONTROL_CONFIGURATION: 'ACCOUNT_CONTROL_CONFIGURATION',
  CONTROL_ACCOUNT_ROLE_ASSIGNMENT: 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT',
});

export class GovernanceAuditError extends Error {
  constructor(message, status = 422, code = 'GOVERNANCE_AUDIT_INVALID', details = null) {
    super(message);
    this.name = 'GovernanceAuditError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

export function computeGovernanceEnvelopeHash(envelope) {
  if (!envelope || typeof envelope !== 'object') {
    throw new GovernanceAuditError('Governance audit envelope must be an object.', 422, 'GOVERNANCE_AUDIT_INVALID');
  }
  const clone = { ...envelope };
  delete clone.payloadHash;
  const canonicalJson = JSON.stringify(canonicalizeValue(clone));
  return crypto.createHash('sha256').update(canonicalJson).digest('hex');
}

function assertNonEmptyString(value, field, code = 'GOVERNANCE_AUDIT_MISSING_FIELD') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new GovernanceAuditError(`Field "${field}" must be a non-empty string.`, 422, code);
  }
  return value.trim();
}

function isValidUtcIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_UTC_REGEX.test(value)) return false;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 19) === value.slice(0, 19);
}

function validateControlSnapshot(snapshot, label) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new GovernanceAuditError(`${label} snapshot must be an object.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  if (typeof snapshot.isControlAccount !== 'boolean') {
    throw new GovernanceAuditError(`${label}.isControlAccount must be a boolean.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  if (typeof snapshot.allowManualOverride !== 'boolean') {
    throw new GovernanceAuditError(`${label}.allowManualOverride must be a boolean.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  const ownerKey = snapshot.ownerModuleKey === null ? null : (typeof snapshot.ownerModuleKey === 'string' ? snapshot.ownerModuleKey.trim() : undefined);
  if (ownerKey === undefined) {
    throw new GovernanceAuditError(`${label}.ownerModuleKey must be a string or null.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  const ownerGuid = snapshot.ownerModuleGuid === null ? null : (typeof snapshot.ownerModuleGuid === 'string' ? snapshot.ownerModuleGuid.trim() : undefined);
  if (ownerGuid === undefined) {
    throw new GovernanceAuditError(`${label}.ownerModuleGuid must be a UUID string or null.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  if (ownerGuid !== null && !UUID_REGEX.test(ownerGuid)) {
    throw new GovernanceAuditError(`${label}.ownerModuleGuid must be a valid UUID when provided.`, 422, 'GOVERNANCE_AUDIT_INVALID_GUID');
  }
  if (snapshot.isControlAccount) {
    if (!ownerKey || !CANONICAL_MODULE_REGISTRY[ownerKey]) {
      throw new GovernanceAuditError(
        `${label}.ownerModuleKey must be a canonical module ID when isControlAccount is true.`,
        422,
        'GOVERNANCE_AUDIT_INVALID_OWNER'
      );
    }
  } else if (ownerKey !== null || ownerGuid !== null) {
    throw new GovernanceAuditError(
      `${label}.ownerModuleKey and ${label}.ownerModuleGuid must be null when isControlAccount is false.`,
      422,
      'GOVERNANCE_AUDIT_INVALID_SNAPSHOT'
    );
  }
}

function validateRoleAssignmentSnapshot(snapshot, label, expectedRole, expectedContext) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new GovernanceAuditError(`${label} assignment snapshot must be an object.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  const assignmentRef = assertNonEmptyString(snapshot.assignmentRef, `${label}.assignmentRef`);
  if (label === 'after' && assignmentRef !== expectedContext.assignmentRef) {
    throw new GovernanceAuditError(
      `${label}.assignmentRef must match envelope assignmentRef "${expectedContext.assignmentRef}".`,
      422,
      'GOVERNANCE_AUDIT_ASSIGNMENT_MISMATCH'
    );
  }
  if (snapshot.roleId !== expectedRole.roleId) {
    throw new GovernanceAuditError(`${label}.roleId must match envelope roleId "${expectedRole.roleId}".`, 422, 'GOVERNANCE_AUDIT_ROLE_MISMATCH');
  }
  const accountId = Number(snapshot.accountId);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    throw new GovernanceAuditError(`${label}.accountId must be a positive integer.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
  if (accountId !== expectedContext.targetAccountId) {
    throw new GovernanceAuditError(
      `${label}.accountId (${accountId}) must match envelope target.id (${expectedContext.targetAccountId}).`,
      422,
      'GOVERNANCE_AUDIT_TARGET_MISMATCH'
    );
  }
  const snapshotScopeKey = snapshot.scopeKey == null ? '' : String(snapshot.scopeKey).trim();
  if (snapshotScopeKey !== expectedContext.scopeKey) {
    throw new GovernanceAuditError(
      `${label}.scopeKey must match envelope scopeKey "${expectedContext.scopeKey}".`,
      422,
      'GOVERNANCE_AUDIT_SCOPE_KEY_MISMATCH'
    );
  }
  const ownerKey = assertNonEmptyString(snapshot.ownerModuleKey, `${label}.ownerModuleKey`, 'GOVERNANCE_AUDIT_INVALID_OWNER');
  if (!CANONICAL_MODULE_REGISTRY[ownerKey] || ownerKey !== expectedRole.canonicalOwner) {
    throw new GovernanceAuditError(
      `${label}.ownerModuleKey must match canonical role owner "${expectedRole.canonicalOwner}".`,
      422,
      'GOVERNANCE_AUDIT_INVALID_OWNER'
    );
  }
  const ownerGuid = snapshot.ownerModuleGuid ?? null;
  if (expectedRole.moduleInstanceGuidRequired && !ownerGuid) {
    throw new GovernanceAuditError(`${label}.ownerModuleGuid is required for role "${expectedRole.roleId}".`, 422, 'GOVERNANCE_AUDIT_GUID_REQUIRED');
  }
  if (ownerGuid !== null && (typeof ownerGuid !== 'string' || !UUID_REGEX.test(ownerGuid))) {
    throw new GovernanceAuditError(`${label}.ownerModuleGuid must be a valid UUID.`, 422, 'GOVERNANCE_AUDIT_INVALID_GUID');
  }
  assertNonEmptyString(snapshot.effectiveFrom, `${label}.effectiveFrom`);
  if (!['ACTIVE', 'SUPERSEDED', 'DEACTIVATED'].includes(String(snapshot.status || ''))) {
    throw new GovernanceAuditError(`${label}.status must be ACTIVE, SUPERSEDED, or DEACTIVATED.`, 422, 'GOVERNANCE_AUDIT_INVALID_SNAPSHOT');
  }
}

export function validateGovernanceAuditEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') {
    throw new GovernanceAuditError('Envelope must be an object.', 422, 'GOVERNANCE_AUDIT_INVALID');
  }
  if (envelope.schemaVersion !== 2) {
    throw new GovernanceAuditError(
      `Unsupported governance audit schemaVersion "${envelope.schemaVersion}"; expected 2.`,
      422,
      'GOVERNANCE_AUDIT_UNSUPPORTED_VERSION'
    );
  }
  const targetKind = String(envelope.targetKind || '').trim();
  if (!Object.values(GOVERNANCE_AUDIT_TARGET_KINDS).includes(targetKind)) {
    throw new GovernanceAuditError(
      `Missing or unsupported targetKind "${targetKind || 'EMPTY'}".`,
      422,
      'GOVERNANCE_AUDIT_INVALID_TARGET_KIND'
    );
  }

  const sourceEventId = assertNonEmptyString(envelope.sourceEventId, 'sourceEventId');
  const eventType = assertNonEmptyString(envelope.eventType, 'eventType');
  assertNonEmptyString(envelope.requestId, 'requestId');
  assertNonEmptyString(envelope.correlationId, 'correlationId');
  assertNonEmptyString(envelope.activeDuty, 'activeDuty');
  assertNonEmptyString(envelope.reason, 'reason');
  const occurredAt = assertNonEmptyString(envelope.occurredAt, 'occurredAt');
  if (!isValidUtcIsoTimestamp(occurredAt)) {
    throw new GovernanceAuditError('occurredAt must be a calendar-valid UTC ISO-8601 timestamp.', 422, 'GOVERNANCE_AUDIT_INVALID_TIMESTAMP');
  }

  if (!envelope.actor || typeof envelope.actor !== 'object' || !assertNonEmptyString(envelope.actor.username, 'actor.username')) {
    throw new GovernanceAuditError('actor.username is required.', 422, 'GOVERNANCE_AUDIT_INVALID_ACTOR');
  }
  if (!envelope.target || envelope.target.type !== 'account' || !assertNonEmptyString(String(envelope.target.id ?? ''), 'target.id')) {
    throw new GovernanceAuditError('target must be { type: "account", id: "<accountId>" }.', 422, 'GOVERNANCE_AUDIT_INVALID_TARGET');
  }

  // Server-verified #621 accountingScope
  const scope = envelope.scope;
  if (!scope || typeof scope !== 'object') {
    throw new GovernanceAuditError('Trusted #621 scope object is required.', 422, 'GOVERNANCE_AUDIT_INVALID_SCOPE');
  }
  assertNonEmptyString(scope.ledgerRef, 'scope.ledgerRef', 'GOVERNANCE_AUDIT_INVALID_SCOPE');
  assertNonEmptyString(scope.entityRef, 'scope.entityRef', 'GOVERNANCE_AUDIT_INVALID_SCOPE');
  assertNonEmptyString(scope.ownershipAssignmentRef, 'scope.ownershipAssignmentRef', 'GOVERNANCE_AUDIT_INVALID_SCOPE');
  if (!Number.isSafeInteger(Number(scope.ownershipVersion)) || Number(scope.ownershipVersion) <= 0) {
    throw new GovernanceAuditError('scope.ownershipVersion must be a positive integer.', 422, 'GOVERNANCE_AUDIT_INVALID_SCOPE');
  }

  // Verify canonical SHA-256 payloadHash
  const payloadHash = assertNonEmptyString(envelope.payloadHash, 'payloadHash', 'GOVERNANCE_AUDIT_HASH_MISMATCH');
  const expectedHash = computeGovernanceEnvelopeHash(envelope);
  if (payloadHash !== expectedHash) {
    throw new GovernanceAuditError('Envelope payloadHash does not match canonical payload.', 422, 'GOVERNANCE_AUDIT_HASH_MISMATCH');
  }

  if (targetKind === GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION) {
    if (eventType !== 'books.control_account.configured') {
      throw new GovernanceAuditError(
        `ACCOUNT_CONTROL_CONFIGURATION must use eventType "books.control_account.configured".`,
        422,
        'GOVERNANCE_AUDIT_INVALID_EVENT_TYPE'
      );
    }
    for (const forbidden of ['roleId', 'assignmentRef', 'scopeKey', 'effectiveFrom', 'effectiveTo']) {
      if (envelope[forbidden] !== undefined) {
        throw new GovernanceAuditError(
          `Field "${forbidden}" is prohibited on ACCOUNT_CONTROL_CONFIGURATION envelopes.`,
          422,
          'GOVERNANCE_AUDIT_UNEXPECTED_ROLE_FIELDS'
        );
      }
    }
    validateControlSnapshot(envelope.before, 'before');
    validateControlSnapshot(envelope.after, 'after');
  } else {
    if (eventType !== 'books.control_account.role_assigned') {
      throw new GovernanceAuditError(
        `CONTROL_ACCOUNT_ROLE_ASSIGNMENT must use eventType "books.control_account.role_assigned".`,
        422,
        'GOVERNANCE_AUDIT_INVALID_EVENT_TYPE'
      );
    }
    const roleId = assertNonEmptyString(envelope.roleId, 'roleId', 'GOVERNANCE_AUDIT_ROLE_REQUIRED');
    const role = getCanonicalRoleDefinition(roleId);
    if (!role) {
      throw new GovernanceAuditError(
        `Unknown canonical roleId "${roleId}" on CONTROL_ACCOUNT_ROLE_ASSIGNMENT envelope.`,
        422,
        'GOVERNANCE_AUDIT_UNKNOWN_ROLE'
      );
    }
    const assignmentRef = assertNonEmptyString(envelope.assignmentRef, 'assignmentRef');
    const targetAccountId = Number(envelope.target.id);
    if (!Number.isSafeInteger(targetAccountId) || targetAccountId <= 0) {
      throw new GovernanceAuditError('target.id must be a positive integer account ID for role assignments.', 422, 'GOVERNANCE_AUDIT_INVALID_TARGET');
    }
    const cleanScopeKey = String(envelope.scopeKey ?? '').trim();
    const requiresScopeKey = role.scopeDimensions.some((d) => d !== 'ledger');
    if (requiresScopeKey && !cleanScopeKey) {
      throw new GovernanceAuditError(`Role "${role.roleId}" requires scopeKey.`, 422, 'GOVERNANCE_AUDIT_SCOPE_KEY_REQUIRED');
    }
    if (cleanScopeKey && !STRUCTURED_SCOPE_KEY_REGEX.test(cleanScopeKey)) {
      throw new GovernanceAuditError(`Invalid scopeKey "${cleanScopeKey}".`, 422, 'GOVERNANCE_AUDIT_INVALID_SCOPE_KEY');
    }
    const expectedContext = { targetAccountId, assignmentRef, scopeKey: cleanScopeKey };
    if (envelope.before !== null) {
      validateRoleAssignmentSnapshot(envelope.before, 'before', role, expectedContext);
    }
    validateRoleAssignmentSnapshot(envelope.after, 'after', role, expectedContext);
  }

  return { sourceEventId, targetKind, eventType, occurredAt, payloadHash };
}

export function ensureGovernanceAuditReceiptSchema(erpDb) {
  erpDb.exec(`
    CREATE TABLE IF NOT EXISTS erp_governance_audit_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_ref TEXT NOT NULL UNIQUE,
      source_event_id TEXT NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL CHECK (schema_version = 2),
      target_kind TEXT NOT NULL CHECK (target_kind IN ('ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT')),
      event_type TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      audit_log_id INTEGER NOT NULL REFERENCES erp_audit_logs(id) ON DELETE RESTRICT,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_erp_governance_audit_receipts_immutable_update
      BEFORE UPDATE ON erp_governance_audit_receipts
      BEGIN SELECT RAISE(ABORT, 'Governance audit receipts are immutable.'); END;

    CREATE TRIGGER IF NOT EXISTS trg_erp_governance_audit_receipts_no_delete
      BEFORE DELETE ON erp_governance_audit_receipts
      BEGIN SELECT RAISE(ABORT, 'Governance audit receipts cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS erp_governance_audit_quarantine (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quarantine_ref TEXT NOT NULL UNIQUE,
      source_event_id TEXT NOT NULL,
      expected_payload_hash TEXT NOT NULL,
      received_payload_hash TEXT NOT NULL,
      received_target_kind TEXT NOT NULL,
      received_event_type TEXT NOT NULL,
      original_receipt_ref TEXT NOT NULL,
      original_audit_log_id INTEGER NOT NULL,
      conflict_reason TEXT NOT NULL,
      received_payload_json TEXT NOT NULL,
      quarantined_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_erp_governance_audit_quarantine_source
      ON erp_governance_audit_quarantine (source_event_id, quarantined_at);

    CREATE TRIGGER IF NOT EXISTS trg_erp_governance_audit_quarantine_immutable_update
      BEFORE UPDATE ON erp_governance_audit_quarantine
      BEGIN SELECT RAISE(ABORT, 'Governance audit quarantine records are immutable.'); END;

    CREATE TRIGGER IF NOT EXISTS trg_erp_governance_audit_quarantine_no_delete
      BEFORE DELETE ON erp_governance_audit_quarantine
      BEGIN SELECT RAISE(ABORT, 'Governance audit quarantine records cannot be deleted.'); END;
  `);
}

export function listGovernanceAuditReceipts(erpDb, limit = 100) {
  ensureGovernanceAuditReceiptSchema(erpDb);
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return erpDb.prepare(`
    SELECT id, receipt_ref AS receiptRef, source_event_id AS sourceEventId,
           schema_version AS schemaVersion, target_kind AS targetKind,
           event_type AS eventType, payload_hash AS payloadHash,
           audit_log_id AS auditLogId, occurred_at AS occurredAt, received_at AS receivedAt
    FROM erp_governance_audit_receipts
    ORDER BY id DESC
    LIMIT ?
  `).all(safeLimit);
}

export function listGovernanceAuditQuarantine(erpDb, limit = 100) {
  ensureGovernanceAuditReceiptSchema(erpDb);
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return erpDb.prepare(`
    SELECT id, quarantine_ref AS quarantineRef, source_event_id AS sourceEventId,
           expected_payload_hash AS expectedPayloadHash, received_payload_hash AS receivedPayloadHash,
           received_target_kind AS receivedTargetKind, received_event_type AS receivedEventType,
           original_receipt_ref AS originalReceiptRef, original_audit_log_id AS originalAuditLogId,
           conflict_reason AS conflictReason, received_payload_json AS receivedPayloadJson,
           quarantined_at AS quarantinedAt
    FROM erp_governance_audit_quarantine
    ORDER BY id DESC
    LIMIT ?
  `).all(safeLimit).map((row) => ({
    ...row,
    receivedPayload: (() => { try { return JSON.parse(row.receivedPayloadJson); } catch { return null; } })(),
  }));
}

export function receiveGovernanceAuditEnvelope(erpDb, envelope) {
  ensureGovernanceAuditReceiptSchema(erpDb);
  const { sourceEventId, targetKind, eventType, occurredAt, payloadHash } = validateGovernanceAuditEnvelope(envelope);

  const prior = erpDb.prepare(`
    SELECT receipt_ref AS receiptRef, source_event_id AS sourceEventId, target_kind AS targetKind,
           payload_hash AS payloadHash, audit_log_id AS auditLogId, occurred_at AS occurredAt, received_at AS receivedAt
    FROM erp_governance_audit_receipts
    WHERE source_event_id = ?
  `).get(sourceEventId);

  if (prior) {
    if (prior.payloadHash !== payloadHash) {
      const quarantineRef = `gaq_${crypto.randomBytes(12).toString('hex')}`;
      const quarantinedAt = new Date().toISOString();
      const conflictReason = prior.targetKind !== targetKind
        ? `Cross-target-kind sourceEventId collision (${prior.targetKind} vs ${targetKind}).`
        : 'Payload hash mismatch for existing sourceEventId.';
      erpDb.prepare(`
        INSERT INTO erp_governance_audit_quarantine (
          quarantine_ref, source_event_id, expected_payload_hash, received_payload_hash,
          received_target_kind, received_event_type, original_receipt_ref, original_audit_log_id,
          conflict_reason, received_payload_json, quarantined_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        quarantineRef,
        sourceEventId,
        prior.payloadHash,
        payloadHash,
        targetKind,
        eventType,
        prior.receiptRef,
        Number(prior.auditLogId),
        conflictReason,
        JSON.stringify(envelope),
        quarantinedAt
      );
      throw new GovernanceAuditError(
        `Source event "${sourceEventId}" was already received with a different payload hash.`,
        409,
        'GOVERNANCE_AUDIT_HASH_CONFLICT',
        {
          quarantineRef,
          originalReceiptRef: prior.receiptRef,
          originalAuditLogId: Number(prior.auditLogId),
          expectedPayloadHash: prior.payloadHash,
          receivedPayloadHash: payloadHash,
        }
      );
    }
    return {
      receiptRef: prior.receiptRef,
      auditLogId: Number(prior.auditLogId),
      sourceEventId: prior.sourceEventId,
      targetKind: prior.targetKind,
      occurredAt: prior.occurredAt,
      receivedAt: prior.receivedAt,
      idempotentReplay: true,
    };
  }

  const receivedAt = new Date().toISOString();
  const receiptRef = `gar_${crypto.randomBytes(12).toString('hex')}`;
  const actorUserId = Number(envelope.actor.id || 0) || null;
  const actorUsername = String(envelope.actor.username).trim();

  erpDb.exec('BEGIN IMMEDIATE');
  try {
    const logInfo = erpDb.prepare(`
      INSERT INTO erp_audit_logs (actor_user_id, actor_username, action, target_type, target_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      actorUserId,
      actorUsername,
      eventType,
      String(envelope.target.type),
      String(envelope.target.id),
      JSON.stringify({ ...envelope, receivedAt }),
      occurredAt
    );
    const auditLogId = Number(logInfo.lastInsertRowid);

    erpDb.prepare(`
      INSERT INTO erp_governance_audit_receipts (
        receipt_ref, source_event_id, schema_version, target_kind, event_type,
        payload_hash, audit_log_id, occurred_at, received_at
      ) VALUES (?, ?, 2, ?, ?, ?, ?, ?, ?)
    `).run(
      receiptRef,
      sourceEventId,
      targetKind,
      eventType,
      payloadHash,
      auditLogId,
      occurredAt,
      receivedAt
    );

    erpDb.exec('COMMIT');
    return {
      receiptRef,
      auditLogId,
      sourceEventId,
      targetKind,
      occurredAt,
      receivedAt,
      idempotentReplay: false,
    };
  } catch (err) {
    try { erpDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}
