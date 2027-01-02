/**
 * General-Purpose Multi-Location Inventory, UoM Conversions, Value-Neutral
 * Transfers, Reason-Coded Adjustments & Landed Cost Allocation Engine (#28).
 */

import { withTransaction } from '../../packages/shared-runtime/index.js';

export class WarehouseError extends Error {
  constructor(message, status = 400, code = 'WAREHOUSE_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const ADJUSTMENT_REASONS = Object.freeze(['DAMAGE', 'OBSOLESCENCE', 'SHRINKAGE', 'RECOUNT', 'FOUND']);
export const LANDED_COST_TYPES = Object.freeze(['FREIGHT', 'DUTIES', 'INSURANCE', 'HANDLING']);

export function ensureWarehouseSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      location_type TEXT NOT NULL DEFAULT 'WAREHOUSE' CHECK (location_type IN ('WAREHOUSE', 'STORE', 'TRANSIT', 'CONSIGNMENT')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS stock_uoms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      base_uom_code TEXT NOT NULL,
      conversion_factor INTEGER NOT NULL CHECK (conversion_factor > 0)
    );

    CREATE TABLE IF NOT EXISTS stock_location_balances (
      sku TEXT NOT NULL,
      location_id INTEGER NOT NULL REFERENCES stock_locations(id) ON DELETE CASCADE,
      qty_base INTEGER NOT NULL DEFAULT 0,
      total_value_cents INTEGER NOT NULL DEFAULT 0,
      reorder_threshold INTEGER NOT NULL DEFAULT 0,
      lot_number TEXT NOT NULL DEFAULT '',
      serial_number TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      PRIMARY KEY (sku, location_id, lot_number, serial_number)
    );

    CREATE TABLE IF NOT EXISTS stock_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL,
      from_location_id INTEGER NOT NULL REFERENCES stock_locations(id),
      to_location_id INTEGER NOT NULL REFERENCES stock_locations(id),
      qty_base INTEGER NOT NULL CHECK (qty_base > 0),
      transfer_value_cents INTEGER NOT NULL CHECK (transfer_value_cents >= 0),
      lot_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'IN_TRANSIT' CHECK (status IN ('IN_TRANSIT', 'RECEIVED', 'CANCELLED')),
      dispatched_at TEXT NOT NULL,
      received_at TEXT
    );

