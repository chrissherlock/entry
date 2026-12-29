/**
 * Project Job Costing, Time & Billable Expense Capture, WIP & Profitability (#29).
 */

import { withTransaction } from '../../packages/shared-runtime/index.js';

export function ensureJobCostingSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_time_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      worker_name TEXT NOT NULL,
      work_date TEXT NOT NULL,
      hours REAL NOT NULL CHECK (hours > 0),
      cost_rate_cents INTEGER NOT NULL CHECK (cost_rate_cents >= 0),
      billable_rate_cents INTEGER NOT NULL CHECK (billable_rate_cents >= 0),
      cost_total_cents INTEGER NOT NULL,
      billable_total_cents INTEGER NOT NULL,
      is_billable INTEGER NOT NULL DEFAULT 1 CHECK (is_billable IN (0, 1)),
      billing_status TEXT NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED', 'BILLED', 'NON_BILLABLE')),
      invoice_ref TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS project_billable_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('LABOUR', 'MATERIAL', 'SUBCONTRACTOR', 'TRAVEL', 'OTHER')),
      description TEXT NOT NULL,
      cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
      billable_cents INTEGER NOT NULL CHECK (billable_cents >= 0),
      billing_status TEXT NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED', 'BILLED', 'NON_BILLABLE')),
      invoice_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS project_job_quotes (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      quoted_revenue_cents INTEGER NOT NULL DEFAULT 0,
      invoiced_revenue_cents INTEGER NOT NULL DEFAULT 0,
      committed_cost_cents INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

export function createJobCostingService(db) {
  ensureJobCostingSchema(db);

  function setJobQuote({ projectId, quotedRevenueCents = 0, committedCostCents = 0 } = {}) {
    const pid = Number(projectId);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO project_job_quotes (project_id, quoted_revenue_cents, committed_cost_cents, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         quoted_revenue_cents = excluded.quoted_revenue_cents,
         committed_cost_cents = excluded.committed_cost_cents,
         updated_at = excluded.updated_at`
    ).run(pid, Math.round(Number(quotedRevenueCents || 0)), Math.round(Number(committedCostCents || 0)), now);
    return db.prepare('SELECT * FROM project_job_quotes WHERE project_id = ?').get(pid);
  }

  function recordTimeEntry({
    projectId,
    workerName,
    workDate = new Date().toISOString().slice(0, 10),
    hours,
    costRateCents = 0,
    billableRateCents = 0,
    isBillable = true,
    notes = '',
  } = {}) {
    const hrs = Number(hours);
    if (!Number.isFinite(hrs) || hrs <= 0) throw new Error('hours must be > 0.');
    const hrsMicros = BigInt(Math.round(hrs * 1_000_000));
    const costRate = Math.round(Number(costRateCents || 0));
    const billRate = Math.round(Number(billableRateCents || 0));
    const costTotal = Number((hrsMicros * BigInt(costRate) + 500_000n) / 1_000_000n);
    const billTotal = isBillable ? Number((hrsMicros * BigInt(billRate) + 500_000n) / 1_000_000n) : 0;
    const status = isBillable ? 'UNBILLED' : 'NON_BILLABLE';
    const res = db
      .prepare(
        `INSERT INTO project_time_entries (
          project_id, worker_name, work_date, hours, cost_rate_cents, billable_rate_cents,
          cost_total_cents, billable_total_cents, is_billable, billing_status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        Number(projectId),
        String(workerName || 'Consultant'),
        String(workDate).slice(0, 10),
        hrs,
        Math.round(Number(costRateCents || 0)),
        Math.round(Number(billableRateCents || 0)),
        costTotal,
        billTotal,
        isBillable ? 1 : 0,
        status,
        String(notes || '')
      );
    return db.prepare('SELECT * FROM project_time_entries WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function recordBillableExpense({
    projectId,
    expenseDate = new Date().toISOString().slice(0, 10),
    category = 'MATERIAL',
    description = '',
    costCents = 0,
    billableCents = null,
    isBillable = true,
  } = {}) {
    const cost = Math.round(Number(costCents || 0));
    const bill = isBillable ? Math.round(Number(billableCents ?? cost)) : 0;
    const status = isBillable ? 'UNBILLED' : 'NON_BILLABLE';
    const res = db
      .prepare(
        `INSERT INTO project_billable_expenses (
          project_id, expense_date, category, description, cost_cents, billable_cents, billing_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(Number(projectId), String(expenseDate).slice(0, 10), String(category).toUpperCase(), String(description || ''), cost, bill, status);
    return db.prepare('SELECT * FROM project_billable_expenses WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function billUnbilledWip({ projectId, invoiceRef = `INV-PRJ-${Date.now()}` } = {}) {
    const pid = Number(projectId);
    return withTransaction(db, () => {
      const unbilledTime = Number(
        db.prepare("SELECT COALESCE(SUM(billable_total_cents), 0) AS s FROM project_time_entries WHERE project_id = ? AND billing_status = 'UNBILLED'").get(pid).s || 0
      );
      const unbilledExp = Number(
        db.prepare("SELECT COALESCE(SUM(billable_cents), 0) AS s FROM project_billable_expenses WHERE project_id = ? AND billing_status = 'UNBILLED'").get(pid).s || 0
      );
      const billedTotalCents = unbilledTime + unbilledExp;
      db.prepare("UPDATE project_time_entries SET billing_status = 'BILLED', invoice_ref = ? WHERE project_id = ? AND billing_status = 'UNBILLED'").run(invoiceRef, pid);
      db.prepare("UPDATE project_billable_expenses SET billing_status = 'BILLED', invoice_ref = ? WHERE project_id = ? AND billing_status = 'UNBILLED'").run(invoiceRef, pid);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO project_job_quotes (project_id, invoiced_revenue_cents, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           invoiced_revenue_cents = invoiced_revenue_cents + excluded.invoiced_revenue_cents,
           updated_at = excluded.updated_at`
      ).run(pid, billedTotalCents, now);
      return { projectId: pid, invoiceRef, billedTotalCents };
    });
  }

  function getProjectProfitability(projectId) {
    const pid = Number(projectId);
    const quote = db.prepare('SELECT * FROM project_job_quotes WHERE project_id = ?').get(pid) || {
      quoted_revenue_cents: 0,
      invoiced_revenue_cents: 0,
      committed_cost_cents: 0,
    };
    const timeAgg = db
      .prepare(
        `SELECT COALESCE(SUM(cost_total_cents), 0) AS labourCost,
                COALESCE(SUM(CASE WHEN billing_status = 'UNBILLED' THEN billable_total_cents ELSE 0 END), 0) AS unbilledTime
         FROM project_time_entries WHERE project_id = ?`
      )
      .get(pid);
    const expRows = db
      .prepare(
        `SELECT category,
                COALESCE(SUM(cost_cents), 0) AS costCents,
                COALESCE(SUM(CASE WHEN billing_status = 'UNBILLED' THEN billable_cents ELSE 0 END), 0) AS unbilledCents
         FROM project_billable_expenses WHERE project_id = ? GROUP BY category`
      )
      .all(pid);

    let materialCostCents = 0;
    let subcontractorCostCents = 0;
    let otherExpenseCents = 0;
    let unbilledExpCents = 0;
    for (const r of expRows) {
      unbilledExpCents += Number(r.unbilledCents || 0);
      if (r.category === 'MATERIAL') materialCostCents += Number(r.costCents || 0);
      else if (r.category === 'SUBCONTRACTOR') subcontractorCostCents += Number(r.costCents || 0);
      else otherExpenseCents += Number(r.costCents || 0);
    }

    const labourCostCents = Number(timeAgg.labourCost || 0);
    const totalCostCents = labourCostCents + materialCostCents + subcontractorCostCents + otherExpenseCents;
    const unbilledWipCents = Number(timeAgg.unbilledTime || 0) + unbilledExpCents;
    const actualInvoicedRevenueCents = Number(quote.invoiced_revenue_cents || 0);
    const totalRecognizedValueCents = actualInvoicedRevenueCents + unbilledWipCents;
    const netMarginCents = totalRecognizedValueCents - totalCostCents;
    const marginPct = totalRecognizedValueCents > 0 ? Number(((netMarginCents / totalRecognizedValueCents) * 100).toFixed(2)) : 0;

    return {
      projectId: pid,
      quotedRevenueCents: Number(quote.quoted_revenue_cents || 0),
      actualInvoicedRevenueCents,
      unbilledWipCents,
      labourCostCents,
      materialCostCents,
      subcontractorCostCents,
      otherExpenseCents,
      committedCostCents: Number(quote.committed_cost_cents || 0),
      totalCostCents,
      netMarginCents,
      marginPct,
    };
  }

  return {
    setJobQuote,
    recordTimeEntry,
    recordBillableExpense,
    billUnbilledWip,
    getProjectProfitability,
  };
}
