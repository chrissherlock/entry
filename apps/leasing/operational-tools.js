/**
 * ERP.Leasing Phase 6 Operational Tools, Book-to-Tax (DTA/DTL) Workpaper,
 * Batch Period-End Runner, Exemption Wizard, Invoice Verification,
 * Bulk Portfolio Import & Document Vault (`apps/leasing/operational-tools.js`).
 */

import { HttpError } from '../../packages/shared-runtime/index.js';

import crypto from 'node:crypto';
export function ensurePhase6Schema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lease_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL,
      modification_id INTEGER,
      doc_type TEXT NOT NULL DEFAULT 'SIGNED_LEASE',
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/pdf',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT 'system',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (contract_id) REFERENCES lease_contracts(id)
    );
    CREATE INDEX IF NOT EXISTS idx_lease_documents_contract
      ON lease_documents(contract_id, id DESC);
  `);
}

/**
 * §6.1.B — Book-to-Tax (DTA/DTL) Workpaper & Sub-Ledger to GL Tie-Out.
 * Compares AASB 16 accounting expense (interest + RoU depreciation) against
 * ITAA 1997 deductible cash rent over [fromDate, toDate].
 */
export function computeGlAndTaxWorkpaper(
  db,
  enterprise,
  {
    fromDate = `${new Date().toISOString().slice(0, 4)}-07-01`,
    toDate = new Date().toISOString().slice(0, 10),
    taxRate = 0.30,
    entityId = null,
    ledgerId = null,
  } = {}
) {
  const start = String(fromDate).slice(0, 10);
  const end = String(toDate).slice(0, 10);
  const rate = Number(taxRate);

  const clauses = ['s.is_active = 1', 's.period_date BETWEEN ? AND ?'];
  const params = [start, end];
  if (entityId) {
    clauses.push('c.entity_id = ?');
    params.push(String(entityId));
  }
  if (ledgerId !== null && ledgerId !== undefined && ledgerId !== '') {
    clauses.push('c.ledger_id = ?');
    params.push(Number(ledgerId));
  }

  const rows = db
    .prepare(
      `SELECT c.id AS contract_id, c.contract_number, c.title,
              COALESCE(SUM(s.interest_expense_cents), 0) AS interest_cents,
              COALESCE(SUM(s.rou_amortization_cents), 0) AS depr_cents,
              COALESCE(SUM(s.lease_payment_cents), 0) AS cash_rent_cents
       FROM lease_accounting_schedules s
       JOIN lease_contracts c ON c.id = s.contract_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY c.id, c.contract_number, c.title
       ORDER BY c.id ASC`
    )
    .all(...params);

  let totalAccountingExpenseCents = 0;
  let totalTaxDeductibleRentCents = 0;

  const contracts = rows.map((r) => {
    const interestCents = Number(r.interest_cents || 0);
    const rouDepreciationCents = Number(r.depr_cents || 0);
    const accountingExpenseCents = interestCents + rouDepreciationCents;
    const taxDeductibleRentCents = Number(r.cash_rent_cents || 0);
    // AASB 16 front-loaded expense > cash rent => deductible temporary difference => Deferred Tax Asset (DTA)
    const temporaryDifferenceCents = accountingExpenseCents - taxDeductibleRentCents;
    const dtaCents = temporaryDifferenceCents > 0 ? Math.round(temporaryDifferenceCents * rate) : 0;
    const dtlCents = temporaryDifferenceCents < 0 ? Math.round(Math.abs(temporaryDifferenceCents) * rate) : 0;

    totalAccountingExpenseCents += accountingExpenseCents;
    totalTaxDeductibleRentCents += taxDeductibleRentCents;

    return {
      contractId: Number(r.contract_id),
      contractNumber: r.contract_number,
      title: r.title,
      interestCents,
      rouDepreciationCents,
      accountingExpenseCents,
      taxDeductibleRentCents,
      temporaryDifferenceCents,
      dtaCents,
      dtlCents,
    };
  });

  const netTemporaryDifferenceCents = totalAccountingExpenseCents - totalTaxDeductibleRentCents;
  const netDtaCents = netTemporaryDifferenceCents > 0 ? Math.round(netTemporaryDifferenceCents * rate) : 0;
  const netDtlCents = netTemporaryDifferenceCents < 0 ? Math.round(Math.abs(netTemporaryDifferenceCents) * rate) : 0;

  const glControlBalances = enterprise.getControlBalances({ asOfDate: end, entityId, ledgerId });

  return {
    fromDate: start,
    toDate: end,
    taxRate: rate,
    glControlBalances,
    bookToTaxWorkpaper: {
      contractCount: contracts.length,
      totalAccountingExpenseCents,
      totalTaxDeductibleRentCents,
      netTemporaryDifferenceCents,
      netDtaCents,
      netDtlCents,
      contracts,
    },
  };
}

/**
 * §6.2 — Batch Period-End Runner (Dry-Run or Commit).
 * Aggregates monthly interest + RoU depreciation for `periodMonth` (`YYYY-MM`)
 * and optionally triggers Current/Non-Current reclassification.
 */
export function runLeasePeriodEndBatch(
  db,
  enterprise,
  {
    periodDate = new Date().toISOString().slice(0, 10),
    dryRun = true,
    includeReclassification = true,
    entityId = null,
    ledgerId = null,
  } = {},
  actorCtx = {}
) {
  const cleanDate = String(periodDate).slice(0, 10);
  const ym = cleanDate.slice(0, 7);

  const clauses = ["c.status IN ('active', 'accepted', 'modified')", 's.is_active = 1', 'substr(s.period_date, 1, 7) = ?'];
  const params = [ym];
  if (entityId) {
    clauses.push('c.entity_id = ?');
    params.push(String(entityId));
  }
  if (ledgerId !== null && ledgerId !== undefined && ledgerId !== '') {
    clauses.push('c.ledger_id = ?');
    params.push(Number(ledgerId));
  }

  const periodRows = db
    .prepare(
      `SELECT c.id AS contract_id, c.contract_number, c.title,
              s.period_no, s.period_date,
              s.interest_expense_cents AS interest_cents,
              (s.lease_payment_cents - s.interest_expense_cents) AS principal_cents,
              s.rou_amortization_cents AS rou_depreciation_cents,
              s.lease_payment_cents AS payment_cents
       FROM lease_accounting_schedules s
       JOIN lease_contracts c ON c.id = s.contract_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY c.id ASC`
    )
    .all(...params);

  const totalInterestCents = periodRows.reduce((s, r) => s + Number(r.interest_cents || 0), 0);
  const totalRouDepreciationCents = periodRows.reduce((s, r) => s + Number(r.rou_depreciation_cents || 0), 0);
  const totalPrincipalCents = periodRows.reduce((s, r) => s + Number(r.principal_cents || 0), 0);
  const totalPaymentCents = periodRows.reduce((s, r) => s + Number(r.payment_cents || 0), 0);

  let reclassification = null;
  if (!dryRun && includeReclassification) {
    reclassification = enterprise.reclassifyLeaseLiabilities({ asOfDate: cleanDate, entityId, ledgerId }, actorCtx);
  }

  return {
    periodDate: cleanDate,
    periodMonth: ym,
    dryRun: Boolean(dryRun),
    contractCount: periodRows.length,
    totals: {
      totalInterestCents,
      totalRouDepreciationCents,
      totalPrincipalCents,
      totalPaymentCents,
    },
    entries: periodRows.map((r) => ({
      contractId: Number(r.contract_id),
      contractNumber: r.contract_number,
      title: r.title,
      periodNo: Number(r.period_no),
      periodDate: r.period_date,
      interestCents: Number(r.interest_cents || 0),
      rouDepreciationCents: Number(r.rou_depreciation_cents || 0),
      principalCents: Number(r.principal_cents || 0),
      paymentCents: Number(r.payment_cents || 0),
    })),
    reclassification,
  };
}

/**
 * §6.2 — Guided Lease Classification & Exemption Wizard (AASB 16.5-8).
 * Blocks vehicles, buildings, and long-term equipment from invalid exemptions.
 */
export function evaluateLeaseExemptionWizard({
  termMonths = 12,
  hasPurchaseOption = false,
  underlyingAssetNewValueCents = 0,
  assetCategory = 'OFFICE_EQUIPMENT',
  lowValueThresholdCents = 750_000, // ~USD $5,000 / AUD $7,500 when new
} = {}) {
  const term = Number(termMonths || 0);
  const cat = String(assetCategory || 'OFFICE_EQUIPMENT').toUpperCase();
  const disallowedLowValueCategories = new Set(['VEHICLE', 'PROPERTY', 'BUILDING', 'WAREHOUSE', 'HEAVY_MACHINERY']);

  const shortTermEligible = term > 0 && term <= 12 && !hasPurchaseOption;
  const lowValueEligible =
    !disallowedLowValueCategories.has(cat) &&
    Number(underlyingAssetNewValueCents || 0) > 0 &&
    Number(underlyingAssetNewValueCents) <= Number(lowValueThresholdCents);

  const reasons = [];
  if (term > 12) reasons.push(`Term (${term} months) exceeds 12-month short-term exemption limit.`);
  if (hasPurchaseOption) reasons.push('Contract contains a purchase option, disqualifying short-term exemption (AASB 16.A).');
  if (disallowedLowValueCategories.has(cat)) {
    reasons.push(`Asset category "${cat}" is ineligible for the AASB 16.B5 low-value asset exemption.`);
  } else if (Number(underlyingAssetNewValueCents || 0) > Number(lowValueThresholdCents)) {
    reasons.push('Underlying asset value when new exceeds the low-value threshold.');
  }

  return {
    shortTermEligible,
    lowValueEligible,
    exemptFromBalanceSheet: shortTermEligible || lowValueEligible,
    recommendedTreatment:
      shortTermEligible
        ? 'SHORT_TERM_EXPENSE'
        : lowValueEligible
          ? 'LOW_VALUE_EXPENSE'
          : 'ON_BALANCE_SHEET_ROU',
    reasons,
  };
}

/**
 * §6.2 — Invoice vs. Contract Verification Tool.
 * Compares an incoming lessor bill against the contract's scheduled base rent.
 */
export function verifyLessorInvoice(
  db,
  { contractId, invoiceDate, invoicedAmountCents, toleranceCents = 100 } = {}
) {
  const cid = Number(contractId);
  const invAmt = Math.round(Number(invoicedAmountCents || 0));
  const contract = db.prepare('SELECT * FROM lease_contracts WHERE id = ?').get(cid);
  if (!contract) throw new HttpError(`Lease contract #${cid} not found.`, 404);

  const ym = String(invoiceDate || new Date().toISOString().slice(0, 10)).slice(0, 7);
  const schedRow = db
    .prepare(
      `SELECT lease_payment_cents AS payment_cents, period_date FROM lease_accounting_schedules
       WHERE contract_id = ? AND is_active = 1 AND substr(period_date, 1, 7) = ?
       LIMIT 1`
    )
    .get(cid, ym);

  const expectedCents = schedRow
    ? Number(schedRow.payment_cents)
    : Number(contract.periodic_payment_cents || 0);
  const varianceCents = invAmt - expectedCents;
  const absVar = Math.abs(varianceCents);

  return {
    contractId: cid,
    contractNumber: contract.contract_number,
    invoiceDate: String(invoiceDate || '').slice(0, 10),
    expectedCents,
    invoicedAmountCents: invAmt,
    varianceCents,
    toleranceCents: Number(toleranceCents),
    status:
      absVar <= Number(toleranceCents)
        ? 'MATCHED'
        : varianceCents > 0
          ? 'OVERBILLED_OR_NON_LEASE_CHARGE'
          : 'UNDERBILLED',
  };
}

