/**
 * Shared Maker-Checker Approval Workflow Engine (`packages/shared-runtime/maker-checker.js`, #928).
 *
 * Provides a reusable, tenant/entity/ledger-scoped dual-control approval state machine
 * with immutable payload-hash binding, strict server-side Segregation of Duties (SoD),
 * explicit sole-trader/personal self-attestation mode, and append-only audit events.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from './sqlite.js';

export class MakerCheckerError extends Error {
  constructor(message, status = 400, code = 'MAKER_CHECKER_ERROR', details = null) {
    super(message);
    this.name = 'MakerCheckerError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function ensureMakerCheckerSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS maker_checker_requests (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key   TEXT NOT NULL UNIQUE,
      module_key        TEXT NOT NULL,
      entity_id         TEXT NOT NULL DEFAULT 'default',
      ledger_id         INTEGER NOT NULL DEFAULT 1,
      action_type       TEXT NOT NULL,
      target_type       TEXT NOT NULL,
      target_id         TEXT NOT NULL,
      payload_json      TEXT NOT NULL,
      payload_sha256    TEXT NOT NULL,
      governance_mode   TEXT NOT NULL DEFAULT 'MULTI_USER_SOD'
                          CHECK (governance_mode IN ('MULTI_USER_SOD', 'SOLE_TRADER', 'PERSONAL_BOOK')),
      status            TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
                          CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED')),
      maker_id          TEXT NOT NULL,
      checker_id        TEXT,
      self_attested     INTEGER NOT NULL DEFAULT 0 CHECK (self_attested IN (0, 1)),
      decision_reason   TEXT NOT NULL DEFAULT '',
      created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      decided_at        TEXT
    );

    CREATE TABLE IF NOT EXISTS maker_checker_events (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id    INTEGER NOT NULL REFERENCES maker_checker_requests(id) ON DELETE RESTRICT,
      event_type    TEXT NOT NULL CHECK (event_type IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED')),
      actor_id      TEXT NOT NULL,
      reason        TEXT NOT NULL DEFAULT '',
      payload_sha256 TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TRIGGER IF NOT EXISTS trg_maker_checker_status_transition
    BEFORE UPDATE OF status ON maker_checker_requests
    WHEN OLD.status != 'PENDING_APPROVAL' OR NEW.status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED')
    BEGIN
      SELECT RAISE(ABORT, 'MAKER_CHECKER_INVALID_STATUS_TRANSITION');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_maker_checker_payload_immutable
    BEFORE UPDATE OF payload_json, payload_sha256, maker_id, module_key, entity_id, ledger_id
    ON maker_checker_requests
    BEGIN
      SELECT RAISE(ABORT, 'MAKER_CHECKER_PAYLOAD_IMMUTABLE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_maker_checker_events_append_only_update
    BEFORE UPDATE ON maker_checker_events
    BEGIN
      SELECT RAISE(ABORT, 'MAKER_CHECKER_EVENTS_APPEND_ONLY');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_maker_checker_events_append_only_delete
    BEFORE DELETE ON maker_checker_events
    BEGIN
      SELECT RAISE(ABORT, 'MAKER_CHECKER_EVENTS_APPEND_ONLY');
    END;
  `);
}

function hashPayload(payload) {
  const json = JSON.stringify(payload ?? {});
  return { json, sha256: crypto.createHash('sha256').update(json).digest('hex') };
}

export function createMakerCheckerService(db) {
  ensureMakerCheckerSchema(db);

  function mapRequest(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      idempotencyKey: row.idempotency_key,
      moduleKey: row.module_key,
      entityId: row.entity_id,
      ledgerId: Number(row.ledger_id),
      actionType: row.action_type,
      targetType: row.target_type,
      targetId: row.target_id,
      payload: JSON.parse(row.payload_json),
      payloadSha256: row.payload_sha256,
      governanceMode: row.governance_mode,
      status: row.status,
      makerId: row.maker_id,
      checkerId: row.checker_id || null,
      selfAttested: Boolean(row.self_attested),
      decisionReason: row.decision_reason || '',
      createdAt: row.created_at,
      decidedAt: row.decided_at || null,
    };
  }

  function submitRequest({
    idempotencyKey,
    moduleKey,
    entityId = 'default',
    ledgerId = 1,
    actionType,
    targetType,
    targetId,
    payload = {},
    makerId,
    governanceMode = 'MULTI_USER_SOD',
  } = {}) {
    const cleanKey = String(idempotencyKey || '').trim();
    const cleanModule = String(moduleKey || '').trim();
    const cleanAction = String(actionType || '').trim();
    const cleanTargetType = String(targetType || '').trim();
    const cleanTargetId = String(targetId || '').trim();
    const cleanMaker = String(makerId || '').trim();
    const cleanMode = String(governanceMode || 'MULTI_USER_SOD').toUpperCase();

    if (!cleanKey || !cleanModule || !cleanAction || !cleanTargetType || !cleanTargetId || !cleanMaker) {
      throw new MakerCheckerError('idempotencyKey, moduleKey, actionType, targetType, targetId, and makerId are required.', 400, 'INVALID_APPROVAL_REQUEST');
    }
    if (!['MULTI_USER_SOD', 'SOLE_TRADER', 'PERSONAL_BOOK'].includes(cleanMode)) {
      throw new MakerCheckerError(`Unsupported governanceMode "${governanceMode}".`, 400, 'INVALID_GOVERNANCE_MODE');
    }

    const { json, sha256 } = hashPayload(payload);

    return withTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM maker_checker_requests WHERE idempotency_key = ?').get(cleanKey);
      if (existing) {
        if (existing.payload_sha256 !== sha256 || existing.module_key !== cleanModule || existing.entity_id !== String(entityId)) {
          throw new MakerCheckerError('idempotencyKey was already used with a different approval payload.', 409, 'APPROVAL_IDEMPOTENCY_CONFLICT');
        }
        return { request: mapRequest(existing), idempotentReplay: true };
      }

      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO maker_checker_requests (
          idempotency_key, module_key, entity_id, ledger_id, action_type,
          target_type, target_id, payload_json, payload_sha256,
          governance_mode, status, maker_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)
      `).run(
        cleanKey, cleanModule, String(entityId), Number(ledgerId), cleanAction,
        cleanTargetType, cleanTargetId, json, sha256, cleanMode, cleanMaker, now
      );
      const reqId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO maker_checker_events (request_id, event_type, actor_id, reason, payload_sha256, created_at)
        VALUES (?, 'SUBMITTED', ?, '', ?, ?)
      `).run(reqId, cleanMaker, sha256, now);

      const created = db.prepare('SELECT * FROM maker_checker_requests WHERE id = ?').get(reqId);
      return { request: mapRequest(created), idempotentReplay: false };
    });
  }

  function decideRequest({
    requestId,
    decision,
    checkerId,
    reason = '',
    expectedPayloadSha256 = null,
    entityId = null,
    ledgerId = null,
  } = {}) {
    const cleanDecision = String(decision || '').trim().toUpperCase();
    const cleanChecker = String(checkerId || '').trim();
    const cleanReason = String(reason || '').trim();
    if (!['APPROVED', 'REJECTED', 'CANCELLED'].includes(cleanDecision)) {
      throw new MakerCheckerError(`Invalid decision "${decision}". Expected APPROVED, REJECTED, or CANCELLED.`, 400, 'INVALID_DECISION');
    }
    if (!cleanChecker) {
      throw new MakerCheckerError('checkerId is required.', 400, 'CHECKER_REQUIRED');
    }

    return withTransaction(db, () => {
      const row = db.prepare('SELECT * FROM maker_checker_requests WHERE id = ?').get(Number(requestId));
      if (!row) throw new MakerCheckerError(`Approval request #${requestId} not found.`, 404, 'APPROVAL_REQUEST_NOT_FOUND');
      if (entityId !== null && String(row.entity_id) !== String(entityId)) {
        throw new MakerCheckerError('Approval request is outside the authorized entity scope.', 403, 'APPROVAL_SCOPE_MISMATCH');
      }
      if (ledgerId !== null && Number(row.ledger_id) !== Number(ledgerId)) {
        throw new MakerCheckerError('Approval request is outside the authorized ledger scope.', 403, 'APPROVAL_SCOPE_MISMATCH');
      }
      if (row.status !== 'PENDING_APPROVAL') {
        throw new MakerCheckerError(`Approval request #${requestId} is already ${row.status}.`, 409, 'APPROVAL_ALREADY_DECIDED');
      }
      if (expectedPayloadSha256 && String(expectedPayloadSha256).toLowerCase() !== row.payload_sha256) {
        throw new MakerCheckerError('Approval payload digest does not match the submitted snapshot.', 409, 'PAYLOAD_HASH_MISMATCH');
      }

      const isSelf = cleanChecker.toLowerCase() === String(row.maker_id).toLowerCase();
      let selfAttested = 0;
      if (cleanDecision === 'APPROVED' && isSelf) {
        if (row.governance_mode === 'MULTI_USER_SOD') {
          throw new MakerCheckerError(
            'Segregation of Duties violation: maker cannot approve their own request in MULTI_USER_SOD mode.',
            403,
            'SOD_SELF_APPROVAL_FORBIDDEN'
          );
        }
        if (cleanReason.length < 5) {
          throw new MakerCheckerError('Self-attested approval requires an explicit reason of at least 5 characters.', 400, 'SELF_ATTESTATION_REASON_REQUIRED');
        }
        selfAttested = 1;
      }
      if (cleanDecision === 'REJECTED' && cleanReason.length < 5) {
        throw new MakerCheckerError('Rejecting an approval request requires a reason of at least 5 characters.', 400, 'REJECTION_REASON_REQUIRED');
      }
      if (cleanDecision === 'CANCELLED' && !isSelf) {
        throw new MakerCheckerError('Only the original maker can cancel a pending request.', 403, 'CANCEL_MAKER_ONLY');
      }

      const now = utcNowIso();
      db.prepare(`
        UPDATE maker_checker_requests
        SET status = ?, checker_id = ?, self_attested = ?, decision_reason = ?, decided_at = ?
        WHERE id = ? AND status = 'PENDING_APPROVAL'
      `).run(cleanDecision, cleanChecker, selfAttested, cleanReason, now, Number(requestId));

      db.prepare(`
        INSERT INTO maker_checker_events (request_id, event_type, actor_id, reason, payload_sha256, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(Number(requestId), cleanDecision, cleanChecker, cleanReason, row.payload_sha256, now);

      return mapRequest(db.prepare('SELECT * FROM maker_checker_requests WHERE id = ?').get(Number(requestId)));
    });
  }

  function listRequestEvents(requestId) {
    return db.prepare(`
      SELECT id, request_id AS requestId, event_type AS eventType, actor_id AS actorId,
             reason, payload_sha256 AS payloadSha256, created_at AS createdAt
      FROM maker_checker_events
      WHERE request_id = ?
      ORDER BY id ASC
    `).all(Number(requestId)).map((r) => ({ ...r, id: Number(r.id), requestId: Number(r.requestId) }));
  }

  return {
    submitRequest,
    decideRequest,
    listRequestEvents,
  };
}
