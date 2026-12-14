/**
 * Persistent Cash/Accrual BAS Worksheet & Immutable Lodged BAS Snapshots
 * (`src/models/finance/bas-snapshots.js`).
 *
 * Bridges `src/models/finance/cash-gst-engine.js` with `books.db`, persisting
 * immutable SHA-256 lodged BAS snapshots (protected by SQLite immutability triggers)
 * and explicit post-lodgement prior-period adjustments.
 */

import crypto from 'node:crypto';
import { LedgerError } from '../ledger/ledger.js';
import {
  GST_REPORTING_BASES,
  computeGstTaxPoints,
  createLodgedBasSnapshot,
  recordPostLodgementAdjustment,
} from './cash-gst-engine.js';

export function ensureBasSnapshotSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bas_lodged_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      basis TEXT NOT NULL CHECK (basis IN ('CASH', 'ACCRUAL')),
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      g1_total_sales_cents INTEGER NOT NULL DEFAULT 0,
      label_1a_gst_collected_cents INTEGER NOT NULL DEFAULT 0,
      label_1b_gst_paid_cents INTEGER NOT NULL DEFAULT 0,
      net_gst_payable_cents INTEGER NOT NULL DEFAULT 0,
      tax_point_count INTEGER NOT NULL DEFAULT 0,
      snapshot_hash TEXT NOT NULL UNIQUE,
      lodged_by TEXT NOT NULL,
      lodged_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bas_snapshots_ledger_period
      ON bas_lodged_snapshots(ledger_id, period_start DESC, id DESC);

    CREATE TRIGGER IF NOT EXISTS trg_bas_lodged_snapshots_no_update
    BEFORE UPDATE ON bas_lodged_snapshots
    BEGIN
      SELECT RAISE(ABORT, 'Lodged BAS snapshots are immutable; record a post-lodgement adjustment instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_bas_lodged_snapshots_no_delete
    BEFORE DELETE ON bas_lodged_snapshots
    BEGIN
      SELECT RAISE(ABORT, 'Lodged BAS snapshots cannot be deleted.');
    END;

    CREATE TABLE IF NOT EXISTS bas_post_lodgement_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      snapshot_id INTEGER NOT NULL,
      original_snapshot_hash TEXT NOT NULL,
      source_transaction_id TEXT NOT NULL DEFAULT '',
      adjustment_period_start TEXT NOT NULL,
      adjustment_period_end TEXT NOT NULL,
      delta_1a_cents INTEGER NOT NULL DEFAULT 0,
      delta_1b_cents INTEGER NOT NULL DEFAULT 0,
      net_delta_payable_cents INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (snapshot_id) REFERENCES bas_lodged_snapshots(id)
    );
    CREATE INDEX IF NOT EXISTS idx_bas_adjustments_snapshot
      ON bas_post_lodgement_adjustments(snapshot_id, id DESC);
  `);
}

function verifySnapshotHash(row) {
  const payload = {
    basis: row.basis,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    g1TotalSalesCents: Number(row.g1_total_sales_cents),
    label1aGstCollectedCents: Number(row.label_1a_gst_collected_cents),
    label1bGstPaidCents: Number(row.label_1b_gst_paid_cents),
    netGstPayableCents: Number(row.net_gst_payable_cents),
    taxPointCount: Number(row.tax_point_count),
    lodgedBy: row.lodged_by,
    lodgedAt: row.lodged_at,
  };
  const recomputed = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return recomputed === row.snapshot_hash;
}

function mapSnapshotRow(row, adjustmentCount = 0) {
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    basis: row.basis,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    g1TotalSalesCents: Number(row.g1_total_sales_cents),
    label1aGstCollectedCents: Number(row.label_1a_gst_collected_cents),
    label1bGstPaidCents: Number(row.label_1b_gst_paid_cents),
    netGstPayableCents: Number(row.net_gst_payable_cents),
    taxPointCount: Number(row.tax_point_count),
    snapshotHash: row.snapshot_hash,
    hashValid: verifySnapshotHash(row),
    immutable: true,
    lodgedBy: row.lodged_by,
    lodgedAt: row.lodged_at,
    adjustmentCount: Number(adjustmentCount || 0),
  };
}

/**
 * Compute BAS worksheet boxes for a ledger period under CASH or ACCRUAL basis.
 * Pulls tax-tagged journal entries and uses `computeGstTaxPoints` for exact ATO Div 29 attribution.
 */
export function computeBasWorksheet(db, taxSvc, ledgerId = 1, { startDate, endDate, basis } = {}) {
  ensureBasSnapshotSchema(db);
  const cfg = taxSvc.getTaxConfig(ledgerId);
  const normBasis = String(basis || cfg?.settings?.reportingBasis || 'ACCRUAL').trim().toUpperCase();
  if (!GST_REPORTING_BASES.includes(normBasis)) {
    throw new LedgerError(`Unsupported GST reporting basis "${basis}". Use CASH or ACCRUAL.`, 400);
  }

  const report = taxSvc.generateTaxReturnReport(ledgerId, { startDate, endDate });
  const pStart = report.period.startDate;
  const pEnd = report.period.endDate;

  // Build documents & cash settlements from journal_lines with tax_code_id or fallback to report summary
  const rows = db
    .prepare(
      `SELECT je.id AS entry_id, je.entry_date, je.description,
              jl.id AS line_id, jl.account_id, jl.debit_cents, jl.credit_cents,
              a.type AS account_type, a.name AS account_name,
              EXISTS (
                SELECT 1 FROM journal_lines jl2
                JOIN accounts a2 ON a2.id = jl2.account_id
                WHERE jl2.entry_id = je.id
                  AND (
                    LOWER(a2.name) LIKE '%cash%'
                    OR LOWER(a2.name) LIKE '%bank%'
                    OR LOWER(a2.name) LIKE '%checking%'
                    OR LOWER(a2.name) LIKE '%cheque%'
                    OR LOWER(a2.name) LIKE '%savings%'
                    OR LOWER(a2.name) LIKE '%everyday%'
                    OR LOWER(a2.name) LIKE '%offset%'
                    OR LOWER(a2.name) LIKE '%card%'
                  )
              ) AS is_cash_settled
       FROM journal_entries je
       JOIN journal_lines jl ON jl.entry_id = je.id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NULL
         AND COALESCE(je.approval_status, 'approved') != 'pending'
         AND substr(je.entry_date, 1, 10) BETWEEN ? AND ?`
    )
    .all(Number(ledgerId), pStart, pEnd);

  // If using ACCRUAL or if the report already computed exact BAS boxes, align directly with taxSvc report
  // For CASH basis, filter to cash-settled entries when present, or use computeGstTaxPoints on document/payment records
  const outputAccId = cfg?.settings?.collectedAccountId ? Number(cfg.settings.collectedAccountId) : null;
  const inputAccId = cfg?.settings?.paidAccountId ? Number(cfg.settings.paidAccountId) : null;

  if (normBasis === 'ACCRUAL') {
    const g1 = Number(report.boxes?.G1 ?? report.summary?.taxableSalesGrossCents ?? 0);
    const l1a = Number(report.boxes?.['1A'] ?? report.summary?.outputTaxCents ?? 0);
    const l1b = Number(report.boxes?.['1B'] ?? report.summary?.inputTaxCents ?? 0);
    return {
      basis: 'ACCRUAL',
      periodStart: pStart,
      periodEnd: pEnd,
      g1TotalSalesCents: g1,
      label1aGstCollectedCents: l1a,
      label1bGstPaidCents: l1b,
      netGstPayableCents: l1a - l1b,
      taxPoints: [],
      reportSummary: report.summary,
    };
  }

  // CASH basis: attribute GST on cash-settled entries through computeGstTaxPoints
  const documents = [];
  const payments = [];
  const byEntry = new Map();
  for (const r of rows) {
    const list = byEntry.get(r.entry_id) || [];
    list.push(r);
    byEntry.set(r.entry_id, list);
  }

  for (const [entryId, lines] of byEntry.entries()) {
    const isCash = Boolean(lines[0]?.is_cash_settled);
    if (!isCash) continue;
    const entryDate = String(lines[0].entry_date).slice(0, 10);
    let saleGst = 0;
    let saleNet = 0;
    let purchGst = 0;
    let purchNet = 0;
    for (const l of lines) {
      if (outputAccId && Number(l.account_id) === outputAccId) {
        saleGst += Number(l.credit_cents) - Number(l.debit_cents);
      } else if (inputAccId && Number(l.account_id) === inputAccId) {
        purchGst += Number(l.debit_cents) - Number(l.credit_cents);
      } else if (l.account_type === 'income') {
        saleNet += Number(l.credit_cents) - Number(l.debit_cents);
      } else if (l.account_type === 'expense') {
        purchNet += Number(l.debit_cents) - Number(l.credit_cents);
      }
    }
    if (saleGst !== 0 || saleNet !== 0) {
      const totalCents = Math.abs(saleNet + saleGst);
      const docId = `JE-${entryId}-S`;
      documents.push({
        id: docId,
        direction: 'SALE',
        kind: saleNet + saleGst < 0 ? 'REFUND' : 'INVOICE',
        documentDate: entryDate,
        totalCents,
        gstCents: Math.abs(saleGst),
      });
      payments.push({
        id: `PMT-${entryId}-S`,
        paymentDate: entryDate,
        direction: saleNet + saleGst < 0 ? 'REFUND' : 'RECEIPT',
        allocations: [{ documentId: docId, allocatedCents: totalCents }],
      });
    }
    if (purchGst !== 0) {
      const totalCents = Math.abs(purchNet + purchGst);
      const docId = `JE-${entryId}-P`;
      documents.push({
        id: docId,
        direction: 'PURCHASE',
        kind: purchGst < 0 ? 'REFUND' : 'INVOICE',
        documentDate: entryDate,
        totalCents: totalCents || Math.abs(purchGst),
        gstCents: Math.abs(purchGst),
      });
      payments.push({
        id: `PMT-${entryId}-P`,
        paymentDate: entryDate,
        direction: purchGst < 0 ? 'REFUND' : 'DISBURSEMENT',
        allocations: [{ documentId: docId, allocatedCents: totalCents || Math.abs(purchGst) }],
      });
    }
  }

  const calc = computeGstTaxPoints({
    basis: 'CASH',
    periodStart: pStart,
    periodEnd: pEnd,
    documents,
    payments,
  });

  return {
    ...calc,
    reportSummary: report.summary,
  };
}

export function lodgeBasSnapshot(db, taxSvc, ledgerId = 1, { startDate, endDate, basis, actor } = {}) {
  ensureBasSnapshotSchema(db);
  const calc = computeBasWorksheet(db, taxSvc, ledgerId, { startDate, endDate, basis });
  const lodgedBy = actor?.username || actor?.id || 'system';
  const snapshot = createLodgedBasSnapshot({ basCalculation: calc, lodgedBy });

  const res = db
    .prepare(
      `INSERT INTO bas_lodged_snapshots
        (ledger_id, basis, period_start, period_end, g1_total_sales_cents,
         label_1a_gst_collected_cents, label_1b_gst_paid_cents, net_gst_payable_cents,
         tax_point_count, snapshot_hash, lodged_by, lodged_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(ledgerId),
      snapshot.basis,
      snapshot.periodStart,
      snapshot.periodEnd,
      snapshot.g1TotalSalesCents,
      snapshot.label1aGstCollectedCents,
      snapshot.label1bGstPaidCents,
      snapshot.netGstPayableCents,
      snapshot.taxPointCount,
      snapshot.snapshotHash,
      snapshot.lodgedBy,
      snapshot.lodgedAt,
      JSON.stringify(snapshot)
    );

  const row = db.prepare('SELECT * FROM bas_lodged_snapshots WHERE id = ?').get(Number(res.lastInsertRowid));
  return mapSnapshotRow(row, 0);
}

