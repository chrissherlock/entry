import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const RECEIPT_TABLE = 'erp_identity_repair_receipts';
const ERP_GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const REQUIRED_RECEIPT_COLUMNS = [
  'receipt_id', 'operation_id', 'schema_version', 'catalog_system_id',
  'generation_id', 'fencing_token', 'actor_id', 'approver_id', 'assurance_level',
  'evidence_package_id', 'evidence_version', 'evidence_digest',
  'before_identity_json', 'after_identity_json', 'before_content_digest',
  'after_content_digest', 'prepare_event_id', 'prepare_event_hash',
  'plan_digest', 'created_at',
];

function repairError(code, message, status = 409) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function stableValue(value) {
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return { $blob: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function quoteIdentifier(value) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function readIdentityRow(db) {
  const table = db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'erp_metadata'"
  ).get();
  if (!table) throw repairError('ERP_IDENTITY_REPAIR_SCHEMA_INVALID', 'The ERP identity metadata table is unavailable.');
  const columns = new Set(db.prepare('PRAGMA table_info(erp_metadata)').all().map((column) => column.name));
  for (const name of ['id', 'erp_guid', 'slug', 'name', 'created_at', 'updated_at']) {
    if (!columns.has(name)) {
      throw repairError('ERP_IDENTITY_REPAIR_SCHEMA_INVALID', 'The ERP identity metadata schema is incomplete.');
    }
  }
  const rows = db.prepare(
    'SELECT id, erp_guid, slug, name, created_at, updated_at FROM erp_metadata ORDER BY id'
  ).all();
  if (rows.length !== 1 || Number(rows[0].id) !== 1) {
    throw repairError('ERP_IDENTITY_REPAIR_ROW_INVALID', 'The ERP identity metadata row is missing or ambiguous.');
  }
  // Keep identity receipts and audit events limited to identity metadata;
  // unrelated ERP metadata may contain secrets and remains covered only by
  // the opaque whole-database content digest.
  return stableValue(rows[0]);
}

function assertReceiptSchema(db) {
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(RECEIPT_TABLE);
  if (!table) {
    throw repairError('ERP_IDENTITY_REPAIR_RECEIPT_SCHEMA_UNAVAILABLE', 'The pre-provisioned ERP identity repair receipt schema is unavailable.');
  }
  const columns = new Set(db.prepare('PRAGMA table_info(' + quoteIdentifier(RECEIPT_TABLE) + ')').all().map((column) => column.name));
  if (REQUIRED_RECEIPT_COLUMNS.some((column) => !columns.has(column))) {
    throw repairError('ERP_IDENTITY_REPAIR_RECEIPT_SCHEMA_INVALID', 'The pre-provisioned ERP identity repair receipt schema is incomplete.');
  }
  const operationColumn = db.prepare('PRAGMA table_info(' + quoteIdentifier(RECEIPT_TABLE) + ')')
    .all().find((column) => column.name === 'operation_id');
  const indexes = db.prepare('PRAGMA index_list(' + quoteIdentifier(RECEIPT_TABLE) + ')').all();
  const operationUnique = Number(operationColumn?.pk) > 0 || indexes.some((index) => {
    if (Number(index.unique) !== 1) return false;
    return db.prepare('PRAGMA index_info(' + quoteIdentifier(index.name) + ')').all()
      .some((column) => column.name === 'operation_id');
  });
  const triggers = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?"
  ).all(RECEIPT_TABLE).map((row) => String(row.sql || '').toUpperCase());
  if (!operationUnique || !triggers.some((sql) => /BEFORE\s+UPDATE/.test(sql)) ||
      !triggers.some((sql) => /BEFORE\s+DELETE/.test(sql))) {
    throw repairError('ERP_IDENTITY_REPAIR_RECEIPT_SCHEMA_INVALID', 'The repair receipt must enforce unique operation IDs and append-only UPDATE/DELETE protection.');
  }
}

function logicalContentDigest(db) {
  const schema = db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all().map((row) => stableValue(row));
  const tableNames = schema.filter((row) => row.type === 'table' && row.name !== RECEIPT_TABLE).map((row) => row.name);
  const contents = [];
  for (const tableName of tableNames) {
    const columns = db.prepare('PRAGMA table_info(' + quoteIdentifier(tableName) + ')').all()
      .map((column) => column.name);
    const rows = db.prepare('SELECT * FROM ' + quoteIdentifier(tableName)).all()
      .map((row) => stableValue(row))
      .sort((left, right) => {
        const a = stableJson(left);
        const b = stableJson(right);
        return a < b ? -1 : a > b ? 1 : 0;
      });
    contents.push({ table: tableName, columns, rows });
  }
  return sha256(stableJson({ schema, contents }));
}

