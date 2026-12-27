import { withTransaction } from '../ledger/db.js';
import { ensureLegalEntityAdminSchemaV1 } from './legal-entity-admin-schema.js';

function cleanText(value, field, max, { required = false } = {}) {
  const text = String(value ?? '').trim();
  if (required && !text) throw new TypeError(field + ' is required.');
  if (text.length > max) throw new TypeError(field + ' must be ' + max + ' characters or fewer.');
  return text;
}

function mapEntity(row) {
  if (!row) return null;
  return {
    accountingEntityRef: row.accountingEntityRef,
    createdAt: row.createdAt,
    displayLabel: row.displayLabel ?? null,
    description: row.description ?? '',
    metadataVersion: row.metadataVersion === null || row.metadataVersion === undefined
      ? 0 : Number(row.metadataVersion),
    metadataEventRef: row.metadataEventRef ?? null,
    metadataRecordedAt: row.metadataRecordedAt ?? null,
  };
}

export function createLegalEntityAdministrationService(db, { recordAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('An ERP SQLite database connection is required.');
  }
  if (typeof recordAudit !== 'function') {
    throw new TypeError('A same-database durable ERP audit writer is required.');
  }
  ensureLegalEntityAdminSchemaV1(db);

  function getAccountingEntity(accountingEntityRef) {
    const ref = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    return mapEntity(db.prepare(`
      SELECT e.accounting_entity_ref AS accountingEntityRef,
             e.created_at AS createdAt,
             m.display_label AS displayLabel,
             m.description AS description,
             m.version AS metadataVersion,
             m.metadata_event_ref AS metadataEventRef,
             m.recorded_at AS metadataRecordedAt
      FROM accounting_entities e
      LEFT JOIN accounting_entity_descriptive_metadata_current m
        ON m.accounting_entity_ref = e.accounting_entity_ref
      WHERE e.accounting_entity_ref = ?
    `).get(ref));
  }

  function listAccountingEntities() {
    return db.prepare(`
      SELECT e.accounting_entity_ref AS accountingEntityRef,
             e.created_at AS createdAt,
             m.display_label AS displayLabel,
             m.description AS description,
             m.version AS metadataVersion,
             m.metadata_event_ref AS metadataEventRef,
             m.recorded_at AS metadataRecordedAt
      FROM accounting_entities e
      LEFT JOIN accounting_entity_descriptive_metadata_current m
        ON m.accounting_entity_ref = e.accounting_entity_ref
      ORDER BY e.created_at, e.accounting_entity_ref
    `).all().map(mapEntity);
  }

  function createAccountingEntity({
    displayLabel,
    description = '',
    actorPrincipalRef,
    actor,
    reason,
  } = {}) {
    const label = cleanText(displayLabel, 'displayLabel', 120, { required: true });
    const detail = cleanText(description, 'description', 2000);
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    return withTransaction(db, () => {
      const inserted = db.prepare('INSERT INTO accounting_entities DEFAULT VALUES RETURNING accounting_entity_ref, created_at')
        .get();
      db.prepare(`
        INSERT INTO accounting_entity_descriptive_metadata
          (accounting_entity_ref, display_label, description, version, actor_principal_ref, reason)
        VALUES (?, ?, ?, 1, ?, ?)
      `).run(inserted.accounting_entity_ref, label, detail, principal, rationale);
      const metadata = db.prepare(`
        SELECT metadata_event_ref FROM accounting_entity_descriptive_metadata
        WHERE accounting_entity_ref = ? AND version = 1
      `).get(inserted.accounting_entity_ref);
      recordAudit(actor, 'erp.accounting_entity.created', 'accounting_entity',
        inserted.accounting_entity_ref, {
          metadataEventRef: metadata.metadata_event_ref,
          metadataVersion: 1,
          actorPrincipalRef: principal,
          reason: rationale,
        });
      return getAccountingEntity(inserted.accounting_entity_ref);
    });
  }

  function updateDescriptiveMetadata({
    accountingEntityRef,
    displayLabel,
    description = '',
    expectedVersion,
    actorPrincipalRef,
    actor,
    reason,
  } = {}) {
    const ref = cleanText(accountingEntityRef, 'accountingEntityRef', 80, { required: true });
    const label = cleanText(displayLabel, 'displayLabel', 120, { required: true });
    const detail = cleanText(description, 'description', 2000);
    const principal = cleanText(actorPrincipalRef, 'actorPrincipalRef', 160, { required: true });
    const rationale = cleanText(reason, 'reason', 500, { required: true });
    const expected = Number(expectedVersion);
    if (!Number.isSafeInteger(expected) || expected < 1) {
      throw new TypeError('A positive expectedVersion is required.');
    }
    return withTransaction(db, () => {
      const current = db.prepare(`
        SELECT metadata_event_ref AS metadataEventRef, version
        FROM accounting_entity_descriptive_metadata_current
        WHERE accounting_entity_ref = ?
      `).get(ref);
      if (!db.prepare('SELECT 1 FROM accounting_entities WHERE accounting_entity_ref = ?').get(ref)) {
        const error = new Error('Accounting entity not found.');
        error.status = 404;
        error.code = 'ACCOUNTING_ENTITY_NOT_FOUND';
        throw error;
      }
      if (!current || Number(current.version) !== expected) {
        const error = new Error('Entity descriptive metadata changed; reload before retrying.');
        error.status = 409;
        error.code = 'ENTITY_METADATA_VERSION_CONFLICT';
        throw error;
      }
      const nextVersion = Number(current.version) + 1;
      db.prepare(`
        INSERT INTO accounting_entity_descriptive_metadata
          (accounting_entity_ref, display_label, description, version, actor_principal_ref, reason, supersedes_event_ref)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(ref, label, detail, nextVersion, principal, rationale, current.metadataEventRef);
      const metadata = db.prepare(`
        SELECT metadata_event_ref FROM accounting_entity_descriptive_metadata
        WHERE accounting_entity_ref = ? AND version = ?
      `).get(ref, nextVersion);
      recordAudit(actor, 'erp.accounting_entity.metadata.updated', 'accounting_entity', ref, {
        metadataEventRef: metadata.metadata_event_ref,
        supersedesEventRef: current.metadataEventRef,
        metadataVersion: nextVersion,
        actorPrincipalRef: principal,
        reason: rationale,
      });
      return getAccountingEntity(ref);
    });
  }

  return Object.freeze({
    getAccountingEntity,
    listAccountingEntities,
    createAccountingEntity,
    updateDescriptiveMetadata,
  });
}
