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
import {
  GOVERNANCE_AUDIT_SCHEMA_VERSION,
  GOVERNANCE_AUDIT_TARGET_KINDS,
  GovernanceAuditError,
  computeGovernanceEnvelopeHash,
  validateGovernanceAuditEnvelope,
} from '../shared/governance-audit-contract.js';

export {
  GOVERNANCE_AUDIT_SCHEMA_VERSION,
  GOVERNANCE_AUDIT_TARGET_KINDS,
  GovernanceAuditError,
  computeGovernanceEnvelopeHash,
  validateGovernanceAuditEnvelope,
};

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
