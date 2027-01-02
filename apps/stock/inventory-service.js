/**
 * Perpetual inventory item tracking and stock movement posting under
 * weighted-average or FIFO costing for purchases, sales/COGS, and
 * physical count adjustments.
 */

import crypto from 'node:crypto';
import { HttpError, validateDate, utcNowIso, runInTransaction } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { normalizeUtcTimestamp } from '../../src/models/ledger/db.js';
import { parsePositiveCents, parsePositiveDecimalToCents } from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { replayInventoryCosting } from './inventory-replay.js';
import { assertStockCostRevaluationConservationProof, createStockCostRevaluationFactsFingerprint, createStockCostRevaluationRequestFingerprint, deriveStockCostRevaluationFacts } from './inventory-revaluation-facts.js';
import { validateProjectMaterialRequestPayload } from '../../src/models/shared/cross-module-contracts.js';

export const COSTING_METHODS = ['weighted_average', 'fifo'];

/**
 * Create the perpetual inventory domain service for weighted-average and FIFO stock costing.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Stock module SQLite database handle.
 * @param {{ entityId?: string }} [options={}] - Explicit accounting entity scope for durable Books delivery.
 * @returns {Record<string, Function>} Inventory service API (item catalog, stock receipts, issues/COGS, and count adjustments).
 * @throws {HttpError} When SKU, costing, quantity, or permission invariants fail.
 */