export function listBasSnapshots(db, ledgerId = 1) {
  ensureBasSnapshotSchema(db);
  const rows = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM bas_post_lodgement_adjustments a WHERE a.snapshot_id = s.id) AS adj_count
       FROM bas_lodged_snapshots s
       WHERE s.ledger_id = ?
       ORDER BY s.period_end DESC, s.id DESC`
    )
    .all(Number(ledgerId));
  return rows.map((r) => mapSnapshotRow(r, r.adj_count));
}

export function recordBasAdjustment(db, ledgerId = 1, snapshotId, input = {}, actor = null) {
  ensureBasSnapshotSchema(db);
  const snapRow = db
    .prepare('SELECT * FROM bas_lodged_snapshots WHERE id = ? AND ledger_id = ?')
    .get(Number(snapshotId), Number(ledgerId));
  if (!snapRow) throw new LedgerError(`Lodged BAS snapshot #${snapshotId} not found.`, 404);

  const lodgedSnapshot = mapSnapshotRow(snapRow, 0);
  let adj;
  try {
    adj = recordPostLodgementAdjustment({
      lodgedSnapshot,
      sourceTransactionId: input.sourceTransactionId || '',
      adjustmentPeriodStart: input.adjustmentPeriodStart || snapRow.period_start,
      adjustmentPeriodEnd: input.adjustmentPeriodEnd || snapRow.period_end,
      delta1aCents: input.delta1aCents ?? 0,
      delta1bCents: input.delta1bCents ?? 0,
      reason: input.reason || '',
      actorId: actor?.username || actor?.id || 'system',
    });
  } catch (err) {
    throw new LedgerError(err.message, 400);
  }

  const res = db
    .prepare(
      `INSERT INTO bas_post_lodgement_adjustments
        (ledger_id, snapshot_id, original_snapshot_hash, source_transaction_id,
         adjustment_period_start, adjustment_period_end, delta_1a_cents, delta_1b_cents,
         net_delta_payable_cents, reason, actor_id, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(ledgerId),
      Number(snapshotId),
      adj.originalSnapshotHash,
      adj.sourceTransactionId,
      adj.adjustmentPeriodStart,
      adj.adjustmentPeriodEnd,
      adj.delta1aCents,
      adj.delta1bCents,
      adj.netDeltaPayableCents,
      adj.reason,
      adj.actorId,
      adj.recordedAt
    );

  return {
    id: Number(res.lastInsertRowid),
    snapshotId: Number(snapshotId),
    ...adj,
  };
}

export function listBasAdjustments(db, ledgerId = 1, snapshotId) {
  ensureBasSnapshotSchema(db);
  const rows = db
    .prepare(
      `SELECT * FROM bas_post_lodgement_adjustments
       WHERE ledger_id = ? AND snapshot_id = ?
       ORDER BY id DESC`
    )
    .all(Number(ledgerId), Number(snapshotId));
  return rows.map((r) => ({
    id: Number(r.id),
    snapshotId: Number(r.snapshot_id),
    originalSnapshotHash: r.original_snapshot_hash,
    sourceTransactionId: r.source_transaction_id,
    adjustmentPeriodStart: r.adjustment_period_start,
    adjustmentPeriodEnd: r.adjustment_period_end,
    delta1aCents: Number(r.delta_1a_cents),
    delta1bCents: Number(r.delta_1b_cents),
    netDeltaPayableCents: Number(r.net_delta_payable_cents),
    reason: r.reason,
    actorId: r.actor_id,
    recordedAt: r.recorded_at,
  }));
}
