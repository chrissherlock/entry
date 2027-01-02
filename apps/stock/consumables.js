/**
 * Entry.Stock Consumables & Supplies Engine (`apps/stock/consumables.js`).
 *
 * Shared engine for both BUSINESS (packaging bags, water conditioners, toner)
 * and PERSONAL (pantry, groceries, household supplies):
 * - Pack-to-unit conversion in exact integer cents/micro-cents
 * - Running Low alert queue (`on_hand_units <= reorder_point_units`)
 * - Expiring Soon / Expired batch alert queue (`expiry_date <= asOf + horizonDays`)
 * - Transactional outbox emission (`STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED`)
 */

import crypto from 'node:crypto';
import { HttpError, withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';

export function convertPackToUnits({ packs = 1, packSizeUnits = 1, totalCostCents = 0 } = {}) {
  const cleanPacks = Math.max(0, Math.round(Number(packs || 0)));
  const cleanSize = Math.max(1, Math.round(Number(packSizeUnits || 1)));
  const totalUnits = cleanPacks * cleanSize;
  const cleanCost = Math.max(0, Math.round(Number(totalCostCents || 0)));
  // Unit cost in micro-cents (1 cent = 10,000 micro-cents) for exact bulk-pack accuracy
  const unitCostMicrocents =
    totalUnits > 0 ? Number((BigInt(cleanCost) * 10000n + BigInt(totalUnits) / 2n) / BigInt(totalUnits)) : 0;
  return {
    packs: cleanPacks,
    packSizeUnits: cleanSize,
    totalUnits,
    totalCostCents: cleanCost,
    unitCostMicrocents,
  };
}

export function createConsumablesService(db) {
  function getItem(id) {
    return (
      db
        .prepare(`
          SELECT id, book_id AS bookId, sku_or_code AS skuOrCode, name, item_class AS itemClass,
                 profile_category AS profileCategory, unit_name AS unitName, pack_name AS packName,
                 pack_size_units AS packSizeUnits, reorder_point_units AS reorderPointUnits,
                 reorder_qty_units AS reorderQtyUnits, on_hand_units AS onHandUnits,
                 tax_deductible AS taxDeductible
          FROM stock_consumable_items WHERE id = ?
        `)
        .get(Number(id)) || null
    );
  }

  function createConsumableItem({
    bookId = 'default',
    skuOrCode,
    name,
    itemClass = 'CONSUMABLE',
    profileCategory = 'general',
    unitName = 'unit',
    packName = 'pack',
    packSizeUnits = 1,
    reorderPointUnits = 0,
    reorderQtyUnits = 0,
    taxDeductible = false,
  } = {}) {
    const code = String(skuOrCode || `CON-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const info = db
      .prepare(`
        INSERT INTO stock_consumable_items (
          book_id, sku_or_code, name, item_class, profile_category, unit_name, pack_name,
          pack_size_units, reorder_point_units, reorder_qty_units, tax_deductible
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        code,
        String(name || '').trim(),
        String(itemClass || 'CONSUMABLE').toUpperCase(),
        String(profileCategory || 'general'),
        String(unitName || 'unit'),
        String(packName || 'pack'),
        Math.max(1, Math.round(Number(packSizeUnits || 1))),
        Math.max(0, Math.round(Number(reorderPointUnits || 0))),
        Math.max(0, Math.round(Number(reorderQtyUnits || 0))),
        taxDeductible ? 1 : 0
      );
    return getItem(Number(info.lastInsertRowid));
  }

  function recordPackPurchase({
    itemId,
    packs = 1,
    totalCostCents = 0,
    receivedDate = utcNowIso().slice(0, 10),
    expiryDate = null,
    expiryType = 'BEST_BEFORE',
    batchCode = '',
    notes = '',
    actor = null,
  } = {}) {
    const item = getItem(itemId);
    if (!item) throw new Error(`Consumable item #${itemId} not found.`);
    const conv = convertPackToUnits({
      packs,
      packSizeUnits: item.packSizeUnits,
      totalCostCents,
    });
    const cleanDate = String(receivedDate).slice(0, 10);

    return withTransaction(db, () => {
      const bInfo = db
        .prepare(`
          INSERT INTO stock_batches (
            consumable_item_id, batch_code, received_date, expiry_date, expiry_type,
            units_received, units_remaining, total_cost_cents, unit_cost_microcents
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          item.id,
          String(batchCode || `B-${cleanDate}`),
          cleanDate,
          expiryDate ? String(expiryDate).slice(0, 10) : null,
          String(expiryType || 'BEST_BEFORE').toUpperCase(),
          conv.totalUnits,
          conv.totalUnits,
          conv.totalCostCents,
          conv.unitCostMicrocents
        );
      const batchId = Number(bInfo.lastInsertRowid);

      db.prepare('UPDATE stock_consumable_items SET on_hand_units = on_hand_units + ? WHERE id = ?').run(
        conv.totalUnits,
        item.id
      );

      const mInfo = db
        .prepare(`
          INSERT INTO stock_consumable_movements (
            consumable_item_id, batch_id, movement_type, units_delta, value_cents, movement_date, notes
          ) VALUES (?, ?, 'PURCHASE_IN', ?, ?, ?, ?)
        `)
        .run(item.id, batchId, conv.totalUnits, conv.totalCostCents, cleanDate, String(notes || ''));

      const movId = Number(mInfo.lastInsertRowid);
      const oInfo = db.prepare(`
        INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
        VALUES (?, 'STOCK_CONSUMABLE_PURCHASED', ?, ?, ?)
      `).run(
        `stk_buy_${movId}_${crypto.randomBytes(3).toString('hex')}`,
        movId,
        cleanDate,
        JSON.stringify({ itemId: item.id, batchId, units: conv.totalUnits, amountCents: conv.totalCostCents })
      );
      attachOutboxProvenance(db, 'stock_outbox', Number(oInfo.lastInsertRowid), actor, {
        sourceActionRef: 'stock.consumable.purchase',
        sourceRecordRef: `stock_consumable_movements:${movId}`,
        sourceEventRef: `stock_outbox:${Number(oInfo.lastInsertRowid)}`,
        fallbackSystemActorId: 'system:stock.internal',
      });

      return { item: getItem(item.id), batchId, conversion: conv };
    });
  }

  function recordConsumptionOrWaste({
    itemId,
    units,
    movementType = 'CONSUME_OUT', // CONSUME_OUT | WASTE_OR_SPOILAGE
    movementDate = utcNowIso().slice(0, 10),
    notes = '',
    actor = null,
  } = {}) {
    const item = getItem(itemId);
    if (!item) throw new Error(`Consumable item #${itemId} not found.`);
    const qty = Math.max(1, Math.round(Number(units || 0)));
    if (qty > item.onHandUnits) {
      throw new Error(`Cannot consume ${qty} units when only ${item.onHandUnits} units are on hand.`);
    }
    const cleanType = movementType === 'WASTE_OR_SPOILAGE' ? 'WASTE_OR_SPOILAGE' : 'CONSUME_OUT';
    const cleanDate = String(movementDate).slice(0, 10);

    return withTransaction(db, () => {
      // FEFO depletion: earliest non-expired expiry first, then earliest received.
      const batches = db
        .prepare(`
          SELECT id, units_remaining AS unitsRemaining, unit_cost_microcents AS unitCostMicrocents
          FROM stock_batches
          WHERE consumable_item_id = ? AND units_remaining > 0
            AND (expiry_date IS NULL OR expiry_date >= ?)
          ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, received_date ASC, id ASC
        `)
        .all(item.id, cleanDate);

      let remainingToConsume = qty;
      let totalMicrocents = 0n;
      for (const b of batches) {
        if (remainingToConsume <= 0) break;
        const take = Math.min(remainingToConsume, Number(b.unitsRemaining));
        db.prepare('UPDATE stock_batches SET units_remaining = units_remaining - ? WHERE id = ?').run(take, b.id);
        totalMicrocents += BigInt(take) * BigInt(b.unitCostMicrocents);
        remainingToConsume -= take;
      }
      if (remainingToConsume > 0) {
        throw new HttpError(
          `Cannot consume ${qty} units of ${item.name} on ${cleanDate}: expired batches are excluded and unexpired stock is ${qty - remainingToConsume}.`,
          409,
          'STOCK_CONSUMABLE_EXPIRED_EXCLUSION'
        );
      }

      const valueCents = Number((totalMicrocents + 5000n) / 10000n);
      db.prepare('UPDATE stock_consumable_items SET on_hand_units = on_hand_units - ? WHERE id = ?').run(qty, item.id);

      const mInfo = db
        .prepare(`
          INSERT INTO stock_consumable_movements (
            consumable_item_id, movement_type, units_delta, value_cents, movement_date, notes
          ) VALUES (?, ?, ?, ?, ?, ?)
        `)
        .run(item.id, cleanType, -qty, valueCents, cleanDate, String(notes || ''));

      const movId = Number(mInfo.lastInsertRowid);
      const evType = cleanType === 'WASTE_OR_SPOILAGE' ? 'STOCK_CONSUMABLE_ADJUSTED' : 'STOCK_CONSUMABLE_CONSUMED';
      const oInfo = db.prepare(`
        INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        `stk_out_${movId}_${crypto.randomBytes(3).toString('hex')}`,
        evType,
        movId,
        cleanDate,
        JSON.stringify({ itemId: item.id, units: qty, amountCents: valueCents, movementType: cleanType })
      );
      attachOutboxProvenance(db, 'stock_outbox', Number(oInfo.lastInsertRowid), actor, {
        sourceActionRef: cleanType === 'WASTE_OR_SPOILAGE' ? 'stock.consumable.adjust' : 'stock.consumable.consume',
        sourceRecordRef: `stock_consumable_movements:${movId}`,
        sourceEventRef: `stock_outbox:${Number(oInfo.lastInsertRowid)}`,
        fallbackSystemActorId: 'system:stock.internal',
      });

      return { item: getItem(item.id), consumedUnits: qty, valueCents, eventType: evType };
    });
  }

  function getRunningLowAlerts({ bookId = null } = {}) {
    const clauses = ['on_hand_units <= reorder_point_units'];
    const params = [];
    if (bookId) {
      clauses.push('book_id = ?');
      params.push(String(bookId));
    }
    return db
      .prepare(`
        SELECT id, book_id AS bookId, sku_or_code AS skuOrCode, name, profile_category AS profileCategory,
               on_hand_units AS onHandUnits, reorder_point_units AS reorderPointUnits,
               reorder_qty_units AS reorderQtyUnits, pack_size_units AS packSizeUnits
        FROM stock_consumable_items
        WHERE ${clauses.join(' AND ')}
        ORDER BY on_hand_units ASC, id ASC
      `)
      .all(...params);
  }

  function getExpiringSoonAlerts({ bookId = null, asOfDate = utcNowIso().slice(0, 10), horizonDays = 14 } = {}) {
    const baseMs = new Date(`${String(asOfDate).slice(0, 10)}T00:00:00Z`).getTime();
    const cutoffIso = new Date(baseMs + Math.max(0, Number(horizonDays || 14)) * 86400000).toISOString().slice(0, 10);
    const clauses = ['b.units_remaining > 0', 'b.expiry_date IS NOT NULL', 'b.expiry_date <= ?'];
    const params = [cutoffIso];
    if (bookId) {
      clauses.push('i.book_id = ?');
      params.push(String(bookId));
    }
    return db
      .prepare(`
        SELECT b.id AS batchId, b.consumable_item_id AS itemId, i.name, i.sku_or_code AS skuOrCode,
               b.batch_code AS batchCode, b.expiry_date AS expiryDate, b.expiry_type AS expiryType,
               b.units_remaining AS unitsRemaining
        FROM stock_batches b
        JOIN stock_consumable_items i ON i.id = b.consumable_item_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY b.expiry_date ASC, b.id ASC
      `)
      .all(...params)
      .map((r) => ({
        ...r,
        isExpired: r.expiryDate < String(asOfDate).slice(0, 10),
      }));
  }

  return {
    getItem,
    createConsumableItem,
    recordPackPurchase,
    recordConsumptionOrWaste,
    getRunningLowAlerts,
    getExpiringSoonAlerts,
  };
}
