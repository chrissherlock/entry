/**
 * Optional Provider-Neutral Catalog Audit Archiver (`src/models/catalog/audit-archiver.js`, #714).
 *
 * Opt-in incremental archival of Catalog audit events to an external destination adapter:
 * - Verifies the local SHA-256 hash chain before archiving any batch; refuses to archive tampered history.
 * - Maintains restart-safe durable checkpoints (`catalog_audit_archive_checkpoints` & `catalog_audit_archive_batches`).
 * - Emits verifiable batch manifests (event range, count, chain head hash, payload SHA-256).
 * - Never blocks primary application writes if the archival destination is unavailable; records backlog & health status.
 */

import crypto from 'node:crypto';
import { createCatalogAuditEvents } from './audit-events.js';

export const ARCHIVE_MANIFEST_VERSION = 1;

export function ensureAuditArchiverSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_audit_archive_batches (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      destination_id    TEXT NOT NULL,
      batch_key         TEXT NOT NULL UNIQUE,
      from_event_id     INTEGER NOT NULL CHECK (from_event_id > 0),
      to_event_id       INTEGER NOT NULL CHECK (to_event_id >= from_event_id),
      event_count       INTEGER NOT NULL CHECK (event_count > 0),
      head_hash         TEXT NOT NULL,
      ndjson_sha256     TEXT NOT NULL,
      manifest_json     TEXT NOT NULL,
      status            TEXT NOT NULL DEFAULT 'archived' CHECK (status IN ('archived', 'failed')),
      remote_object_ref TEXT NOT NULL DEFAULT '',
      last_error        TEXT NOT NULL DEFAULT '',
      created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS catalog_audit_archive_state (
      destination_id         TEXT PRIMARY KEY,
      last_archived_event_id INTEGER NOT NULL DEFAULT 0,
      last_archived_head_hash TEXT NOT NULL DEFAULT '',
      last_success_at        TEXT,
      last_failure_at        TEXT,
      last_error             TEXT NOT NULL DEFAULT '',
      integrity_status       TEXT NOT NULL DEFAULT 'unknown' CHECK (integrity_status IN ('unknown', 'valid', 'tampered'))
    );
  `);
}

export function createCatalogAuditArchiver(db, { destinationId = 'default', adapter = null, batchSize = 500 } = {}) {
  const auditEvents = createCatalogAuditEvents(db);
  ensureAuditArchiverSchema(db);
  const destId = String(destinationId || 'default').trim();
  const maxBatch = Math.max(1, Math.min(5000, Number(batchSize) || 500));

  function getState() {
    const row = db.prepare('SELECT * FROM catalog_audit_archive_state WHERE destination_id = ?').get(destId);
    const maxEventId = Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM catalog_audit_events').get().maxId);
    const lastArchived = Number(row?.last_archived_event_id || 0);
    return {
      destinationId: destId,
      configured: typeof adapter?.putArchiveBatch === 'function',
      lastArchivedEventId: lastArchived,
      lastArchivedHeadHash: row?.last_archived_head_hash || '',
      backlogCount: Math.max(0, maxEventId - lastArchived),
      lastSuccessAt: row?.last_success_at || null,
      lastFailureAt: row?.last_failure_at || null,
      lastError: row?.last_error || '',
      integrityStatus: row?.integrity_status || 'unknown',
    };
  }

  function upsertState(fields) {
    db.prepare(`
      INSERT INTO catalog_audit_archive_state (
        destination_id, last_archived_event_id, last_archived_head_hash,
        last_success_at, last_failure_at, last_error, integrity_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(destination_id) DO UPDATE SET
        last_archived_event_id = excluded.last_archived_event_id,
        last_archived_head_hash = excluded.last_archived_head_hash,
        last_success_at = excluded.last_success_at,
        last_failure_at = excluded.last_failure_at,
        last_error = excluded.last_error,
        integrity_status = excluded.integrity_status
    `).run(
      destId,
      fields.lastArchivedEventId,
      fields.lastArchivedHeadHash,
      fields.lastSuccessAt,
      fields.lastFailureAt,
      fields.lastError,
      fields.integrityStatus
    );
  }

  async function archivePendingBatch() {
    if (typeof adapter?.putArchiveBatch !== 'function') {
      return { archived: false, reason: 'not-configured', state: getState() };
    }
    const state = getState();
    const integrity = auditEvents.verify();
    if (!integrity.valid) {
      upsertState({
        ...state,
        lastFailureAt: new Date().toISOString(),
        lastError: `Local audit chain integrity failed at event ${integrity.eventId}: ${integrity.reason}`,
        integrityStatus: 'tampered',
      });
      return { archived: false, reason: 'integrity-failed', integrity, state: getState() };
    }

    const rows = db.prepare(`
      SELECT id, event_version AS eventVersion, actor_id AS actorId, actor,
        auth_method AS authMethod, action, target_type AS targetType, target_id AS targetId,
        outcome, reason_code AS reasonCode, request_id AS requestId, source_ip AS sourceIp,
        user_agent AS userAgent, details_json AS detailsJson, occurred_at AS occurredAt,
        previous_hash AS previousHash, event_hash AS eventHash
      FROM catalog_audit_events
      WHERE id > ?
      ORDER BY id ASC
      LIMIT ?
    `).all(state.lastArchivedEventId, maxBatch);

    if (rows.length === 0) {
      upsertState({ ...state, integrityStatus: 'valid', lastError: '' });
      return { archived: false, reason: 'up-to-date', state: getState() };
    }

    const fromEventId = Number(rows[0].id);
    const toEventId = Number(rows[rows.length - 1].id);
    const headHash = String(rows[rows.length - 1].eventHash);
    const ndjson = rows.map((r) => JSON.stringify({ ...r, id: Number(r.id) })).join('\n') + '\n';
    const ndjsonSha256 = crypto.createHash('sha256').update(ndjson, 'utf8').digest('hex');
    const batchKey = `${destId}:${fromEventId}-${toEventId}:${headHash.slice(0, 16)}`;

    const manifest = {
      manifestVersion: ARCHIVE_MANIFEST_VERSION,
      destinationId: destId,
      batchKey,
      fromEventId,
      toEventId,
      eventCount: rows.length,
      headHash,
      ndjsonSha256,
      exportedAt: new Date().toISOString(),
    };

    try {
      const upload = await adapter.putArchiveBatch({ batchKey, manifest, ndjson });
      const remoteObjectRef = String(upload?.objectRef || batchKey);
      const now = new Date().toISOString();
      db.prepare(`
        INSERT OR IGNORE INTO catalog_audit_archive_batches (
          destination_id, batch_key, from_event_id, to_event_id, event_count,
          head_hash, ndjson_sha256, manifest_json, status, remote_object_ref, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'archived', ?, ?)
      `).run(destId, batchKey, fromEventId, toEventId, rows.length, headHash, ndjsonSha256, JSON.stringify(manifest), remoteObjectRef, now);

      upsertState({
        lastArchivedEventId: toEventId,
        lastArchivedHeadHash: headHash,
        lastSuccessAt: now,
        lastFailureAt: state.lastFailureAt,
        lastError: '',
        integrityStatus: 'valid',
      });
      return { archived: true, manifest, remoteObjectRef, state: getState() };
    } catch (err) {
      const now = new Date().toISOString();
      const errMsg = String(err?.message || err).slice(0, 300);
      upsertState({
        ...state,
        lastFailureAt: now,
        lastError: errMsg,
        integrityStatus: 'valid',
      });
      return { archived: false, reason: 'destination-error', error: errMsg, state: getState() };
    }
  }

  return {
    getState,
    archivePendingBatch,
  };
}
