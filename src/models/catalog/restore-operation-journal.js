import crypto from 'node:crypto';

const TERMINAL_STATES = new Set(['succeeded', 'rolled_back', 'manual_repair']);
const SAFE_DISPOSITIONS = new Set([
  'published_and_verified',
  'prior_state_restored_and_verified',
  'rollback_failed_manual_repair_fence_retained',
  'partial_or_ambiguous_manual_repair_fence_retained',
  'generation_fenced_manual_repair',
  'generation_already_manual_repair',
  'generation_missing_manual_review',
  'cleanup_verified_before_journal_terminal',
  'owned_targets_removed_and_generation_retired',
  'cleanup_incomplete_or_unverified_manual_repair',
  'cross_store_state_retained_or_cleanup_unverified_manual_repair',
]);
const INTERRUPTED_DISPOSITIONS = new Set([
  'generation_fenced_manual_repair',
  'generation_already_manual_repair',
  'generation_missing_manual_review',
  'cleanup_verified_before_journal_terminal',
]);
const STATUS_BY_PHASE = Object.freeze({
  prepared: 'staged',
  publishing: 'publishing',
  books_published: 'publishing',
  attachments_published: 'publishing',
  databases_published: 'publishing',
  registered: 'publishing',
  activated: 'publishing',
  verified: 'verified',
  succeeded: 'published',
  rolled_back: 'rolled_back',
  manual_repair: 'manual_repair_required',
});

const PHASES = new Set([
  'prepared',
  'publishing',
  'books_published',
  'attachments_published',
  'databases_published',
  'registered',
  'activated',
  'verified',
  ...TERMINAL_STATES,
]);

function transaction(db, callback) {
  const ownsTransaction = !db.isTransaction;
  if (ownsTransaction) db.exec('BEGIN IMMEDIATE;');
  try {
    const result = callback();
    if (ownsTransaction) db.exec('COMMIT;');
    return result;
  } catch (error) {
    if (ownsTransaction) {
      try { db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    }
    throw error;
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) =>
      JSON.stringify(key) + ':' + stableJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

function validateRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('A restore operation journal record is required.');
  }
  const operationId = String(record.operationId || '').trim();
  const mode = String(record.mode || '').trim();
  const generationId = String(record.generationId || '').trim();
  const erpGuid = String(record.erpGuid || '').trim();
  const archiveSha256 = String(record.archiveSha256 || '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(operationId) ||
      !['restore_as_new', 'overwrite_same_tenant'].includes(mode) ||
      !generationId || generationId.length > 128 ||
      !erpGuid || erpGuid.length > 128 ||
      !/^[a-f0-9]{64}$/.test(archiveSha256) ||
      !record.plan || typeof record.plan !== 'object') {
    throw new TypeError('The restore operation journal identity, mode, digest or plan is invalid.');
  }
  return { operationId, mode, generationId, erpGuid, archiveSha256 };
}