    CREATE TABLE IF NOT EXISTS stock_reason_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL,
      location_id INTEGER NOT NULL REFERENCES stock_locations(id),
      reason_code TEXT NOT NULL CHECK (reason_code IN ('DAMAGE', 'OBSOLESCENCE', 'SHRINKAGE', 'RECOUNT', 'FOUND')),
      qty_delta INTEGER NOT NULL,
      value_delta_cents INTEGER NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_landed_costs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cost_type TEXT NOT NULL CHECK (cost_type IN ('FREIGHT', 'DUTIES', 'INSURANCE', 'HANDLING')),
      total_cost_cents INTEGER NOT NULL CHECK (total_cost_cents > 0),
      allocation_basis TEXT NOT NULL DEFAULT 'VALUE' CHECK (allocation_basis IN ('VALUE', 'QUANTITY')),
      allocations_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_warehouse_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL CHECK (event_type IN ('LOCATION_RECEIPT', 'TRANSFER_DISPATCH', 'TRANSFER_RECEIVE', 'REASON_ADJUSTMENT')),
      source_ref TEXT NOT NULL,
      sku TEXT NOT NULL,
      location_id INTEGER NOT NULL,
      counterparty_location_id INTEGER,
      quantity_delta INTEGER NOT NULL,
      value_delta_cents INTEGER NOT NULL,
      uom_code TEXT NOT NULL DEFAULT 'EA',
      lot_number TEXT NOT NULL DEFAULT '',
      reason_code TEXT,
      notes TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_warehouse_movements_sku
      ON stock_warehouse_movements(sku, location_id, id);
  `);
}

export function createWarehouseEngine(db) {
  ensureWarehouseSchema(db);

  function createLocation({ code, name, locationType = 'WAREHOUSE' } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) throw new WarehouseError('Location code and name are required.', 400);
    const res = db
      .prepare('INSERT INTO stock_locations (code, name, location_type) VALUES (?, ?, ?)')
      .run(cleanCode, cleanName, String(locationType || 'WAREHOUSE').toUpperCase());
    return db.prepare('SELECT * FROM stock_locations WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function registerUom({ code, name, baseUomCode = 'EA', conversionFactor = 1 } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanBase = String(baseUomCode || 'EA').trim().toUpperCase();
    const factor = Number(conversionFactor);
    if (!cleanCode || !Number.isInteger(factor) || factor <= 0) {
      throw new WarehouseError('Valid UoM code and positive integer conversionFactor are required.', 400);
    }
    db.prepare(
      `INSERT INTO stock_uoms (code, name, base_uom_code, conversion_factor)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, base_uom_code = excluded.base_uom_code, conversion_factor = excluded.conversion_factor`
    ).run(cleanCode, String(name || cleanCode), cleanBase, factor);
    return db.prepare('SELECT * FROM stock_uoms WHERE code = ?').get(cleanCode);
  }

  function convertToBaseUnits(qty, uomCode = 'EA') {
    const q = Number(qty);
    if (!Number.isFinite(q) || q <= 0) throw new WarehouseError('Quantity must be greater than zero.', 400);
    const clean = String(uomCode || 'EA').trim().toUpperCase();
    let factor = 1;
    if (clean !== 'EA') {
      const row = db.prepare('SELECT conversion_factor FROM stock_uoms WHERE code = ?').get(clean);
      if (!row) throw new WarehouseError(`Unknown UoM "${uomCode}". Register it first.`, 400, 'UNKNOWN_UOM');
      factor = Number(row.conversion_factor);
    }
    const base = q * factor;
    if (!Number.isFinite(base) || base <= 0 || Math.abs(base - Math.round(base)) > 1e-9) {
      throw new WarehouseError('Converted base quantity must be a positive integer.', 400, 'INVALID_UOM_QUANTITY');
    }
    return Math.round(base);
  }

  function receiveAtLocation({
    sku,
    locationId,
    qty,
    uomCode = 'EA',
    totalCostCents,
    reorderThreshold = 0,
    lotNumber = '',
    serialNumber = '',
    sourceRef = '',
    counterpartyLocationId = null,
    movementEventType = 'LOCATION_RECEIPT',
  } = {}) {
    const cleanSku = String(sku || '').trim().toUpperCase();
    if (!cleanSku) throw new WarehouseError('sku is required.', 400);
    const baseQty = convertToBaseUnits(qty, uomCode);
    const val = Math.round(Number(totalCostCents || 0));
    if (val < 0) throw new WarehouseError('totalCostCents cannot be negative.', 400);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO stock_location_balances (sku, location_id, qty_base, total_value_cents, reorder_threshold, lot_number, serial_number, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku, location_id, lot_number, serial_number) DO UPDATE SET
         qty_base = qty_base + excluded.qty_base,
         total_value_cents = total_value_cents + excluded.total_value_cents,
         reorder_threshold = CASE WHEN excluded.reorder_threshold > 0 THEN excluded.reorder_threshold ELSE stock_location_balances.reorder_threshold END,
         updated_at = excluded.updated_at`
    ).run(cleanSku, Number(locationId), baseQty, val, Number(reorderThreshold || 0), String(lotNumber || ''), String(serialNumber || ''), now);
    const cleanUom = String(uomCode || 'EA').trim().toUpperCase();
    const ref = sourceRef || `stock_location_receipts:${cleanSku}:${Number(locationId)}:${now}`;
    db.prepare(`
      INSERT INTO stock_warehouse_movements (
        event_type, source_ref, sku, location_id, counterparty_location_id,
        quantity_delta, value_delta_cents, uom_code, lot_number, notes, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(movementEventType, ref, cleanSku, Number(locationId), counterpartyLocationId === null ? null : Number(counterpartyLocationId), baseQty, val, cleanUom, String(lotNumber || ''), '', now);
    return db
      .prepare('SELECT * FROM stock_location_balances WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ?')
      .get(cleanSku, Number(locationId), String(lotNumber || ''), String(serialNumber || ''));
  }

  /**
   * Value-neutral transfer: moves exact proportional inventory value out of source
   * into IN_TRANSIT, conserving total inventory value to $0.00 variance.
   */
  function dispatchTransfer({ sku, fromLocationId, toLocationId, qty, uomCode = 'EA', lotNumber = '' } = {}) {
    if (Number(fromLocationId) === Number(toLocationId)) {
      throw new WarehouseError('Source and destination locations must differ.', 400);
    }
    const cleanSku = String(sku || '').trim().toUpperCase();
    const baseQty = convertToBaseUnits(qty, uomCode);
    const now = new Date().toISOString();

    // #141 / #935: Read, validate, and conditionally decrement inside the same transaction
    // so concurrent dispatches cannot overdraw stale source balances.
    return withTransaction(db, () => {
      const src = db
        .prepare("SELECT * FROM stock_location_balances WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ''")
        .get(cleanSku, Number(fromLocationId), String(lotNumber || ''));
      if (!src || src.qty_base < baseQty) {
        throw new WarehouseError(`Insufficient stock for ${cleanSku} at source location.`, 409, 'INSUFFICIENT_STOCK');
      }
      const transferValueCents =
        baseQty === src.qty_base
          ? src.total_value_cents
          : Number((BigInt(src.total_value_cents) * BigInt(baseQty) + BigInt(src.qty_base) / 2n) / BigInt(src.qty_base));

      const upd = db.prepare(
        "UPDATE stock_location_balances SET qty_base = qty_base - ?, total_value_cents = total_value_cents - ?, updated_at = ? WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = '' AND qty_base >= ?"
      ).run(baseQty, transferValueCents, now, cleanSku, Number(fromLocationId), String(lotNumber || ''), baseQty);

      if (!upd || upd.changes !== 1) {
        throw new WarehouseError(`Insufficient stock for ${cleanSku} at source location (concurrent update).`, 409, 'INSUFFICIENT_STOCK');
      }

      const res = db
        .prepare(
          `INSERT INTO stock_transfers (sku, from_location_id, to_location_id, qty_base, transfer_value_cents, lot_number, status, dispatched_at)
           VALUES (?, ?, ?, ?, ?, ?, 'IN_TRANSIT', ?)`
        )
        .run(cleanSku, Number(fromLocationId), Number(toLocationId), baseQty, transferValueCents, String(lotNumber || ''), now);
      const transferId = Number(res.lastInsertRowid);
      db.prepare(`
        INSERT INTO stock_warehouse_movements (
          event_type, source_ref, sku, location_id, counterparty_location_id,
          quantity_delta, value_delta_cents, uom_code, lot_number, notes, occurred_at
        ) VALUES ('TRANSFER_DISPATCH', ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
      `).run(
        `stock_transfers:${transferId}:dispatch`, cleanSku, Number(fromLocationId), Number(toLocationId),
        -baseQty, -transferValueCents, String(uomCode || 'EA').trim().toUpperCase(), String(lotNumber || ''), now
      );
      return db.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(transferId);
    });
  }

  function receiveTransfer(transferId) {
    return withTransaction(db, () => {
      const tr = db.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(Number(transferId));
      if (!tr) throw new WarehouseError('Transfer not found.', 404, 'TRANSFER_NOT_FOUND');
      if (tr.status !== 'IN_TRANSIT') throw new WarehouseError(`Transfer already in status ${tr.status}.`, 409);
      const now = new Date().toISOString();
      receiveAtLocation({
        sku: tr.sku,
        locationId: tr.to_location_id,
        qty: tr.qty_base,
        uomCode: 'EA',
        totalCostCents: tr.transfer_value_cents,
        lotNumber: tr.lot_number,
        sourceRef: `stock_transfers:${tr.id}:receive`,
        counterpartyLocationId: tr.from_location_id,
        movementEventType: 'TRANSFER_RECEIVE',
      });
      db.prepare("UPDATE stock_transfers SET status = 'RECEIVED', received_at = ? WHERE id = ?").run(now, tr.id);
      return db.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(tr.id);
    });
  }

  function recordReasonAdjustment({ sku, locationId, reasonCode, qtyDelta, valueDeltaCents = null, lotNumber = '', notes = '' } = {}) {
    const reason = String(reasonCode || '').trim().toUpperCase();
    if (!ADJUSTMENT_REASONS.includes(reason)) {
      throw new WarehouseError(`Invalid reasonCode "${reasonCode}". Expected: ${ADJUSTMENT_REASONS.join(', ')}.`, 400);
    }
    const cleanSku = String(sku || '').trim().toUpperCase();
    const qd = Number(qtyDelta);
    if (!Number.isInteger(qd) || qd === 0) throw new WarehouseError('qtyDelta must be a non-zero integer.', 400);
    return withTransaction(db, () => {
      const bal = db
        .prepare("SELECT * FROM stock_location_balances WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ''")
        .get(cleanSku, Number(locationId), String(lotNumber || ''));
      if (!bal || bal.qty_base + qd < 0) {
        throw new WarehouseError('Adjustment would result in negative stock.', 409, 'NEGATIVE_STOCK_FORBIDDEN');
      }
      const vd =
        valueDeltaCents !== null && valueDeltaCents !== undefined
          ? Math.round(Number(valueDeltaCents))
          : bal.qty_base > 0
            ? Math.sign(qd) * Math.round(Math.abs((bal.total_value_cents * qd) / bal.qty_base))
            : 0;
      if (bal.total_value_cents + vd < 0) {
        throw new WarehouseError('Adjustment would result in negative inventory value.', 409, 'NEGATIVE_STOCK_VALUE_FORBIDDEN');
      }
      const now = new Date().toISOString();
      db.prepare(
        "UPDATE stock_location_balances SET qty_base = qty_base + ?, total_value_cents = total_value_cents + ?, updated_at = ? WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ''"
      ).run(qd, vd, now, cleanSku, Number(locationId), String(lotNumber || ''));
      const res = db
        .prepare(
          `INSERT INTO stock_reason_adjustments (sku, location_id, reason_code, qty_delta, value_delta_cents, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(cleanSku, Number(locationId), reason, qd, vd, String(notes || ''), now);
      const adjustmentId = Number(res.lastInsertRowid);
      db.prepare(`
        INSERT INTO stock_warehouse_movements (
          event_type, source_ref, sku, location_id, quantity_delta, value_delta_cents,
          reason_code, notes, occurred_at
        ) VALUES ('REASON_ADJUSTMENT', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`stock_reason_adjustments:${adjustmentId}`, cleanSku, Number(locationId), qd, vd, reason, String(notes || ''), now);
      return db.prepare('SELECT * FROM stock_reason_adjustments WHERE id = ?').get(adjustmentId);
    });
  }

  /**
   * Exact integer-cent landed cost allocation (freight, duties, insurance) across target
   * location balances using the largest-remainder method (zero rounding drift).
   */
  function allocateLandedCost({ costType = 'FREIGHT', totalCostCents, allocationBasis = 'VALUE', targets = [] } = {}) {
    const cleanType = String(costType || 'FREIGHT').toUpperCase();
    if (!LANDED_COST_TYPES.includes(cleanType)) throw new WarehouseError(`Invalid costType "${costType}".`, 400);
    const total = Math.round(Number(totalCostCents || 0));
    if (total <= 0) throw new WarehouseError('totalCostCents must be > 0.', 400);
    if (!Array.isArray(targets) || targets.length === 0) throw new WarehouseError('At least one target balance is required.', 400);

    return withTransaction(db, () => {
      const rows = targets.map((t) => {
        const r = db
          .prepare("SELECT * FROM stock_location_balances WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ''")
          .get(String(t.sku).toUpperCase(), Number(t.locationId), String(t.lotNumber || ''));
        if (!r || r.qty_base <= 0) throw new WarehouseError(`Active balance not found for ${t.sku}.`, 404);
        return r;
      });

      const basis = String(allocationBasis || 'VALUE').toUpperCase();
      const weights = rows.map((r) => BigInt(basis === 'QUANTITY' ? r.qty_base : Math.max(1, r.total_value_cents)));
      const weightSum = weights.reduce((s, w) => s + w, 0n);
      const totalBig = BigInt(total);

      const parts = rows.map((r, idx) => {
        const num = totalBig * weights[idx];
        const floorShare = Number(num / weightSum);
        const remainder = num % weightSum;
        return { r, idx, floorShare, remainder };
      });
      let remaining = total - parts.reduce((s, p) => s + p.floorShare, 0);
      const byRem = [...parts].sort((a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : a.idx - b.idx));
      for (let i = 0; i < remaining; i += 1) {
        byRem[i % byRem.length].floorShare += 1;
      }

      const allocations = parts.map((p) => ({
        sku: p.r.sku,
        locationId: p.r.location_id,
        lotNumber: p.r.lot_number,
        allocatedCents: p.floorShare,
      }));

      const now = new Date().toISOString();
      for (const a of allocations) {
        db.prepare(
          "UPDATE stock_location_balances SET total_value_cents = total_value_cents + ?, updated_at = ? WHERE sku = ? AND location_id = ? AND lot_number = ? AND serial_number = ''"
        ).run(a.allocatedCents, now, a.sku, a.locationId, a.lotNumber);
      }

      const res = db
        .prepare('INSERT INTO stock_landed_costs (cost_type, total_cost_cents, allocation_basis, allocations_json, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(cleanType, total, basis, JSON.stringify(allocations), now);
      return {
        id: Number(res.lastInsertRowid),
        costType: cleanType,
        totalCostCents: total,
        allocationBasis: basis,
        allocations,
      };
    });
  }

  function getReorderAlerts() {
    return db
      .prepare(
        `SELECT b.sku, b.location_id AS locationId, l.code AS locationCode, b.qty_base AS qtyBase,
                b.reorder_threshold AS reorderThreshold, b.total_value_cents AS totalValueCents
         FROM stock_location_balances b
         JOIN stock_locations l ON l.id = b.location_id
         WHERE b.reorder_threshold > 0 AND b.qty_base <= b.reorder_threshold
         ORDER BY b.sku ASC`
      )
      .all();
  }

  function getTotalValuationSummary() {
    const onHand = Number(db.prepare('SELECT COALESCE(SUM(total_value_cents), 0) AS s FROM stock_location_balances').get().s || 0);
    const inTransit = Number(db.prepare("SELECT COALESCE(SUM(transfer_value_cents), 0) AS s FROM stock_transfers WHERE status = 'IN_TRANSIT'").get().s || 0);
    return { onHandCents: onHand, inTransitCents: inTransit, totalInventoryCents: onHand + inTransit };
  }

  function listWarehouseMovements({ sku = null, locationId = null } = {}) {
    const cleanSku = sku ? String(sku).trim().toUpperCase() : null;
    const locId = locationId ? Number(locationId) : null;
    const rows = db.prepare(`
      SELECT m.id, m.event_type AS eventType, m.source_ref AS sourceRef, m.sku,
             m.location_id AS locationId, l.code AS locationCode,
             m.counterparty_location_id AS counterpartyLocationId, cl.code AS counterpartyLocationCode,
             m.quantity_delta AS quantityDelta, m.value_delta_cents AS valueDeltaCents,
             m.uom_code AS uomCode, m.lot_number AS lotNumber, m.reason_code AS reasonCode,
             m.notes, m.occurred_at AS occurredAt
      FROM stock_warehouse_movements m
      LEFT JOIN stock_locations l ON l.id = m.location_id
      LEFT JOIN stock_locations cl ON cl.id = m.counterparty_location_id
      ORDER BY m.id ASC
    `).all();
    return rows
      .filter((r) => (!cleanSku || r.sku === cleanSku) && (!locId || Number(r.locationId) === locId))
      .map((r) => ({
        type: r.eventType,
        sourceRef: r.sourceRef,
        movementId: Number(r.id),
        sku: r.sku,
        locationId: Number(r.locationId),
        locationCode: r.locationCode,
        counterpartyLocationId: r.counterpartyLocationId === null ? null : Number(r.counterpartyLocationId),
        counterpartyLocationCode: r.counterpartyLocationCode || null,
        quantityDelta: Number(r.quantityDelta),
        valueDeltaCents: Number(r.valueDeltaCents),
        uomCode: r.uomCode,
        lotNumber: r.lotNumber,
        reasonCode: r.reasonCode || null,
        notes: r.notes || '',
        occurredAt: r.occurredAt,
        immutable: true,
      }));
  }

  return {
    createLocation,
    registerUom,
    convertToBaseUnits,
    receiveAtLocation,
    dispatchTransfer,
    receiveTransfer,
    recordReasonAdjustment,
    allocateLandedCost,
    getReorderAlerts,
    getTotalValuationSummary,
    listWarehouseMovements,
  };
}
