import {
  DEFAULT_TIMEZONE,
  formatLocalTimestampWithOffset,
  normalizeUtcTimestamp,
  utcNowIso,
} from './db.js';

export function createAuditLog(db) {
  const selectUserTimezone = db.prepare('SELECT timezone FROM users WHERE id = ?');

  const insertStmt = db.prepare(`
    INSERT INTO audit_logs (
      actor_user_id,
      actor_username,
      actor_timezone,
      actor_tz_name,
      action,
      target_type,
      target_id,
      target_label,
      details_json,
      created_at_local,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function resolveActorTimezone(actor) {
    if (actor?.timezone) return actor.timezone;
    if (actor?.id) {
      const row = selectUserTimezone.get(Number(actor.id));
      if (row?.timezone) return row.timezone;
    }
    return DEFAULT_TIMEZONE;
  }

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
    const localStamp = formatLocalTimestampWithOffset(createdAt, resolveActorTimezone(actor));

    const info = insertStmt.run(
      actorUserId,
      actorUsername,
      localStamp.timezone,
      localStamp.tzName,
      String(action),
      String(targetType),
      String(targetId ?? ''),
      String(targetLabel ?? ''),
      JSON.stringify(details ?? {}),
      localStamp.localIso,
      createdAt
    );

    return {
      id: Number(info.lastInsertRowid),
      actorUserId,
      actorUsername,
      actorTimezone: localStamp.timezone,
      actorTzName: localStamp.tzName,
      action: String(action),
      targetType: String(targetType),
      targetId: String(targetId ?? ''),
      targetLabel: String(targetLabel ?? ''),
      details: details ?? {},
      createdAt,
      createdAtLocal: localStamp.localIso,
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
              actor_timezone AS actorTimezone,
              actor_tz_name AS actorTzName,
              action,
              target_type AS targetType,
              target_id AS targetId,
              target_label AS targetLabel,
              details_json AS detailsJson,
              created_at_local AS createdAtLocal,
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
              actor_timezone AS actorTimezone,
              actor_tz_name AS actorTzName,
              action,
              target_type AS targetType,
              target_id AS targetId,
              target_label AS targetLabel,
              details_json AS detailsJson,
              created_at_local AS createdAtLocal,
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
      const createdAt = normalizeUtcTimestamp(row.createdAt);
      const actorTimezone = row.actorTimezone || DEFAULT_TIMEZONE;
      const fallback =
        !row.createdAtLocal || !row.actorTzName
          ? formatLocalTimestampWithOffset(createdAt, actorTimezone)
          : null;

      return {
        id: Number(row.id),
        actorUserId: row.actorUserId !== null ? Number(row.actorUserId) : null,
        actorUsername: row.actorUsername,
        actorTimezone,
        actorTzName: row.actorTzName || fallback.tzName,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        targetLabel: row.targetLabel,
        details,
        createdAt,
        createdAtLocal: row.createdAtLocal || fallback.localIso,
      };
    });
  }

  return {
    record,
    list,
  };
}