function readSnapshot(dbPath) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON; BEGIN;');
    const identity = readIdentityRow(db);
    assertReceiptSchema(db);
    const contentDigest = logicalContentDigest(db);
    db.exec('COMMIT;');
    return { identity, contentDigest };
  } catch (error) {
    try { if (db?.isTransaction) db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
    if (error?.code) throw error;
    throw repairError('ERP_IDENTITY_REPAIR_INSPECTION_FAILED', 'The ERP database could not be inspected read-only.');
  } finally {
    try { db?.close(); } catch { /* preserve original result */ }
  }
}

function findPendingReceipt(dbPath, systemId, generationId, hasCompletionEvent) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON;');
    assertReceiptSchema(db);
    const rows = db.prepare(
      'SELECT operation_id FROM ' + quoteIdentifier(RECEIPT_TABLE) +
      ' WHERE catalog_system_id = ? AND generation_id = ? ORDER BY created_at'
    ).all(Number(systemId), generationId);
    return rows.find((row) => !hasCompletionEvent(String(row.operation_id))) || null;
  } catch (error) {
    if (error?.code) throw error;
    throw repairError('ERP_IDENTITY_REPAIR_RECEIPT_READ_FAILED', 'The ERP repair receipt ledger could not be inspected safely.');
  } finally {
    try { db?.close(); } catch { /* preserve original result */ }
  }
}

function readReceipt(dbPath, operationId = null) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON;');
    assertReceiptSchema(db);
    const row = operationId
      ? db.prepare('SELECT * FROM ' + quoteIdentifier(RECEIPT_TABLE) + ' WHERE operation_id = ?').get(operationId)
      : null;
    return row ? stableValue(row) : null;
  } catch (error) {
    if (error?.code) throw error;
    throw repairError('ERP_IDENTITY_REPAIR_RECEIPT_READ_FAILED', 'The ERP repair receipt could not be inspected safely.');
  } finally {
    try { db?.close(); } catch { /* preserve original result */ }
  }
}

function resolveCatalogActor(rawSessionToken, getCatalogSessionUser) {
  if (typeof rawSessionToken !== 'string' || !rawSessionToken ||
      typeof getCatalogSessionUser !== 'function') {
    throw repairError('CATALOG_ADMIN_SESSION_REQUIRED', 'An authenticated Catalog Administrator session is required.', 401);
  }
  const user = getCatalogSessionUser(rawSessionToken);
  const id = Number(user?.id);
  const username = typeof user?.username === 'string' ? user.username.trim() : '';
  if (!Number.isSafeInteger(id) || id <= 0 || !username || username.length > 160 ||
      user?.role !== 'catalog_admin' || user?.isDisabled === true) {
    throw repairError('CATALOG_ADMIN_SESSION_REQUIRED', 'An authenticated, enabled Catalog Administrator session is required.', 401);
  }
  return Object.freeze({
    id,
    username,
    sessionFingerprint: sha256(rawSessionToken),
  });
}

function validateEvidence(evidence, target, snapshot, actor) {
  if (!evidence || evidence.verified !== true ||
      !['A', 'B'].includes(evidence.assuranceLevel) ||
      !/^[A-Za-z0-9._:-]{1,200}$/.test(String(evidence.packageId || '')) ||
      !/^[A-Za-z0-9._:-]{1,80}$/.test(String(evidence.version || '')) ||
      !SHA256_PATTERN.test(String(evidence.digest || '')) ||
      Number(evidence.catalogSystemId) !== Number(target.system.id) ||
      String(evidence.erpGuid || '').trim().toLowerCase() !== target.system.erpGuid ||
      evidence.generationId !== target.generation.generationId ||
      String(evidence.contentDigest || '').toLowerCase() !== snapshot.contentDigest) {
    throw repairError('ERP_IDENTITY_REPAIR_EVIDENCE_REJECTED', 'The evidence is incomplete, unverifiable or not bound to the exact current Catalog tenant and ERP database contents.');
  }
  if (evidence.assuranceLevel === 'A' && evidence.attestationVerified !== true) {
    throw repairError('ERP_IDENTITY_REPAIR_EVIDENCE_REJECTED', 'The Level A attestation could not be independently verified.');
  }
  if (evidence.assuranceLevel === 'B') {
    const sources = Array.isArray(evidence.sources) ? evidence.sources : [];
    const sourceIds = sources.map((source) => String(source?.sourceId || ''));
    const approval = evidence.approval || {};
    if (evidence.independentSourcesVerified !== true || sources.length < 2 ||
        sourceIds.some((id) => !/^[A-Za-z0-9._:-]{1,160}$/.test(id)) ||
        new Set(sourceIds).size !== sourceIds.length ||
        sources.some((source) => source.independent !== true) ||
        evidence.weakerAssuranceAcknowledged !== true ||
        Number(approval.approverId) <= 0 ||
        Number(approval.approverId) === actor.id ||
        approval.approverVerified !== true || approval.approverRole !== 'catalog_admin' ||
        approval.decision !== 'approved') {
      throw repairError('ERP_IDENTITY_REPAIR_LEVEL_B_APPROVAL_REQUIRED', 'Level B requires independent corroboration, explicit weaker-assurance acknowledgement and approval by a different Catalog Administrator.');
    }
  }
  return Object.freeze({
    assuranceLevel: evidence.assuranceLevel,
    packageId: String(evidence.packageId),
    version: String(evidence.version),
    digest: String(evidence.digest).toLowerCase(),
    limitations: Array.isArray(evidence.limitations) ? evidence.limitations.map(String).slice(0, 20) : [],
    approverId: evidence.assuranceLevel === 'B' ? Number(evidence.approval.approverId) : null,
    sourceIds: evidence.assuranceLevel === 'B'
      ? evidence.sources.map((source) => String(source.sourceId)).sort()
      : [],
  });
}

