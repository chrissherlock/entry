/**
 * Audit log recording and querying for user, role, period, and ledger
 * actions, capturing actor duty/timezone context and UTC/local timestamps.
 */

import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import {
  DEFAULT_TIMEZONE,
  formatLocalTimestampWithOffset,
  normalizeUtcTimestamp,
} from '../ledger/db.js';

const ADMIN_ROLE_KEYS = new Set(['admin', 'it_admin', 'security_admin', 'compliance_officer']);

export function createAuditLog(db) {
  const selectUserTimezone = db.prepare('SELECT timezone FROM users WHERE id = ?');

  const insertStmt = db.prepare(`
    INSERT INTO audit_logs (
      actor_user_id,
      actor_username,
      actor_duty,
      actor_role,
      actor_timezone,
      actor_tz_name,
      action,
      target_type,
      target_id,
      target_label,
      details_json,
      created_at_local,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function resolveActorTimezone(actor) {
    if (actor?.timezone) return actor.timezone;
    if (actor?.id) {
      const row = selectUserTimezone.get(Number(actor.id));
      if (row?.timezone) return row.timezone;
    }
    return DEFAULT_TIMEZONE;
  }

  function resolveActorDuty(actor) {
    if (!actor) return 'system';
    if (actor.activeDuty === 'admin' || actor.activeDuty === 'operator') {
      return actor.activeDuty;
    }
    return ADMIN_ROLE_KEYS.has(actor.role) ? 'admin' : 'operator';
  }

  const lookupLocalUserStmt = db.prepare('SELECT id FROM users WHERE id = ?');

  function resolveLocalActorUserId(actor) {
    const rawId = actor?.id;
    if (rawId === null || rawId === undefined || rawId === '') return null;
    const numericId = Number(rawId);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) return null;
    return lookupLocalUserStmt.get(numericId) ? numericId : null;
  }

  function record({
    actor = null,
    action,
    targetType,
    targetId = '',
    targetLabel = '',
    details = {},
  }) {
    const actorUserId = resolveLocalActorUserId(actor);
    const actorUsername = actor?.username || 'system';
    const actorDuty = resolveActorDuty(actor);
    const actorRole = actor?.role ? String(actor.role) : '';
    const createdAt = utcNowIso();
    const localStamp = formatLocalTimestampWithOffset(createdAt, resolveActorTimezone(actor));

    const info = insertStmt.run(
      actorUserId,
      actorUsername,
      actorDuty,
      actorRole,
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
      actorDuty,
      actorRole,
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

    const MIGRATION_ACTIONS_SQL =
      "('migration.promote', 'config.package_apply', 'system.deidentify_clone', 'system.clone_unmasked', 'system.cloned_unmasked')";
    const rows = cleanTarget === 'migration'
      ? db
          .prepare(`
            SELECT
              id,
              actor_user_id AS actorUserId,
              actor_username AS actorUsername,
              actor_duty AS actorDuty,
              actor_role AS actorRole,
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
            WHERE target_type = 'migration' OR action IN ${MIGRATION_ACTIONS_SQL}
            ORDER BY created_at DESC, id DESC
            LIMIT ?
          `)
          .all(safeLimit)
      : cleanTarget
      ? db
          .prepare(`
            SELECT
              id,
              actor_user_id AS actorUserId,
              actor_username AS actorUsername,
              actor_duty AS actorDuty,
              actor_role AS actorRole,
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
              actor_duty AS actorDuty,
              actor_role AS actorRole,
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
        actorDuty: row.actorDuty || 'operator',
        actorRole: row.actorRole || '',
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