export function createInventory(db, { entityId = 'default' } = {}) {
  const cleanEntityId = String(entityId || 'default').trim().slice(0, 120) || 'default';

  function actorHasStockAuthority(actor, requiredCapability) {
    if (!actor) return false;
    const caps = Array.isArray(actor.capabilities) ? actor.capabilities : [];
    if (caps.includes(requiredCapability)) return true;
    if (actor.role === 'admin') return true;
    // Compatibility for legacy service callers that still carry Books posting permission.
    return actorHasPermission(actor, 'journal.create');
  }

  function resolveActiveLedger(ledgerId) {
    const id = Number(ledgerId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError('An authorized positive ledger ID is required.', 403);
    return { id };
  }

  function requirePositiveId(value, label) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(`${label} must be a positive account ID.`, 400);
    return id;
  }

  function requireStrictPositiveId(value, label) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new HttpError(
        `${label} must be a positive safe-integer number.`,
        400,
        'STOCK_COST_REVALUATION_SCOPE_INVALID',
        { field: label }
      );
    }
    return value;
  }

  function enqueueBooksEvent({
    ledgerId,
    movementId,
    eventType,
    effectiveDate,
    description,
    payload,
    idempotencyKey,
    payloadHash,
    actor = null,
    sourceActionRef = '',
  }) {
    const deliveryKey = `stock-inventory:${ledgerId}:${movementId}`;
    const externalRef = `stock-inventory-movement:${movementId}`;
    const info = db.prepare(`
      INSERT INTO stock_inventory_outbox (
        idempotency_key, request_key, request_payload_hash, event_type, entity_id,
        ledger_id, aggregate_id, effective_date, external_ref, description, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      deliveryKey, idempotencyKey, payloadHash,
      eventType, cleanEntityId, Number(ledgerId), Number(movementId),
      effectiveDate, externalRef, description, JSON.stringify(payload)
    );
    const outboxEventId = Number(info.lastInsertRowid);
    attachOutboxProvenance(db, 'stock_inventory_outbox', outboxEventId, actor, {
      sourceActionRef: sourceActionRef || `stock.inventory.${String(eventType || 'event').toLowerCase()}`,
      sourceRecordRef: `inventory_movements:${Number(movementId)}`,
      sourceEventRef: `stock_inventory_outbox:${outboxEventId}`,
      fallbackSystemActorId: 'system:stock.inventory',
    });
    return { outboxEventId, idempotencyKey: deliveryKey, requestKey: idempotencyKey, status: 'pending' };
  }

  function requireIdempotencyKey(value) {
    const key = String(value || '').trim();
    if (!key || key.length > 255 || !/^[\x21-\x7E]+$/.test(key)) {
      throw new HttpError('A printable Idempotency-Key header of 1–255 characters is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    return key;
  }

  function hashOperation(value) {
    return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  function replayOperation(ledgerId, idempotencyKey, payloadHash) {
    const prior = db.prepare(`
      SELECT request_payload_hash AS payloadHash, response_json AS responseJson
      FROM stock_inventory_commands WHERE ledger_id = ? AND request_key = ?
    `).get(Number(ledgerId), idempotencyKey);
    if (!prior) return null;
    if (prior.payloadHash !== payloadHash) {
      throw new HttpError('Idempotency-Key was already used for a different Stock operation payload.', 409, 'IDEMPOTENCY_KEY_CONFLICT');
    }
    if (!prior.responseJson) {
      throw new HttpError('The prior Stock operation has no recoverable response; inspect the durable outbox before retrying.', 409, 'STOCK_OPERATION_RESULT_UNAVAILABLE');
    }
    return { ...JSON.parse(prior.responseJson), idempotentReplay: true };
  }

  function persistOperationResponse({ outboxEventId = null, ledgerId, idempotencyKey, payloadHash, response }) {
    const responseJson = JSON.stringify(response);
    if (outboxEventId) {
      db.prepare('UPDATE stock_inventory_outbox SET operation_response_json = ? WHERE id = ?')
        .run(responseJson, Number(outboxEventId));
    }
    db.prepare(`
      INSERT INTO stock_inventory_commands (ledger_id, request_key, request_payload_hash, response_json)
      VALUES (?, ?, ?, ?)
    `).run(Number(ledgerId), idempotencyKey, payloadHash, responseJson);
  }

  function mapInventoryItemRow(r) {
    return {
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      sku: r.sku,
      name: r.name,
      costingMethod: r.costingMethod,
      inventoryAccountId: Number(r.inventoryAccountId),
      inventoryAccountCode: r.invCode || '',
      inventoryAccountName: r.invName || '',
      cogsAccountId: Number(r.cogsAccountId),
      cogsAccountCode: r.cogsCode || '',
      cogsAccountName: r.cogsName || '',
      shrinkageAccountId: r.shrinkageAccountId ? Number(r.shrinkageAccountId) : null,
      quantityOnHand: Number(r.quantityOnHand),
      totalValueCents: Number(r.totalValueCents),
      unitCostCents: Number(r.unitCostCents),
      fifoLayers: JSON.parse(r.fifoLayersJson || '[]'),
      isActive: Boolean(r.isActive),
      createdAt: normalizeUtcTimestamp(r.createdAt),
    };
  }

  function costingSnapshot({ quantityOnHand, totalValueCents, unitCostCents, fifoLayers }) {
    return { quantityOnHand: Number(quantityOnHand), totalValueCents: Number(totalValueCents), unitCostCents: Number(unitCostCents), fifoLayers: Array.isArray(fifoLayers) ? fifoLayers : [] };
  }

  function createReplayFacts({
    item, movementType, movementDate, quantityDelta, unitCostCents, totalCostCents,
    operationFacts, sourceActionRef, sourceEventType, fifoLayerId = null, fifoAllocations = [], reversalOfMovementId = null,
  }) {
    return JSON.stringify({
      schemaVersion: 1,
      costingMethod: item.costingMethod,
      movementType,
      movementDate,
      quantityDelta: Number(quantityDelta),
      unitCostCents: Number(unitCostCents),
      totalCostCents: Number(totalCostCents),
      sourceActionRef,
      sourceEventType,
      operationFacts,
      fifo: {
        receiptLayerId: fifoLayerId,
        allocations: fifoAllocations.map((allocation) => ({
          layerId: allocation.layerId,
          quantity: Number(allocation.quantity),
          carryingAmountCents: Number(allocation.carryingAmountCents),
        })),
      },
      reversalOfMovementId: reversalOfMovementId == null ? null : Number(reversalOfMovementId),
    });
  }

  function persistFifoReceiptLayer({ layerId, item, movementId, quantity, unitCostCents, totalCostCents, createdAt }) {
    db.prepare(`
      INSERT INTO stock_inventory_fifo_layers (
        layer_id, ledger_id, item_id, source_movement_id, original_quantity,
        unit_cost_cents, original_cost_cents, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(layerId, item.ledgerId, item.id, movementId, Number(quantity), Number(unitCostCents), Number(totalCostCents), createdAt);
  }

  function persistFifoAllocations({ item, movementId, allocations, createdAt }) {
    const insert = db.prepare(`
      INSERT INTO stock_inventory_fifo_allocations (
        ledger_id, item_id, issue_movement_id, layer_id, allocation_sequence,
        quantity, carrying_amount_cents, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    allocations.forEach((allocation, index) => {
      insert.run(item.ledgerId, item.id, movementId, allocation.layerId, index + 1,
        Number(allocation.quantity), Number(allocation.carryingAmountCents), createdAt);
    });
  }

  function assertFifoLayerProjectionHasEvidence(item) {
    if (item.costingMethod !== 'fifo') return;
    const layers = Array.isArray(item.fifoLayers) ? item.fifoLayers.filter((layer) => Number(layer.qty) > 1e-9) : [];
    const projectedQuantity = layers.reduce((sum, layer) => sum + Number(layer.qty), 0);
    if (Math.abs(projectedQuantity - Number(item.quantityOnHand)) > 1e-9) {
      throw new HttpError(
        'The FIFO on-hand quantity does not reconcile to persisted receipt layers. Automatic FIFO posting is blocked until the source-layer evidence is rebuilt.',
        409,
        'STOCK_FIFO_LAYER_EVIDENCE_UNAVAILABLE'
      );
    }
    for (const layer of layers) {
      if (!layer.layerId) {
        throw new HttpError(
          'This FIFO item contains legacy stock without source-linked receipt-layer evidence. Automatic FIFO posting is blocked rather than guessing the receipt source.',
          409,
          'STOCK_FIFO_LAYER_EVIDENCE_UNAVAILABLE'
        );
      }
      const source = db.prepare(`
        SELECT ledger_id AS ledgerId, item_id AS itemId,
          original_quantity AS originalQuantity, unit_cost_cents AS unitCostCents
        FROM stock_inventory_fifo_layers WHERE layer_id = ?
      `).get(layer.layerId);
      if (!source || Number(source.ledgerId) !== Number(item.ledgerId) ||
          Number(source.itemId) !== Number(item.id) ||
          Number(layer.qty) > Number(source.originalQuantity) + 1e-9 ||
          Number(layer.unitCostCents) !== Number(source.unitCostCents)) {
        throw new HttpError(
          'A FIFO balance layer does not match its immutable source receipt record.',
          409,
          'STOCK_FIFO_LAYER_EVIDENCE_MISMATCH'
        );
      }
    }
  }

  function listInventoryMovementReplayFacts(itemId, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const resolvedItemId = requirePositiveId(itemId, 'Inventory Item');
    const rows = db.prepare(`
      SELECT id, movement_date AS movementDate, movement_type AS movementType,
        quantity_delta AS quantityDelta, unit_cost_cents AS unitCostCents,
        total_cost_cents AS totalCostCents, replay_facts_json AS replayFactsJson,
        posting_status AS postingStatus, journal_entry_id AS journalEntryId,
        (SELECT c.status FROM stock_inventory_movement_corrections c
         WHERE c.ledger_id = inventory_movements.ledger_id
           AND c.compensating_movement_id = inventory_movements.id
         ORDER BY c.id DESC LIMIT 1) AS correctionStatus,
        (SELECT COUNT(*) FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id) AS outboxRowCount,
        (SELECT o.status FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id
         ORDER BY o.id DESC LIMIT 1) AS outboxStatus,
        (SELECT o.event_type FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id
         ORDER BY o.id DESC LIMIT 1) AS outboxEventType,
        (SELECT o.entity_id FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id
         ORDER BY o.id DESC LIMIT 1) AS outboxEntityId,
        (SELECT o.ledger_event_id FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id
         ORDER BY o.id DESC LIMIT 1) AS booksEventId,
        (SELECT o.journal_entry_id FROM stock_inventory_outbox o
         WHERE o.ledger_id = inventory_movements.ledger_id
           AND o.aggregate_id = inventory_movements.id
         ORDER BY o.id DESC LIMIT 1) AS outboxJournalEntryId,
        created_at AS createdAt
      FROM inventory_movements
      WHERE item_id = ? AND ledger_id = ?
      ORDER BY id ASC
    `).all(resolvedItemId, activeLedger.id);
    return rows.map((row) => {
      if (!row.replayFactsJson) {
        throw new HttpError(
          `Stock movement #${Number(row.id)} has no immutable replay facts; historical costing replay is unavailable for this legacy movement.`,
          409,
          'STOCK_REPLAY_EVIDENCE_UNAVAILABLE',
          { movementId: Number(row.id) }
        );
      }
      let facts;
      try { facts = JSON.parse(row.replayFactsJson); }
      catch {
        throw new HttpError('Stock movement replay facts are malformed; historical costing replay is unavailable.', 409, 'STOCK_REPLAY_EVIDENCE_INVALID', { movementId: Number(row.id) });
      }
      const expectedEventType = facts.reversalOfMovementId != null
        ? 'STOCK_INVENTORY_MOVEMENT_REVERSED'
        : ({ purchase: 'STOCK_INVENTORY_PURCHASED', sale: 'STOCK_INVENTORY_SOLD', count_adjustment: 'STOCK_INVENTORY_COUNT_ADJUSTED' })[row.movementType];
      if (facts.schemaVersion !== 1 || !COSTING_METHODS.includes(facts.costingMethod) ||
          facts.movementType !== row.movementType || facts.movementDate !== row.movementDate ||
          Number(facts.quantityDelta) !== Number(row.quantityDelta) ||
          Number(facts.unitCostCents) !== Number(row.unitCostCents) ||
          Number(facts.totalCostCents) !== Number(row.totalCostCents) ||
          facts.sourceEventType !== expectedEventType || !facts.sourceActionRef ||
          !facts.operationFacts || typeof facts.operationFacts !== 'object') {
        throw new HttpError('Stock movement replay facts do not match the immutable movement row or canonical event contract.', 409, 'STOCK_REPLAY_EVIDENCE_MISMATCH', { movementId: Number(row.id) });
      }
      const allocations = db.prepare(`
        SELECT a.layer_id AS layerId, a.allocation_sequence AS allocationSequence,
          a.quantity, a.carrying_amount_cents AS carryingAmountCents,
          l.source_movement_id AS sourceMovementId
        FROM stock_inventory_fifo_allocations a
        JOIN stock_inventory_fifo_layers l ON l.layer_id = a.layer_id
        WHERE a.ledger_id = ? AND a.issue_movement_id = ?
        ORDER BY a.allocation_sequence ASC
      `).all(activeLedger.id, Number(row.id)).map((allocation) => ({
        ...allocation,
        quantity: Number(allocation.quantity),
        carryingAmountCents: Number(allocation.carryingAmountCents),
        sourceMovementId: Number(allocation.sourceMovementId),
      }));
      if (facts.reversalOfMovementId != null) {
        const originalMovementId = Number(facts.reversalOfMovementId);
        const original = db.prepare(`
          SELECT id FROM inventory_movements
          WHERE id = ? AND item_id = ? AND ledger_id = ?
        `).get(originalMovementId, resolvedItemId, activeLedger.id);
        if (!original || Number(facts.operationFacts.originalMovementId) !== originalMovementId ||
            originalMovementId >= Number(row.id)) {
          throw new HttpError('Stock reversal replay facts do not identify an earlier movement for the same item and ledger.', 409, 'STOCK_REPLAY_REVERSAL_LINEAGE_INVALID', { movementId: Number(row.id) });
        }
      }
      if (facts.reversalOfMovementId != null) {
        const journalEntryId = Number(row.journalEntryId);
        const booksEventId = Number(row.booksEventId);
        const outboxJournalEntryId = Number(row.outboxJournalEntryId);
        if (row.postingStatus !== 'posted' || row.correctionStatus !== 'posted' ||
            row.outboxStatus !== 'posted' || row.outboxEventType !== 'STOCK_INVENTORY_MOVEMENT_REVERSED' ||
            !Number.isSafeInteger(journalEntryId) || journalEntryId <= 0 ||
            !Number.isSafeInteger(booksEventId) || booksEventId <= 0 ||
            outboxJournalEntryId !== journalEntryId) {
          throw new HttpError(
            'Stock reversal is not fully acknowledged by Books; historical replay is blocked until its compensating event and journal are durably posted.',
            409,
            'STOCK_REPLAY_REVERSAL_NOT_POSTED',
            {
              movementId: Number(row.id),
              postingStatus: row.postingStatus || 'unknown',
              correctionStatus: row.correctionStatus || 'missing',
              outboxStatus: row.outboxStatus || 'missing',
            }
          );
        }
      }
      if (facts.costingMethod === 'fifo' && !facts.fifo) {
        throw new HttpError('FIFO movement is missing its immutable layer evidence envelope.', 409, 'STOCK_FIFO_ALLOCATION_EVIDENCE_UNAVAILABLE', { movementId: Number(row.id) });
      }
      if (facts.costingMethod === 'fifo' && facts.fifo.receiptLayerId) {
        const layer = db.prepare(`
          SELECT ledger_id AS ledgerId, item_id AS itemId, source_movement_id AS sourceMovementId,
            original_quantity AS originalQuantity, unit_cost_cents AS unitCostCents,
            original_cost_cents AS originalCostCents
          FROM stock_inventory_fifo_layers WHERE layer_id = ?
        `).get(facts.fifo.receiptLayerId);
        if (!layer || Number(layer.ledgerId) !== activeLedger.id || Number(layer.itemId) !== resolvedItemId ||
            Number(layer.sourceMovementId) !== Number(row.id) ||
            Math.abs(Number(layer.originalQuantity) - Number(row.quantityDelta)) > 1e-9 ||
            Number(layer.unitCostCents) !== Number(row.unitCostCents) ||
            Number(layer.originalCostCents) !== Number(row.totalCostCents)) {
          throw new HttpError('FIFO receipt-layer evidence is missing or does not match its source movement.', 409, 'STOCK_FIFO_LAYER_EVIDENCE_MISMATCH', { movementId: Number(row.id) });
        }
      }
      if (facts.costingMethod === 'fifo' && Number(row.quantityDelta) > 0 &&
          ['purchase', 'count_adjustment'].includes(row.movementType) && facts.reversalOfMovementId == null &&
          !facts.fifo.receiptLayerId) {
        throw new HttpError('FIFO receipt movement is missing its immutable source-linked layer.', 409, 'STOCK_FIFO_LAYER_EVIDENCE_UNAVAILABLE', { movementId: Number(row.id) });
      }
      if (facts.costingMethod === 'fifo' && Number(row.quantityDelta) < 0 && facts.reversalOfMovementId == null) {
        const allocatedQuantity = allocations.reduce((sum, allocation) => sum + allocation.quantity, 0);
        const allocatedCents = allocations.reduce((sum, allocation) => sum + allocation.carryingAmountCents, 0);
        const factAllocations = Array.isArray(facts.fifo.allocations) ? facts.fifo.allocations : [];
        const allocationsMatchFacts = factAllocations.length === allocations.length && factAllocations.every((fact, index) =>
          fact.layerId === allocations[index].layerId &&
          Math.abs(Number(fact.quantity) - allocations[index].quantity) <= 1e-9 &&
          Number(fact.carryingAmountCents) === allocations[index].carryingAmountCents
        );
        if (allocations.length === 0 || !allocationsMatchFacts ||
            Math.abs(allocatedQuantity - Math.abs(Number(row.quantityDelta))) > 1e-9 ||
            allocatedCents !== Number(row.totalCostCents)) {
          throw new HttpError('FIFO issue is missing complete immutable layer allocations.', 409, 'STOCK_FIFO_ALLOCATION_EVIDENCE_UNAVAILABLE', { movementId: Number(row.id) });
        }
      }
      return {
        movementId: Number(row.id),
        itemId: resolvedItemId,
        ledgerId: activeLedger.id,
        movementSequence: Number(row.id),
        movementDate: row.movementDate,
        recordedAt: row.createdAt,
        postingStatus: row.postingStatus || 'pending',
        journalEntryId: row.journalEntryId == null ? null : Number(row.journalEntryId),
        correctionStatus: row.correctionStatus || null,
        outboxRowCount: Number(row.outboxRowCount),
        outboxStatus: row.outboxStatus || null,
        outboxEventType: row.outboxEventType || null,
        outboxEntityId: row.outboxEntityId || null,
        booksEventId: row.booksEventId == null ? null : Number(row.booksEventId),
        outboxJournalEntryId: row.outboxJournalEntryId == null ? null : Number(row.outboxJournalEntryId),
        facts,
        fifoAllocations: allocations,
      };
    });
  }

  /**
   * Resolve the original Books postings required by a future cost-revaluation fact.
   * Only acknowledged, unambiguous, immutable Stock outbox evidence is accepted.
   */
  function resolveInventoryCostRevaluationPostingLineage(itemId, correctedMovementId, affectedIssueMovementIds = [], ledgerId = null) {
    const item = getInventoryItem(itemId, ledgerId);
    const sourceId = requirePositiveId(correctedMovementId, 'Corrected Stock Movement');
    if (!Array.isArray(affectedIssueMovementIds)) {
      throw new HttpError('Affected issue movement IDs must be an array.', 400, 'STOCK_REVALUATION_ISSUE_IDS_INVALID');
    }
    const issueIds = affectedIssueMovementIds.map((id) => requirePositiveId(id, 'Affected Issue Movement'));
    if (new Set(issueIds).size !== issueIds.length || issueIds.includes(sourceId)) {
      throw new HttpError('Affected issue movement IDs must be unique and must not include the corrected source movement.', 400, 'STOCK_REVALUATION_ISSUE_IDS_INVALID');
    }

    const movements = listInventoryMovementReplayFacts(item.id, item.ledgerId);
    const byId = new Map(movements.map((movement) => [movement.movementId, movement]));
    const reversedMovementIds = new Set(
      movements
        .filter((movement) => movement.facts.reversalOfMovementId != null)
        .map((movement) => Number(movement.facts.reversalOfMovementId))
    );
    const source = byId.get(sourceId);
    if (!source || source.facts.reversalOfMovementId != null ||
        !['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'].includes(source.facts.sourceEventType)) {
      throw new HttpError('Corrected source movement is missing or is not a canonical original Stock movement.', 409, 'STOCK_REVALUATION_SOURCE_NOT_ELIGIBLE', { movementId: sourceId });
    }

    function resolvePostedEvidence(movement, role, allowedEventTypes) {
      const journalEntryId = Number(movement.journalEntryId);
      const booksEventId = Number(movement.booksEventId);
      const outboxJournalEntryId = Number(movement.outboxJournalEntryId);
      const sourceEventType = movement.facts.sourceEventType;
      if (movement.postingStatus !== 'posted' || movement.outboxStatus !== 'posted' ||
          movement.itemId !== item.id || movement.ledgerId !== item.ledgerId ||
          movement.outboxEntityId !== cleanEntityId ||
          movement.outboxRowCount !== 1 || movement.outboxEventType !== sourceEventType ||
          !allowedEventTypes.includes(sourceEventType) ||
          !Number.isSafeInteger(booksEventId) || booksEventId <= 0 ||
          !Number.isSafeInteger(journalEntryId) || journalEntryId <= 0 ||
          outboxJournalEntryId !== journalEntryId) {
        throw new HttpError(
          `Original Books posting evidence for the ${role} movement is missing, ambiguous or inconsistent.`,
          409,
          'STOCK_REVALUATION_POSTING_LINEAGE_UNAVAILABLE',
          {
            movementId: movement.movementId,
            role,
            postingStatus: movement.postingStatus,
            outboxStatus: movement.outboxStatus,
            outboxRowCount: movement.outboxRowCount,
            sourceEventType,
            outboxEventType: movement.outboxEventType,
            outboxEntityId: movement.outboxEntityId,
            itemId: movement.itemId,
            ledgerId: movement.ledgerId,
          }
        );
      }
      return {
        movementId: movement.movementId,
        booksEventId,
        journalEntryId,
        eventType: sourceEventType,
      };
    }

    const correctedMovement = resolvePostedEvidence(
      source,
      'corrected source',
      ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED']
    );
    const affectedIssues = issueIds.map((issueId) => {
      const issue = byId.get(issueId);
      if (!issue || issueId <= sourceId || issue.facts.reversalOfMovementId != null ||
          reversedMovementIds.has(issueId) || Number(issue.facts.quantityDelta) >= 0 ||
          !['STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'].includes(issue.facts.sourceEventType)) {
        throw new HttpError('Affected issue movement is not an active, unreversed downstream Stock issue.', 409, 'STOCK_REVALUATION_ISSUE_NOT_ELIGIBLE', { movementId: issueId, correctedMovementId: sourceId });
      }
      return resolvePostedEvidence(
        issue,
        'affected issue',
        ['STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED']
      );
    });

    return {
      itemId: item.id,
      ledgerId: item.ledgerId,
      correctedMovement,
      affectedIssues,
    };
  }

  /**
   * Rebuild the complete item costing projection from immutable movement evidence.
   * This is deliberately read-only; AC-03 owns any downstream Books compensation.
   */
  function replayInventoryMovementCosts(itemId, ledgerId = null) {
    const item = getInventoryItem(itemId, ledgerId);
    const movements = listInventoryMovementReplayFacts(item.id, item.ledgerId);
    const replay = replayInventoryCosting({ costingMethod: item.costingMethod, movements });
    const quantityMatches = Math.abs(replay.quantityOnHand - item.quantityOnHand) <= 1e-9;
    const valueMatches = replay.totalValueCents === item.totalValueCents;
    const unitCostMatches = replay.unitCostCents === item.unitCostCents;
    let layersMatch = true;
    if (item.costingMethod === 'fifo') {
      const currentLayers = item.fifoLayers
        .filter((layer) => Number(layer.qty) > 1e-9)
        .map((layer) => ({
          layerId: layer.layerId,
          quantity: Number(layer.qty),
          unitCostCents: Number(layer.unitCostCents),
        }));
      layersMatch = currentLayers.length === replay.remainingLayers.length &&
        currentLayers.every((layer, index) =>
          layer.layerId === replay.remainingLayers[index].layerId &&
          Math.abs(layer.quantity - replay.remainingLayers[index].quantity) <= 1e-9 &&
          layer.unitCostCents === replay.remainingLayers[index].unitCostCents
        );
    }
    if (!quantityMatches || !valueMatches || !unitCostMatches || !layersMatch) {
      throw new HttpError(
        'Historical Stock costing replay does not reconcile to the current item projection; no state was changed.',
        409,
        'STOCK_REPLAY_CURRENT_PROJECTION_MISMATCH',
        { itemId: item.id, ledgerId: item.ledgerId, quantityMatches, valueMatches, unitCostMatches, layersMatch }
      );
    }
    return { ...replay, itemId: item.id, ledgerId: item.ledgerId, reconcilesCurrentProjection: true };
  }

  /**
   * Preview the exact downstream valuation effects of correcting one immutable
   * movement. The override exists only in memory; AC-03 owns compensation.
   */
  function previewInventoryMovementCostCorrection(itemId, movementId, correction = {}, ledgerId = null) {
    const item = getInventoryItem(itemId, ledgerId);
    const resolvedMovementId = requirePositiveId(movementId, 'Stock Movement');
    const baseline = replayInventoryMovementCosts(item.id, item.ledgerId);
    const movements = listInventoryMovementReplayFacts(item.id, item.ledgerId);
    const replay = replayInventoryCosting({
      costingMethod: item.costingMethod,
      movements,
      correction: { ...correction, movementId: resolvedMovementId },
    });
    return {
      ...replay,
      itemId: item.id,
      ledgerId: item.ledgerId,
      originalProjection: {
        quantityOnHand: item.quantityOnHand,
        totalValueCents: item.totalValueCents,
        unitCostCents: item.unitCostCents,
      },
      projectionChanges: {
        quantityDelta: replay.quantityOnHand - item.quantityOnHand,
        valueDeltaCents: replay.totalValueCents - item.totalValueCents,
      },
      baselineReconcilesCurrentProjection: baseline.reconcilesCurrentProjection,
      readOnly: true,
    };
  }

  /**
   * Derive exact, read-only Books revaluation facts for one historical movement
   * correction. Original posting lineage is resolved by the canonical AC-01
   * boundary; this method does not persist events or dispatch to Books.
   */
  function deriveInventoryCostRevaluationFacts(
    itemId,
    movementId,
    { correctionId, replayId, ...correction } = {},
    ledgerId = null
  ) {
    const resolvedItemId = requireStrictPositiveId(itemId, 'Inventory Item');
    const resolvedMovementId = requireStrictPositiveId(movementId, 'Corrected Stock Movement');
    const resolvedLedgerId = requireStrictPositiveId(ledgerId, 'Ledger');
    const item = getInventoryItem(resolvedItemId, resolvedLedgerId);
    if (!COSTING_METHODS.includes(item.costingMethod)) {
      throw new HttpError(
        'The corrected Stock item has an unsupported immutable costing method.',
        409,
        'STOCK_COST_REVALUATION_COSTING_METHOD_INVALID',
        { itemId: item.id, costingMethod: item.costingMethod }
      );
    }
    const sourceMovement = db.prepare(`
      SELECT id
      FROM inventory_movements
      WHERE id = ? AND item_id = ? AND ledger_id = ?
    `).get(resolvedMovementId, item.id, item.ledgerId);
    if (!sourceMovement) {
      throw new HttpError(
        'The corrected Stock movement must belong to the supplied item and ledger.',
        409,
        'STOCK_COST_REVALUATION_SCOPE_INVALID',
        { itemId: item.id, movementId: resolvedMovementId, ledgerId: item.ledgerId }
      );
    }
    const requestFingerprint = createStockCostRevaluationRequestFingerprint({
      correctionId,
      replayId,
      ledgerId: item.ledgerId,
      entityId: cleanEntityId,
      itemId: item.id,
      correctedMovementId: resolvedMovementId,
      costingMethod: item.costingMethod,
      correction,
    });
    const baseline = replayInventoryMovementCosts(item.id, item.ledgerId);
    const movements = listInventoryMovementReplayFacts(item.id, item.ledgerId);
    const correctedReplay = replayInventoryCosting({
      costingMethod: item.costingMethod,
      movements,
      correction: { ...correction, movementId: resolvedMovementId },
    });
    if (baseline.costingMethod !== item.costingMethod ||
        correctedReplay.costingMethod !== item.costingMethod) {
      throw new HttpError(
        'Baseline and corrected Stock replays must use the item\'s immutable costing method.',
        409,
        'STOCK_COST_REVALUATION_COSTING_METHOD_INVALID',
        {
          itemCostingMethod: item.costingMethod,
          baselineCostingMethod: baseline.costingMethod,
          correctedCostingMethod: correctedReplay.costingMethod,
        }
      );
    }
    const movementById = new Map(movements.map((movement) => [movement.movementId, movement]));
    const affectedIssueMovementIds = [];
    for (const issue of correctedReplay.issueCosts) {
      const issueMovementId = Number(issue.movementId);
      if (issueMovementId <= resolvedMovementId || Number(issue.costDeltaCents) === 0) continue;
      const evidence = movementById.get(issueMovementId);
      if (!evidence) {
        throw new HttpError('A changed downstream issue is missing immutable Stock movement evidence.', 409, 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId: issueMovementId });
      }
      if (evidence.postingStatus === 'posted') {
        affectedIssueMovementIds.push(issueMovementId);
      } else if (evidence.outboxStatus === 'posted' || evidence.booksEventId != null || evidence.journalEntryId != null) {
        throw new HttpError('Stock movement and Books acknowledgement disagree about whether a downstream issue is posted.', 409, 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { movementId: issueMovementId });
      }
    }
    const postingLineage = resolveInventoryCostRevaluationPostingLineage(
      item.id,
      resolvedMovementId,
      affectedIssueMovementIds,
      item.ledgerId
    );
    const derived = deriveStockCostRevaluationFacts({
      correctionId,
      replayId,
      itemId: item.id,
      correctedMovementId: resolvedMovementId,
      costingMethod: item.costingMethod,
      movements,
      baselineReplay: baseline,
      correctedReplay,
      postingLineage,
    });
    assertStockCostRevaluationConservationProof(derived, {
      correctionId,
      replayId,
      itemId: item.id,
      correctedMovementId: resolvedMovementId,
      costingMethod: item.costingMethod,
    });
    const derivedFactsFingerprint = createStockCostRevaluationFactsFingerprint(derived);
    const eligibleAffectedIssueEventCount = derived.facts.length;
    return Object.freeze({
      ...derived,
      ledgerId: item.ledgerId,
      requestFingerprint: requestFingerprint.fingerprint,
      requestFingerprintVersion: requestFingerprint.version,
      requestFingerprintAlgorithm: requestFingerprint.algorithm,
      derivedFactsFingerprint: derivedFactsFingerprint.fingerprint,
      derivedFactsFingerprintVersion: derivedFactsFingerprint.version,
      derivedFactsFingerprintAlgorithm: derivedFactsFingerprint.algorithm,
      eligibleAffectedIssueEventCount,
      originalProjection: Object.freeze({
        quantityOnHand: item.quantityOnHand,
        totalValueCents: item.totalValueCents,
        unitCostCents: item.unitCostCents,
      }),
    });
  }

  function assertNoUnresolvedMovementCorrection(itemId, ledgerId) {
    const pending = db.prepare(`
      SELECT c.id, c.status
      FROM stock_inventory_movement_corrections c
      JOIN inventory_movements original
        ON original.id = c.original_movement_id AND original.ledger_id = c.ledger_id
      WHERE c.ledger_id = ? AND original.item_id = ?
        AND c.status IN ('pending', 'dead_letter')
      ORDER BY c.id DESC LIMIT 1
    `).get(Number(ledgerId), Number(itemId));
    if (pending) {
      throw new HttpError(
        'This item has an unresolved Stock correction. Wait for Books to acknowledge the compensation before recording another movement or replacement.',
        409,
        'STOCK_MOVEMENT_CORRECTION_PENDING',
        { correctionId: Number(pending.id), status: pending.status }
      );
    }
  }

  function listInventoryItems(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          i.id, i.ledger_id AS ledgerId, i.sku, i.name, i.costing_method AS costingMethod,
          i.inventory_account_id AS inventoryAccountId,
          i.cogs_account_id AS cogsAccountId,
          i.shrinkage_account_id AS shrinkageAccountId,
          i.quantity_on_hand AS quantityOnHand, i.total_value_cents AS totalValueCents,
          i.unit_cost_cents AS unitCostCents, i.fifo_layers_json AS fifoLayersJson,
          i.is_active AS isActive, i.created_at AS createdAt
        FROM inventory_items i
        WHERE i.ledger_id = ? AND i.is_active = 1
        ORDER BY i.sku ASC, i.id ASC
      `)
      .all(activeLedger.id);
    return rows.map(mapInventoryItemRow);
  }

  function listInventoryMovements(itemId, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const resolvedItemId = requirePositiveId(itemId, 'Inventory Item');
    const rows = db.prepare(`
      SELECT
        m.id, m.movement_date AS movementDate, m.movement_type AS movementType,
        m.quantity_delta AS quantityDelta, m.unit_cost_cents AS unitCostCents,
        m.total_cost_cents AS totalCostCents, m.journal_entry_id AS journalEntryId,
        m.posting_status AS postingStatus, m.notes,
        m.created_by_username AS createdByUsername, m.created_at AS createdAt,
        CASE WHEN originalCorrection.id IS NOT NULL THEN originalCorrection.status
             ELSE compensationCorrection.status END AS correctionStatus,
        compensationCorrection.original_movement_id AS originalMovementId
      FROM inventory_movements m
      LEFT JOIN stock_inventory_movement_corrections originalCorrection
        ON originalCorrection.ledger_id = m.ledger_id
       AND originalCorrection.original_movement_id = m.id
      LEFT JOIN stock_inventory_movement_corrections compensationCorrection
        ON compensationCorrection.ledger_id = m.ledger_id
       AND compensationCorrection.compensating_movement_id = m.id
      WHERE m.item_id = ? AND m.ledger_id = ?
      ORDER BY m.id DESC
      LIMIT 100
    `).all(resolvedItemId, activeLedger.id);
    return rows.map((row) => ({
      ...row,
      id: Number(row.id),
      quantityDelta: Number(row.quantityDelta),
      unitCostCents: Number(row.unitCostCents),
      totalCostCents: Number(row.totalCostCents),
      journalEntryId: row.journalEntryId == null ? null : Number(row.journalEntryId),
      postingStatus: row.postingStatus || 'posted',
      originalMovementId: row.originalMovementId == null ? null : Number(row.originalMovementId),
    }));
  }

  function getInventoryItem(itemId, ledgerId = null) {
    const found = listInventoryItems(ledgerId).find((i) => i.id === Number(itemId));
    if (!found) throw new HttpError('Inventory item not found.', 404);
    return found;
  }

  function createInventoryItem(
    {
      sku,
      name,
      costingMethod = 'weighted_average',
      inventoryAccountId,
      cogsAccountId,
      shrinkageAccountId = null,
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasStockAuthority(actor, 'stock:item:manage')) {
      throw new HttpError('Stock capability "stock:item:manage" is required to create inventory items.', 403, 'MISSING_STOCK_CAPABILITY');
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanSku = String(sku || '').trim().slice(0, 60);
    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanSku || !cleanName) {
      throw new HttpError('SKU and item name are required.', 400);
    }
    const method = String(costingMethod || 'weighted_average').trim().toLowerCase();
    if (!COSTING_METHODS.includes(method)) {
      throw new HttpError(`Costing method must be one of: ${COSTING_METHODS.join(', ')}.`, 400);
    }

    // Books validates account existence, type, active status and control-account
    // ownership when it receives the signed event. Stock never reads Books data.
    const invAccId = requirePositiveId(inventoryAccountId, 'Inventory Asset Account');
    const cogsAccId = requirePositiveId(cogsAccountId, 'COGS Expense Account');
    const shrinkId = shrinkageAccountId
      ? requirePositiveId(shrinkageAccountId, 'Inventory Shrinkage Account')
      : cogsAccId;

    try {
      const info = db
        .prepare(`
          INSERT INTO inventory_items (
            ledger_id, sku, name, costing_method, inventory_account_id,
            cogs_account_id, shrinkage_account_id, quantity_on_hand,
            total_value_cents, unit_cost_cents, fifo_layers_json, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '[]', 1, ?)
        `)
        .run(
          activeLedger.id,
          cleanSku,
          cleanName,
          method,
          invAccId,
          cogsAccId,
          shrinkId,
          utcNowIso()
        );
      return getInventoryItem(Number(info.lastInsertRowid), activeLedger.id);
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE')) {
        throw new HttpError(`SKU "${cleanSku}" already exists.`, 409);
      }
      throw err;
    }
  }

  function recordInventoryPurchase(
    itemId,
    { movementDate, quantity, unitCost, unitCostCents, offsetAccountId, notes = '' } = {},
    ledgerId = null,
    actor = null,
    idempotencyKey = ''
  ) {
    if (actor && !actorHasStockAuthority(actor, 'stock:movement:create')) {
      throw new HttpError('Stock capability "stock:movement:create" is required to record inventory purchases.', 403, 'MISSING_STOCK_CAPABILITY');
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new HttpError('Purchase quantity must be greater than zero.', 400);
    }
    const resolvedUnitCents = unitCostCents !== undefined
      ? parsePositiveCents(unitCostCents, 'Unit cost')
      : parsePositiveDecimalToCents(unitCost, 'Unit cost');
    const totalCostCents = Math.round(qty * resolvedUnitCents);
    if (!Number.isSafeInteger(totalCostCents) || totalCostCents <= 0) throw new HttpError('Purchase total must be at least one cent.', 400);
    const operationKey = requireIdempotencyKey(idempotencyKey);
    const payloadHash = hashOperation({
      operation: 'purchase', itemId: Number(itemId), ledgerId: Number(ledgerId),
      movementDate: validDate, quantity: qty, unitCostCents: resolvedUnitCents,
      offsetAccountId: Number(offsetAccountId), notes: String(notes || '').trim().slice(0, 300),
    });

    return runInTransaction(db, () => {
      const replay = replayOperation(ledgerId, operationKey, payloadHash);
      if (replay) return replay;
      const item = getInventoryItem(itemId, ledgerId);
      assertNoUnresolvedMovementCorrection(item.id, item.ledgerId);
      assertFifoLayerProjectionHasEvidence(item);
      const offsetAccId = requirePositiveId(offsetAccountId, 'Cash or AP Offset Account');



      const nextQty = item.quantityOnHand + qty;
      const nextVal = item.totalValueCents + totalCostCents;
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      const fifoLayerId = item.costingMethod === 'fifo' ? `stock-fifo:${item.ledgerId}:${hashOperation({ itemId: item.id, requestKey: operationKey })}` : null;
      const layers = item.costingMethod === 'fifo'
        ? [...item.fifoLayers, { layerId: fifoLayerId, qty, unitCostCents: resolvedUnitCents }]
        : item.fifoLayers;
      const now = utcNowIso();
      const replayFactsJson = createReplayFacts({
        item, movementType: 'purchase', movementDate: validDate, quantityDelta: qty,
        unitCostCents: resolvedUnitCents, totalCostCents,
        sourceActionRef: 'stock.inventory.purchase',
        sourceEventType: 'STOCK_INVENTORY_PURCHASED',
        operationFacts: { offsetAccountId: offsetAccId, inventoryAccountId: item.inventoryAccountId, requestedQuantity: qty, requestedUnitCostCents: resolvedUnitCents },
        fifoLayerId,
      });
      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          costing_before_json, costing_after_json, replay_facts_json, notes, created_by_username, created_at
        ) VALUES (?, ?, 'purchase', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, qty, resolvedUnitCents, totalCostCents,
        JSON.stringify(costingSnapshot(item)),
        JSON.stringify(costingSnapshot({ quantityOnHand: nextQty, totalValueCents: nextVal, unitCostCents: nextUnit, fifoLayers: layers })),
        replayFactsJson, String(notes || '').trim().slice(0, 300), actor?.username || 'system', now
      );
      const movementId = Number(movementInfo.lastInsertRowid);
      if (fifoLayerId) {
        persistFifoReceiptLayer({ layerId: fifoLayerId, item, movementId, quantity: qty, unitCostCents: resolvedUnitCents, totalCostCents, createdAt: now });
      }
      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(layers), item.id, item.ledgerId);
      const posting = enqueueBooksEvent({
        ledgerId: item.ledgerId, movementId, eventType: 'STOCK_INVENTORY_PURCHASED',
        effectiveDate: validDate, description: `Inventory Purchase (${item.sku} × ${qty}): ${item.name}`, idempotencyKey: operationKey, payloadHash,
        actor, sourceActionRef: 'stock.inventory.purchase',
        payload: { movementId, itemId: item.id, sku: item.sku, quantity: qty,
          unitCostCents: resolvedUnitCents, amountCents: totalCostCents,
          inventoryAccountId: item.inventoryAccountId, offsetAccountId: offsetAccId },
      });

      const response = { item: getInventoryItem(item.id, item.ledgerId), journalEntry: null, posting, totalCostCents };
      persistOperationResponse({ outboxEventId: posting.outboxEventId, ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
      return response;
    });
  }

  function consumeInventoryCost(item, qtyToConsume) {
    if (qtyToConsume > item.quantityOnHand + 1e-9) {
      throw new HttpError(
        `Insufficient stock for ${item.sku}: requested ${qtyToConsume}, on hand ${item.quantityOnHand}.`,
        409,
        'STOCK_INSUFFICIENT_QUANTITY'
      );
    }

    const isFullDepletion = Math.abs(qtyToConsume - item.quantityOnHand) < 1e-9;

    if (item.costingMethod === 'fifo') {
      let remaining = qtyToConsume;
      let cogsCents = 0;
      const nextLayers = [];
      const fifoAllocations = [];
      for (const layer of item.fifoLayers) {
        if (remaining <= 1e-9) {
          nextLayers.push(layer);
          continue;
        }
        if (!layer.layerId) {
          throw new HttpError(
            'This FIFO item contains legacy stock without source-linked receipt-layer evidence. Historical issues are blocked rather than guessing which receipt supplied the units.',
            409,
            'STOCK_FIFO_LAYER_EVIDENCE_UNAVAILABLE'
          );
        }
        const take = Math.min(Number(layer.qty), remaining);
        if (take <= 1e-9) {
          nextLayers.push(layer);
          continue;
        }
        const carryingAmountCents = Math.round(take * Number(layer.unitCostCents));
        cogsCents += carryingAmountCents;
        fifoAllocations.push({ layerId: layer.layerId, quantity: take, carryingAmountCents });
        const layerRemaining = Number(layer.qty) - take;
        remaining -= take;
        if (layerRemaining > 1e-9) nextLayers.push({ ...layer, qty: layerRemaining });
      }
      if (remaining > 1e-9) {
        throw new HttpError('FIFO layer quantities do not cover the requested issue quantity.', 409, 'STOCK_FIFO_LAYER_QUANTITY_MISMATCH');
      }
      if (isFullDepletion) {
        const difference = Number(item.totalValueCents) - cogsCents;
        if (fifoAllocations.length > 0 && difference !== 0) {
          const adjustedFinalAllocation = fifoAllocations[fifoAllocations.length - 1].carryingAmountCents + difference;
          if (!Number.isSafeInteger(adjustedFinalAllocation) || adjustedFinalAllocation < 0) {
            throw new HttpError('FIFO final-layer rounding cannot be allocated without a negative carrying amount.', 409, 'STOCK_FIFO_ALLOCATION_ROUNDING_UNSAFE');
          }
          fifoAllocations[fifoAllocations.length - 1].carryingAmountCents = adjustedFinalAllocation;
        }
        cogsCents = item.totalValueCents;
      }
      const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
      const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: isFullDepletion ? [] : nextLayers, fifoAllocations };
    }

    // Weighted-Average Perpetual Costing
    const cogsCents = isFullDepletion
      ? item.totalValueCents
      : Math.round(qtyToConsume * (item.totalValueCents / item.quantityOnHand));
    const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
    const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
    const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
    return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: item.fifoLayers, fifoAllocations: [] };
  }

  function mapProjectMaterialRequest(row) {
    if (!row) return null;
    const lines = db.prepare(`
      SELECT id, line_no AS lineNo, sku, quantity, issued_quantity AS issuedQuantity,
             returned_quantity AS returnedQuantity, uom, warehouse_code AS warehouseCode, description
      FROM stock_project_material_request_lines WHERE request_id = ? ORDER BY line_no ASC
    `).all(Number(row.id)).map((line) => ({
      id: Number(line.id),
      lineNo: Number(line.lineNo),
      sku: line.sku,
      quantity: Number(line.quantity),
      issuedQuantity: Number(line.issuedQuantity),
      returnedQuantity: Number(line.returnedQuantity),
      uom: line.uom,
      warehouseCode: line.warehouseCode,
      description: line.description || '',
    }));
    return {
      id: Number(row.id),
      idempotencyKey: row.idempotency_key,
      projectRequestId: Number(row.project_request_id),
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      projectCode: row.project_code,
      wbsCode: row.wbs_code,
      entityId: row.entity_id,
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      requiredDate: row.required_date,
      description: row.description || '',
      status: row.status,
      lines,
      receivedAt: row.received_at,
      createdAt: row.created_at,
    };
  }

  function validateWarehouse(warehouseCode) {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stock_locations'").get();
    if (!table) return;
    const row = db.prepare('SELECT id FROM stock_locations WHERE UPPER(code) = ?').get(String(warehouseCode || '').trim().toUpperCase());
    if (!row) {
      throw new HttpError(`Stock warehouse "${warehouseCode}" was not found.`, 422, 'STOCK_WAREHOUSE_NOT_FOUND', { warehouseCode });
    }
  }

  function ingestProjectMaterialRequest(rawPayload = {}) {
    const check = validateProjectMaterialRequestPayload(rawPayload);
    if (!check.valid) {
      throw new HttpError(`Invalid project material request: ${check.errors.join(' ')}`, 422, 'STOCK_PROJECT_MATERIAL_REQUEST_INVALID', { errors: check.errors });
    }
    const payload = {
      contractVersion: String(rawPayload.contractVersion),
      eventType: 'PROJECT_MATERIAL_REQUESTED',
      sourceSystem: 'entry.projects',
      idempotencyKey: String(rawPayload.idempotencyKey).trim(),
      entityId: String(rawPayload.entityId).trim(),
      bookId: String(rawPayload.bookId).trim(),
      ledgerId: Number(rawPayload.ledgerId),
      projectRequestId: Number(rawPayload.projectRequestId),
      projectId: Number(rawPayload.projectId),
      wbsElementId: Number(rawPayload.wbsElementId),
      projectCode: String(rawPayload.projectCode).trim(),
      wbsCode: String(rawPayload.wbsCode).trim(),
      requiredDate: String(rawPayload.requiredDate),
      description: String(rawPayload.description || '').trim(),
      lines: rawPayload.lines.map((line) => ({
        lineNo: Number(line.lineNo),
        sku: String(line.sku).trim().toUpperCase(),
        quantity: Number(line.quantity),
        uom: String(line.uom || 'EA').trim().toUpperCase() || 'EA',
        warehouseCode: String(line.warehouseCode || 'MAIN').trim().toUpperCase() || 'MAIN',
        description: String(line.description || '').trim(),
      })),
    };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const existing = db.prepare('SELECT * FROM stock_project_material_requests WHERE idempotency_key = ?').get(payload.idempotencyKey);
    if (existing) {
      if (existing.payload_sha256 !== payloadHash) {
        throw new HttpError('Idempotency key was already used for a different project material request.', 409, 'STOCK_PROJECT_MATERIAL_REQUEST_IDEMPOTENCY_CONFLICT');
      }
      return { stockRequest: mapProjectMaterialRequest(existing), idempotentReplay: true };
    }
    const conflicting = db.prepare('SELECT id FROM stock_project_material_requests WHERE project_request_id = ?').get(payload.projectRequestId);
    if (conflicting) {
      throw new HttpError('projectRequestId was already received with a different idempotency identity.', 409, 'STOCK_PROJECT_MATERIAL_REQUEST_CONFLICT');
    }
    resolveActiveLedger(payload.ledgerId);
    for (const line of payload.lines) {
      const item = db.prepare('SELECT id FROM inventory_items WHERE ledger_id = ? AND UPPER(sku) = ? AND is_active = 1').get(payload.ledgerId, line.sku);
      if (!item) {
        throw new HttpError(`Active Stock item SKU "${line.sku}" was not found in ledger ${payload.ledgerId}.`, 422, 'STOCK_MATERIAL_REQUEST_SKU_NOT_FOUND', { sku: line.sku });
      }
      validateWarehouse(line.warehouseCode);
    }
    return runInTransaction(db, () => {
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO stock_project_material_requests (
          idempotency_key, project_request_id, project_id, wbs_element_id, project_code, wbs_code,
          entity_id, book_id, ledger_id, required_date, description, payload_sha256, status,
          received_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
      `).run(
        payload.idempotencyKey, payload.projectRequestId, payload.projectId, payload.wbsElementId,
        payload.projectCode, payload.wbsCode, payload.entityId, payload.bookId, payload.ledgerId,
        payload.requiredDate, payload.description, payloadHash, now, now
      );
      const requestId = Number(info.lastInsertRowid);
      for (const line of payload.lines) {
        db.prepare(`
          INSERT INTO stock_project_material_request_lines (
            request_id, line_no, sku, quantity, issued_quantity, returned_quantity, uom, warehouse_code, description
          ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)
        `).run(requestId, line.lineNo, line.sku, line.quantity, line.uom, line.warehouseCode, line.description);
      }
      return {
        stockRequest: mapProjectMaterialRequest(db.prepare('SELECT * FROM stock_project_material_requests WHERE id = ?').get(requestId)),
        idempotentReplay: false,
      };
    });
  }

  function listProjectMaterialRequests({ ledgerId = null } = {}) {
    const rows = ledgerId
      ? db.prepare('SELECT * FROM stock_project_material_requests WHERE ledger_id = ? ORDER BY id DESC').all(Number(ledgerId))
      : db.prepare('SELECT * FROM stock_project_material_requests ORDER BY id DESC').all();
    return rows.map(mapProjectMaterialRequest);
  }

  function resolveProjectMaterialSale(item, qty, projectMaterial, ledgerId) {
    if (!projectMaterial) return null;
    if (typeof projectMaterial !== 'object' || Array.isArray(projectMaterial)) {
      throw new HttpError('projectMaterial must be an object.', 400, 'STOCK_PROJECT_MATERIAL_CONTEXT_INVALID');
    }
    const requestId = Number(projectMaterial.requestId ?? projectMaterial.stockRequestId ?? 0);
    const projectRequestId = Number(projectMaterial.projectRequestId ?? 0);
    let request = null;
    if (Number.isSafeInteger(requestId) && requestId > 0) {
      request = db.prepare('SELECT * FROM stock_project_material_requests WHERE id = ? AND ledger_id = ?').get(requestId, ledgerId);
    } else if (Number.isSafeInteger(projectRequestId) && projectRequestId > 0) {
      request = db.prepare('SELECT * FROM stock_project_material_requests WHERE project_request_id = ? AND ledger_id = ?').get(projectRequestId, ledgerId);
    }
    if (!request) {
      throw new HttpError('Project material request was not found in this ledger.', 404, 'STOCK_PROJECT_MATERIAL_REQUEST_NOT_FOUND');
    }
    if (request.status !== 'ACTIVE') {
      throw new HttpError('Project material request is not active.', 409, 'STOCK_PROJECT_MATERIAL_REQUEST_NOT_ACTIVE');
    }
    const sku = String(item.sku || '').trim().toUpperCase();
    const line = projectMaterial.lineNo
      ? db.prepare('SELECT * FROM stock_project_material_request_lines WHERE request_id = ? AND line_no = ?').get(Number(request.id), Number(projectMaterial.lineNo))
      : db.prepare('SELECT * FROM stock_project_material_request_lines WHERE request_id = ? AND UPPER(sku) = ?').get(Number(request.id), sku);
    if (!line) {
      throw new HttpError(`Project material request does not contain SKU "${item.sku}".`, 422, 'STOCK_PROJECT_MATERIAL_REQUEST_LINE_NOT_FOUND', { sku: item.sku });
    }
    if (line.sku !== sku) {
      throw new HttpError('Project material request line SKU does not match the Stock item.', 422, 'STOCK_PROJECT_MATERIAL_REQUEST_SKU_MISMATCH');
    }
    const requestedWarehouse = projectMaterial.warehouseCode
      ? String(projectMaterial.warehouseCode).trim().toUpperCase()
      : line.warehouse_code;
    if (requestedWarehouse !== line.warehouse_code) {
      throw new HttpError('Project material issue warehouse does not match the request line warehouse.', 422, 'STOCK_PROJECT_MATERIAL_WAREHOUSE_MISMATCH');
    }
    const netIssued = Number(line.issued_quantity || 0) - Number(line.returned_quantity || 0);
    if (netIssued + qty > Number(line.quantity) + 1e-9) {
      throw new HttpError('Issue quantity exceeds the remaining requested material quantity.', 409, 'STOCK_PROJECT_MATERIAL_REQUEST_QUANTITY_EXCEEDED', {
        requestedQuantity: Number(line.quantity),
        alreadyIssuedQuantity: netIssued,
        requestedIssueQuantity: qty,
      });
    }
    return { request, line, warehouseCode: line.warehouse_code };
  }

  function insertProjectMaterialAttribution({
    eventType, request, line, item, movementId, originalMovementId = null, originalAttribution = null,
    quantity, unitCostCents, amountCents, effectiveDate, reason = '', warehouseCode, currency = 'AUD',
  }) {
    const isReturn = eventType === 'STOCK_PROJECT_MATERIAL_RETURNED';
    const sourceAllocationId = `${isReturn ? 'stock_return' : 'stock_issue'}_${movementId}`;
    const idempotencyKey = `${isReturn ? 'stock-project-material:RETURNED' : 'stock-project-material:ISSUED'}:${movementId}`;
    const info = db.prepare(`
      INSERT INTO stock_project_material_attributions (
        idempotency_key, source_allocation_id, event_type, stock_request_id, project_request_id,
        stock_request_line_id, project_id, wbs_element_id, project_code, wbs_code,
        entity_id, book_id, ledger_id, stock_movement_id, original_movement_id, original_attribution_id,
        stock_item_id, sku, quantity, unit_cost_cents, amount_cents, costing_method,
        currency, warehouse_code, effective_date, reason, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `).run(
      idempotencyKey, sourceAllocationId, eventType, Number(request.id), Number(request.project_request_id),
      Number(line.id), Number(request.project_id), Number(request.wbs_element_id), request.project_code, request.wbs_code,
      request.entity_id, request.book_id, Number(request.ledger_id), movementId,
      originalMovementId === null ? null : Number(originalMovementId),
      originalAttribution ? Number(originalAttribution.id) : null,
      Number(item.id), String(item.sku).trim().toUpperCase(), quantity, unitCostCents, amountCents,
      item.costingMethod, currency, warehouseCode, effectiveDate, String(reason || '').trim()
    );
    return {
      attributionId: Number(info.lastInsertRowid),
      sourceAllocationId,
      idempotencyKey,
      eventType,
      stockRequestId: Number(request.id),
      stockRequestLineId: Number(line.id),
      stockMovementId: Number(movementId),
      originalMovementId: originalMovementId === null ? null : Number(originalMovementId),
      projectId: Number(request.project_id),
      wbsElementId: Number(request.wbs_element_id),
      sku: String(item.sku).trim().toUpperCase(),
      quantity,
      unitCostCents,
      amountCents,
      warehouseCode,
    };
  }

  function recordInventorySale(
    itemId,
    { movementDate, quantity, notes = '', projectMaterial = null } = {},
    ledgerId = null,
    actor = null,
    idempotencyKey = ''
  ) {
    if (actor && !actorHasStockAuthority(actor, 'stock:movement:create')) {
      throw new HttpError('Stock capability "stock:movement:create" is required to record inventory sales/COGS.', 403, 'MISSING_STOCK_CAPABILITY');
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new HttpError('Sale quantity must be greater than zero.', 400);
    }

    const operationKey = requireIdempotencyKey(idempotencyKey);
    const materialContextKey = projectMaterial && typeof projectMaterial === 'object' && !Array.isArray(projectMaterial)
      ? {
          requestId: Number(projectMaterial.requestId ?? 0) || null,
          projectRequestId: Number(projectMaterial.projectRequestId ?? 0) || null,
          lineNo: projectMaterial.lineNo === undefined || projectMaterial.lineNo === null ? null : Number(projectMaterial.lineNo),
          warehouseCode: projectMaterial.warehouseCode ? String(projectMaterial.warehouseCode).trim().toUpperCase() : null,
        }
      : null;
    const payloadHash = hashOperation({
      operation: 'sale', itemId: Number(itemId), ledgerId: Number(ledgerId),
      movementDate: validDate, quantity: qty, notes: String(notes || '').trim().slice(0, 300),
      projectMaterial: materialContextKey,
    });

    return runInTransaction(db, () => {
      const replay = replayOperation(ledgerId, operationKey, payloadHash);
      if (replay) return replay;
      const item = getInventoryItem(itemId, ledgerId);
      assertNoUnresolvedMovementCorrection(item.id, item.ledgerId);
      assertFifoLayerProjectionHasEvidence(item);
      const projectMaterialContext = resolveProjectMaterialSale(item, qty, projectMaterial, item.ledgerId);
      const { cogsCents, nextQty, nextVal, nextUnit, nextLayers, fifoAllocations } = consumeInventoryCost(item, qty);
      if (cogsCents <= 0) {
        throw new HttpError('Computed COGS is $0.00; record inventory purchases first.', 400);
      }

      const now = utcNowIso();
      const movementUnitCostCents = Math.round(cogsCents / qty);
      const replayFactsJson = createReplayFacts({
        item, movementType: 'sale', movementDate: validDate, quantityDelta: -qty,
        unitCostCents: movementUnitCostCents, totalCostCents: cogsCents,
        sourceActionRef: 'stock.inventory.sale',
        sourceEventType: 'STOCK_INVENTORY_SOLD',
        operationFacts: { requestedQuantity: qty, cogsAccountId: item.cogsAccountId, inventoryAccountId: item.inventoryAccountId },
        fifoAllocations,
      });
      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          costing_before_json, costing_after_json, replay_facts_json, notes, created_by_username, created_at
        ) VALUES (?, ?, 'sale', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, -qty, movementUnitCostCents, cogsCents,
        JSON.stringify(costingSnapshot(item)),
        JSON.stringify(costingSnapshot({ quantityOnHand: nextQty, totalValueCents: nextVal, unitCostCents: nextUnit, fifoLayers: nextLayers })),
        replayFactsJson, String(notes || '').trim().slice(0, 300), actor?.username || 'system', now
      );
      const movementId = Number(movementInfo.lastInsertRowid);
      if (fifoAllocations.length) persistFifoAllocations({ item, movementId, allocations: fifoAllocations, createdAt: now });
      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);
      const posting = enqueueBooksEvent({
        ledgerId: item.ledgerId, movementId, eventType: 'STOCK_INVENTORY_SOLD',
        effectiveDate: validDate, description: `COGS (${item.sku} × ${qty}, ${item.costingMethod}): ${item.name}`, idempotencyKey: operationKey, payloadHash,
        actor, sourceActionRef: 'stock.inventory.sale',
        payload: { movementId, itemId: item.id, sku: item.sku, quantity: qty,
          amountCents: cogsCents, costingMethod: item.costingMethod,
          cogsAccountId: item.cogsAccountId, inventoryAccountId: item.inventoryAccountId },
      });

      let projectMaterialResult = null;
      if (projectMaterialContext) {
        const attribution = insertProjectMaterialAttribution({
          eventType: 'STOCK_PROJECT_MATERIAL_ISSUED',
          request: projectMaterialContext.request,
          line: projectMaterialContext.line,
          item,
          movementId,
          quantity: qty,
          unitCostCents: movementUnitCostCents,
          amountCents: cogsCents,
          effectiveDate: validDate,
          reason: String(notes || '').trim(),
          warehouseCode: projectMaterialContext.warehouseCode,
        });
        db.prepare(`
          UPDATE stock_project_material_request_lines
          SET issued_quantity = issued_quantity + ?
          WHERE id = ?
        `).run(qty, Number(projectMaterialContext.line.id));
        projectMaterialResult = {
          ...attribution,
          projectId: Number(projectMaterialContext.request.project_id),
          wbsElementId: Number(projectMaterialContext.request.wbs_element_id),
          sku: String(item.sku).trim().toUpperCase(),
          quantity: qty,
          unitCostCents: movementUnitCostCents,
          amountCents: cogsCents,
          warehouseCode: projectMaterialContext.warehouseCode,
        };
      }
      const response = { item: getInventoryItem(item.id, item.ledgerId), journalEntry: null, posting, cogsCents, projectMaterial: projectMaterialResult };
      persistOperationResponse({ outboxEventId: posting.outboxEventId, ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
      return response;
    });
  }

  function recordPhysicalCount(
    itemId,
    { movementDate, countedQuantity, unitCost, unitCostCents, notes = '' } = {},
    ledgerId = null,
    actor = null,
    idempotencyKey = ''
  ) {
    if (actor && !actorHasStockAuthority(actor, 'stock:movement:create') && !actorHasStockAuthority(actor, 'stock:movement:approve')) {
      throw new HttpError('Stock capability "stock:movement:create" or "stock:movement:approve" is required to record physical counts.', 403, 'MISSING_STOCK_CAPABILITY');
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const counted = Number(countedQuantity);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new HttpError('Counted quantity must be zero or greater.', 400);
    }

    const operationKey = requireIdempotencyKey(idempotencyKey);
    const payloadHash = hashOperation({
      operation: 'count', itemId: Number(itemId), ledgerId: Number(ledgerId),
      movementDate: validDate, countedQuantity: counted,
      unitCostCents: unitCostCents ?? null, unitCost: unitCost ?? null,
      notes: String(notes || '').trim().slice(0, 300),
    });

    return runInTransaction(db, () => {
      const replay = replayOperation(ledgerId, operationKey, payloadHash);
      if (replay) return replay;
      const item = getInventoryItem(itemId, ledgerId);
      assertNoUnresolvedMovementCorrection(item.id, item.ledgerId);
      const delta = counted - item.quantityOnHand;
      if (Math.abs(delta) >= 1e-9) assertFifoLayerProjectionHasEvidence(item);
      if (Math.abs(delta) < 1e-9) {
        const response = { item, journalEntry: null, posting: null, adjustmentCents: 0, quantityDelta: 0, movementId: null };
        persistOperationResponse({ ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
        return response;
      }

      const shrinkAccId = item.shrinkageAccountId || item.cogsAccountId;
      let adjustmentCents = 0;
      let nextQty = counted;
      let nextVal = item.totalValueCents;
      let nextUnit = item.unitCostCents;
      let nextLayers = item.fifoLayers;
      let fifoAllocations = [];
      let fifoLayerId = null;
      let overageUnitCostCents = null;

      if (delta < 0) {
        // Shrinkage: Dr Inventory Shrinkage / Cr Inventory.
        const consumed = consumeInventoryCost(item, -delta);
        adjustmentCents = consumed.cogsCents;
        nextQty = consumed.nextQty;
        nextVal = consumed.nextVal;
        nextUnit = consumed.nextUnit;
        nextLayers = consumed.nextLayers;
        fifoAllocations = consumed.fifoAllocations || [];
      } else {
        // Overage: Dr Inventory / Cr Inventory Shrinkage.
        const hasExplicitCost =
          (unitCostCents !== undefined && unitCostCents !== null && unitCostCents !== '') ||
          (unitCost !== undefined && unitCost !== null && unitCost !== '');
        if (hasExplicitCost) {
          overageUnitCostCents = unitCostCents !== undefined
            ? parsePositiveCents(unitCostCents, 'Overage unit cost')
            : parsePositiveDecimalToCents(unitCost, 'Overage unit cost');
        } else if (item.unitCostCents > 0) {
          overageUnitCostCents = item.unitCostCents;
        } else {
          throw new HttpError(
            'Unit cost is required when recording an inventory count overage for an item with zero current unit cost.',
            400
          );
        }
        adjustmentCents = Math.round(delta * overageUnitCostCents);
        nextVal = item.totalValueCents + adjustmentCents;
        nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
        if (item.costingMethod === 'fifo') {
          fifoLayerId = `stock-fifo:${item.ledgerId}:${hashOperation({ itemId: item.id, requestKey: operationKey })}`;
          nextLayers = [...item.fifoLayers, { layerId: fifoLayerId, qty: delta, unitCostCents: overageUnitCostCents }];
        }
      }
      if (!Number.isSafeInteger(adjustmentCents) || adjustmentCents <= 0) {
        throw new HttpError('Stock count adjustment must produce a positive cent value before it can be posted.', 400);
      }

      const movementUnitCostCents = Math.round(adjustmentCents / Math.abs(delta));
      const now = utcNowIso();
      const replayFactsJson = createReplayFacts({
        item, movementType: 'count_adjustment', movementDate: validDate, quantityDelta: delta,
        unitCostCents: movementUnitCostCents, totalCostCents: adjustmentCents,
        sourceActionRef: 'stock.inventory.count_adjustment',
        sourceEventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
        operationFacts: {
          countedQuantity: counted,
          adjustmentDirection: delta < 0 ? 'decrease' : 'increase',
          shrinkageAccountId: shrinkAccId,
          inventoryAccountId: item.inventoryAccountId,
          overageUnitCostCents,
        },
        fifoLayerId,
        fifoAllocations,
      });
      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          costing_before_json, costing_after_json, replay_facts_json, notes, created_by_username, created_at
        ) VALUES (?, ?, 'count_adjustment', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, delta, movementUnitCostCents, adjustmentCents,
        JSON.stringify(costingSnapshot(item)),
        JSON.stringify(costingSnapshot({ quantityOnHand: nextQty, totalValueCents: nextVal, unitCostCents: nextUnit, fifoLayers: nextLayers })),
        replayFactsJson, String(notes || '').trim().slice(0, 300), actor?.username || 'system', now
      );
      const movementId = Number(movementInfo.lastInsertRowid);
      if (fifoLayerId) {
        persistFifoReceiptLayer({ layerId: fifoLayerId, item, movementId, quantity: delta, unitCostCents: overageUnitCostCents, totalCostCents: adjustmentCents, createdAt: now });
      }
      if (fifoAllocations.length) persistFifoAllocations({ item, movementId, allocations: fifoAllocations, createdAt: now });
      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      const posting = enqueueBooksEvent({
        ledgerId: item.ledgerId, movementId, eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
        effectiveDate: validDate, idempotencyKey: operationKey, payloadHash,
        actor, sourceActionRef: 'stock.inventory.count_adjustment',
        description: `Physical Inventory Count Adjustment (${item.sku}, Δ${delta > 0 ? '+' : ''}${delta}): ${item.name}`,
        payload: { movementId, itemId: item.id, sku: item.sku, quantityDelta: delta,
          adjustmentDirection: delta < 0 ? 'decrease' : 'increase', amountCents: adjustmentCents,
          shrinkageAccountId: shrinkAccId, inventoryAccountId: item.inventoryAccountId },
      });

      const response = {
        item: getInventoryItem(item.id, item.ledgerId),
        journalEntry: null,
        posting,
        adjustmentCents,
        quantityDelta: delta,
        movementId,
      };
      persistOperationResponse({ outboxEventId: posting.outboxEventId, ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
      return response;
    });
  }

  // The HTTP boundary authorises this operation with stock:movement:reverser.
  // Stock correction is not a Books journal command and must not require journal.create.
  function reverseInventoryMovement(movementId, { reversalDate, reason = '' } = {}, ledgerId = null, actor = null, idempotencyKey = '') {
    const activeLedger = resolveActiveLedger(ledgerId);
    const originalId = Number(movementId);
    if (!Number.isSafeInteger(originalId) || originalId <= 0) throw new HttpError('A valid original Stock movement ID is required.', 400, 'STOCK_MOVEMENT_ID_INVALID');
    const validDate = validateDate(reversalDate).slice(0, 10);
    const cleanReason = String(reason || '').trim().slice(0, 200);
    if (cleanReason.length < 10) throw new HttpError('A correction reason between 10 and 200 characters is required.', 400, 'STOCK_MOVEMENT_REVERSAL_REASON_REQUIRED');
    const operationKey = requireIdempotencyKey(idempotencyKey);
    const payloadHash = hashOperation({ operation: 'reverse_inventory_movement', originalMovementId: originalId, ledgerId: activeLedger.id, reversalDate: validDate, reason: cleanReason });

    return runInTransaction(db, () => {
      const replay = replayOperation(activeLedger.id, operationKey, payloadHash);
      if (replay) return replay;
      const original = db.prepare(`
        SELECT id, item_id AS itemId, ledger_id AS ledgerId, movement_type AS movementType,
               movement_date AS movementDate, quantity_delta AS quantityDelta,
               unit_cost_cents AS unitCostCents, total_cost_cents AS totalCostCents,
               journal_entry_id AS journalEntryId, posting_status AS postingStatus,
               costing_before_json AS costingBeforeJson, costing_after_json AS costingAfterJson,
               replay_facts_json AS replayFactsJson
        FROM inventory_movements WHERE id = ? AND ledger_id = ?
      `).get(originalId, activeLedger.id);
      if (!original) throw new HttpError('Original Stock inventory movement was not found in this ledger.', 404, 'STOCK_MOVEMENT_NOT_FOUND');
      if (validDate < String(original.movementDate || '').slice(0, 10)) {
        throw new HttpError('The reversal date cannot precede the original Stock movement date.', 409, 'STOCK_MOVEMENT_REVERSAL_DATE_INVALID');
      }
      if (original.postingStatus !== 'posted' || !Number.isSafeInteger(Number(original.journalEntryId)) || Number(original.journalEntryId) <= 0) {
        throw new HttpError('Only a movement with a confirmed Books journal can be reversed. Retry or correct an unposted event instead.', 409, 'STOCK_MOVEMENT_NOT_POSTED');
      }
      if (!original.costingBeforeJson || !original.costingAfterJson) throw new HttpError('This historical movement has no immutable costing snapshots and cannot be reversed automatically. Use the separately reviewed manual correction process.', 409, 'STOCK_MOVEMENT_COSTING_EVIDENCE_UNAVAILABLE');
      const originalOutbox = db.prepare(`
        SELECT id, event_type AS eventType, status, ledger_event_id AS ledgerEventId, journal_entry_id AS journalEntryId
        FROM stock_inventory_outbox WHERE ledger_id = ? AND aggregate_id = ? AND status = 'posted'
        ORDER BY id DESC LIMIT 1
      `).get(activeLedger.id, originalId);
      if (!originalOutbox || Number(originalOutbox.journalEntryId) !== Number(original.journalEntryId) ||
          !Number.isSafeInteger(Number(originalOutbox.ledgerEventId)) || Number(originalOutbox.ledgerEventId) <= 0) {
        throw new HttpError('The original Stock movement does not have a matching, fully acknowledged Books event and journal.', 409, 'STOCK_MOVEMENT_BOOKS_ACKNOWLEDGEMENT_MISMATCH');
      }
      if (!['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'].includes(originalOutbox.eventType)) {
        throw new HttpError('This Stock movement event type is not eligible for automatic reversal.', 409, 'STOCK_MOVEMENT_REVERSAL_UNSUPPORTED');
      }
      const prior = db.prepare('SELECT id FROM stock_inventory_movement_corrections WHERE ledger_id = ? AND original_movement_id = ?').get(activeLedger.id, originalId);
      if (prior) throw new HttpError('This Stock movement already has a compensating movement.', 409, 'STOCK_MOVEMENT_ALREADY_REVERSED', { correctionId: Number(prior.id) });
      const latest = db.prepare('SELECT id FROM inventory_movements WHERE ledger_id = ? AND item_id = ? ORDER BY id DESC LIMIT 1').get(activeLedger.id, Number(original.itemId));
      if (!latest || Number(latest.id) !== originalId) throw new HttpError('Automatic reversal is limited to the latest movement for this item. Later movements must be resolved first; no subsequent Stock state will be overwritten.', 409, 'STOCK_MOVEMENT_NOT_LATEST');

      let before; let after;
      try { before = JSON.parse(original.costingBeforeJson); after = JSON.parse(original.costingAfterJson); }
      catch { throw new HttpError('The original movement costing evidence is malformed and cannot be reversed automatically.', 409, 'STOCK_MOVEMENT_COSTING_EVIDENCE_INVALID'); }
      const item = getInventoryItem(original.itemId, activeLedger.id);
      if (JSON.stringify(costingSnapshot(item)) !== JSON.stringify(after)) throw new HttpError('Current Stock quantity, valuation or FIFO layers no longer match the original movement after-state. Automatic reversal is unsafe.', 409, 'STOCK_MOVEMENT_COSTING_STATE_CHANGED');
      if (!Number.isFinite(Number(before.quantityOnHand)) || Number(before.quantityOnHand) < 0 ||
          !Number.isSafeInteger(Number(before.totalValueCents)) || Number(before.totalValueCents) < 0 ||
          !Number.isSafeInteger(Number(before.unitCostCents)) || Number(before.unitCostCents) < 0 ||
          !Array.isArray(before.fifoLayers)) throw new HttpError('The original movement before-state is invalid and cannot be restored safely.', 409, 'STOCK_MOVEMENT_COSTING_EVIDENCE_INVALID');

      db.prepare(`
        UPDATE inventory_items SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(Number(before.quantityOnHand), Number(before.totalValueCents), Number(before.unitCostCents), JSON.stringify(before.fifoLayers), Number(original.itemId), activeLedger.id);
      const now = utcNowIso();
      let originalReplayFacts = null;
      if (original.replayFactsJson) {
        try { originalReplayFacts = JSON.parse(original.replayFactsJson); }
        catch { throw new HttpError('The original movement replay facts are malformed; reversal cannot create valid replay lineage.', 409, 'STOCK_REPLAY_EVIDENCE_INVALID'); }
      }
      const reversalQuantityDelta = -Number(original.quantityDelta);
      const reversalReplayFactsJson = createReplayFacts({
        item, movementType: original.movementType, movementDate: validDate,
        quantityDelta: reversalQuantityDelta, unitCostCents: Number(original.unitCostCents),
        totalCostCents: Number(original.totalCostCents),
        sourceActionRef: 'stock.inventory.movement_reverse',
        sourceEventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
        operationFacts: { originalMovementId: originalId, originalReplayFacts, reason: cleanReason, reversalDate: validDate },
        reversalOfMovementId: originalId,
      });
      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta, unit_cost_cents,
          total_cost_cents, journal_entry_id, posting_status, costing_before_json, costing_after_json,
          replay_facts_json, notes, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?)
      `).run(Number(original.itemId), activeLedger.id, original.movementType, validDate,
        reversalQuantityDelta, Number(original.unitCostCents), Number(original.totalCostCents),
        JSON.stringify(after), JSON.stringify(before), reversalReplayFactsJson,
        `Reversal of Stock movement #${originalId}: ${cleanReason}`.slice(0, 300),
        actor?.username || 'system', now);
      const compensatingMovementId = Number(movementInfo.lastInsertRowid);
      const posting = enqueueBooksEvent({
        ledgerId: activeLedger.id, movementId: compensatingMovementId,
        eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED', effectiveDate: validDate,
        description: `Reverse Stock movement #${originalId}: ${item.sku}`,
        idempotencyKey: operationKey, payloadHash, actor,
        sourceActionRef: 'stock.inventory.movement_reverse',
        payload: {
          originalMovementId: originalId, originalBooksEventId: Number(originalOutbox.ledgerEventId),
          originalJournalEntryId: Number(original.journalEntryId), compensatingMovementId,
          originalEventType: originalOutbox.eventType, reason: cleanReason, reversalDate: validDate,
        },
      });
      db.prepare(`
        INSERT INTO stock_inventory_movement_corrections (
          ledger_id, original_movement_id, original_outbox_event_id, original_ledger_event_id,
          original_journal_entry_id, compensating_movement_id, compensating_outbox_event_id,
          request_key, request_payload_hash, reason, status, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(activeLedger.id, originalId, Number(originalOutbox.id), Number(originalOutbox.ledgerEventId),
        Number(original.journalEntryId), compensatingMovementId, Number(posting.outboxEventId),
        operationKey, payloadHash, cleanReason, actor?.username || 'system', now);
      const originalAttribution = db.prepare(`
        SELECT * FROM stock_project_material_attributions
        WHERE ledger_id = ? AND stock_movement_id = ? AND event_type = 'STOCK_PROJECT_MATERIAL_ISSUED'
      `).get(activeLedger.id, originalId);
      let projectMaterialReturn = null;
      if (originalAttribution) {
        const materialRequest = db.prepare('SELECT * FROM stock_project_material_requests WHERE id = ?').get(Number(originalAttribution.stock_request_id));
        const materialLine = db.prepare('SELECT * FROM stock_project_material_request_lines WHERE id = ?').get(Number(originalAttribution.stock_request_line_id));
        if (!materialRequest || !materialLine) {
          throw new HttpError('Original project material request evidence is unavailable for the Stock reversal.', 409, 'STOCK_PROJECT_MATERIAL_REQUEST_MISSING');
        }
        projectMaterialReturn = insertProjectMaterialAttribution({
          eventType: 'STOCK_PROJECT_MATERIAL_RETURNED',
          request: materialRequest,
          line: materialLine,
          item,
          movementId: compensatingMovementId,
          originalMovementId: originalId,
          originalAttribution,
          quantity: Number(originalAttribution.quantity),
          unitCostCents: Number(originalAttribution.unit_cost_cents),
          amountCents: Number(originalAttribution.amount_cents),
          effectiveDate: validDate,
          reason: cleanReason,
          warehouseCode: originalAttribution.warehouse_code,
          currency: originalAttribution.currency || 'AUD',
        });
        db.prepare(`
          UPDATE stock_project_material_request_lines
          SET returned_quantity = returned_quantity + ?
          WHERE id = ?
        `).run(Number(originalAttribution.quantity), Number(materialLine.id));
      }
      const response = {
        originalMovementId: originalId,
        compensatingMovementId,
        item: getInventoryItem(original.itemId, activeLedger.id),
        posting,
        reason: cleanReason,
        status: 'pending',
        projectMaterialReturn,
      };
      persistOperationResponse({ outboxEventId: posting.outboxEventId, ledgerId: activeLedger.id, idempotencyKey: operationKey, payloadHash, response });
      return response;
    });
  }

  function mapStocktakeSession(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledger_id),
      itemId: Number(row.item_id),
      status: row.status,
      countedQuantity: row.counted_quantity === null || row.counted_quantity === undefined ? null : Number(row.counted_quantity),
      varianceQuantity: row.variance_quantity === null || row.variance_quantity === undefined ? null : Number(row.variance_quantity),
      varianceCents: row.variance_cents === null || row.variance_cents === undefined ? null : Number(row.variance_cents),
      unitCostCents: row.unit_cost_cents === null || row.unit_cost_cents === undefined ? null : Number(row.unit_cost_cents),
      movementDate: row.movement_date,
      notes: row.notes || '',
      submittedBy: row.submitted_by || null,
      submittedAt: row.submitted_at || null,
      approvedBy: row.approved_by || null,
      approvedAt: row.approved_at || null,
      rejectedBy: row.rejected_by || null,
      rejectedAt: row.rejected_at || null,
      rejectionReason: row.rejection_reason || '',
      postedMovementId: row.posted_movement_id === null || row.posted_movement_id === undefined ? null : Number(row.posted_movement_id),
      createdBy: row.created_by || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function loadStocktakeSession(sessionId, ledgerId) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const id = Number(sessionId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new HttpError('A valid stocktake session ID is required.', 400, 'STOCK_STOCKTAKE_ID_INVALID');
    }
    const row = db.prepare('SELECT * FROM stock_stocktake_sessions WHERE id = ? AND ledger_id = ?').get(id, activeLedger.id);
    if (!row) throw new HttpError(`Stocktake session #${id} was not found for the active ledger.`, 404, 'STOCK_STOCKTAKE_NOT_FOUND');
    return row;
  }

  function createStocktakeSession(itemId, { movementDate, notes = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const validDate = validateDate(movementDate).slice(0, 10);
    return runInTransaction(db, () => {
      const item = getInventoryItem(itemId, activeLedger.id);
      assertNoUnresolvedMovementCorrection(item.id, item.ledgerId);
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO stock_stocktake_sessions (
          ledger_id, item_id, status, movement_date, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, 'OPEN_COUNT', ?, ?, ?, ?, ?)
      `).run(activeLedger.id, item.id, validDate, String(notes || '').trim().slice(0, 300), actor?.username || 'system', now, now);
      return mapStocktakeSession(loadStocktakeSession(Number(info.lastInsertRowid), activeLedger.id));
    });
  }

  function previewStocktakeVariance(item, countedQuantity, { unitCostCents, unitCost } = {}) {
    const delta = countedQuantity - item.quantityOnHand;
    if (Math.abs(delta) < 1e-9) return { varianceQuantity: 0, varianceCents: 0, unitCostCents: null };
    if (delta < 0) {
      const consumed = consumeInventoryCost(item, -delta);
      return { varianceQuantity: delta, varianceCents: consumed.cogsCents, unitCostCents: null };
    }
    const hasExplicitCost =
      (unitCostCents !== undefined && unitCostCents !== null && unitCostCents !== '') ||
      (unitCost !== undefined && unitCost !== null && unitCost !== '');
    let overageUnitCostCents;
    if (hasExplicitCost) {
      overageUnitCostCents = unitCostCents !== undefined
        ? parsePositiveCents(unitCostCents, 'Overage unit cost')
        : parsePositiveDecimalToCents(unitCost, 'Overage unit cost');
    } else if (item.unitCostCents > 0) {
      overageUnitCostCents = item.unitCostCents;
    } else {
      throw new HttpError(
        'Unit cost is required when recording an inventory count overage for an item with zero current unit cost.',
        400
      );
    }
    return {
      varianceQuantity: delta,
      varianceCents: Math.round(delta * overageUnitCostCents),
      unitCostCents: overageUnitCostCents,
    };
  }

  function submitStocktakeCount(sessionId, { countedQuantity, unitCostCents, unitCost, notes = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const counted = Number(countedQuantity);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new HttpError('Counted quantity must be zero or greater.', 400);
    }
    return runInTransaction(db, () => {
      const session = loadStocktakeSession(sessionId, activeLedger.id);
      if (session.status !== 'OPEN_COUNT') {
        throw new HttpError(`Stocktake session #${session.id} is ${session.status} and cannot accept a count.`, 409, 'STOCK_STOCKTAKE_STATE_INVALID');
      }
      const item = getInventoryItem(session.item_id, activeLedger.id);
      assertNoUnresolvedMovementCorrection(item.id, item.ledgerId);
      const preview = previewStocktakeVariance(item, counted, { unitCostCents, unitCost });
      const now = utcNowIso();
      db.prepare(`
        UPDATE stock_stocktake_sessions
        SET status = 'PENDING_APPROVAL', counted_quantity = ?, variance_quantity = ?, variance_cents = ?,
            unit_cost_cents = ?, notes = ?, submitted_by = ?, submitted_at = ?, updated_at = ?
        WHERE id = ? AND ledger_id = ?
      `).run(
        counted,
        preview.varianceQuantity,
        preview.varianceCents,
        preview.unitCostCents,
        String(notes || session.notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        now,
        now,
        session.id,
        activeLedger.id
      );
      return mapStocktakeSession(loadStocktakeSession(session.id, activeLedger.id));
    });
  }

  function rejectStocktakeCount(sessionId, { reason = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return runInTransaction(db, () => {
      const session = loadStocktakeSession(sessionId, activeLedger.id);
      if (session.status !== 'PENDING_APPROVAL') {
        throw new HttpError(`Stocktake session #${session.id} is ${session.status} and cannot be rejected.`, 409, 'STOCK_STOCKTAKE_STATE_INVALID');
      }
      const now = utcNowIso();
      db.prepare(`
        UPDATE stock_stocktake_sessions
        SET status = 'OPEN_COUNT', counted_quantity = NULL, variance_quantity = NULL, variance_cents = NULL,
            unit_cost_cents = NULL, submitted_by = NULL, submitted_at = NULL,
            rejected_by = ?, rejected_at = ?, rejection_reason = ?, updated_at = ?
        WHERE id = ? AND ledger_id = ?
      `).run(actor?.username || 'system', now, String(reason || '').trim().slice(0, 300), now, session.id, activeLedger.id);
      return mapStocktakeSession(loadStocktakeSession(session.id, activeLedger.id));
    });
  }

  function cancelStocktakeSession(sessionId, { reason = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return runInTransaction(db, () => {
      const session = loadStocktakeSession(sessionId, activeLedger.id);
      if (session.status !== 'OPEN_COUNT') {
        throw new HttpError(`Stocktake session #${session.id} is ${session.status} and cannot be cancelled.`, 409, 'STOCK_STOCKTAKE_STATE_INVALID');
      }
      const now = utcNowIso();
      db.prepare(`
        UPDATE stock_stocktake_sessions
        SET status = 'CANCELLED', rejected_by = ?, rejected_at = ?, rejection_reason = ?, updated_at = ?
        WHERE id = ? AND ledger_id = ?
      `).run(actor?.username || 'system', now, String(reason || '').trim().slice(0, 300), now, session.id, activeLedger.id);
      return mapStocktakeSession(loadStocktakeSession(session.id, activeLedger.id));
    });
  }

  function approveStocktakeVariance(sessionId, { idempotencyKey = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return runInTransaction(db, () => {
      const session = loadStocktakeSession(sessionId, activeLedger.id);
      if (session.status !== 'PENDING_APPROVAL') {
        throw new HttpError(`Stocktake session #${session.id} is ${session.status} and cannot be approved.`, 409, 'STOCK_STOCKTAKE_STATE_INVALID');
      }
      if (actor && session.submitted_by && String(actor.username || '') === String(session.submitted_by)) {
        throw new HttpError('The stocktake submitter cannot approve the same variance.', 403, 'STOCK_VARIANCE_APPROVAL_REQUIRED');
      }
      const key = String(idempotencyKey || `stocktake:${session.id}:approve`).trim();
      const unitCostCents = Number(session.variance_quantity) > 0 && session.unit_cost_cents !== null && session.unit_cost_cents !== undefined
        ? Number(session.unit_cost_cents)
        : undefined;
      const result = recordPhysicalCount(
        session.item_id,
        {
          movementDate: session.movement_date,
          countedQuantity: Number(session.counted_quantity),
          unitCostCents,
          notes: session.notes,
        },
        activeLedger.id,
        actor,
        key
      );
      const now = utcNowIso();
      db.prepare(`
        UPDATE stock_stocktake_sessions
        SET status = 'POSTED', approved_by = ?, approved_at = ?, posted_movement_id = ?, updated_at = ?
        WHERE id = ? AND ledger_id = ?
      `).run(actor?.username || 'system', now, result.movementId ?? null, now, session.id, activeLedger.id);
      return { ...result, stocktake: mapStocktakeSession(loadStocktakeSession(session.id, activeLedger.id)) };
    });
  }

  function listStocktakeSessions({ itemId = null, status = null } = {}, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [activeLedger.id];
    if (itemId !== null && itemId !== undefined && itemId !== '') {
      clauses.push('item_id = ?');
      params.push(Number(itemId));
    }
    if (status) {
      clauses.push('status = ?');
      params.push(String(status).trim().toUpperCase());
    }
    return db.prepare(`SELECT * FROM stock_stocktake_sessions WHERE ${clauses.join(' AND ')} ORDER BY id ASC`)
      .all(...params)
      .map(mapStocktakeSession);
  }

  function getStocktakeSession(sessionId, ledgerId = null) {
    return mapStocktakeSession(loadStocktakeSession(sessionId, ledgerId));
  }

  function mapProjectMaterialAttribution(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      idempotencyKey: row.idempotency_key,
      sourceAllocationId: row.source_allocation_id,
      eventType: row.event_type,
      stockRequestId: Number(row.stock_request_id),
      projectRequestId: Number(row.project_request_id),
      stockRequestLineId: Number(row.stock_request_line_id),
      projectId: Number(row.project_id),
      wbsElementId: Number(row.wbs_element_id),
      projectCode: row.project_code,
      wbsCode: row.wbs_code,
      entityId: row.entity_id,
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      stockMovementId: Number(row.stock_movement_id),
      originalMovementId: row.original_movement_id ? Number(row.original_movement_id) : null,
      originalAttributionId: row.original_attribution_id ? Number(row.original_attribution_id) : null,
      stockItemId: Number(row.stock_item_id),
      sku: row.sku,
      quantity: Number(row.quantity),
      unitCostCents: Number(row.unit_cost_cents),
      amountCents: Number(row.amount_cents),
      costingMethod: row.costing_method,
      currency: row.currency,
      warehouseCode: row.warehouse_code,
      effectiveDate: row.effective_date,
      reason: row.reason || '',
      status: row.status,
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || '',
      sourceBooksEventId: row.source_books_event_id ? Number(row.source_books_event_id) : null,
      journalEntryId: row.journal_entry_id ? Number(row.journal_entry_id) : null,
      projectCostEntryId: row.project_cost_entry_id ? Number(row.project_cost_entry_id) : null,
      projectCostOutboxEventId: row.project_cost_outbox_event_id ? Number(row.project_cost_outbox_event_id) : null,
      deliveredAt: row.delivered_at || null,
      createdAt: row.created_at,
    };
  }

  function listProjectMaterialAttributions({ ledgerId = null, status = '' } = {}) {
    const rows = db.prepare(`
      SELECT * FROM stock_project_material_attributions
      WHERE (? IS NULL OR ledger_id = ?)
        AND (? = '' OR status = ?)
      ORDER BY id ASC
    `).all(
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      String(status || '').trim().toLowerCase(),
      String(status || '').trim().toLowerCase()
    );
    return rows.map(mapProjectMaterialAttribution);
  }

  return {
    listInventoryItems,
    listInventoryMovements,
    getInventoryItem,
    createInventoryItem,
    recordInventoryPurchase,
    recordInventorySale,
    recordPhysicalCount,
    reverseInventoryMovement,
    listInventoryMovementReplayFacts,
    replayInventoryMovementCosts,
    previewInventoryMovementCostCorrection,
    resolveInventoryCostRevaluationPostingLineage,
    deriveInventoryCostRevaluationFacts,
    createStocktakeSession,
    submitStocktakeCount,
    rejectStocktakeCount,
    cancelStocktakeSession,
    approveStocktakeVariance,
    listStocktakeSessions,
    getStocktakeSession,
    ingestProjectMaterialRequest,
    listProjectMaterialRequests,
    listProjectMaterialAttributions,
    mapProjectMaterialAttribution,
  };
}