function validateReason(value) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < 10 || reason.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(reason)) {
    throw repairError('ERP_IDENTITY_REPAIR_REASON_REQUIRED', 'A repair reason between 10 and 1,000 printable characters is required.', 400);
  }
  return reason;
}

function validateEvidenceRef(value) {
  const ref = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9._:/-]{1,200}$/.test(ref)) {
    throw repairError('ERP_IDENTITY_REPAIR_EVIDENCE_REFERENCE_INVALID', 'A server-resolvable immutable evidence reference is required.', 400);
  }
  return ref;
}

export function createErpIdentityRepairService({
  catalogDb,
  dataDir,
  getSystemById,
  getCatalogSessionUser,
  getSystemErpDatabasePath,
  pathReservations,
  recordAudit,
  verifyAudit,
  evidenceResolver = null,
  testOnlyFaultInjector = null,
} = {}) {
  if (!catalogDb || typeof getSystemById !== 'function' ||
      typeof getCatalogSessionUser !== 'function' ||
      typeof getSystemErpDatabasePath !== 'function' ||
      !pathReservations || typeof recordAudit !== 'function' ||
      typeof verifyAudit !== 'function') {
    throw new TypeError('ERP identity repair requires Catalog identity, path-fence and audit services.');
  }
  if ((evidenceResolver || testOnlyFaultInjector) && process.env.NODE_ENV !== 'test') {
    throw new Error('Synthetic ERP identity repair evidence and fault injection are test-only.');
  }

  const canonicalDataDir = fs.realpathSync(dataDir);
  const pendingClaims = new Map();

  function inject(stage, context) {
    if (testOnlyFaultInjector) testOnlyFaultInjector(stage, Object.freeze({ ...context }));
  }

  function resolveTarget(systemId) {
    const system = getSystemById(systemId);
    if (!system || system.isArchived || !system.pathGenerationId ||
        !ERP_GUID_PATTERN.test(String(system.erpGuid || ''))) {
      throw repairError('ERP_IDENTITY_REPAIR_TARGET_INELIGIBLE', 'The Catalog target is missing, archived or has no canonical identity generation.');
    }
    const generation = pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    });
    if (!generation || !['active', 'manual_repair'].includes(generation.lifecycleState) ||
        generation.claims.length === 0 ||
        generation.claims.some((claim) => claim.state !== generation.lifecycleState)) {
      throw repairError('ERP_IDENTITY_REPAIR_TARGET_INELIGIBLE', 'The Catalog target is not in an eligible active or identity-quarantined generation.');
    }
    const dbPath = getSystemErpDatabasePath(system.id);
    const resolvedPath = path.resolve(dbPath);
    const relative = path.relative(canonicalDataDir, resolvedPath);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw repairError('ERP_IDENTITY_REPAIR_PATH_INVALID', 'The ERP database path is outside the canonical Catalog data directory.');
    }
    const stat = fs.lstatSync(resolvedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw repairError('ERP_IDENTITY_REPAIR_PATH_INVALID', 'The ERP database target is not a regular non-symlink file.');
    }
    const realPath = fs.realpathSync(resolvedPath);
    if (realPath !== resolvedPath) {
      throw repairError('ERP_IDENTITY_REPAIR_PATH_INVALID', 'The ERP database path does not resolve to its canonical file.');
    }
    return {
      system,
      generation,
      dbPath: resolvedPath,
      fileIdentity: { dev: stat.dev, ino: stat.ino },
    };
  }

  function assertSameFile(target) {
    const stat = fs.lstatSync(target.dbPath);
    if (stat.isSymbolicLink() || !stat.isFile() ||
        stat.dev !== target.fileIdentity.dev || stat.ino !== target.fileIdentity.ino) {
      throw repairError('ERP_IDENTITY_REPAIR_FILE_CHANGED', 'The ERP database file changed during repair preflight.');
    }
  }

  function appendAudit(actor, action, outcome, systemId, details, reasonCode = '') {
    const systemActor = actor?.type === 'system';
    return recordAudit({
      actorId: actor ? String(actor.id) : '',
      actor: systemActor ? 'system:' + actor.id : actor ? 'catalog-admin:' + actor.id : 'anonymous',
      authMethod: actor?.authMethod || (actor ? 'catalog-session' : 'unknown'),
      action,
      targetType: 'erp-identity-repair',
      targetId: String(systemId),
      outcome,
      reasonCode,
      details,
    });
  }

  function prepareReceipt(db, values) {
    const insert = db.prepare(
      'INSERT INTO ' + quoteIdentifier(RECEIPT_TABLE) + ' (' +
      REQUIRED_RECEIPT_COLUMNS.map(quoteIdentifier).join(', ') +
      ') VALUES (' + REQUIRED_RECEIPT_COLUMNS.map(() => '?').join(', ') + ')'
    );
    insert.run(...REQUIRED_RECEIPT_COLUMNS.map((column) => values[column]));
  }

  function buildReceipt(dbPath, operationId) {
    const row = readReceipt(dbPath, operationId);
    if (!row) return null;
    return {
      row,
      digest: sha256(stableJson(row)),
    };
  }

  function findAuditEvent(action, operationId) {
    const rows = catalogDb.prepare(
      'SELECT id, action, details_json, event_hash FROM catalog_audit_events WHERE action = ? ORDER BY id ASC'
    ).all(action);
    for (const row of rows) {
      try {
        const details = JSON.parse(row.details_json || '{}');
        if (details.operationId === operationId) {
          return { id: Number(row.id), eventHash: row.event_hash, details };
        }
      } catch { /* ignore malformed event; verifyAudit will detect it */ }
    }
    return null;
  }

  function makeCompletionEvent(actor, systemId, receipt, prepareEvent, receiptDigest) {
    return appendAudit(actor, 'catalog.erp_identity_repair.completed', 'success', systemId, {
      operationId: receipt.operation_id,
      generationId: receipt.generation_id,
      fencingSequence: Number(receipt.fencing_token),
      prepareEventId: Number(prepareEvent.id),
      prepareEventHash: prepareEvent.eventHash,
      receiptId: receipt.receipt_id,
      receiptDigest,
      assuranceLevel: receipt.assurance_level,
      beforeIdentity: JSON.parse(receipt.before_identity_json),
      afterIdentity: JSON.parse(receipt.after_identity_json),
      beforeContentDigest: receipt.before_content_digest,
      afterContentDigest: receipt.after_content_digest,
      planDigest: receipt.plan_digest,
    });
  }

  function repair({ systemId, catalogSessionToken, reason: rawReason, evidenceRef: rawEvidenceRef } = {}) {
    const operationId = crypto.randomUUID();
    let actor = null;
    let target = null;
    let claim = null;
    let prepared = false;
    try {
      actor = resolveCatalogActor(catalogSessionToken, getCatalogSessionUser);
      const reason = validateReason(rawReason);
      const evidenceRef = validateEvidenceRef(rawEvidenceRef);
      const initialTarget = resolveTarget(systemId);
      const initialSnapshot = readSnapshot(initialTarget.dbPath);
      assertSameFile(initialTarget);
      const pendingReceipt = findPendingReceipt(
        initialTarget.dbPath,
        initialTarget.system.id,
        initialTarget.generation.generationId,
        (pendingOperationId) => Boolean(findAuditEvent('catalog.erp_identity_repair.completed', pendingOperationId))
      );
      if (pendingReceipt) {
        throw repairError('ERP_IDENTITY_REPAIR_RECONCILIATION_REQUIRED', 'A previous repair has a committed receipt without a verified Catalog completion event.');
      }
      if (String(initialSnapshot.identity.erp_guid || '').trim().toLowerCase() === initialTarget.system.erpGuid) {
        throw repairError('ERP_IDENTITY_REPAIR_NOT_REQUIRED', 'The ERP database already carries the canonical Catalog identity.');
      }
      const initialEvidence = evidenceResolver
        ? evidenceResolver(evidenceRef, Object.freeze({
          systemId: initialTarget.system.id,
          erpGuid: initialTarget.system.erpGuid,
          generationId: initialTarget.generation.generationId,
          contentDigest: initialSnapshot.contentDigest,
          phase: 'preflight',
        }))
        : null;
      if (!evidenceResolver) {
        throw repairError('ERP_IDENTITY_REPAIR_EVIDENCE_UNAVAILABLE', 'No production ERP identity repair evidence verifier is configured; repair remains disabled.');
      }
      const evidence = validateEvidence(initialEvidence, initialTarget, initialSnapshot, actor);
      const beforeIdentity = initialSnapshot.identity;
      const afterIdentity = { ...beforeIdentity, erp_guid: initialTarget.system.erpGuid };
      const plan = {
        operationId,
        systemId: Number(initialTarget.system.id),
        erpGuid: initialTarget.system.erpGuid,
        generationId: initialTarget.generation.generationId,
        beforeIdentity,
        afterIdentity,
        beforeContentDigest: initialSnapshot.contentDigest,
        evidencePackageId: evidence.packageId,
        evidenceVersion: evidence.version,
        evidenceDigest: evidence.digest,
        assuranceLevel: evidence.assuranceLevel,
        actorId: actor.id,
        sessionFingerprint: actor.sessionFingerprint,
        reason,
        approverId: evidence.approverId,
      };
      const planDigest = sha256(stableJson(plan));

      appendAudit(actor, 'catalog.erp_identity_repair.requested', 'success', systemId, {
        operationId, generationId: plan.generationId, assuranceLevel: evidence.assuranceLevel,
        evidenceRef, evidencePackageId: evidence.packageId, evidenceVersion: evidence.version,
        reason, sessionFingerprint: actor.sessionFingerprint,
      });

      const ownerId = 'erp-identity-repair:' + operationId;
      claim = pathReservations.acquireMutationClaim({
        generationId: plan.generationId,
        erpGuid: plan.erpGuid,
        ownerId,
        mutationKind: 'erp_identity_repair',
      });
      target = resolveTarget(systemId);
      if (target.system.erpGuid !== plan.erpGuid ||
          target.generation.generationId !== plan.generationId ||
          target.generation.lifecycleState !== initialTarget.generation.lifecycleState) {
        throw repairError('ERP_IDENTITY_REPAIR_TARGET_CHANGED', 'The Catalog tenant or path generation changed during repair preflight.');
      }
      const currentSnapshot = readSnapshot(target.dbPath);
      assertSameFile(target);
      if (currentSnapshot.contentDigest !== plan.beforeContentDigest ||
          stableJson(currentSnapshot.identity) !== stableJson(plan.beforeIdentity)) {
        throw repairError('ERP_IDENTITY_REPAIR_CONTENT_CHANGED', 'The ERP database changed after evidence verification.');
      }
      const recheckedEvidence = validateEvidence(evidenceResolver(evidenceRef, Object.freeze({
        systemId: target.system.id,
        erpGuid: target.system.erpGuid,
        generationId: target.generation.generationId,
        contentDigest: currentSnapshot.contentDigest,
        phase: 'fenced-preflight',
      })), target, currentSnapshot, actor);
      if (recheckedEvidence.packageId !== evidence.packageId ||
          recheckedEvidence.version !== evidence.version ||
          recheckedEvidence.digest !== evidence.digest ||
          recheckedEvidence.assuranceLevel !== evidence.assuranceLevel) {
        throw repairError('ERP_IDENTITY_REPAIR_EVIDENCE_CHANGED', 'The immutable evidence package changed during repair preflight.');
      }

      const prepareEvent = appendAudit(actor, 'catalog.erp_identity_repair.prepared', 'success', systemId, {
        operationId, generationId: plan.generationId, fencingSequence: claim.fencingToken,
        planDigest, beforeIdentity, afterIdentity,
        beforeContentDigest: plan.beforeContentDigest,
        evidencePackageId: evidence.packageId, evidenceVersion: evidence.version,
        evidenceDigest: evidence.digest, assuranceLevel: evidence.assuranceLevel,
        limitations: evidence.limitations, approverId: evidence.approverId,
        sourceIds: evidence.sourceIds, reason,
      });
      prepared = true;
      inject('after_prepare_append', { operationId, systemId, generationId: plan.generationId });

      const committed = pathReservations.runFencedMutation(claim, ({ generation, fencingToken }) => {
        const fencedSystem = getSystemById(systemId);
        if (!fencedSystem || fencedSystem.isArchived ||
            fencedSystem.erpGuid !== plan.erpGuid ||
            fencedSystem.pathGenerationId !== plan.generationId ||
            generation.generationId !== plan.generationId ||
            generation.lifecycleState !== target.generation.lifecycleState ||
            fencingToken !== claim.fencingToken) {
          throw repairError('ERP_IDENTITY_REPAIR_FENCE_STALE', 'The Catalog tenant or ERP identity repair fence changed before commit.');
        }
        inject('before_erp_write', { operationId, systemId, generationId: plan.generationId });
        const writeDb = new DatabaseSync(target.dbPath);
        assertSameFile(target);
        let erpCommitted = false;
        let receipt;
        try {
          writeDb.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
          assertReceiptSchema(writeDb);
          const writeDigest = logicalContentDigest(writeDb);
          const writeIdentity = readIdentityRow(writeDb);
          if (writeDigest !== plan.beforeContentDigest ||
              stableJson(writeIdentity) !== stableJson(plan.beforeIdentity)) {
            throw repairError('ERP_IDENTITY_REPAIR_CONTENT_CHANGED', 'The ERP database changed before the fenced repair transaction.');
          }
          inject('before_compare_and_swap', {
            operationId, systemId, generationId: plan.generationId, database: writeDb,
          });
          const update = writeDb.prepare(
            'UPDATE erp_metadata SET erp_guid = ? WHERE id = 1 AND erp_guid IS ?'
          ).run(plan.erpGuid, plan.beforeIdentity.erp_guid ?? null);
          if (Number(update.changes) !== 1) {
            throw repairError('ERP_IDENTITY_REPAIR_COMPARE_AND_SWAP_FAILED', 'The ERP identity row changed before repair.');
          }
          const after = readIdentityRow(writeDb);
          if (stableJson(after) !== stableJson(plan.afterIdentity)) {
            throw repairError('ERP_IDENTITY_REPAIR_READBACK_FAILED', 'The repaired ERP identity did not match the immutable operation plan.');
          }
          const afterContentDigest = logicalContentDigest(writeDb);
          inject('after_identity_update', { operationId, systemId, generationId: plan.generationId });
          inject('before_receipt_insert', { operationId, systemId, generationId: plan.generationId });
          const receiptId = crypto.randomUUID();
          const receiptValues = {
            receipt_id: receiptId,
            operation_id: operationId,
            schema_version: 1,
            catalog_system_id: Number(plan.systemId),
            generation_id: plan.generationId,
            fencing_token: Number(fencingToken),
            actor_id: String(actor.id),
            approver_id: evidence.approverId,
            assurance_level: evidence.assuranceLevel,
            evidence_package_id: evidence.packageId,
            evidence_version: evidence.version,
            evidence_digest: evidence.digest,
            before_identity_json: stableJson(plan.beforeIdentity),
            after_identity_json: stableJson(plan.afterIdentity),
            before_content_digest: plan.beforeContentDigest,
            after_content_digest: afterContentDigest,
            prepare_event_id: Number(prepareEvent.id),
            prepare_event_hash: prepareEvent.eventHash,
            plan_digest: planDigest,
            created_at: new Date().toISOString(),
          };
          prepareReceipt(writeDb, receiptValues);
          inject('after_receipt_insert', { operationId, systemId, generationId: plan.generationId });
          inject('before_erp_commit', { operationId, systemId, generationId: plan.generationId });
          writeDb.exec('COMMIT;');
          erpCommitted = true;
          receipt = Object.freeze({ ...receiptValues });
          inject('after_erp_commit', { operationId, systemId, generationId: plan.generationId });
        } catch (error) {
          try { if (writeDb.isTransaction) writeDb.exec('ROLLBACK;'); } catch { /* preserve original failure */ }
          throw error;
        } finally {
          try { writeDb.close(); } catch { /* preserve original result */ }
        }
        if (!erpCommitted || !receipt) {
          throw repairError('ERP_IDENTITY_REPAIR_COMMIT_UNCONFIRMED', 'The ERP identity repair commit could not be confirmed.');
        }
        const receiptDigest = sha256(stableJson(receipt));
        inject('before_catalog_completion_append', { operationId, systemId, generationId: plan.generationId });
        const completionEvent = makeCompletionEvent(actor, systemId, receipt, prepareEvent, receiptDigest);
        const auditIntegrity = verifyAudit();
        if (!auditIntegrity?.valid) {
          throw repairError('ERP_IDENTITY_REPAIR_AUDIT_INTEGRITY_FAILED', 'The Catalog audit chain did not verify after the repair completion event.');
        }
        pathReservations.completeErpIdentityRepairMutationClaimInTransaction(claim, {
          operationId,
          receiptId: receipt.receipt_id,
          receiptDigest,
          auditEventId: completionEvent.id,
          auditEventHash: completionEvent.eventHash,
        });
        return { receipt, receiptDigest, completionEvent };
      });

      pendingClaims.delete(operationId);
      const finalIntegrity = verifyAudit();
      if (!finalIntegrity?.valid) {
        return { status: 'committed_audit_pending', operationId, code: 'ERP_IDENTITY_REPAIR_AUDIT_INTEGRITY_FAILED' };
      }
      return {
        status: 'completed',
        operationId,
        assuranceLevel: evidence.assuranceLevel,
        receiptId: committed.receipt.receipt_id,
        receiptDigest: committed.receiptDigest,
        auditEventId: committed.completionEvent.id,
        auditEventHash: committed.completionEvent.eventHash,
        generationState: pathReservations.read({
          generationId: plan.generationId,
          erpGuid: plan.erpGuid,
        }).lifecycleState,
      };
    } catch (error) {
      let receiptState = null;
      if (target?.dbPath) {
        try { receiptState = buildReceipt(target.dbPath, operationId); } catch { receiptState = 'unreadable'; }
      }
      if (receiptState && receiptState !== 'unreadable') {
        if (claim) pendingClaims.set(operationId, claim);
        return {
          status: 'committed_audit_pending',
          operationId,
          code: 'ERP_IDENTITY_REPAIR_AUDIT_PENDING',
          receiptId: receiptState.row.receipt_id,
          receiptDigest: receiptState.digest,
        };
      }
      if (receiptState === 'unreadable') {
        if (claim) pendingClaims.set(operationId, claim);
        return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_RECEIPT_UNREADABLE' };
      }
      try {
        appendAudit(actor, prepared ? 'catalog.erp_identity_repair.failed' : 'catalog.erp_identity_repair.rejected',
          prepared ? 'failure' : 'denied', systemId, {
            operationId,
            code: String(error?.code || 'ERP_IDENTITY_REPAIR_FAILED'),
            prepared,
            nonMutationClaim: true,
          }, String(error?.code || 'ERP_IDENTITY_REPAIR_FAILED'));
      } catch {
        // A missing failure event is not represented as a successful repair.
      }
      if (claim) {
        try { pathReservations.releaseMutationClaim(claim); } catch { /* expiry remains a durable fence */ }
      }
      return {
        status: prepared ? 'failed' : 'rejected',
        operationId,
        code: String(error?.code || 'ERP_IDENTITY_REPAIR_FAILED'),
      };
    }
  }

  function reconcile({ systemId, operationId, catalogSessionToken } = {}) {
    if (typeof operationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(operationId)) {
      throw repairError('ERP_IDENTITY_REPAIR_OPERATION_ID_INVALID', 'A valid repair operation ID is required.', 400);
    }
    const actor = resolveCatalogActor(catalogSessionToken, getCatalogSessionUser);
    const target = resolveTarget(systemId);
    const receiptState = buildReceipt(target.dbPath, operationId);
    if (!receiptState) {
      const prepareEvent = findAuditEvent('catalog.erp_identity_repair.prepared', operationId);
      if (!prepareEvent) return { status: 'not_found', operationId };
      appendAudit(actor, 'catalog.erp_identity_repair.aborted', 'failure', systemId, {
        operationId, prepareEventId: prepareEvent.id, prepareEventHash: prepareEvent.eventHash,
        reasonCode: 'ERP_RECEIPT_ABSENT',
      }, 'ERP_RECEIPT_ABSENT');
      const abandonedClaim = pendingClaims.get(operationId);
      if (abandonedClaim) {
        try { pathReservations.releaseMutationClaim(abandonedClaim); } catch { /* an expired claim remains fenced */ }
        pendingClaims.delete(operationId);
      }
      return { status: 'aborted', operationId };
    }

    const receipt = receiptState.row;
    if (Number(receipt.schema_version) !== 1 ||
        Number(receipt.catalog_system_id) !== Number(target.system.id) ||
        receipt.generation_id !== target.generation.generationId ||
        !Number.isSafeInteger(Number(receipt.fencing_token)) || Number(receipt.fencing_token) <= 0 ||
        !String(receipt.actor_id || '') ||
        !['A', 'B'].includes(receipt.assurance_level) ||
        !SHA256_PATTERN.test(receipt.evidence_digest) ||
        !SHA256_PATTERN.test(receipt.before_content_digest) ||
        !SHA256_PATTERN.test(receipt.after_content_digest) ||
        Number(receipt.prepare_event_id) <= 0 ||
        !SHA256_PATTERN.test(receipt.prepare_event_hash) ||
        !SHA256_PATTERN.test(receipt.plan_digest)) {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_RECEIPT_CONFLICT' };
    }
    const prepareEvent = catalogDb.prepare(
      'SELECT id, event_hash, details_json FROM catalog_audit_events WHERE id = ?'
    ).get(Number(receipt.prepare_event_id));
    if (!prepareEvent || prepareEvent.event_hash !== receipt.prepare_event_hash) {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_PREPARE_EVENT_MISMATCH' };
    }
    let prepareDetails;
    try { prepareDetails = JSON.parse(prepareEvent.details_json || '{}'); } catch {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_PREPARE_EVENT_INVALID' };
    }
    if (prepareDetails.operationId !== operationId ||
        prepareDetails.planDigest !== receipt.plan_digest ||
        prepareDetails.generationId !== receipt.generation_id ||
        Number(prepareDetails.fencingSequence) !== Number(receipt.fencing_token) ||
        prepareDetails.evidencePackageId !== receipt.evidence_package_id ||
        prepareDetails.evidenceVersion !== receipt.evidence_version ||
        prepareDetails.evidenceDigest !== receipt.evidence_digest ||
        prepareDetails.assuranceLevel !== receipt.assurance_level ||
        stableJson(prepareDetails.beforeIdentity) !== receipt.before_identity_json ||
        stableJson(prepareDetails.afterIdentity) !== receipt.after_identity_json ||
        prepareDetails.beforeContentDigest !== receipt.before_content_digest) {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_PLAN_MISMATCH' };
    }
    const afterSnapshot = readSnapshot(target.dbPath);
    let receiptAfterIdentity;
    let receiptBeforeIdentity;
    try {
      receiptAfterIdentity = JSON.parse(receipt.after_identity_json);
      receiptBeforeIdentity = JSON.parse(receipt.before_identity_json);
    } catch {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_RECEIPT_INVALID' };
    }
    if (String(receiptAfterIdentity.erp_guid || '').trim().toLowerCase() !== target.system.erpGuid ||
        String(receiptBeforeIdentity.erp_guid || '').trim().toLowerCase() === target.system.erpGuid ||
        afterSnapshot.contentDigest !== receipt.after_content_digest ||
        String(afterSnapshot.identity.erp_guid || '').trim().toLowerCase() !== target.system.erpGuid) {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_AFTER_STATE_MISMATCH' };
    }

    const existingCompletion = findAuditEvent('catalog.erp_identity_repair.completed', operationId);
    if (existingCompletion) {
      pendingClaims.delete(operationId);
      if (existingCompletion.details.receiptId !== receipt.receipt_id ||
          existingCompletion.details.receiptDigest !== receiptState.digest ||
          existingCompletion.details.generationId !== receipt.generation_id ||
          !verifyAudit()?.valid ||
          target.generation.lifecycleState !== 'active') {
        return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_COMPLETION_EVENT_MISMATCH' };
      }
      return { status: 'completed', operationId, auditEventId: existingCompletion.id };
    }
    if (!verifyAudit()?.valid) {
      return { status: 'indeterminate', operationId, code: 'ERP_IDENTITY_REPAIR_AUDIT_CHAIN_INVALID' };
    }

    let claim = pendingClaims.get(operationId) || null;
    if (!claim) {
      try {
        claim = pathReservations.acquireMutationClaim({
          generationId: receipt.generation_id,
          erpGuid: target.system.erpGuid,
          ownerId: 'erp-identity-repair-reconcile:' + operationId + ':' + crypto.randomUUID(),
          mutationKind: 'erp_identity_repair',
        });
      } catch (error) {
        if (error?.code === 'MUTATION_CLAIM_BUSY' || error?.code === 'MUTATION_CLAIM_EXPIRED') {
          return { status: 'committed_audit_pending', operationId, code: 'ERP_IDENTITY_REPAIR_RECONCILIATION_FENCED' };
        }
        throw error;
      }
    }

    const result = pathReservations.runFencedMutation(claim, () => {
      const reconciledSnapshot = readSnapshot(target.dbPath);
      if (reconciledSnapshot.contentDigest !== receipt.after_content_digest ||
          String(reconciledSnapshot.identity.erp_guid || '').trim().toLowerCase() !== target.system.erpGuid) {
        throw repairError('ERP_IDENTITY_REPAIR_AFTER_STATE_MISMATCH', 'The ERP database no longer matches the committed repair receipt.');
      }
      const receiptDigest = receiptState.digest;
      const completionEvent = makeCompletionEvent(actor, systemId, receipt, {
        id: Number(prepareEvent.id),
        eventHash: prepareEvent.event_hash,
      }, receiptDigest);
      const integrity = verifyAudit();
      if (!integrity?.valid) {
        throw repairError('ERP_IDENTITY_REPAIR_AUDIT_INTEGRITY_FAILED', 'The Catalog audit chain did not verify during reconciliation.');
      }
      pathReservations.completeErpIdentityRepairMutationClaimInTransaction(claim, {
        operationId,
        receiptId: receipt.receipt_id,
        receiptDigest,
        auditEventId: completionEvent.id,
        auditEventHash: completionEvent.eventHash,
      });
      return completionEvent;
    });
    pendingClaims.delete(operationId);
    return { status: 'completed', operationId, auditEventId: result.id, auditEventHash: result.eventHash };
  }

  return Object.freeze({ repair, reconcile });
}
