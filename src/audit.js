import { normalizeUtcTimestamp, utcNowIso } from './db.js';

export function createAuditLog(db) {
  const insertStmt = db.prepare(`
    INSERT INTO audit_logs (
      actor_user_id,
      actor_username,
      action,
      target_type,
      target_id,
      target_label,
      details_json,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function record({
    actor = null,
    action,
    targetType,
    targetId = '',
    targetLabel = '',
    details = {},
  }) {
    const actorUserId = actor?.id ?? null;
    const actorUsername = actor?.username || 'system';
    const createdAt = utcNowIso();

    const info = insertStmt.run(
      actorUserId,
      actorUsername,
      String(action),
      String(targetType),
      String(targetId ?? ''),
      String(targetLabel ?? ''),
      JSON.stringify(details ?? {}),
      createdAt
    );

    return {
      id: Number(info.lastInsertRowid),
      actorUserId,
      actorUsername,
      action: String(action),
      targetType: String(targetType),
      targetId: String(targetId ?? ''),
      targetLabel: String(targetLabel ?? ''),
      details: details ?? {},
      createdAt,
    };
  }

  function list({ limit = 100, targetType = '' } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const cleanTarget = typeof targetType === 'string' ? targetType.trim().toLowerCase() : '';

    const rows = cleanTarget
      ? db
          .prepare(`
            SELECT
              id,
              actor_user_id AS actorUserId,
              actor_username AS actorUsername,
              action,
              target_type AS targetType,
              target_id AS targetId,
              target_label AS targetLabel,
              details_json AS detailsJson,
              created_at AS createdAt
            FROM audit_logs
            WHERE target_type = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `)
          .all(cleanTarget, safeLimit)
      : db
          .prepare(`
            SELECT
              id,
              actor_user_id AS actorUserId,
              actor_username AS actorUsername,
              action,
              target_type AS targetType,
              target_id AS targetId,
              target_label AS targetLabel,
              details_json AS detailsJson,
              created_at AS createdAt
            FROM audit_logs
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `)
          .all(safeLimit);

    return rows.map((row) => {
      let details = {};
      try {
        details = JSON.parse(row.detailsJson || '{}');
      } catch {
        details = {};
      }
      return {
        id: Number(row.id),
        actorUserId: row.actorUserId !== null ? Number(row.actorUserId) : null,
        actorUsername: row.actorUsername,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        targetLabel: row.targetLabel,
        details,
        createdAt: normalizeUtcTimestamp(row.createdAt),
      };
    });
  }

  return {
    record,
    list,
  };
}
