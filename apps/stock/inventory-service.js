/**
 * Perpetual inventory item tracking and stock movement posting under
 * weighted-average or FIFO costing for purchases, sales/COGS, and
 * physical count adjustments.
 */

import crypto from 'node:crypto';
import { HttpError, validateDate, utcNowIso, runInTransaction } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { normalizeUtcTimestamp } from '../../src/models/ledger/db.js';
import { parsePositiveCents } from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';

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
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new HttpError('Permission "journal.create" is required to create inventory items.', 403);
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
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new HttpError('Permission "journal.create" is required to record inventory purchases.', 403);
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new HttpError('Purchase quantity must be greater than zero.', 400);
    }
    const resolvedUnitCents = parsePositiveCents(
      unitCostCents !== undefined ? unitCostCents : unitCost,
      'Unit cost'
    );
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
      const offsetAccId = requirePositiveId(offsetAccountId, 'Cash or AP Offset Account');



      const nextQty = item.quantityOnHand + qty;
      const nextVal = item.totalValueCents + totalCostCents;
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      const layers = [...item.fifoLayers, { qty, unitCostCents: resolvedUnitCents }];

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(layers), item.id, item.ledgerId);

      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          notes, created_by_username, created_at
        ) VALUES (?, ?, 'purchase', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, qty, resolvedUnitCents, totalCostCents,
        String(notes || '').trim().slice(0, 300), actor?.username || 'system', utcNowIso()
      );
      const movementId = Number(movementInfo.lastInsertRowid);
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
        400
      );
    }

    const isFullDepletion = Math.abs(qtyToConsume - item.quantityOnHand) < 1e-9;

    if (item.costingMethod === 'fifo') {
      let remaining = qtyToConsume;
      let cogsCents = 0;
      const nextLayers = [];
      for (const layer of item.fifoLayers) {
        if (remaining <= 0) {
          nextLayers.push(layer);
          continue;
        }
        if (layer.qty <= remaining + 1e-9) {
          cogsCents += Math.round(layer.qty * layer.unitCostCents);
          remaining -= layer.qty;
        } else {
          cogsCents += Math.round(remaining * layer.unitCostCents);
          nextLayers.push({ qty: layer.qty - remaining, unitCostCents: layer.unitCostCents });
          remaining = 0;
        }
      }
      if (isFullDepletion) {
        cogsCents = item.totalValueCents;
      }
      const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
      const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: isFullDepletion ? [] : nextLayers };
    }

    // Weighted-Average Perpetual Costing
    const cogsCents = isFullDepletion
      ? item.totalValueCents
      : Math.round(qtyToConsume * (item.totalValueCents / item.quantityOnHand));
    const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
    const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
    const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
    return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: item.fifoLayers };
  }

  function recordInventorySale(
    itemId,
    { movementDate, quantity, notes = '' } = {},
    ledgerId = null,
    actor = null,
    idempotencyKey = ''
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new HttpError('Permission "journal.create" is required to record inventory sales/COGS.', 403);
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new HttpError('Sale quantity must be greater than zero.', 400);
    }

    const operationKey = requireIdempotencyKey(idempotencyKey);
    const payloadHash = hashOperation({
      operation: 'sale', itemId: Number(itemId), ledgerId: Number(ledgerId),
      movementDate: validDate, quantity: qty, notes: String(notes || '').trim().slice(0, 300),
    });

    return runInTransaction(db, () => {
      const replay = replayOperation(ledgerId, operationKey, payloadHash);
      if (replay) return replay;
      const item = getInventoryItem(itemId, ledgerId);
      const { cogsCents, nextQty, nextVal, nextUnit, nextLayers } = consumeInventoryCost(item, qty);
      if (cogsCents <= 0) {
        throw new HttpError('Computed COGS is $0.00; record inventory purchases first.', 400);
      }

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          notes, created_by_username, created_at
        ) VALUES (?, ?, 'sale', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, -qty, Math.round(cogsCents / qty), cogsCents,
        String(notes || '').trim().slice(0, 300), actor?.username || 'system', utcNowIso()
      );
      const movementId = Number(movementInfo.lastInsertRowid);
      const posting = enqueueBooksEvent({
        ledgerId: item.ledgerId, movementId, eventType: 'STOCK_INVENTORY_SOLD',
        effectiveDate: validDate, description: `COGS (${item.sku} × ${qty}, ${item.costingMethod}): ${item.name}`, idempotencyKey: operationKey, payloadHash,
        actor, sourceActionRef: 'stock.inventory.sale',
        payload: { movementId, itemId: item.id, sku: item.sku, quantity: qty,
          amountCents: cogsCents, costingMethod: item.costingMethod,
          cogsAccountId: item.cogsAccountId, inventoryAccountId: item.inventoryAccountId },
      });

      const response = { item: getInventoryItem(item.id, item.ledgerId), journalEntry: null, posting, cogsCents };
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
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new HttpError('Permission "journal.create" is required to record physical counts.', 403);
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
      const delta = counted - item.quantityOnHand;
      if (Math.abs(delta) < 1e-9) {
        const response = { item, journalEntry: null, posting: null, adjustmentCents: 0, quantityDelta: 0 };
        persistOperationResponse({ ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
        return response;
      }

      const shrinkAccId = item.shrinkageAccountId || item.cogsAccountId;
      let adjustmentCents = 0;
      let nextQty = counted;
      let nextVal = item.totalValueCents;
      let nextUnit = item.unitCostCents;
      let nextLayers = item.fifoLayers;

      if (delta < 0) {
        // Shrinkage: Dr Inventory Shrinkage / Cr Inventory
        const consumed = consumeInventoryCost(item, -delta);
        adjustmentCents = consumed.cogsCents;
        nextQty = consumed.nextQty;
        nextVal = consumed.nextVal;
        nextUnit = consumed.nextUnit;
        nextLayers = consumed.nextLayers;
      } else {
        // Overage: Dr Inventory / Cr Inventory Shrinkage
        const hasExplicitCost =
          (unitCostCents !== undefined && unitCostCents !== null && unitCostCents !== '') ||
          (unitCost !== undefined && unitCost !== null && unitCost !== '');
        let unitCents = 0;
        if (hasExplicitCost) {
          unitCents = parsePositiveCents(
            unitCostCents !== undefined ? unitCostCents : unitCost,
            'Overage unit cost'
          );
        } else if (item.unitCostCents > 0) {
          unitCents = item.unitCostCents;
        } else {
          throw new HttpError(
            'Unit cost is required when recording an inventory count overage for an item with zero current unit cost.',
            400
          );
        }
        adjustmentCents = Math.round(delta * unitCents);
        nextVal = item.totalValueCents + adjustmentCents;
        nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
        nextLayers = [...item.fifoLayers, { qty: delta, unitCostCents: unitCents }];
      }
      if (!Number.isSafeInteger(adjustmentCents) || adjustmentCents <= 0) {
        throw new HttpError('Stock count adjustment must produce a positive cent value before it can be posted.', 400);
      }

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      const movementInfo = db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, posting_status,
          notes, created_by_username, created_at
        ) VALUES (?, ?, 'count_adjustment', ?, ?, ?, ?, NULL, 'pending', ?, ?, ?)
      `).run(
        item.id, item.ledgerId, validDate, delta,
        Math.round(adjustmentCents / Math.abs(delta)), adjustmentCents,
        String(notes || '').trim().slice(0, 300), actor?.username || 'system', utcNowIso()
      );
      const movementId = Number(movementInfo.lastInsertRowid);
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
      };
      persistOperationResponse({ outboxEventId: posting.outboxEventId, ledgerId: item.ledgerId, idempotencyKey: operationKey, payloadHash, response });
      return response;
    });
  }

  return {
    listInventoryItems,
    getInventoryItem,
    createInventoryItem,
    recordInventoryPurchase,
    recordInventorySale,
    recordPhysicalCount,
  };
}
