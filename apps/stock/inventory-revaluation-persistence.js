/**
 * Atomic, Immutable Stock Cost-Revaluation Batch & Event-Intent Persistence (#1235)
 * (`apps/stock/inventory-revaluation-persistence.js`)
 *
 * Persists a validated Stock correction/replay batch manifest and one canonical
 * v1 `STOCK_INVENTORY_COST_REVALUED` delivery intent per eligible non-zero
 * affected issue inside a single serialized SQLite `BEGIN IMMEDIATE` transaction.
 */

import { HttpError, utcNowIso, withTransaction } from '../../packages/shared-runtime/index.js';
import {
  createStockCostRevaluationRequestFingerprint,
  createStockCostRevaluationFactsFingerprint,
  assertStockCostRevaluationConservationProof,
} from './inventory-revaluation-facts.js';

const CANONICAL_V1_PAYLOAD_KEYS = Object.freeze([
  'correctionId',
  'replayId',
  'itemId',
  'correctedMovementId',
  'affectedIssueMovementId',
  'correctedMovementBooksEventId',
  'correctedMovementJournalEntryId',
  'affectedIssueBooksEventId',
  'affectedIssueJournalEntryId',
  'correctedMovementEventType',
  'affectedIssueEventType',
  'costingMethod',
  'recordedCostCents',
  'recalculatedCostCents',
  'costDeltaCents',
]);

const CANONICAL_V1_KEY_SET = new Set(CANONICAL_V1_PAYLOAD_KEYS);

function fail(message, code, status = 409, details = {}) {
  throw new HttpError(message, status, code, details);
}

function validateCanonicalFactForPersistence(fact, { correctionId, replayId, itemId, correctedMovementId, costingMethod }) {
  if (!fact || typeof fact !== 'object' || fact.eventType !== 'STOCK_INVENTORY_COST_REVALUED' || fact.eventVersion !== 1) {
    fail('Derived cost-revaluation fact must use canonical v1 STOCK_INVENTORY_COST_REVALUED contract.', 'STOCK_COST_REVALUATION_EVENT_INVALID');
  }
  const p = fact.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    fail('Derived cost-revaluation fact payload must be a plain object.', 'STOCK_COST_REVALUATION_EVENT_INVALID');
  }
  const keys = Object.keys(p);
  if (keys.length !== CANONICAL_V1_PAYLOAD_KEYS.length || keys.some((k) => !CANONICAL_V1_KEY_SET.has(k))) {
    fail(
      'Cost-revaluation v1 payload must contain only the exact canonical fields (no caller currency, account IDs, or journal lines).',
      'STOCK_COST_REVALUATION_PAYLOAD_SCHEMA_INVALID',
      400,
      { keys }
    );
  }
  if (
    Number(p.correctionId) !== correctionId ||
    String(p.replayId) !== replayId ||
    Number(p.itemId) !== itemId ||
    Number(p.correctedMovementId) !== correctedMovementId ||
    String(p.costingMethod) !== costingMethod
  ) {
    fail('Cost-revaluation fact identity does not match its parent batch manifest.', 'STOCK_COST_REVALUATION_EVENT_SCOPE_MISMATCH');
  }
  const affectedId = Number(p.affectedIssueMovementId);
  if (!Number.isSafeInteger(affectedId) || affectedId <= 0) {
    fail('Cost-revaluation fact requires a positive affectedIssueMovementId.', 'STOCK_COST_REVALUATION_EVENT_INVALID', 400);
  }
  const expectedKey = `stock:cost-revalue:${correctionId}:${replayId}:${affectedId}`;
  if (String(fact.idempotencyKey || '') !== expectedKey) {
    fail('Cost-revaluation event idempotencyKey must match stock:cost-revalue:<correctionId>:<replayId>:<affectedIssueMovementId>.', 'STOCK_COST_REVALUATION_IDEMPOTENCY_KEY_INVALID', 400);
  }
  if (!Number.isSafeInteger(p.costDeltaCents) || p.costDeltaCents === 0 || p.costDeltaCents !== p.recalculatedCostCents - p.recordedCostCents) {
    fail('Zero-delta or invalid-delta cost-revaluation facts must not be persisted.', 'STOCK_COST_REVALUATION_DELTA_INVALID', 400);
  }
  // Canonical key order serialization
  const canonicalPayload = {};
  for (const k of CANONICAL_V1_PAYLOAD_KEYS) {
    canonicalPayload[k] = p[k];
  }
  return {
    affectedIssueMovementId: affectedId,
    idempotencyKey: expectedKey,
    payloadJson: JSON.stringify(canonicalPayload),
    payload: Object.freeze(canonicalPayload),
  };
}