/** Additive, restore-specific durable journal schema. */
export function ensureCatalogRestoreOperationJournalSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_restore_operations (
      operation_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK (mode IN ('restore_as_new', 'overwrite_same_tenant')),
      generation_id TEXT NOT NULL,
      erp_guid TEXT NOT NULL,
      archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256) = 64),
      plan_json TEXT NOT NULL,
      recovery_root TEXT,
      recovery_manifest_sha256 TEXT,
      phase TEXT NOT NULL CHECK (phase IN (
        'prepared', 'publishing', 'books_published', 'attachments_published',
        'databases_published', 'registered', 'activated', 'verified',
        'succeeded', 'rolled_back', 'manual_repair'
      )),
      disposition TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_restore_operations_incomplete
      ON catalog_restore_operations(phase, updated_at);
    CREATE INDEX IF NOT EXISTS idx_catalog_restore_operations_generation
      ON catalog_restore_operations(generation_id, erp_guid);
  `);
}

export function createCatalogRestoreOperationJournal(db) {
  function create(record) {
    const identity = validateRecord(record);
    const now = new Date().toISOString();
    const planJson = stableJson(record.plan);
    db.prepare(`
      INSERT INTO catalog_restore_operations (
        operation_id, mode, generation_id, erp_guid, archive_sha256,
        plan_json, recovery_root, recovery_manifest_sha256, phase,
        disposition, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'prepared', NULL, ?, ?)
    `).run(
      identity.operationId,
      identity.mode,
      identity.generationId,
      identity.erpGuid,
      identity.archiveSha256,
      planJson,
      record.recoveryRoot || null,
      record.recoveryManifestSha256 || null,
      now,
      now,
    );
    return Object.freeze({ ...identity, phase: 'prepared', createdAt: now });
  }

  function advance(operationId, phase, { recoveryRoot, recoveryManifestSha256, disposition = null } = {}) {
    if (!PHASES.has(phase)) throw new TypeError('Unsupported restore journal phase.');
    const now = new Date().toISOString();
    return transaction(db, () => {
      const current = db.prepare('SELECT phase FROM catalog_restore_operations WHERE operation_id = ?').get(operationId);
      if (!current) throw new Error('Restore operation journal record was not found.');
      if (TERMINAL_STATES.has(current.phase) && current.phase !== phase) {
        throw new Error('A terminal restore operation journal record cannot be changed.');
      }
      db.prepare(`
        UPDATE catalog_restore_operations
        SET phase = ?,
            recovery_root = COALESCE(?, recovery_root),
            recovery_manifest_sha256 = COALESCE(?, recovery_manifest_sha256),
            disposition = ?,
            updated_at = ?
        WHERE operation_id = ?
      `).run(phase, recoveryRoot || null, recoveryManifestSha256 || null, disposition, now, operationId);
      return db.prepare('SELECT * FROM catalog_restore_operations WHERE operation_id = ?').get(operationId);
    });
  }

  function listIncomplete() {
    return db.prepare(`
      SELECT operation_id AS operationId, mode, generation_id AS generationId,
             erp_guid AS erpGuid, archive_sha256 AS archiveSha256, plan_json AS planJson,
             recovery_root AS recoveryRoot, recovery_manifest_sha256 AS recoveryManifestSha256,
             phase, disposition, created_at AS createdAt, updated_at AS updatedAt
      FROM catalog_restore_operations
      WHERE phase NOT IN ('succeeded', 'rolled_back', 'manual_repair')
      ORDER BY created_at, operation_id
    `).all().map((row) => Object.freeze({ ...row }));
  }

  function reconcileIncomplete() {
    return transaction(db, () => {
      const operations = listIncomplete();
      const quarantined = [];
      for (const operation of operations) {
        const generation = db.prepare(`
          SELECT lifecycle_state AS lifecycleState, terminal_metadata_json AS terminalMetadataJson
          FROM catalog_path_generations
          WHERE generation_id = ? AND erp_guid = ?
        `).get(operation.generationId, operation.erpGuid);
        let disposition = 'generation_missing_manual_review';
        if (generation && ['provisioning', 'active', 'cleanup_pending'].includes(generation.lifecycleState)) {
          const now = new Date().toISOString();
          const claims = db.prepare(`
            UPDATE catalog_path_claims
            SET claim_state = 'manual_repair', updated_at = ?
            WHERE generation_id = ? AND claim_state IN ('reserved', 'active', 'cleanup_pending')
          `).run(now, operation.generationId);
          const expected = db.prepare(
            'SELECT COUNT(*) AS count FROM catalog_path_claims WHERE generation_id = ?'
          ).get(operation.generationId).count;
          const updated = db.prepare(`
            UPDATE catalog_path_generations
            SET lifecycle_state = 'manual_repair',
                updated_at = ?,
                terminal_metadata_json = json_set(
                  COALESCE(terminal_metadata_json, '{}'),
                  '$.manualRepair',
                  json_object(
                    'reasonCode', 'RESTORE_INTERRUPTED_ON_STARTUP',
                    'operationId', ?,
                    'recordedAt', ?
                  )
                )
            WHERE generation_id = ? AND erp_guid = ?
              AND lifecycle_state IN ('provisioning', 'active', 'cleanup_pending')
          `).run(now, operation.operationId, now, operation.generationId, operation.erpGuid);
          if (Number(claims.changes) !== Number(expected) || Number(updated.changes) !== 1) {
            throw new Error('Interrupted restore could not fence every generation claim for manual repair.');
          }
          disposition = 'generation_fenced_manual_repair';
        } else if (generation?.lifecycleState === 'manual_repair') {
          const now = new Date().toISOString();
          db.prepare(`
            UPDATE catalog_path_claims
            SET claim_state = 'manual_repair', updated_at = ?
            WHERE generation_id = ? AND claim_state IN ('reserved', 'active', 'cleanup_pending')
          `).run(now, operation.generationId);
          const states = db.prepare(
            'SELECT claim_state FROM catalog_path_claims WHERE generation_id = ?'
          ).all(operation.generationId);
          if (states.length === 0 || states.some((claim) => claim.claim_state !== 'manual_repair')) {
            throw new Error('An interrupted restore generation is already marked manual_repair but its complete claim set is not fenced.');
          }
          disposition = 'generation_already_manual_repair';
        } else if (generation?.lifecycleState === 'retired' && operation.mode === 'restore_as_new') {
          // Cleanup can durably retire a provisioning generation immediately
          // before the restore journal records rolled_back. Treat that narrow
          // crash window as rolled back only when the generation's own cleanup
          // proof exactly covers every released claim and records removal.
          const terminalMetadata = JSON.parse(generation.terminalMetadataJson || '{}');
          const proof = terminalMetadata.provisioningRollback;
          const claims = db.prepare(
            'SELECT claim_id AS claimId, claim_state AS claimState FROM catalog_path_claims WHERE generation_id = ? ORDER BY claim_id'
          ).all(operation.generationId);
          const verifiedClaimIds = Array.isArray(proof?.verifiedClaimIds)
            ? [...proof.verifiedClaimIds].sort()
            : [];
          const actualClaimIds = claims.map((claim) => claim.claimId);
          const proofValid = proof?.proofId === `provision-rollback:${operation.generationId}` &&
            proof?.evidenceRef === `catalog-provisioning-rollback:${operation.generationId}` &&
            proof?.outcome === 'removed' &&
            typeof proof?.verifiedAt === 'string' &&
            Number.isFinite(Date.parse(proof.verifiedAt)) &&
            claims.length > 0 &&
            claims.every((claim) => claim.claimState === 'released') &&
            JSON.stringify(verifiedClaimIds) === JSON.stringify(actualClaimIds);
          if (!proofValid) {
            throw new Error('A retired restore-as-new generation lacks complete verified cleanup proof; refusing Catalog startup.');
          }
          const now = new Date().toISOString();
          db.prepare(`
            UPDATE catalog_restore_operations
            SET phase = 'rolled_back', disposition = 'cleanup_verified_before_journal_terminal', updated_at = ?
            WHERE operation_id = ?
          `).run(now, operation.operationId);
          quarantined.push(Object.freeze({
            operationId: operation.operationId,
            generationId: operation.generationId,
            mode: operation.mode,
            previousPhase: operation.phase,
            disposition: 'cleanup_verified_before_journal_terminal',
          }));
          continue;
        } else if (!generation) {
          throw new Error('An incomplete restore journal has no recoverable generation; refusing Catalog startup.');
        } else if (generation.lifecycleState === 'retired') {
          throw new Error('A retired generation for an incomplete overwrite restore is inconsistent; refusing Catalog startup.');
        }
        const now = new Date().toISOString();
        db.prepare(`
          UPDATE catalog_restore_operations
          SET phase = 'manual_repair', disposition = ?, updated_at = ?
          WHERE operation_id = ?
        `).run(disposition, now, operation.operationId);
        quarantined.push(Object.freeze({
          operationId: operation.operationId,
          generationId: operation.generationId,
          mode: operation.mode,
          previousPhase: operation.phase,
          disposition,
        }));
      }
      return Object.freeze(quarantined);
    });
  }

  function getAuditIdentity(operationId) {
    const id = String(operationId || '').trim();
    if (!id) return null;
    const row = db.prepare(`
      SELECT operation_id AS operationId, mode,
             generation_id AS generationId, erp_guid AS erpGuid,
             phase, disposition
      FROM catalog_restore_operations
      WHERE operation_id = ?
    `).get(id);
    if (!row) return null;
    return Object.freeze({
      operationId: row.operationId,
      mode: row.mode,
      generationId: row.generationId,
      erpGuid: row.erpGuid,
      phase: PHASES.has(row.phase) ? row.phase : 'unknown',
      disposition: SAFE_DISPOSITIONS.has(row.disposition) ? row.disposition : null,
    });
  }

  function listStatuses({ limit = 50 } = {}) {
    const requestedLimit = Number(limit);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
      throw new TypeError('Restore operation status limit must be an integer between 1 and 100.');
    }
    const rows = db.prepare(`
      SELECT operation_id AS operationId, mode, generation_id AS generationId,
             erp_guid AS erpGuid, phase, disposition,
             created_at AS createdAt, updated_at AS updatedAt
      FROM catalog_restore_operations
      ORDER BY created_at DESC, operation_id DESC
      LIMIT ?
    `).all(requestedLimit);
    return Object.freeze(rows.map((row) => {
      const status = STATUS_BY_PHASE[row.phase] || 'unknown';
      return Object.freeze({
        operationId: row.operationId,
        mode: row.mode,
        generationId: row.generationId,
        erpGuid: row.erpGuid,
        status,
        phase: row.phase,
        disposition: SAFE_DISPOSITIONS.has(row.disposition) ? row.disposition : null,
        terminal: TERMINAL_STATES.has(row.phase),
        interrupted: INTERRUPTED_DISPOSITIONS.has(row.disposition),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }));
  }

  return Object.freeze({ create, advance, listIncomplete, listStatuses, getAuditIdentity, reconcileIncomplete });
}
