/**
 * `entry.core` Domain E — Immutable, Hash-Chained Audit Trail
 * (`src/models/core/audit.js`).
 */

import crypto from 'node:crypto';
import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { CoreError } from './db.js';
import { resolveGovernanceAndSodState } from '../shared/cross-module-audit-contract.js';

function ensureCoreAuditGovernanceColumns(db) {
  const cols = new Set(
    db.prepare('PRAGMA table_info(audit_log_entries)').all().map((c) => String(c.name)),
  );
  if (!cols.has('governance_mode')) {
    db.exec("ALTER TABLE audit_log_entries ADD COLUMN governance_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
  }
  if (!cols.has('sod_mode')) {
    db.exec("ALTER TABLE audit_log_entries ADD COLUMN sod_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
  }
}

function computeAuditRowHash(fields) {
  const base = {
    auditEntryId: fields.auditEntryId,
    bookId: fields.bookId,
    occurredAt: fields.occurredAt,
    actorId: fields.actorId,
    profileMode: fields.profileMode,
    selfAttested: Boolean(fields.selfAttested),
    moduleKey: fields.moduleKey,
    actionType: fields.actionType,
    entityType: fields.entityType,
    entityId: fields.entityId,
    requestId: fields.requestId,
    correlationId: fields.correlationId ?? null,
    batchId: fields.batchId ?? null,
    idempotencyKey: fields.idempotencyKey ?? null,
    beforeStateJson: fields.beforeStateJson ?? null,
    afterStateJson: fields.afterStateJson ?? null,
    prevHash: fields.prevHash || '',
  };
  if (
    (fields.governanceMode && fields.governanceMode !== 'UNKNOWN') ||
    (fields.sodMode && fields.sodMode !== 'UNKNOWN')
  ) {
    base.governanceMode = String(fields.governanceMode || 'UNKNOWN');
    base.sodMode = String(fields.sodMode || 'UNKNOWN');
  }
  const payload = JSON.stringify(base);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function createCoreAuditService(db) {
  ensureCoreAuditGovernanceColumns(db);

  function appendAuditEntry({
    bookId,
    actorId,
    profileMode = 'MULTI_USER_SOD',
    governanceMode = null,
    selfAttested = false,
    moduleKey = 'entry.core',
    actionType,
    entityType,
    entityId,
    requestId,
    correlationId = null,
    batchId = null,
    idempotencyKey = null,
    beforeState = null,
    afterState = null,
  }) {
    if (!bookId || !actorId || !actionType || !entityType || !entityId || !requestId) {
      throw new CoreError(
        'bookId, actorId, actionType, entityType, entityId, and requestId are required for audit entries.',
        400,
        'INVALID_AUDIT_ENTRY'
      );
    }

    return withTransaction(db, () => {
      const last = db
        .prepare('SELECT row_hash AS rowHash FROM audit_log_entries WHERE book_id = ? ORDER BY seq_id DESC LIMIT 1')
        .get(String(bookId));
      const prevHash = last?.rowHash || '';
      const auditEntryId = `aud_${crypto.randomBytes(6).toString('hex')}`;
      const occurredAt = utcNowIso();
      const beforeStateJson = beforeState !== null && beforeState !== undefined ? JSON.stringify(beforeState) : null;
      const afterStateJson = afterState !== null && afterState !== undefined ? JSON.stringify(afterState) : null;

      const govState = resolveGovernanceAndSodState(
        governanceMode || (profileMode === 'SOLO_OWNER' ? 'SINGLE_OWNER' : profileMode === 'MULTI_USER_SOD' ? 'DUAL_DUTY_MAKER_CHECKER' : null),
      );
      const fields = {
        auditEntryId,
        bookId: String(bookId),
        occurredAt,
        actorId: String(actorId),
        profileMode: String(profileMode),
        governanceMode: govState.governanceMode,
        sodMode: govState.sodMode,
        selfAttested: Boolean(selfAttested),
        moduleKey: String(moduleKey),
        actionType: String(actionType).toUpperCase(),
        entityType: String(entityType),
        entityId: String(entityId),
        requestId: String(requestId),
        correlationId: correlationId ? String(correlationId) : null,
        batchId: batchId ? String(batchId) : null,
        idempotencyKey: idempotencyKey ? String(idempotencyKey) : null,
        beforeStateJson,
        afterStateJson,
        prevHash,
      };
      const rowHash = computeAuditRowHash(fields);

      db.prepare(`
        INSERT INTO audit_log_entries (
          audit_entry_id, book_id, occurred_at, actor_id, profile_mode,
          governance_mode, sod_mode,
          self_attested, module_key, action_type, entity_type, entity_id,
          request_id, correlation_id, batch_id, idempotency_key,
          before_state_json, after_state_json, prev_hash, row_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        fields.auditEntryId,
        fields.bookId,
        fields.occurredAt,
        fields.actorId,
        fields.profileMode,
        fields.governanceMode,
        fields.sodMode,
        fields.selfAttested ? 1 : 0,
        fields.moduleKey,
        fields.actionType,
        fields.entityType,
        fields.entityId,
        fields.requestId,
        fields.correlationId,
        fields.batchId,
        fields.idempotencyKey,
        fields.beforeStateJson,
        fields.afterStateJson,
        fields.prevHash,
        rowHash
      );

      return { ...fields, rowHash };
    });
  }

  function listAuditEntries(bookId, { limit = 100 } = {}) {
    return db
      .prepare(`
        SELECT audit_entry_id AS auditEntryId, book_id AS bookId, occurred_at AS occurredAt,
               actor_id AS actorId, profile_mode AS profileMode,
               governance_mode AS governanceMode, sod_mode AS sodMode,
               self_attested AS selfAttested,
               module_key AS moduleKey, action_type AS actionType, entity_type AS entityType,
               entity_id AS entityId, request_id AS requestId, correlation_id AS correlationId,
               batch_id AS batchId, idempotency_key AS idempotencyKey,
               before_state_json AS beforeStateJson, after_state_json AS afterStateJson,
               prev_hash AS prevHash, row_hash AS rowHash
        FROM audit_log_entries
        WHERE book_id = ?
        ORDER BY seq_id ASC
        LIMIT ?
      `)
      .all(String(bookId), Math.min(500, Math.max(1, Number(limit || 100))))
      .map((r) => ({ ...r, selfAttested: Boolean(r.selfAttested) }));
  }

  function verifyAuditChain(bookId) {
    const rows = listAuditEntries(bookId, { limit: 100000 });
    let expectedPrev = '';
    for (const r of rows) {
      if (r.prevHash !== expectedPrev) {
        return { valid: false, checkedCount: rows.length, brokenAtEntryId: r.auditEntryId, reason: 'PREV_HASH_MISMATCH' };
      }
      const recomputed = computeAuditRowHash(r);
      if (r.rowHash !== recomputed) {
        return { valid: false, checkedCount: rows.length, brokenAtEntryId: r.auditEntryId, reason: 'ROW_HASH_MISMATCH' };
      }
      expectedPrev = r.rowHash;
    }
    return { valid: true, checkedCount: rows.length, headHash: expectedPrev };
  }

  return { appendAuditEntry, listAuditEntries, verifyAuditChain };
}