function loadBatchWithEvents(db, batchRow) {
  const events = db
    .prepare(`
      SELECT
        be.id AS linkId,
        be.batch_id AS batchId,
        be.affected_issue_movement_id AS affectedIssueMovementId,
        be.outbox_event_id AS outboxEventId,
        be.idempotency_key AS idempotencyKey,
        o.event_type AS eventType,
        o.status,
        o.effective_date AS effectiveDate,
        o.external_ref AS externalRef,
        o.payload_json AS payloadJson,
        o.initiating_provenance_json AS initiatingProvenanceJson,
        o.created_at AS createdAt
      FROM stock_inventory_cost_revaluation_batch_events be
      JOIN stock_inventory_outbox o ON o.id = be.outbox_event_id
      WHERE be.batch_id = ?
      ORDER BY be.affected_issue_movement_id ASC, be.id ASC
    `)
    .all(Number(batchRow.id))
    .map((row) => ({
      linkId: Number(row.linkId),
      batchId: Number(row.batchId),
      affectedIssueMovementId: Number(row.affectedIssueMovementId),
      outboxEventId: Number(row.outboxEventId),
      idempotencyKey: row.idempotencyKey,
      eventType: row.eventType,
      status: row.status,
      effectiveDate: row.effectiveDate,
      externalRef: row.externalRef,
      payload: JSON.parse(row.payloadJson),
      initiatingProvenance: row.initiatingProvenanceJson ? JSON.parse(row.initiatingProvenanceJson) : null,
      createdAt: row.createdAt,
    }));

  return {
    batch: {
      id: Number(batchRow.id),
      ledgerId: Number(batchRow.ledgerId),
      entityId: batchRow.entityId,
      itemId: Number(batchRow.itemId),
      correctedMovementId: Number(batchRow.correctedMovementId),
      correctionId: Number(batchRow.correctionId),
      replayId: batchRow.replayId,
      costingMethod: batchRow.costingMethod,
      requestFingerprint: batchRow.requestFingerprint,
      derivedFactsFingerprint: batchRow.derivedFactsFingerprint,
      conservation: JSON.parse(batchRow.conservationJson),
      eligibleAffectedIssueEventCount: Number(batchRow.eligibleAffectedIssueEventCount),
      createdAt: batchRow.createdAt,
    },
    events,
  };
}

/**
 * Atomically persists a validated Stock cost-revaluation batch manifest and all
 * eligible per-issue v1 `STOCK_INVENTORY_COST_REVALUED` delivery intents in one
 * serialized Stock SQLite transaction (`BEGIN IMMEDIATE`).
 */
