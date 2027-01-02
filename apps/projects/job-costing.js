/**
 * Project Job Costing, Time & Billable Expense Capture, WIP & Profitability (#29).
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertTrustedServiceUrl,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import {
  PROJECT_BILLING_CONTRACT_VERSION,
  validateProjectBillingInvoiceRequestPayload,
  validateProjectBillingCreditNoteRequestPayload,
} from '../../src/models/shared/cross-module-contracts.js';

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
      billing_request_id INTEGER,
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
      billing_request_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS project_billable_milestones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      milestone_ref TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      approved_by TEXT NOT NULL DEFAULT '',
      approved_at TEXT,
      billing_status TEXT NOT NULL DEFAULT 'UNBILLED' CHECK (billing_status IN ('UNBILLED', 'BILLED', 'NON_BILLABLE')),
      invoice_ref TEXT NOT NULL DEFAULT '',
      billing_request_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS project_billing_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      request_kind TEXT NOT NULL DEFAULT 'INVOICE' CHECK (request_kind IN ('INVOICE', 'CREDIT_NOTE')),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'FAILED', 'DELIVERED', 'REJECTED', 'REVERSED')),
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      customer_id INTEGER NOT NULL,
      book_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      entity_id TEXT NOT NULL DEFAULT 'default',
      project_code TEXT NOT NULL,
      invoice_number TEXT NOT NULL,
      issue_date TEXT NOT NULL,
      due_date TEXT,
      currency TEXT NOT NULL DEFAULT 'AUD',
      tax_code TEXT NOT NULL DEFAULT 'GST',
      tax_treatment TEXT NOT NULL DEFAULT 'TAX_EXCLUSIVE',
      description TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      original_billing_request_id INTEGER,
      original_receivables_invoice_id INTEGER,
      subtotal_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      receivables_document_id INTEGER,
      receivables_document_number TEXT,
      receivables_status TEXT,
      receivables_outbox_status TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      delivered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS project_billing_request_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER NOT NULL REFERENCES project_billing_requests(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('TIME', 'EXPENSE', 'MILESTONE')),
      source_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      tax_code TEXT NOT NULL,
      UNIQUE (request_id, line_no),
      UNIQUE (request_id, source_type, source_id)
    );

    CREATE TABLE IF NOT EXISTS project_job_quotes (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      quoted_revenue_cents INTEGER NOT NULL DEFAULT 0,
      invoiced_revenue_cents INTEGER NOT NULL DEFAULT 0,
      committed_cost_cents INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
  for (const table of ['project_time_entries', 'project_billable_expenses', 'project_billable_milestones']) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
    if (!columns.has('billing_request_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN billing_request_id INTEGER;`);
    }
  }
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

  function billingError(message, status, code, details = null) {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    if (details) error.details = details;
    return error;
  }

  function billingDate(value, label) {
    const text = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(new Date(`${text}T00:00:00.000Z`).getTime())) {
      throw billingError(`${label} must be a valid YYYY-MM-DD date.`, 400, 'INVALID_BILLING_DATE');
    }
    return text;
  }

  function canonicalBillingHash(value) {
    const sortValue = (item) => {
      if (Array.isArray(item)) return item.map(sortValue);
      if (item && typeof item === 'object') {
        return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sortValue(item[key])]));
      }
      return item;
    };
    return crypto.createHash('sha256').update(JSON.stringify(sortValue(value))).digest('hex');
  }

  function normalizeIdList(raw, label) {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw) || raw.length === 0) throw billingError(`${label} must be a non-empty array when supplied.`, 400, 'BILLING_SOURCE_SELECTION_INVALID');
    const ids = raw.map((value) => Number(value));
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
      throw billingError(`${label} must contain unique positive integer ids.`, 400, 'BILLING_SOURCE_SELECTION_INVALID');
    }
    return ids;
  }

  function mapBillingRequest(row) {
    if (!row) return null;
    const lines = db.prepare(`
      SELECT id, line_no AS lineNo, source_type AS sourceType, source_id AS sourceId,
             description, amount_cents AS amountCents, tax_code AS taxCode
      FROM project_billing_request_lines WHERE request_id = ? ORDER BY line_no ASC
    `).all(Number(row.id)).map((line) => ({
      id: Number(line.id),
      lineNo: Number(line.lineNo),
      sourceType: line.sourceType,
      sourceId: Number(line.sourceId),
      description: line.description,
      amountCents: Number(line.amountCents),
      taxCode: line.taxCode,
    }));
    return {
      id: Number(row.id),
      idempotencyKey: row.idempotency_key,
      requestKind: row.request_kind,
      status: row.status,
      projectId: Number(row.project_id),
      customerId: Number(row.customer_id),
      bookId: row.book_id,
      ledgerId: Number(row.ledger_id),
      entityId: row.entity_id,
      projectCode: row.project_code,
      invoiceNumber: row.invoice_number,
      creditMemoNumber: row.request_kind === 'CREDIT_NOTE' ? row.invoice_number : null,
      issueDate: row.issue_date,
      dueDate: row.due_date || null,
      currency: row.currency,
      taxCode: row.tax_code,
      taxTreatment: row.tax_treatment,
      description: row.description || '',
      reason: row.reason || '',
      originalBillingRequestId: row.original_billing_request_id ? Number(row.original_billing_request_id) : null,
      originalReceivablesInvoiceId: row.original_receivables_invoice_id ? Number(row.original_receivables_invoice_id) : null,
      subtotalCents: Number(row.subtotal_cents || 0),
      totalCents: Number(row.total_cents || 0),
      receivablesDocumentId: row.receivables_document_id ? Number(row.receivables_document_id) : null,
      receivablesDocumentNumber: row.receivables_document_number || null,
      receivablesStatus: row.receivables_status || null,
      receivablesOutboxStatus: row.receivables_outbox_status || null,
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || '',
      deliveredAt: row.delivered_at || null,
      lines,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function getBillingRequest(requestId) {
    return mapBillingRequest(db.prepare('SELECT * FROM project_billing_requests WHERE id = ?').get(Number(requestId)));
  }

  function listBillingRequests({ projectId = null, status = '' } = {}) {
    return db.prepare(`
      SELECT * FROM project_billing_requests
      WHERE (? IS NULL OR project_id = ?)
        AND (? = '' OR status = ?)
      ORDER BY id DESC
    `).all(
      projectId === null || projectId === undefined ? null : Number(projectId),
      projectId === null || projectId === undefined ? null : Number(projectId),
      String(status || '').trim().toUpperCase(),
      String(status || '').trim().toUpperCase()
    ).map(mapBillingRequest);
  }

  function recordBillableMilestone({ projectId, milestoneRef, description, amountCents } = {}) {
    const pid = Number(projectId);
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(pid);
    if (!project) throw billingError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    const ref = String(milestoneRef || '').trim().slice(0, 80);
    const desc = String(description || '').trim().slice(0, 500);
    const amount = Number(amountCents);
    if (!ref || !desc) throw billingError('milestoneRef and description are required.', 400, 'BILLING_MILESTONE_FIELDS_REQUIRED');
    if (!Number.isSafeInteger(amount) || amount <= 0) throw billingError('amountCents must be a positive safe integer.', 400, 'INVALID_BILLING_AMOUNT');
    const info = db.prepare(`
      INSERT INTO project_billable_milestones (
        project_id, milestone_ref, description, amount_cents, approval_status, billing_status, created_at
      ) VALUES (?, ?, ?, ?, 'PENDING', 'UNBILLED', ?)
    `).run(pid, ref, desc, amount, utcNowIso());
    const row = db.prepare('SELECT * FROM project_billable_milestones WHERE id = ?').get(Number(info.lastInsertRowid));
    return {
      id: Number(row.id), projectId: Number(row.project_id), milestoneRef: row.milestone_ref,
      description: row.description, amountCents: Number(row.amount_cents),
      approvalStatus: row.approval_status, billingStatus: row.billing_status,
    };
  }

  function approveBillableMilestone({ milestoneId, approvedBy } = {}) {
    const approver = String(approvedBy || '').trim();
    if (!approver) throw billingError('approvedBy is required.', 400, 'BILLING_MILESTONE_APPROVER_REQUIRED');
    const row = db.prepare('SELECT * FROM project_billable_milestones WHERE id = ?').get(Number(milestoneId));
    if (!row) throw billingError('Billable milestone not found.', 404, 'BILLING_MILESTONE_NOT_FOUND');
    if (row.approval_status !== 'PENDING') throw billingError('Billable milestone is not awaiting approval.', 409, 'BILLING_MILESTONE_NOT_PENDING');
    db.prepare(`
      UPDATE project_billable_milestones SET approval_status = 'APPROVED', approved_by = ?, approved_at = ?
      WHERE id = ? AND approval_status = 'PENDING'
    `).run(approver.slice(0, 120), utcNowIso(), Number(milestoneId));
    return recordBillableMilestoneView(Number(milestoneId));
  }

  function recordBillableMilestoneView(milestoneId) {
    const row = db.prepare('SELECT * FROM project_billable_milestones WHERE id = ?').get(Number(milestoneId));
    return row ? {
      id: Number(row.id), projectId: Number(row.project_id), milestoneRef: row.milestone_ref,
      description: row.description, amountCents: Number(row.amount_cents),
      approvalStatus: row.approval_status, billingStatus: row.billing_status,
      approvedBy: row.approved_by || '', approvedAt: row.approved_at || null,
    } : null;
  }

  function billUnbilledWip() {
    throw billingError(
      'Local WIP billing is disabled. Create a durable billing request and wait for Receivables acknowledgement.',
      409,
      'PROJECT_BILLING_HANDOFF_REQUIRED'
    );
  }

  function createBillingRequest({
    projectId, customerId, invoiceNumber, issueDate = null, dueDate = null,
    currency = 'AUD', taxCode = 'GST', description = '',
    timeEntryIds = undefined, expenseIds = undefined, milestoneIds = undefined,
    ledgerId = null, entityId = 'default', idempotencyKey = '', actor = null,
  } = {}) {
    const pid = Number(projectId);
    const cleanKey = String(idempotencyKey || '').trim();
    if (cleanKey.length < 6) throw billingError('A stable Idempotency-Key of at least 6 characters is required.', 400, 'BILLING_IDEMPOTENCY_REQUIRED');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(pid);
    if (!project) throw billingError(`Project #${projectId} not found.`, 404, 'PROJECT_NOT_FOUND');
    if (['CLOSED', 'CANCELLED'].includes(String(project.status || '').toUpperCase())) {
      throw billingError('Closed or cancelled projects cannot create billing requests.', 409, 'PROJECT_STATUS_NOT_MUTABLE');
    }
    const cleanLedger = Number(project.ledger_id || 1);
    if (ledgerId !== null && ledgerId !== undefined && Number(ledgerId) !== cleanLedger) {
      throw billingError('Billing request ledger does not match the project ledger.', 409, 'PROJECT_LEDGER_MISMATCH');
    }
    const cleanCustomer = Number(customerId);
    if (!Number.isSafeInteger(cleanCustomer) || cleanCustomer <= 0) throw billingError('customerId must be a positive integer.', 400, 'BILLING_CUSTOMER_REQUIRED');
    const number = String(invoiceNumber || '').trim().toUpperCase().slice(0, 60);
    if (!number) throw billingError('invoiceNumber is required.', 400, 'BILLING_INVOICE_NUMBER_REQUIRED');
    const issue = issueDate ? billingDate(issueDate, 'issueDate') : utcNowIso().slice(0, 10);
    const due = dueDate ? billingDate(dueDate, 'dueDate') : null;
    if (due && due < issue) throw billingError('dueDate cannot be earlier than issueDate.', 400, 'INVALID_DUE_DATE');
    const cleanCurrency = String(currency || 'AUD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cleanCurrency)) throw billingError('currency must be a three-letter code.', 400, 'INVALID_CURRENCY');
    const cleanTaxCode = String(taxCode || '').trim().toUpperCase();
    if (!cleanTaxCode) throw billingError('taxCode is required.', 400, 'BILLING_TAX_CODE_REQUIRED');
    const timeIds = normalizeIdList(timeEntryIds, 'timeEntryIds');
    const expIds = normalizeIdList(expenseIds, 'expenseIds');
    const msIds = normalizeIdList(milestoneIds, 'milestoneIds');
    const normalized = {
      projectId: pid, customerId: cleanCustomer, invoiceNumber: number, issueDate: issue,
      dueDate: due, currency: cleanCurrency, taxCode: cleanTaxCode,
      description: String(description || '').trim().slice(0, 500),
      entityId: String(entityId || 'default').trim(), ledgerId: cleanLedger,
      timeEntryIds: timeIds || null, expenseIds: expIds || null, milestoneIds: msIds || null,
    };
    const requestHash = canonicalBillingHash(normalized);
    const existing = db.prepare('SELECT * FROM project_billing_requests WHERE idempotency_key = ?').get(cleanKey);
    if (existing) {
      if (existing.request_hash !== requestHash) throw billingError('Idempotency-Key was already used for a different billing request.', 409, 'BILLING_IDEMPOTENCY_CONFLICT');
      return { request: mapBillingRequest(existing), idempotentReplay: true };
    }
    const explicit = timeIds !== undefined || expIds !== undefined || msIds !== undefined;
    function selectRows(table, amountColumn, ids, extraWhere, mapRow) {
      if (explicit && ids === undefined) return [];
      const rows = ids
        ? db.prepare(`SELECT * FROM ${table} WHERE project_id = ? AND id IN (${ids.map(() => '?').join(',')}) AND billing_status = 'UNBILLED' AND billing_request_id IS NULL ${extraWhere}`).all(pid, ...ids)
        : db.prepare(`SELECT * FROM ${table} WHERE project_id = ? AND billing_status = 'UNBILLED' AND billing_request_id IS NULL ${extraWhere}`).all(pid);
      if (ids && rows.length !== ids.length) {
        throw billingError(`One or more selected ${table} rows are not available for billing.`, 409, 'BILLING_SOURCE_NOT_AVAILABLE');
      }
      return rows.filter((row) => Number(row[amountColumn]) > 0).map(mapRow);
    }
    const timeRows = selectRows('project_time_entries', 'billable_total_cents', timeIds, '', (row) => ({
      sourceType: 'TIME', sourceId: Number(row.id), amountCents: Number(row.billable_total_cents),
      description: `Time ${row.work_date} - ${row.worker_name}${row.notes ? ` (${row.notes})` : ''}`.slice(0, 500),
    }));
    const expenseRows = selectRows('project_billable_expenses', 'billable_cents', expIds, '', (row) => ({
      sourceType: 'EXPENSE', sourceId: Number(row.id), amountCents: Number(row.billable_cents),
      description: `Expense ${row.category} - ${row.description || 'Billable expense'}`.slice(0, 500),
    }));
    const milestoneRows = selectRows('project_billable_milestones', 'amount_cents', msIds, "AND approval_status = 'APPROVED'", (row) => ({
      sourceType: 'MILESTONE', sourceId: Number(row.id), amountCents: Number(row.amount_cents),
      description: `Milestone ${row.milestone_ref} - ${row.description}`.slice(0, 500),
    }));
    const selected = [...timeRows, ...expenseRows, ...milestoneRows];
    if (selected.length === 0) throw billingError('No approved unbilled WIP, time, expense or milestone sources are available for billing.', 409, 'NO_UNBILLED_WIP');
    const subtotal = selected.reduce((sum, line) => sum + line.amountCents, 0);
    if (!Number.isSafeInteger(subtotal) || subtotal <= 0) throw billingError('Billing subtotal is invalid.', 400, 'INVALID_BILLING_AMOUNT');
    return withTransaction(db, () => {
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO project_billing_requests (
          idempotency_key, request_hash, request_kind, status, project_id, customer_id,
          book_id, ledger_id, entity_id, project_code, invoice_number, issue_date, due_date,
          currency, tax_code, tax_treatment, description, subtotal_cents, total_cents,
          payload_json, created_at, updated_at
        ) VALUES (?, ?, 'INVOICE', 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TAX_EXCLUSIVE', ?, ?, ?, '{}', ?, ?)
      `).run(
        cleanKey, requestHash, pid, cleanCustomer, project.book_id || 'default', cleanLedger,
        normalized.entityId, project.project_code, number, issue, due, cleanCurrency,
        cleanTaxCode, normalized.description, subtotal, subtotal, now, now
      );
      const requestId = Number(info.lastInsertRowid);
      const payloadLines = [];
      const insertLine = db.prepare(`
        INSERT INTO project_billing_request_lines (
          request_id, line_no, source_type, source_id, description, amount_cents, tax_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const reserve = {
        TIME: db.prepare("UPDATE project_time_entries SET billing_request_id = ? WHERE id = ? AND billing_status = 'UNBILLED' AND billing_request_id IS NULL"),
        EXPENSE: db.prepare("UPDATE project_billable_expenses SET billing_request_id = ? WHERE id = ? AND billing_status = 'UNBILLED' AND billing_request_id IS NULL"),
        MILESTONE: db.prepare("UPDATE project_billable_milestones SET billing_request_id = ? WHERE id = ? AND approval_status = 'APPROVED' AND billing_status = 'UNBILLED' AND billing_request_id IS NULL"),
      };
      selected.forEach((line, index) => {
        const lineNo = index + 1;
        insertLine.run(requestId, lineNo, line.sourceType, line.sourceId, line.description, line.amountCents, cleanTaxCode);
        const updated = reserve[line.sourceType].run(requestId, line.sourceId);
        if (Number(updated.changes) !== 1) throw billingError('A selected billing source changed before reservation.', 409, 'BILLING_SOURCE_NOT_AVAILABLE');
        payloadLines.push({
          lineNo, sourceType: line.sourceType, sourceId: line.sourceId,
          description: line.description, amountCents: line.amountCents, taxCode: cleanTaxCode,
        });
      });
      const payload = {
        contractVersion: PROJECT_BILLING_CONTRACT_VERSION,
        eventType: 'PROJECT_BILLING_INVOICE_REQUESTED',
        sourceSystem: 'entry.projects',
        idempotencyKey: cleanKey,
        entityId: normalized.entityId,
        bookId: project.book_id || 'default',
        ledgerId: cleanLedger,
        sourceRequestId: requestId,
        projectId: pid,
        projectCode: project.project_code,
        customerId: cleanCustomer,
        invoiceNumber: number,
        issueDate: issue,
        dueDate: due,
        currency: cleanCurrency,
        taxTreatment: 'TAX_EXCLUSIVE',
        description: normalized.description,
        lines: payloadLines,
      };
      const check = validateProjectBillingInvoiceRequestPayload(payload);
      if (!check.valid) throw billingError(`Invalid project billing payload: ${check.errors.join(' ')}`, 422, 'PROJECT_BILLING_REQUEST_INVALID');
      db.prepare('UPDATE project_billing_requests SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), requestId);
      return { request: getBillingRequest(requestId), idempotentReplay: false };
    });
  }

  function createBillingCreditNote({
    billingRequestId, creditMemoNumber, memoDate = null, reason = '',
    entityId = 'default', idempotencyKey = '', actor = null,
  } = {}) {
    const cleanKey = String(idempotencyKey || '').trim();
    if (cleanKey.length < 6) throw billingError('A stable Idempotency-Key of at least 6 characters is required.', 400, 'BILLING_IDEMPOTENCY_REQUIRED');
    const memoNumber = String(creditMemoNumber || '').trim().toUpperCase().slice(0, 60);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (!memoNumber || cleanReason.length < 10) {
      throw billingError('creditMemoNumber and a reason of at least 10 characters are required.', 400, 'BILLING_CREDIT_NOTE_FIELDS_REQUIRED');
    }
    const original = db.prepare('SELECT * FROM project_billing_requests WHERE id = ?').get(Number(billingRequestId));
    if (!original) throw billingError('Original billing request not found.', 404, 'BILLING_REQUEST_NOT_FOUND');
    if (original.status === 'REVERSED') throw billingError('Project billing invoice is already reversed.', 409, 'BILLING_ALREADY_REVERSED');
    if (original.request_kind !== 'INVOICE' || original.status !== 'DELIVERED' || !original.receivables_document_id) {
      throw billingError('Only a delivered project billing invoice can be credited or reversed.', 409, 'BILLING_REQUEST_NOT_CREDITABLE');
    }
    const date = memoDate ? billingDate(memoDate, 'memoDate') : utcNowIso().slice(0, 10);
    if (date < original.issue_date) throw billingError('memoDate cannot be earlier than the original invoice issueDate.', 400, 'INVALID_BILLING_DATE');
    const normalized = {
      billingRequestId: Number(original.id),
      originalReceivablesInvoiceId: Number(original.receivables_document_id),
      creditMemoNumber: memoNumber, memoDate: date, reason: cleanReason,
      entityId: String(entityId || 'default').trim(), ledgerId: Number(original.ledger_id),
    };
    const requestHash = canonicalBillingHash(normalized);
    const existing = db.prepare('SELECT * FROM project_billing_requests WHERE idempotency_key = ?').get(cleanKey);
    if (existing) {
      if (existing.request_hash !== requestHash) throw billingError('Idempotency-Key was already used for a different credit request.', 409, 'BILLING_IDEMPOTENCY_CONFLICT');
      return { request: mapBillingRequest(existing), idempotentReplay: true };
    }
    const activeCredit = db.prepare(`
      SELECT id FROM project_billing_requests
      WHERE request_kind = 'CREDIT_NOTE' AND original_billing_request_id = ? AND status IN ('PENDING', 'DELIVERED')
    `).get(Number(original.id));
    if (activeCredit) throw billingError('A credit note or reversal is already pending or delivered for this billing request.', 409, 'BILLING_CREDIT_NOTE_ALREADY_REQUESTED');
    return withTransaction(db, () => {
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO project_billing_requests (
          idempotency_key, request_hash, request_kind, status, project_id, customer_id,
          book_id, ledger_id, entity_id, project_code, invoice_number, issue_date,
          currency, tax_code, tax_treatment, description, reason,
          original_billing_request_id, original_receivables_invoice_id,
          subtotal_cents, total_cents, payload_json, created_at, updated_at
        ) VALUES (?, ?, 'CREDIT_NOTE', 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
      `).run(
        cleanKey, requestHash, Number(original.project_id), Number(original.customer_id),
        original.book_id, Number(original.ledger_id), normalized.entityId,
        original.project_code, memoNumber, date, original.currency, original.tax_code,
        original.tax_treatment, `Credit note for ${original.invoice_number}`, cleanReason,
        Number(original.id), Number(original.receivables_document_id),
        Number(original.subtotal_cents), Number(original.total_cents), now, now
      );
      const requestId = Number(info.lastInsertRowid);
      const payload = {
        contractVersion: PROJECT_BILLING_CONTRACT_VERSION,
        eventType: 'PROJECT_BILLING_CREDIT_NOTE_REQUESTED',
        sourceSystem: 'entry.projects',
        idempotencyKey: cleanKey,
        entityId: normalized.entityId,
        bookId: original.book_id,
        ledgerId: Number(original.ledger_id),
        sourceRequestId: requestId,
        originalSourceRequestId: Number(original.id),
        originalReceivablesInvoiceId: Number(original.receivables_document_id),
        projectId: Number(original.project_id),
        projectCode: original.project_code,
        customerId: Number(original.customer_id),
        creditMemoNumber: memoNumber,
        memoDate: date,
        reason: cleanReason,
        currency: original.currency,
        amountCents: Number(original.total_cents),
      };
      const check = validateProjectBillingCreditNoteRequestPayload(payload);
      if (!check.valid) throw billingError(`Invalid billing credit-note payload: ${check.errors.join(' ')}`, 422, 'PROJECT_BILLING_REQUEST_INVALID');
      db.prepare('UPDATE project_billing_requests SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), requestId);
      return { request: getBillingRequest(requestId), idempotentReplay: false };
    });
  }

  async function dispatchBillingRequests({
    receivablesBaseUrl, moduleGuid = null, tenantErpGuid = null, authHeaders = {},
    fetchImpl = globalThis.fetch, limit = 25, ledgerId = null, maxAttempts = 5,
  } = {}) {
    const cleanOrigin = assertTrustedServiceUrl(receivablesBaseUrl, { allowLoopback: true });
    const parsedPath = new URL(String(receivablesBaseUrl).trim()).pathname.replace(/\/+$/, '');
    const endpoint = `${cleanOrigin}${parsedPath}/api/v1/internal/project-billing-requests`;
    const rows = db.prepare(`
      SELECT * FROM project_billing_requests
      WHERE status IN ('PENDING', 'FAILED') AND attempts < ?
        AND (? IS NULL OR ledger_id = ?)
      ORDER BY id ASC LIMIT ?
    `).all(
      Number(maxAttempts),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
      Number(limit)
    );
    let delivered = 0, failed = 0, rejected = 0;
    const results = [];
    for (const row of rows) {
      const cleanGuid = moduleGuid ? String(moduleGuid).trim().toLowerCase() : '';
      const hmac = signModuleDispatchHeader({
        moduleKey: 'entry.projects', moduleGuid: cleanGuid, idempotencyKey: row.idempotency_key,
      });
      const envelope = signCrossModuleEnvelope({
        producerModule: 'entry.projects', producerGuid: cleanGuid,
        recipientModule: 'entry.books.ar', capability: 'receivables:wip_invoice:create',
        idempotencyKey: row.idempotency_key,
        tenantErpGuid: String(tenantErpGuid || row.entity_id || 'default').trim().toLowerCase(),
        ledgerId: Number(row.ledger_id), transport: 'async',
      });
      try {
        const resp = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
            'Idempotency-Key': row.idempotency_key,
            'X-Entry-Module-Auth': hmac,
            [CROSS_MODULE_ENVELOPE_HEADER]: envelope,
            'X-Entity-Id': row.entity_id || 'default',
            ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
          },
          body: row.payload_json,
        });
        let body = null;
        try { body = await resp.json(); } catch { body = null; }
        const documentId = row.request_kind === 'CREDIT_NOTE'
          ? Number(body?.creditMemoId)
          : Number(body?.invoiceId);
        const documentNumber = row.request_kind === 'CREDIT_NOTE'
          ? String(body?.creditMemoNumber || '').trim()
          : String(body?.invoiceNumber || '').trim();
        if (resp.ok && Number.isSafeInteger(documentId) && documentId > 0 && documentNumber) {
          withTransaction(db, () => {
            const now = utcNowIso();
            const lineCount = Number(db.prepare('SELECT COUNT(*) AS c FROM project_billing_request_lines WHERE request_id = ?').get(Number(row.id)).c);
            if (row.request_kind === 'INVOICE') {
              const updTime = db.prepare("UPDATE project_time_entries SET billing_status = 'BILLED', invoice_ref = ? WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(documentNumber, Number(row.id));
              const updExp = db.prepare("UPDATE project_billable_expenses SET billing_status = 'BILLED', invoice_ref = ? WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(documentNumber, Number(row.id));
              const updMs = db.prepare("UPDATE project_billable_milestones SET billing_status = 'BILLED', invoice_ref = ? WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(documentNumber, Number(row.id));
              const changedRows = Number(updTime.changes) + Number(updExp.changes) + Number(updMs.changes);
              if (changedRows !== lineCount) {
                throw billingError('Project billing acknowledgement could not mark every source WIP row billed exactly once.', 409, 'BILLING_SOURCE_STATE_CONFLICT');
              }
              db.prepare(`
                INSERT INTO project_job_quotes (project_id, invoiced_revenue_cents, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(project_id) DO UPDATE SET
                  invoiced_revenue_cents = invoiced_revenue_cents + excluded.invoiced_revenue_cents,
                  updated_at = excluded.updated_at
              `).run(Number(row.project_id), Number(row.total_cents), now);
            } else {
              const originalRequestId = Number(row.original_billing_request_id);
              const original = db.prepare('SELECT * FROM project_billing_requests WHERE id = ?').get(originalRequestId);
              if (!original || original.status !== 'DELIVERED') {
                throw billingError('Original billing request is not in a reversible delivered state.', 409, 'BILLING_REQUEST_NOT_REVERSIBLE');
              }
              const origLines = Number(db.prepare('SELECT COUNT(*) AS c FROM project_billing_request_lines WHERE request_id = ?').get(originalRequestId).c);
              const restTime = db.prepare("UPDATE project_time_entries SET billing_status = 'UNBILLED', invoice_ref = '', billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'BILLED'").run(originalRequestId);
              const restExp = db.prepare("UPDATE project_billable_expenses SET billing_status = 'UNBILLED', invoice_ref = '', billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'BILLED'").run(originalRequestId);
              const restMs = db.prepare("UPDATE project_billable_milestones SET billing_status = 'UNBILLED', invoice_ref = '', billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'BILLED'").run(originalRequestId);
              const restored = Number(restTime.changes) + Number(restExp.changes) + Number(restMs.changes);
              if (restored !== origLines) {
                throw billingError('Credit acknowledgement could not restore every billed source WIP row.', 409, 'BILLING_SOURCE_STATE_CONFLICT');
              }
              db.prepare("UPDATE project_billing_requests SET status = 'REVERSED', updated_at = ? WHERE id = ?").run(now, originalRequestId);
              db.prepare(`
                UPDATE project_job_quotes
                SET invoiced_revenue_cents = MAX(0, invoiced_revenue_cents - ?), updated_at = ?
                WHERE project_id = ?
              `).run(Number(original.total_cents), now, Number(original.project_id));
            }
            db.prepare(`
              UPDATE project_billing_requests
              SET status = 'DELIVERED', receivables_document_id = ?, receivables_document_number = ?,
                  receivables_status = ?, receivables_outbox_status = ?, attempts = attempts + 1,
                  last_error = '', delivered_at = ?, updated_at = ?
              WHERE id = ?
            `).run(
              documentId, documentNumber, body?.invoiceStatus || body?.approvalStatus || 'ACKNOWLEDGED',
              body?.outboxStatus || '', now, now, Number(row.id)
            );
          });
          delivered += 1;
          results.push({
            requestId: Number(row.id), requestKind: row.request_kind, status: 'DELIVERED',
            receivablesDocumentId: documentId, receivablesDocumentNumber: documentNumber,
            idempotentReplay: Boolean(body?.idempotentReplay),
          });
        } else {
          const errorObj = body?.error;
          const errMsg = String(typeof errorObj === 'object' ? (errorObj?.message || JSON.stringify(errorObj)) : (errorObj || body?.message || `HTTP ${resp.status}`)).slice(0, 1000);
          const permanent = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
          const nextStatus = permanent ? 'REJECTED' : 'FAILED';
          withTransaction(db, () => {
            if (permanent && row.request_kind === 'INVOICE') {
              db.prepare("UPDATE project_time_entries SET billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(Number(row.id));
              db.prepare("UPDATE project_billable_expenses SET billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(Number(row.id));
              db.prepare("UPDATE project_billable_milestones SET billing_request_id = NULL WHERE billing_request_id = ? AND billing_status = 'UNBILLED'").run(Number(row.id));
            }
            db.prepare('UPDATE project_billing_requests SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?')
              .run(nextStatus, errMsg, utcNowIso(), Number(row.id));
          });
          if (permanent) rejected += 1; else failed += 1;
          results.push({ requestId: Number(row.id), requestKind: row.request_kind, status: nextStatus, error: errMsg });
        }
      } catch (error) {
        const message = String(error?.message || error).slice(0, 1000);
        db.prepare('UPDATE project_billing_requests SET status = \'FAILED\', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE id = ?')
          .run(message, utcNowIso(), Number(row.id));
        failed += 1;
        results.push({ requestId: Number(row.id), requestKind: row.request_kind, status: 'FAILED', error: message });
      }
    }
    return { processed: rows.length, delivered, failed, rejected, results };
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
    const milestoneAgg = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN billing_status = 'UNBILLED' THEN amount_cents ELSE 0 END), 0) AS unbilled
      FROM project_billable_milestones WHERE project_id = ? AND approval_status = 'APPROVED'
    `).get(pid);
    const unbilledMilestoneCents = Number(milestoneAgg.unbilled || 0);
    const unbilledWipCents = Number(timeAgg.unbilledTime || 0) + unbilledExpCents + unbilledMilestoneCents;
    const actualInvoicedRevenueCents = Number(quote.invoiced_revenue_cents || 0);
    const totalRecognizedValueCents = actualInvoicedRevenueCents + unbilledWipCents;
    const netMarginCents = totalRecognizedValueCents - totalCostCents;
    const marginPct = totalRecognizedValueCents > 0 ? Number(((netMarginCents / totalRecognizedValueCents) * 100).toFixed(2)) : 0;

    return {
      projectId: pid,
      quotedRevenueCents: Number(quote.quoted_revenue_cents || 0),
      actualInvoicedRevenueCents,
      unbilledWipCents,
      unbilledMilestoneCents,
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
    recordBillableMilestone,
    approveBillableMilestone,
    billUnbilledWip,
    createBillingRequest,
    createBillingCreditNote,
    dispatchBillingRequests,
    listBillingRequests,
    getBillingRequest,
    getProjectProfitability,
  };
}
