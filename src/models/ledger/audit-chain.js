/**
 * Tamper-Evident Audit Log Hash Chaining & One-Click Auditor Export Package
 * (`src/models/ledger/audit-chain.js`).
 *
 * Adds cryptographic SHA-256 `prev_hash` + `row_hash` chaining on `audit_logs`
 * so any out-of-band SQLite tampering is mathematically detectable, and builds
 * a self-contained SHA-256 signed Auditor Export Package.
 */

import crypto from 'node:crypto';

const GENESIS_HASH = '0'.repeat(64);

export function ensureAuditChainSchema(db) {
  const cols = new Set(
    db.prepare('PRAGMA table_info(audit_logs)').all().map((c) => String(c.name))
  );
  if (!cols.has('prev_hash')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT');
  }
  if (!cols.has('row_hash')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN row_hash TEXT');
  }
  if (!cols.has('governance_mode')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN governance_mode TEXT');
  }
  if (!cols.has('sod_mode')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN sod_mode TEXT');
  }
  if (!cols.has('paired_audit_id')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN paired_audit_id INTEGER');
  }
  if (!cols.has('sod_violation_json')) {
    db.exec('ALTER TABLE audit_logs ADD COLUMN sod_violation_json TEXT');
  }
}

export function computeAuditRowHash(row, prevHash = GENESIS_HASH) {
  const payload = {
    prevHash: String(prevHash || GENESIS_HASH),
    id: Number(row.id),
    createdAt: String(row.created_at || ''),
    actorId: row.actor_id ?? null,
    actorUsername: String(row.actor_username || ''),
    action: String(row.action || ''),
    targetType: String(row.target_type || ''),
    targetId: row.target_id === null || row.target_id === undefined ? '' : String(row.target_id),
    details: String(row.details_json ?? row.details ?? ''),
  };
  if (row.governance_mode || row.sod_mode) {
    payload.governanceMode = String(row.governance_mode || '');
    payload.sodMode = String(row.sod_mode || '');
  }
  if (row.paired_audit_id !== null && row.paired_audit_id !== undefined) {
    payload.pairedAuditId = Number(row.paired_audit_id);
  }
  if (row.sod_violation_json) {
    payload.sodViolationJson = String(row.sod_violation_json);
  }
  const canonical = JSON.stringify(payload);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Seal any unsealed rows in `audit_logs` in ascending ID order.
 */
export function sealAuditLogChain(db) {
  ensureAuditChainSchema(db);
  const rows = db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
  let prevHash = GENESIS_HASH;
  let sealedCount = 0;

  const upd = db.prepare('UPDATE audit_logs SET prev_hash = ?, row_hash = ? WHERE id = ?');
  for (const row of rows) {
    if (row.row_hash && row.prev_hash) {
      prevHash = row.row_hash;
      continue;
    }
    const rowHash = computeAuditRowHash(row, prevHash);
    upd.run(prevHash, rowHash, row.id);
    prevHash = rowHash;
    sealedCount += 1;
  }

  return {
    totalRows: rows.length,
    newlySealedCount: sealedCount,
    headHash: prevHash,
  };
}

/**
 * Verify the entire `audit_logs` hash chain from row 1 to head.
 */
export function verifyAuditLogChain(db) {
  ensureAuditChainSchema(db);
  const rows = db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
  let expectedPrev = GENESIS_HASH;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row.row_hash || !row.prev_hash) {
      return {
        valid: false,
        checkedCount: i,
        totalRows: rows.length,
        brokenAtId: Number(row.id),
        reason: `Audit row #${row.id} is unsealed (missing hash chain fields).`,
      };
    }
    if (row.prev_hash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: i,
        totalRows: rows.length,
        brokenAtId: Number(row.id),
        reason: `Audit row #${row.id} prev_hash mismatch (possible deletion or reordering).`,
      };
    }
    const recomputed = computeAuditRowHash(row, expectedPrev);
    if (recomputed !== row.row_hash) {
      return {
        valid: false,
        checkedCount: i,
        totalRows: rows.length,
        brokenAtId: Number(row.id),
        reason: `Audit row #${row.id} row_hash mismatch (out-of-band content tampering detected).`,
      };
    }
    expectedPrev = row.row_hash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    totalRows: rows.length,
    brokenAtId: null,
    headHash: expectedPrev,
  };
}

/**
 * Build a complete, SHA-256 signed Auditor Export Package (Chart of Accounts,
 * Trial Balance, Income Statement, Balance Sheet, General Ledger entries, and
 * hash-chained Audit Log verification proof).
 */
export function buildAuditorExportBundle(
  db,
  ledger,
  reports,
  ledgerId = 1,
  { asOfDate = new Date().toISOString().slice(0, 10), fromDate = null, toDate = null } = {}
) {
  sealAuditLogChain(db);
  const auditProof = verifyAuditLogChain(db);
  const active = ledger.resolveLedger(ledgerId);
  const accounts = ledger.listAccounts(active.id);
  const trialBalance = reports.getTrialBalance(active.id, { asOfDate });
  const balanceSheet = reports.getBalanceSheet(active.id, { asOfDate });
  const incomeStatement = reports.getIncomeStatement(active.id, {
    startDate: fromDate || `${asOfDate.slice(0, 4)}-01-01`,
    endDate: toDate || asOfDate,
  });
  const journalEntries = db
    .prepare('SELECT * FROM journal_entries WHERE ledger_id = ? ORDER BY entry_date ASC, id ASC')
    .all(active.id);
  const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
  const sodViolationEntries = [];
  for (const row of auditLogs) {
    if (!row.sod_violation_json) continue;
    try {
      const parsed = JSON.parse(row.sod_violation_json);
      sodViolationEntries.push({
        auditLogId: Number(row.id),
        pairedAuditId: row.paired_audit_id !== null && row.paired_audit_id !== undefined ? Number(row.paired_audit_id) : null,
        createdAt: row.created_at,
        actorUsername: row.actor_username,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        ...parsed,
      });
    } catch {
      // ignore malformed JSON
    }
  }

  const bundle = {
    generatedAt: new Date().toISOString(),
    ledger: { id: active.id, name: active.name, currency: active.currency || 'AUD' },
    asOfDate,
    auditChainVerification: auditProof,
    sodViolations: {
      total: sodViolationEntries.length,
      legitimateAllowances: sodViolationEntries.filter((e) => e.legitimateAllowance === true),
      deliberateOverrides: sodViolationEntries.filter((e) => e.allowanceReason === 'DELIBERATE_SOD_DISABLED'),
      blockedAttempts: sodViolationEntries.filter((e) => e.blocked === true),
    },
    chartOfAccounts: accounts,
    trialBalance,
    balanceSheet,
    incomeStatement,
    journalEntryCount: journalEntries.length,
    journalEntries,
    auditLogCount: auditLogs.length,
    auditLogs,
  };

  const bundleHash = crypto.createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
  return {
    ...bundle,
    bundleHash,
  };
}