/**
 * §6.2 — Bulk Contract Migration / Import Tool.
 */
export function bulkImportLeaseContracts(leasingService, rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new HttpError('Provide a non-empty array of lease contract rows to import.', 400);
  }
  const imported = [];
  const errors = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    try {
      const created = leasingService.createContract({
        contractNumber: r.contractNumber || `IMP-${Date.now()}-${i + 1}`,
        title: r.title,
        role: r.role || 'LESSEE',
        leaseType: r.leaseType || 'finance',
        counterpartyName: r.counterpartyName || '',
        primaryStartDate: r.primaryStartDate || r.startDate,
        maturityDate: r.maturityDate || r.endDate,
        periodicPaymentCents: r.periodicPaymentCents ?? r.monthlyPaymentCents ?? 0,
        annualRateBps: r.annualRateBps ?? 600,
      });
      imported.push({ rowIndex: i, id: created.id, contractNumber: created.contractNumber, title: created.title });
    } catch (err) {
      errors.push({ rowIndex: i, title: r?.title || '', error: err.message });
    }
  }
  return {
    totalRows: rows.length,
    importedCount: imported.length,
    errorCount: errors.length,
    imported,
    errors,
  };
}

/**
 * §6.2 — Contract Document Vault (immutable SHA-256 evidence records).
 */
