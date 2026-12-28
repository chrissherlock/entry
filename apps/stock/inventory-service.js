/**
 * Perpetual inventory item tracking and stock movement posting under
 * weighted-average or FIFO costing for purchases, sales/COGS, and
 * physical count adjustments.
 */

import { utcNowIso, runInTransaction } from '../../packages/shared-runtime/index.js';
import { normalizeUtcTimestamp } from '../../src/models/ledger/db.js';
import { LedgerError, validateDate } from '../../src/models/ledger/ledger.js';
import {
  findActiveAccount,
  formatCentsToDecimal,
  parsePositiveCents,
} from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';

export const COSTING_METHODS = ['weighted_average', 'fifo'];

/**
 * Create the perpetual inventory domain service for weighted-average and FIFO stock costing.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Stock module SQLite database handle.
 * @param {{ resolveLedger: Function, postEntry?: Function }} ledger - Books ledger facade used for ledger resolution and journal posting.
 * @param {{ entryDb?: import('node:sqlite').DatabaseSync }} [options={}] - Optional Books database handle for account metadata lookups.
 * @returns {Record<string, Function>} Inventory service API (item catalog, stock receipts, issues/COGS, and count adjustments).
 * @throws {LedgerError} When SKU, costing, quantity, or permission invariants fail.
 */