export function persistStockCostRevaluationBatch(
  db,
  {
    derivedResult,
    ledgerId,
    entityId = 'default',
    effectiveDate,
    correction = {},
    initiatingProvenance = null,
    onStageHook = null,
  } = {}
) {
  if (!db) fail('Stock database handle is required.', 'STOCK_DB_REQUIRED', 500);
  if (!derivedResult || typeof derivedResult !== 'object') {
    fail('A canonical derived Stock cost-revaluation result is required.', 'STOCK_COST_REVALUATION_RESULT_REQUIRED', 400);
  }
  const cleanEntity = String(entityId || '').trim();
  const cleanDate = String(effectiveDate || '').trim().slice(0, 10);
  if (!cleanEntity || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    fail('Valid entityId and YYYY-MM-DD effectiveDate are required to stage cost-revaluation intents.', 'STOCK_COST_REVALUATION_SCOPE_INVALID', 400);
  }

  const { correctionId, replayId, itemId, correctedMovementId, costingMethod } = derivedResult;
  const requestFp = createStockCostRevaluationRequestFingerprint({
    correctionId,
    replayId,
    itemId,
    correctedMovementId,
    ledgerId: Number(ledgerId),
    entityId: cleanEntity,
    costingMethod,
    correction,
  });
  assertStockCostRevaluationConservationProof(derivedResult, {
    correctionId,
    replayId,
    itemId,
    correctedMovementId,
    costingMethod,
  });
  const nonZeroDerived = {
    ...derivedResult,
    facts: (derivedResult.facts || []).filter((f) => f?.payload?.costDeltaCents !== 0),
  };
  const factsFp = createStockCostRevaluationFactsFingerprint(nonZeroDerived);

  const normalizedFacts = [];
  const seenAffected = new Set();
  for (const rawFact of derivedResult.facts || []) {
    if (rawFact?.payload?.costDeltaCents === 0) continue;
    const validated = validateCanonicalFactForPersistence(rawFact, {
      correctionId,
      replayId,
      itemId,
      correctedMovementId,
      costingMethod,
    });
    if (seenAffected.has(validated.affectedIssueMovementId)) {
      fail('Duplicate affectedIssueMovementId within one revaluation batch.', 'STOCK_COST_REVALUATION_DUPLICATE_ISSUE', 409);
    }
    seenAffected.add(validated.affectedIssueMovementId);
    normalizedFacts.push(validated);
  }

  const provenanceJson = initiatingProvenance ? JSON.stringify(initiatingProvenance) : null;
  const now = utcNowIso();

  return withTransaction(db, () => {
    const existing = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, entity_id AS entityId, item_id AS itemId,
          corrected_movement_id AS correctedMovementId, correction_id AS correctionId,
          replay_id AS replayId, costing_method AS costingMethod,
          request_fingerprint AS requestFingerprint,
          derived_facts_fingerprint AS derivedFactsFingerprint,
          conservation_json AS conservationJson,
          eligible_affected_issue_event_count AS eligibleAffectedIssueEventCount,
          created_at AS createdAt
        FROM stock_inventory_cost_revaluation_batches
        WHERE ledger_id = ? AND (correction_id = ? OR replay_id = ?)
        LIMIT 2
      `)
      .all(Number(ledgerId), Number(correctionId), String(replayId));

    if (existing.length > 0) {
      const match = existing[0];
      const identical =
        existing.length === 1 &&
        Number(match.correctionId) === Number(correctionId) &&
        String(match.replayId) === String(replayId) &&
        String(match.entityId) === cleanEntity &&
        Number(match.itemId) === Number(itemId) &&
        Number(match.correctedMovementId) === Number(correctedMovementId) &&
        String(match.costingMethod) === String(costingMethod) &&
        String(match.requestFingerprint) === requestFp.fingerprint &&
        String(match.derivedFactsFingerprint) === factsFp.fingerprint &&
        Number(match.eligibleAffectedIssueEventCount) === normalizedFacts.length;

      if (identical) {
        return {
          idempotentReplay: true,
          ...loadBatchWithEvents(db, match),
        };
      }
      fail(
        'Conflicting reuse of Stock cost-revaluation correctionId or replayId within this ledger.',
        'STOCK_COST_REVALUATION_BATCH_CONFLICT',
        409,
        { ledgerId: Number(ledgerId), correctionId: Number(correctionId), replayId: String(replayId) }
      );
    }

    const batchInsert = db
      .prepare(`
        INSERT INTO stock_inventory_cost_revaluation_batches (
          ledger_id, entity_id, item_id, corrected_movement_id,
          correction_id, replay_id, costing_method,
          request_fingerprint_version, request_fingerprint_algorithm, request_fingerprint,
          derived_facts_fingerprint_version, derived_facts_fingerprint_algorithm, derived_facts_fingerprint,
          conservation_json, eligible_affected_issue_event_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        Number(ledgerId),
        cleanEntity,
        Number(itemId),
        Number(correctedMovementId),
        Number(correctionId),
        String(replayId),
        String(costingMethod),
        requestFp.version,
        requestFp.algorithm,
        requestFp.fingerprint,
        factsFp.version,
        factsFp.algorithm,
        factsFp.fingerprint,
        JSON.stringify(derivedResult.conservation),
        normalizedFacts.length,
        now
      );

    const batchId = Number(batchInsert.lastInsertRowid);
    if (typeof onStageHook === 'function') onStageHook('after_batch_insert', { batchId });

    const insertOutbox = db.prepare(`
      INSERT INTO stock_inventory_outbox (
        idempotency_key, request_key, request_payload_hash,
        event_type, entity_id, ledger_id, aggregate_id,
        effective_date, external_ref, description,
        payload_json, initiating_provenance_json, status, created_at
      ) VALUES (?, ?, ?, 'STOCK_INVENTORY_COST_REVALUED', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `);
    const insertLink = db.prepare(`
      INSERT INTO stock_inventory_cost_revaluation_batch_events (
        batch_id, ledger_id, affected_issue_movement_id, outbox_event_id, idempotency_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (let i = 0; i < normalizedFacts.length; i += 1) {
      const fact = normalizedFacts[i];
      const externalRef = `stock-cost-revaluation:${correctionId}:${replayId}:${fact.affectedIssueMovementId}`;
      const description = `Stock ${costingMethod} cost revaluation for issue #${fact.affectedIssueMovementId} (correction #${correctionId})`;
      const outboxRes = insertOutbox.run(
        fact.idempotencyKey,
        fact.idempotencyKey,
        requestFp.fingerprint,
        cleanEntity,
        Number(ledgerId),
        fact.affectedIssueMovementId,
        cleanDate,
        externalRef,
        description,
        fact.payloadJson,
        provenanceJson,
        now
      );
      const outboxEventId = Number(outboxRes.lastInsertRowid);
      if (typeof onStageHook === 'function') onStageHook('after_outbox_insert', { batchId, outboxEventId, index: i });
      insertLink.run(
        batchId,
        Number(ledgerId),
        fact.affectedIssueMovementId,
        outboxEventId,
        fact.idempotencyKey,
        now
      );
      if (typeof onStageHook === 'function') onStageHook('after_link_insert', { batchId, outboxEventId, index: i });
    }

    if (typeof onStageHook === 'function') onStageHook('before_commit', { batchId });

    const persistedBatch = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, entity_id AS entityId, item_id AS itemId,
          corrected_movement_id AS correctedMovementId, correction_id AS correctionId,
          replay_id AS replayId, costing_method AS costingMethod,
          request_fingerprint AS requestFingerprint,
          derived_facts_fingerprint AS derivedFactsFingerprint,
          conservation_json AS conservationJson,
          eligible_affected_issue_event_count AS eligibleAffectedIssueEventCount,
          created_at AS createdAt
        FROM stock_inventory_cost_revaluation_batches
        WHERE id = ?
      `)
      .get(batchId);

    return {
      idempotentReplay: false,
      ...loadBatchWithEvents(db, persistedBatch),
    };
  });
}
