import crypto from 'node:crypto';
import { deriveCatalogPathFingerprints } from '../../security/file-hardening.js';

const MAX_TARGETS = 512;
const MAX_OPERATION_KEY_LENGTH = 256;

export class CatalogPathReservationError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.name = 'CatalogPathReservationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function validationError(message) {
  return new CatalogPathReservationError('INVALID_ARGUMENT', message, 400);
}

function readSecret(db) {
  const secret = db.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get()?.path_claim_hmac_secret;
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new CatalogPathReservationError('PATH_CLAIM_KEY_UNAVAILABLE', 'Catalog path-claim key is missing or invalid; refusing reservation operations.', 500);
  }
  return secret;
}

function hmac(secret, purpose, value) {
  return crypto.createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(purpose, 'utf8').update('\0').update(value, 'utf8').digest('hex');
}

function canonicalRequestJson(value, depth = 0) {
  if (depth > 32) throw validationError('Idempotency request data is nested too deeply.');
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw validationError('Idempotency request data contains a non-finite number.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalRequestJson(item, depth + 1)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw validationError('Idempotency request data must contain only plain JSON objects.');
    }
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return '{' + keys.map((key) =>
      JSON.stringify(key) + ':' + canonicalRequestJson(value[key], depth + 1)
    ).join(',') + '}';
  }
  throw validationError('Idempotency request data must be JSON-compatible.');
}

function deriveRequestHmac(secret, requestFingerprint, manifestHmac) {
  const canonical = requestFingerprint === undefined || requestFingerprint === null
    ? 'manifest:' + manifestHmac
    : canonicalRequestJson(requestFingerprint);
  if (Buffer.byteLength(canonical, 'utf8') > 1024 * 1024) {
    throw validationError('Idempotency request data exceeds the 1 MiB limit.');
  }
  return hmac(secret, 'catalog-path-request-v1', canonical);
}

function cleanIdentity(value, label) {
  if (typeof value !== 'string') throw validationError(label + ' is required.');
  const clean = value.trim();
  if (!clean || clean.length > 128 || /[\p{Cc}\p{Cf}]/u.test(clean)) {
    throw validationError(label + ' must be a non-empty, bounded identifier.');
  }
  return clean;
}