export function createInventory(db, ledger, { entryDb = db } = {}) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function lookupAccountMeta(accountId) {
    if (!accountId || !entryDb) return { code: '', name: '' };
    const row = entryDb.prepare('SELECT code, name FROM accounts WHERE id = ?').get(Number(accountId));
    return row ? { code: row.code || '', name: row.name || '' } : { code: '', name: '' };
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
    return rows.map((r) => {
      const inv = lookupAccountMeta(r.inventoryAccountId);
      const cg = lookupAccountMeta(r.cogsAccountId);
      return mapInventoryItemRow({
        ...r,
        invCode: inv.code,
        invName: inv.name,
        cogsCode: cg.code,
        cogsName: cg.name,
      });
    });
  }

  function getInventoryItem(itemId, ledgerId = null) {
    const found = listInventoryItems(ledgerId).find((i) => i.id === Number(itemId));
    if (!found) throw new LedgerError('Inventory item not found.', 404);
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
      throw new LedgerError('Permission "journal.create" is required to create inventory items.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanSku = String(sku || '').trim().slice(0, 60);
    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanSku || !cleanName) {
      throw new LedgerError('SKU and item name are required.', 400);
    }
    const method = String(costingMethod || 'weighted_average').trim().toLowerCase();
    if (!COSTING_METHODS.includes(method)) {
      throw new LedgerError(`Costing method must be one of: ${COSTING_METHODS.join(', ')}.`, 400);
    }

    const invAcc = findActiveAccount(entryDb, activeLedger.id, inventoryAccountId, 'Inventory Asset Account');
    if (invAcc.type !== 'asset') {
      throw new LedgerError('Inventory Account must be an Asset account.', 400);
    }
    const cogsAcc = findActiveAccount(entryDb, activeLedger.id, cogsAccountId, 'COGS Expense Account');
    if (cogsAcc.type !== 'expense') {
      throw new LedgerError('COGS Account must be an Expense account.', 400);
    }

    let shrinkId = Number(cogsAcc.id);
    if (shrinkageAccountId) {
      const shAcc = findActiveAccount(entryDb, activeLedger.id, shrinkageAccountId, 'Inventory Shrinkage Account');
      if (shAcc.type !== 'expense') {
        throw new LedgerError('Inventory Shrinkage Account must be an Expense account.', 400);
      }
      shrinkId = Number(shAcc.id);
    }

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
          Number(invAcc.id),
          Number(cogsAcc.id),
          shrinkId,
          utcNowIso()
        );
      return getInventoryItem(Number(info.lastInsertRowid), activeLedger.id);
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE')) {
        throw new LedgerError(`SKU "${cleanSku}" already exists.`, 409);
      }
      throw err;
    }
  }

  function recordInventoryPurchase(
    itemId,
    { movementDate, quantity, unitCost, unitCostCents, offsetAccountId, notes = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record inventory purchases.', 403);
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new LedgerError('Purchase quantity must be greater than zero.', 400);
    }
    const resolvedUnitCents = parsePositiveCents(
      unitCostCents !== undefined ? unitCostCents : unitCost,
      'Unit cost'
    );
    const totalCostCents = Math.round(qty * resolvedUnitCents);

    return runInTransaction(db, () => {
      const item = getInventoryItem(itemId, ledgerId);
      const offsetAcc = findActiveAccount(entryDb, item.ledgerId, offsetAccountId, 'Cash or AP Offset Account');
      if (offsetAcc.type !== 'asset' && offsetAcc.type !== 'liability') {
        throw new LedgerError('Offset account must be Cash/Bank (Asset) or Accounts Payable (Liability).', 400);
      }

      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `Inventory Purchase (${item.sku} × ${qty}): ${item.name}`,
          entryType: 'standard',
          lines: [
            { accountId: item.inventoryAccountId, debit: formatCentsToDecimal(totalCostCents), credit: '0' },
            { accountId: Number(offsetAcc.id), debit: '0', credit: formatCentsToDecimal(totalCostCents) },
          ],
        },
        item.ledgerId,
        actor
      );

      const nextQty = item.quantityOnHand + qty;
      const nextVal = item.totalValueCents + totalCostCents;
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      const layers = [...item.fifoLayers, { qty, unitCostCents: resolvedUnitCents }];

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(layers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        qty,
        resolvedUnitCents,
        totalCostCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return { item: getInventoryItem(item.id, item.ledgerId), journalEntry, totalCostCents };
    });
  }

  function consumeInventoryCost(item, qtyToConsume) {
    if (qtyToConsume > item.quantityOnHand + 1e-9) {
      throw new LedgerError(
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
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record inventory sales/COGS.', 403);
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new LedgerError('Sale quantity must be greater than zero.', 400);
    }

    return runInTransaction(db, () => {
      const item = getInventoryItem(itemId, ledgerId);
      const { cogsCents, nextQty, nextVal, nextUnit, nextLayers } = consumeInventoryCost(item, qty);
      if (cogsCents <= 0) {
        throw new LedgerError('Computed COGS is $0.00; record inventory purchases first.', 400);
      }

      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `COGS (${item.sku} × ${qty}, ${item.costingMethod}): ${item.name}`,
          entryType: 'standard',
          lines: [
            { accountId: item.cogsAccountId, debit: formatCentsToDecimal(cogsCents), credit: '0' },
            { accountId: item.inventoryAccountId, debit: '0', credit: formatCentsToDecimal(cogsCents) },
          ],
        },
        item.ledgerId,
        actor
      );

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        -qty,
        Math.round(cogsCents / qty),
        cogsCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return { item: getInventoryItem(item.id, item.ledgerId), journalEntry, cogsCents };
    });
  }

  function recordPhysicalCount(
    itemId,
    { movementDate, countedQuantity, unitCost, unitCostCents, notes = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record physical counts.', 403);
    }
    const validDate = validateDate(movementDate).slice(0, 10);
    const counted = Number(countedQuantity);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new LedgerError('Counted quantity must be zero or greater.', 400);
    }

    return runInTransaction(db, () => {
      const item = getInventoryItem(itemId, ledgerId);
      const delta = counted - item.quantityOnHand;
      if (Math.abs(delta) < 1e-9) {
        return { item, journalEntry: null, adjustmentCents: 0, quantityDelta: 0 };
      }

      const shrinkAccId = item.shrinkageAccountId || item.cogsAccountId;
      let adjustmentCents = 0;
      let nextQty = counted;
      let nextVal = item.totalValueCents;
      let nextUnit = item.unitCostCents;
      let nextLayers = item.fifoLayers;
      let lines = [];

      if (delta < 0) {
        // Shrinkage: Dr Inventory Shrinkage / Cr Inventory
        const consumed = consumeInventoryCost(item, -delta);
        adjustmentCents = consumed.cogsCents;
        nextQty = consumed.nextQty;
        nextVal = consumed.nextVal;
        nextUnit = consumed.nextUnit;
        nextLayers = consumed.nextLayers;
        lines = [
          { accountId: shrinkAccId, debit: formatCentsToDecimal(adjustmentCents), credit: '0' },
          { accountId: item.inventoryAccountId, debit: '0', credit: formatCentsToDecimal(adjustmentCents) },
        ];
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
          throw new LedgerError(
            'Unit cost is required when recording an inventory count overage for an item with zero current unit cost.',
            400
          );
        }
        adjustmentCents = Math.round(delta * unitCents);
        nextVal = item.totalValueCents + adjustmentCents;
        nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
        nextLayers = [...item.fifoLayers, { qty: delta, unitCostCents: unitCents }];
        lines = [
          { accountId: item.inventoryAccountId, debit: formatCentsToDecimal(adjustmentCents), credit: '0' },
          { accountId: shrinkAccId, debit: '0', credit: formatCentsToDecimal(adjustmentCents) },
        ];
      }

      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `Physical Inventory Count Adjustment (${item.sku}, Δ${delta > 0 ? `+${delta}` : delta}): ${item.name}`,
          entryType: 'adjusting',
          adjustingCategory: 'other',
          lines,
        },
        item.ledgerId,
        actor
      );

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'count_adjustment', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        delta,
        Math.round(adjustmentCents / Math.abs(delta)),
        adjustmentCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return {
        item: getInventoryItem(item.id, item.ledgerId),
        journalEntry,
        adjustmentCents,
        quantityDelta: delta,
      };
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