export function attachLeaseDocument(
  db,
  contractId,
  {
    modificationId = null,
    docType = 'SIGNED_LEASE',
    filename,
    mimeType = 'application/pdf',
    contentBase64 = '',
    sha256Hash = null,
    sizeBytes = 0,
    uploadedBy = 'system',
    notes = '',
  } = {}
) {
  ensurePhase6Schema(db);
  const cid = Number(contractId);
  const contract = db.prepare('SELECT id FROM lease_contracts WHERE id = ?').get(cid);
  if (!contract) throw new HttpError(`Lease contract #${cid} not found.`, 404);
  const cleanName = String(filename || '').trim();
  if (!cleanName) throw new HttpError('filename is required.', 400);

  let digest = sha256Hash ? String(sha256Hash).trim() : '';
  let byteLen = Number(sizeBytes || 0);
  if (!digest) {
    const buf = Buffer.from(String(contentBase64 || cleanName), 'utf8');
    digest = crypto.createHash('sha256').update(buf).digest('hex');
    if (!byteLen) byteLen = buf.length;
  }

  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO lease_documents
        (contract_id, modification_id, doc_type, filename, mime_type, size_bytes, sha256_hash, uploaded_by, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cid,
      modificationId ? Number(modificationId) : null,
      String(docType || 'SIGNED_LEASE').toUpperCase(),
      cleanName,
      String(mimeType || 'application/pdf'),
      byteLen,
      digest,
      String(uploadedBy || 'system'),
      String(notes || ''),
      now
    );

  return {
    id: Number(res.lastInsertRowid),
    contractId: cid,
    modificationId: modificationId ? Number(modificationId) : null,
    docType: String(docType || 'SIGNED_LEASE').toUpperCase(),
    filename: cleanName,
    mimeType: String(mimeType || 'application/pdf'),
    sizeBytes: byteLen,
    sha256Hash: digest,
    uploadedBy: String(uploadedBy || 'system'),
    notes: String(notes || ''),
    createdAt: now,
  };
}

export function listLeaseDocuments(db, contractId) {
  ensurePhase6Schema(db);
  return db
    .prepare('SELECT * FROM lease_documents WHERE contract_id = ? ORDER BY id DESC')
    .all(Number(contractId))
    .map((r) => ({
      id: Number(r.id),
      contractId: Number(r.contract_id),
      modificationId: r.modification_id ? Number(r.modification_id) : null,
      docType: r.doc_type,
      filename: r.filename,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes),
      sha256Hash: r.sha256_hash,
      uploadedBy: r.uploaded_by,
      notes: r.notes,
      createdAt: r.created_at,
    }));
}