function prepareTargets(rawTargets, secret) {
  if (!Array.isArray(rawTargets) || rawTargets.length < 1 || rawTargets.length > MAX_TARGETS) {
    throw validationError('A reservation must contain between 1 and ' + MAX_TARGETS + ' targets.');
  }

  const targets = rawTargets.map((target, index) => {
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      throw validationError('Target ' + (index + 1) + ' must be an object.');
    }
    const targetRole = typeof target.targetRole === 'string' ? target.targetRole.trim() : '';
    if (!/^[a-z][a-z0-9._-]{0,63}$/.test(targetRole)) {
      throw validationError('Target ' + (index + 1) + ' has an invalid target role.');
    }

    const hasModuleGuid = target.moduleGuid !== undefined && target.moduleGuid !== null;
    const hasModuleType = target.moduleType !== undefined && target.moduleType !== null;
    if (hasModuleGuid !== hasModuleType) {
      throw validationError('Target ' + (index + 1) + ' must supply both module GUID and module type, or neither.');
    }
    const moduleGuid = hasModuleGuid ? cleanIdentity(target.moduleGuid, 'Module GUID') : null;
    const moduleType = hasModuleType ? cleanIdentity(target.moduleType, 'Module type') : null;
    if (moduleType && !/^[a-z][a-z0-9._-]{0,63}$/.test(moduleType)) {
      throw validationError('Target ' + (index + 1) + ' has an invalid module type.');
    }
    if (typeof target.relativePath !== 'string' || target.relativePath.length > 4096) {
      throw validationError('Target ' + (index + 1) + ' must have a bounded relative path.');
    }

    let fingerprints;
    try {
      fingerprints = deriveCatalogPathFingerprints(target.relativePath, secret);
    } catch (error) {
      throw new CatalogPathReservationError('INVALID_PATH', error.message, 400);
    }
    return {
      targetRole,
      moduleGuid,
      moduleType,
      canonicalRelativePath: fingerprints.canonicalRelativePath,
      comparisonKey: fingerprints.comparisonKey,
      componentDepth: fingerprints.componentDepth,
      prefixFingerprints: fingerprints.prefixFingerprints,
    };
  });

  const identities = new Set();
  for (const target of targets) {
    const identity = target.targetRole + '\0' + (target.moduleGuid || '') + '\0' + (target.moduleType || '');
    if (identities.has(identity)) {
      throw validationError('A reservation cannot contain duplicate target-role/module identities.');
    }
    identities.add(identity);
  }

  return targets.sort((a, b) => {
    const left = a.targetRole + '\0' + (a.moduleGuid || '') + '\0' + (a.moduleType || '') + '\0' + a.comparisonKey;
    const right = b.targetRole + '\0' + (b.moduleGuid || '') + '\0' + (b.moduleType || '') + '\0' + b.comparisonKey;
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function mapDatabaseConflict(error) {
  const message = String(error?.message || '');
  if (/Catalog module GUID is already bound to a different ERP identity or module type/i.test(message)) {
    return new CatalogPathReservationError('MODULE_IDENTITY_CONFLICT', 'The module GUID is already bound to a different immutable ERP/module identity.', 409);
  }
  if (/Catalog path claim overlaps another generation/i.test(message) ||
      /Catalog path claim overlaps a legacy reservation/i.test(message) ||
      /UNIQUE constraint failed: catalog_path_claims\.comparison_key/i.test(message)) {
    return new CatalogPathReservationError('PATH_NAMESPACE_CONFLICT', 'One or more requested Catalog paths conflict with an existing generation.', 409);
  }
  return error;
}

function parseGeneration(row, claims) {
  if (!row) return null;
  let terminalMetadata = {};
  try {
    terminalMetadata = JSON.parse(row.terminal_metadata_json || '{}');
  } catch {
    terminalMetadata = { invalidStoredMetadata: true };
  }
  return Object.freeze({
    generationId: row.generation_id,
    erpGuid: row.erp_guid,
    lifecycleState: row.lifecycle_state,
    schemaVersion: row.schema_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    terminalMetadata,
    claims: Object.freeze(claims.map((claim) => Object.freeze({
      claimId: claim.claim_id,
      targetRole: claim.target_role,
      moduleGuid: claim.module_guid,
      moduleType: claim.module_type,
      relativePath: claim.canonical_relative_path,
      componentDepth: claim.component_depth,
      state: claim.claim_state,
    }))),
  });
}

function readGenerationInTransaction(db, generationId, erpGuid) {
  const row = db.prepare('SELECT generation_id, erp_guid, lifecycle_state, schema_version, created_at, updated_at, terminal_metadata_json FROM catalog_path_generations WHERE generation_id = ? AND erp_guid = ?')
    .get(generationId, erpGuid);
  if (!row) return null;
  const claims = db.prepare('SELECT claim_id, target_role, module_guid, module_type, canonical_relative_path, component_depth, claim_state FROM catalog_path_claims WHERE generation_id = ? ORDER BY target_role, module_guid, module_type, claim_id')
    .all(generationId);
  return parseGeneration(row, claims);
}

function validateCleanupProof(proof, generation, allowedOutcomes) {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    throw new CatalogPathReservationError('CLEANUP_PROOF_REQUIRED', 'A complete cleanup evidence record is required before releasing or retiring path claims.', 409);
  }
  const proofId = typeof proof.proofId === 'string' ? proof.proofId.trim() : '';
  const evidenceRef = typeof proof.evidenceRef === 'string' ? proof.evidenceRef.trim() : '';
  const verifiedAt = typeof proof.verifiedAt === 'string' ? proof.verifiedAt.trim() : '';
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(proofId) || !/^[A-Za-z0-9._:-]{1,200}$/.test(evidenceRef) ||
      !Number.isFinite(Date.parse(verifiedAt)) || !allowedOutcomes.includes(proof.outcome) ||
      !Array.isArray(proof.verifiedClaimIds)) {
    throw new CatalogPathReservationError('CLEANUP_PROOF_INVALID', 'Cleanup evidence must include a proof ID, evidence reference, timestamp, accepted outcome and verified claim IDs.', 400);
  }

  const expected = generation.claims.map((claim) => claim.claimId).sort();
  const supplied = proof.verifiedClaimIds.map((id) => String(id)).sort();
  if (expected.length !== supplied.length || expected.some((claimId, index) => claimId !== supplied[index]) ||
      new Set(supplied).size !== supplied.length) {
    throw new CatalogPathReservationError('CLEANUP_PROOF_INCOMPLETE', 'Cleanup evidence must cover every claim in this generation exactly once.', 409);
  }

  return Object.freeze({
    proofId,
    evidenceRef,
    verifiedAt: new Date(verifiedAt).toISOString(),
    outcome: proof.outcome,
    verifiedClaimIds: expected,
  });
}

