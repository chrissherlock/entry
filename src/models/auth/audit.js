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
import {
  resolveGovernanceAndSodState,
  buildPairedSodViolationPayload,
} from '../shared/cross-module-audit-contract.js';

const ADMIN_ROLE_KEYS = new Set(['admin', 'it_admin', 'security_admin', 'compliance_officer']);

function ensureAuditGovernanceColumns(db) {
  const cols = new Set(
    db.prepare('PRAGMA table_info(audit_logs)').all().map((c) => String(c.name))
  );
  if (!cols.has('governance_mode')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN governance_mode TEXT');
  }
  if (!cols.has('sod_mode')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN sod_mode TEXT');
  }
  if (!cols.has('paired_audit_id')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN paired_audit_id INTEGER');
  }
  if (!cols.has('sod_violation_json')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN sod_violation_json TEXT');
  }
}

export function createAuditLog(db, options = {}) {
  ensureAuditGovernanceColumns(db);
  let governanceModeProvider =
    typeof options?.getGovernanceMode === 'function' ? options.getGovernanceMode : null;

  function setGovernanceModeProvider(fn) {
    governanceModeProvider = typeof fn === 'function' ? fn : null;
  }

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
      governance_mode,
      sod_mode,
      paired_audit_id,
      sod_violation_json,
      created_at_local,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    governanceMode = null,
    pairedAuditId = null,
    sodViolation = null,
  }) {
    const actorUserId = resolveLocalActorUserId(actor);
    const actorUsername = actor?.username || 'system';
    const actorDuty = resolveActorDuty(actor);
    const actorRole = actor?.role ? String(actor.role) : '';
    const createdAt = utcNowIso();
    const localStamp = formatLocalTimestampWithOffset(createdAt, resolveActorTimezone(actor));
    let resolvedRawGov = governanceMode;
    if (!resolvedRawGov && governanceModeProvider) {
      try {
        resolvedRawGov = governanceModeProvider();
      } catch {
        resolvedRawGov = null;
      }
    }
    if (!resolvedRawGov && actor?.governanceMode) {
      resolvedRawGov = actor.governanceMode;
    }
    const govState = resolveGovernanceAndSodState(resolvedRawGov);
    const validatedSod = sodViolation
      ? buildPairedSodViolationPayload({
          ...sodViolation,
          governanceMode: sodViolation.governanceMode ?? govState.governanceMode,
          pairedAuditRef: sodViolation.pairedAuditRef ?? (pairedAuditId !== null && pairedAuditId !== undefined ? `audit_logs:${pairedAuditId}` : ''),
        })
      : null;
    const sodViolationJson = validatedSod ? JSON.stringify(validatedSod) : null;
    const finalDetails = validatedSod ? { ...(details ?? {}), sodViolation: validatedSod } : (details ?? {});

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
      JSON.stringify(finalDetails),
      govState.governanceMode,
      govState.sodMode,
      pairedAuditId !== null && pairedAuditId !== undefined ? Number(pairedAuditId) : null,
      sodViolationJson,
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
      details: finalDetails,
      governanceMode: govState.governanceMode,
      sodMode: govState.sodMode,
      pairedAuditId: pairedAuditId !== null && pairedAuditId !== undefined ? Number(pairedAuditId) : null,
      sodViolation: validatedSod,
      createdAt,
      createdAtLocal: localStamp.localIso,
    };
  }

  /**
   * Emits a paired SoD violation audit record linked durably to `primaryAuditEntry` (#1218).
   */
  function recordPairedSodViolation({
    primaryAuditEntry,
    actor = null,
    conflictRuleId,
    conflictSummary = '',
    conflictingDuties = [],
    targetType = '',
    targetId = '',
    targetLabel = '',
    governanceMode = null,
    allowanceReason = null,
    blocked = false,
    explanation = '',
    compensatingControlRef = null,
    waiverRef = null,
    breakGlassRef = null,
    details = {},
  }) {
    const primaryId = Number(primaryAuditEntry?.id);
    if (!Number.isSafeInteger(primaryId) || primaryId <= 0) {
      throw new Error('recordPairedSodViolation requires a persisted primaryAuditEntry with a numeric id.');
    }
    const action = blocked || allowanceReason === 'DENIED_FAIL_CLOSED'
      ? 'sod.violation.blocked'
      : 'sod.violation.allowed';
    return record({
      actor: actor || {
        id: primaryAuditEntry.actorUserId,
        username: primaryAuditEntry.actorUsername,
        activeDuty: primaryAuditEntry.actorDuty,
        role: primaryAuditEntry.actorRole,
      },
      action,
      targetType: targetType || primaryAuditEntry.targetType || 'sod_violation',
      targetId: targetId || primaryAuditEntry.targetId || String(primaryId),
      targetLabel: targetLabel || primaryAuditEntry.targetLabel || '',
      governanceMode: governanceMode ?? primaryAuditEntry.governanceMode ?? null,
      pairedAuditId: primaryId,
      sodViolation: {
        conflictRuleId,
        conflictSummary,
        conflictingDuties,
        pairedAuditRef: `audit_logs:${primaryId}`,
        governanceMode: governanceMode ?? primaryAuditEntry.governanceMode ?? null,
        allowanceReason,
        blocked,
        explanation,
        compensatingControlRef,
        waiverRef,
        breakGlassRef,
      },
      details,
    });
  }

  /**
   * Atomically commits both a primary audit entry and its paired SoD violation
   * audit record inside a single SQLite savepoint (#1218 AC-02.1).
   */
  function recordWithPairedSodViolation({ primary, sodViolation }) {
    const sp = `sp_sod_pair_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    db.exec(`SAVEPOINT ${sp}`);
    try {
      const primaryEntry = record(primary);
      const pairedViolationEntry = recordPairedSodViolation({
        ...sodViolation,
        primaryAuditEntry: primaryEntry,
      });
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return { primaryEntry, pairedViolationEntry };
    } catch (err) {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw err;
    }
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
              governance_mode AS governanceMode,
              sod_mode AS sodMode,
              paired_audit_id AS pairedAuditId,
              sod_violation_json AS sodViolationJson,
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
              governance_mode AS governanceMode,
              sod_mode AS sodMode,
              paired_audit_id AS pairedAuditId,
              sod_violation_json AS sodViolationJson,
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
              governance_mode AS governanceMode,
              sod_mode AS sodMode,
              paired_audit_id AS pairedAuditId,
              sod_violation_json AS sodViolationJson,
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

      const govState = resolveGovernanceAndSodState(row.governanceMode);

      let sodViolation = null;
      if (row.sodViolationJson) {
        try {
          sodViolation = JSON.parse(row.sodViolationJson);
        } catch {
          sodViolation = null;
        }
      }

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
        governanceMode: row.governanceMode || govState.governanceMode,
        sodMode: row.sodMode || govState.sodMode,
        pairedAuditId: row.pairedAuditId !== null && row.pairedAuditId !== undefined ? Number(row.pairedAuditId) : null,
        sodViolation,
        createdAt,
        createdAtLocal: row.createdAtLocal || fallback.localIso,
      };
    });
  }

  return {
    record,
    recordPairedSodViolation,
    recordWithPairedSodViolation,
    list,
    setGovernanceModeProvider,
  };
}