/**
 * Additive Catalog migration for idempotent reservation operation records.
 * Must run inside createCatalog()'s existing startup write transaction.
 */
export function ensureCatalogPathReservationApiSchema(db) {
  db.exec("CREATE TABLE IF NOT EXISTS catalog_path_operations (operation_key_hmac TEXT PRIMARY KEY CHECK (length(operation_key_hmac) = 64 AND operation_key_hmac NOT GLOB '*[^0-9a-f]*'), generation_id TEXT NOT NULL UNIQUE REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT, erp_guid TEXT NOT NULL, manifest_hmac TEXT NOT NULL CHECK (length(manifest_hmac) = 64 AND manifest_hmac NOT GLOB '*[^0-9a-f]*'), request_hmac TEXT NOT NULL DEFAULT '' CHECK (request_hmac = '' OR (length(request_hmac) = 64 AND request_hmac NOT GLOB '*[^0-9a-f]*')), created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_catalog_path_operations_erp_guid ON catalog_path_operations(erp_guid);");

  const operationColumns = new Set(
    db.prepare('PRAGMA table_info(catalog_path_operations)').all().map((column) => column.name)
  );
  if (!operationColumns.has('request_hmac')) {
    db.exec("ALTER TABLE catalog_path_operations ADD COLUMN request_hmac TEXT NOT NULL DEFAULT ''");
  }

  // Existing records predate request fingerprints. Bind them to their existing
  // manifest fingerprint, so legacy API callers can still retry the exact
  // manifest while new route callers fail closed if semantic request data
  // cannot be verified.
  const secret = readSecret(db);
  const legacyOperations = db.prepare(
    "SELECT operation_key_hmac, manifest_hmac FROM catalog_path_operations WHERE request_hmac = ''"
  ).all();
  const updateLegacyRequest = db.prepare(
    'UPDATE catalog_path_operations SET request_hmac = ? WHERE operation_key_hmac = ?'
  );
  for (const operation of legacyOperations) {
    updateLegacyRequest.run(
      deriveRequestHmac(secret, null, operation.manifest_hmac),
      operation.operation_key_hmac
    );
  }

  const currentVersion = Number(db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get()?.version || 0);
  if (currentVersion > 5) {
    throw new Error('Catalog path-reservation schema version ' + currentVersion + ' is newer than this application supports.');
  }
  db.prepare('INSERT OR IGNORE INTO catalog_path_schema_migrations (version, applied_at) VALUES (2, ?)').run(new Date().toISOString());
  db.prepare('INSERT OR IGNORE INTO catalog_path_schema_migrations (version, applied_at) VALUES (5, ?)').run(new Date().toISOString());
}

export function createCatalogPathReservations({ catalogDb, withCatalogTransaction }) {
  if (!catalogDb || typeof withCatalogTransaction !== 'function') {
    throw new TypeError('Catalog path reservations require a Catalog database and transaction wrapper.');
  }

  function acquire({ operationKey, erpGuid: rawErpGuid, targets: rawTargets, requestFingerprint = null } = {}) {
    if (typeof operationKey !== 'string' || !operationKey.trim() || operationKey.length > MAX_OPERATION_KEY_LENGTH) {
      throw validationError('Operation key must be a non-empty string of at most ' + MAX_OPERATION_KEY_LENGTH + ' characters.');
    }
    const cleanOperationKey = operationKey.trim();
    const erpGuid = cleanIdentity(rawErpGuid, 'ERP GUID');

    try {
      return withCatalogTransaction(() => {
        const secret = readSecret(catalogDb);
        const targets = prepareTargets(rawTargets, secret);
        const manifest = targets.map((target) => ({
          targetRole: target.targetRole,
          moduleGuid: target.moduleGuid,
          moduleType: target.moduleType,
          comparisonKey: target.comparisonKey,
          componentDepth: target.componentDepth,
        }));
        const manifestHmac = hmac(secret, 'catalog-path-manifest-v1', JSON.stringify(manifest));
        const operationKeyHmac = hmac(secret, 'catalog-path-operation-v1', cleanOperationKey);
        const requestHmac = deriveRequestHmac(secret, requestFingerprint, manifestHmac);

        const existingOperation = catalogDb.prepare('SELECT generation_id, erp_guid, manifest_hmac, request_hmac FROM catalog_path_operations WHERE operation_key_hmac = ?')
          .get(operationKeyHmac);
        if (existingOperation) {
          if (existingOperation.erp_guid !== erpGuid || existingOperation.manifest_hmac !== manifestHmac || existingOperation.request_hmac !== requestHmac) {
            throw new CatalogPathReservationError('IDEMPOTENCY_KEY_REUSED', 'This operation key is already bound to a different ERP identity or target manifest.', 409);
          }
          const existing = readGenerationInTransaction(catalogDb, existingOperation.generation_id, erpGuid);
          if (!existing) {
            throw new CatalogPathReservationError('RESERVATION_RECORD_INCONSISTENT', 'The idempotency record has no matching generation.', 500);
          }
          // A completed, evidence-backed provisioning rollback may be retried
          // with the same idempotency key. In-progress, active, manual-repair,
          // and terminally retired generations are never silently replaced.
          if (!(existing.lifecycleState === 'retired' && existing.terminalMetadata.provisioningRollback)) {
            return Object.freeze({ ...existing, operationReused: true });
          }
        }

        const generationId = crypto.randomUUID();
        const now = new Date().toISOString();
        catalogDb.prepare("INSERT INTO catalog_path_generations (generation_id, erp_guid, lifecycle_state, schema_version, created_at, updated_at) VALUES (?, ?, 'provisioning', 1, ?, ?)")
          .run(generationId, erpGuid, now, now);

        const insertClaim = catalogDb.prepare("INSERT INTO catalog_path_claims (claim_id, generation_id, erp_guid, module_guid, module_type, target_role, canonical_relative_path, comparison_key, component_depth, claim_state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)");
        const insertPrefix = catalogDb.prepare('INSERT INTO catalog_path_claim_prefixes (claim_id, generation_id, component_depth, prefix_hmac) VALUES (?, ?, ?, ?)');

        for (const target of targets) {
          const claimId = crypto.randomUUID();
          insertClaim.run(claimId, generationId, erpGuid, target.moduleGuid, target.moduleType, target.targetRole,
            target.canonicalRelativePath, target.comparisonKey, target.componentDepth, now, now);
          target.prefixFingerprints.forEach((fingerprint, index) => {
            insertPrefix.run(claimId, generationId, index + 1, fingerprint);
          });
        }

        if (existingOperation) {
          const operationUpdate = catalogDb.prepare(
            'UPDATE catalog_path_operations SET generation_id = ?, erp_guid = ?, manifest_hmac = ?, request_hmac = ?, created_at = ? WHERE operation_key_hmac = ?'
          ).run(generationId, erpGuid, manifestHmac, requestHmac, now, operationKeyHmac);
          if (Number(operationUpdate.changes) !== 1) {
            throw new CatalogPathReservationError('IDEMPOTENCY_RECORD_STALE', 'The provisioning retry record changed during acquisition.', 409);
          }
        } else {
          catalogDb.prepare('INSERT INTO catalog_path_operations (operation_key_hmac, generation_id, erp_guid, manifest_hmac, request_hmac, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(operationKeyHmac, generationId, erpGuid, manifestHmac, requestHmac, now);
        }

        const acquired = readGenerationInTransaction(catalogDb, generationId, erpGuid);
        return Object.freeze({ ...acquired, operationReused: false });
      });
    } catch (error) {
      throw mapDatabaseConflict(error);
    }
  }

  function read({ generationId, erpGuid: rawErpGuid } = {}) {
    const cleanGenerationId = cleanIdentity(generationId, 'Generation ID');
    const erpGuid = cleanIdentity(rawErpGuid, 'ERP GUID');
    // A savepoint keeps the two SELECTs on one snapshot while remaining
    // safe when the caller already owns an outer Catalog transaction.
    catalogDb.exec('SAVEPOINT catalog_path_reservation_read;');
    try {
      const result = readGenerationInTransaction(catalogDb, cleanGenerationId, erpGuid);
      catalogDb.exec('RELEASE SAVEPOINT catalog_path_reservation_read;');
      return result;
    } catch (error) {
      try {
        catalogDb.exec('ROLLBACK TO SAVEPOINT catalog_path_reservation_read;');
        catalogDb.exec('RELEASE SAVEPOINT catalog_path_reservation_read;');
      } catch { /* preserve original error */ }
      throw error;
    }
  }

  function readByOperationKey({ operationKey, requestFingerprint } = {}) {
    if (typeof operationKey !== 'string' || !operationKey.trim() || operationKey.length > MAX_OPERATION_KEY_LENGTH) {
      throw validationError('Operation key must be a non-empty string of at most ' + MAX_OPERATION_KEY_LENGTH + ' characters.');
    }
    const secret = readSecret(catalogDb);
    const operationKeyHmac = hmac(secret, 'catalog-path-operation-v1', operationKey.trim());
    const row = catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, manifest_hmac AS manifestHmac, request_hmac AS requestHmac FROM catalog_path_operations WHERE operation_key_hmac = ?'
    ).get(operationKeyHmac);
    if (!row) return null;
    if (requestFingerprint !== undefined && requestFingerprint !== null) {
      const expectedRequestHmac = deriveRequestHmac(secret, requestFingerprint, row.manifestHmac);
      if (row.requestHmac !== expectedRequestHmac) {
        throw new CatalogPathReservationError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key is already bound to a different request.', 409);
      }
    }
    const generation = read({ generationId: row.generationId, erpGuid: row.erpGuid });
    return generation ? Object.freeze({ ...generation, operationReused: true }) : null;
  }

  function transition({ generationId, erpGuid: rawErpGuid, action, cleanupProof } = {}) {
    const cleanGenerationId = cleanIdentity(generationId, 'Generation ID');
    const erpGuid = cleanIdentity(rawErpGuid, 'ERP GUID');
    const now = new Date().toISOString();

    return withCatalogTransaction(() => {
      const generation = readGenerationInTransaction(catalogDb, cleanGenerationId, erpGuid);
      if (!generation) {
        throw new CatalogPathReservationError('GENERATION_NOT_FOUND', 'Catalog path generation was not found for this ERP identity.', 404);
      }

      const idempotentTarget = {
        activate: ['active', 'active'],
        cleanup_pending: ['cleanup_pending', 'cleanup_pending'],
        manual_repair: ['manual_repair', 'manual_repair'],
      }[action];
      if (idempotentTarget &&
          generation.lifecycleState === idempotentTarget[0] &&
          generation.claims.every((claim) => claim.state === idempotentTarget[1])) {
        return generation;
      }
      if (action === 'retire' && generation.lifecycleState === 'retired' && generation.terminalMetadata.cleanupProof) {
        const repeatedProof = validateCleanupProof(cleanupProof, generation, ['terminally_resolved']);
        if (JSON.stringify(repeatedProof) === JSON.stringify(generation.terminalMetadata.cleanupProof)) return generation;
        throw new CatalogPathReservationError('TRANSITION_PROOF_MISMATCH', 'This generation was already retired with different cleanup evidence.', 409);
      }

      let fromStates;
      let nextState;
      let claimFromStates;
      let claimNextState;
      let terminalMetadata = generation.terminalMetadata;

      switch (action) {
        case 'activate':
          fromStates = ['provisioning'];
          nextState = 'active';
          claimFromStates = ['reserved'];
          claimNextState = 'active';
          break;
        case 'cleanup_pending':
          fromStates = ['provisioning', 'active'];
          nextState = 'cleanup_pending';
          claimFromStates = ['reserved', 'active'];
          claimNextState = 'cleanup_pending';
          break;
        case 'manual_repair':
          fromStates = ['provisioning', 'active', 'cleanup_pending'];
          nextState = 'manual_repair';
          claimFromStates = ['reserved', 'active', 'cleanup_pending'];
          claimNextState = 'manual_repair';
          break;
        case 'retire': {
          fromStates = ['cleanup_pending', 'manual_repair'];
          nextState = 'retired';
          claimFromStates = ['cleanup_pending', 'manual_repair'];
          claimNextState = 'tombstoned';
          const proof = validateCleanupProof(cleanupProof, generation, ['terminally_resolved']);
          terminalMetadata = { ...terminalMetadata, cleanupProof: proof };
          break;
        }
        default:
          throw validationError('Unsupported Catalog path generation transition.');
      }

      if (!fromStates.includes(generation.lifecycleState)) {
        throw new CatalogPathReservationError('INVALID_GENERATION_TRANSITION',
          'Cannot apply ' + action + ' to a generation in state ' + generation.lifecycleState + '.', 409);
      }

      if (action === 'retire') {
        const claimUpdate = catalogDb.prepare("UPDATE catalog_path_claims SET claim_state = 'tombstoned', canonical_relative_path = NULL, updated_at = ? WHERE generation_id = ? AND claim_state IN ('cleanup_pending', 'manual_repair')")
          .run(now, cleanGenerationId);
        if (Number(claimUpdate.changes) !== generation.claims.length) {
          throw new CatalogPathReservationError('CLAIM_STATE_INCONSISTENT', 'Not every path claim was in a retireable state.', 409);
        }
      } else {
        const placeholders = claimFromStates.map(() => '?').join(', ');
        const claimUpdate = catalogDb.prepare('UPDATE catalog_path_claims SET claim_state = ?, updated_at = ? WHERE generation_id = ? AND claim_state IN (' + placeholders + ')')
          .run(claimNextState, now, cleanGenerationId, ...claimFromStates);
        if (Number(claimUpdate.changes) !== generation.claims.length) {
          throw new CatalogPathReservationError('CLAIM_STATE_INCONSISTENT', 'Not every path claim matched the generation transition.', 409);
        }
      }

      const metadataJson = JSON.stringify(terminalMetadata);
      const update = catalogDb.prepare('UPDATE catalog_path_generations SET lifecycle_state = ?, updated_at = ?, terminal_metadata_json = ? WHERE generation_id = ? AND erp_guid = ? AND lifecycle_state = ?')
        .run(nextState, now, metadataJson, cleanGenerationId, erpGuid, generation.lifecycleState);
      if (Number(update.changes) !== 1) {
        throw new CatalogPathReservationError('STALE_GENERATION_STATE', 'Catalog path generation changed during transition.', 409);
      }
      return readGenerationInTransaction(catalogDb, cleanGenerationId, erpGuid);
    });
  }

  function releaseProvisioning({ generationId, erpGuid: rawErpGuid, cleanupProof } = {}) {
    const cleanGenerationId = cleanIdentity(generationId, 'Generation ID');
    const erpGuid = cleanIdentity(rawErpGuid, 'ERP GUID');
    const now = new Date().toISOString();

    return withCatalogTransaction(() => {
      const generation = readGenerationInTransaction(catalogDb, cleanGenerationId, erpGuid);
      if (!generation) {
        throw new CatalogPathReservationError('GENERATION_NOT_FOUND', 'Catalog path generation was not found for this ERP identity.', 404);
      }
      if (generation.lifecycleState === 'retired' && generation.terminalMetadata.provisioningRollback) {
        const repeatedProof = validateCleanupProof(cleanupProof, generation, ['removed', 'quarantined']);
        if (JSON.stringify(repeatedProof) === JSON.stringify(generation.terminalMetadata.provisioningRollback)) return generation;
        throw new CatalogPathReservationError('RELEASE_PROOF_MISMATCH', 'This provisioning generation was already released with different cleanup evidence.', 409);
      }
      if (generation.lifecycleState !== 'provisioning') {
        throw new CatalogPathReservationError('INVALID_GENERATION_TRANSITION',
          'Only a provisioning generation can be released after a failed provisioning rollback.', 409);
      }

      const proof = validateCleanupProof(cleanupProof, generation, ['removed', 'quarantined']);
      const claimUpdate = catalogDb.prepare("UPDATE catalog_path_claims SET claim_state = 'released', updated_at = ? WHERE generation_id = ? AND claim_state = 'reserved'")
        .run(now, cleanGenerationId);
      if (Number(claimUpdate.changes) !== generation.claims.length) {
        throw new CatalogPathReservationError('CLAIM_STATE_INCONSISTENT', 'Not every provisioning claim could be safely released.', 409);
      }

      const terminalMetadata = JSON.stringify({ ...generation.terminalMetadata, provisioningRollback: proof });
      const update = catalogDb.prepare("UPDATE catalog_path_generations SET lifecycle_state = 'retired', updated_at = ?, terminal_metadata_json = ? WHERE generation_id = ? AND erp_guid = ? AND lifecycle_state = 'provisioning'")
        .run(now, terminalMetadata, cleanGenerationId, erpGuid);
      if (Number(update.changes) !== 1) {
        throw new CatalogPathReservationError('STALE_GENERATION_STATE', 'Catalog path generation changed during release.', 409);
      }
      return readGenerationInTransaction(catalogDb, cleanGenerationId, erpGuid);
    });
  }

  return Object.freeze({ acquire, read, readByOperationKey, transition, releaseProvisioning });
}
