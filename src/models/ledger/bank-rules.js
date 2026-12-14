/**
 * Bank Categorization Rules Engine & Automatic Inter-Account Transfer Pairing
 * (`src/models/ledger/bank-rules.js`).
 *
 * Maps imported bank narration patterns to default GL Account, Merchant, Tax Code,
 * and Tracking Dimensions (Department / Project / Location), and automatically pairs
 * equal-and-opposite inter-account transfers (e.g. credit-card repayments, offset sweeps)
 * so cash movements are never double-counted as income or expense.
 */

import { utcNowIso } from './db.js';
import { LedgerError } from './ledger.js';

const VALID_MATCH_TYPES = new Set(['contains', 'starts_with', 'regex']);
const VALID_DIRECTIONS = new Set(['any', 'debit', 'credit']);

export function ensureBankRulesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_categorization_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      pattern TEXT NOT NULL,
      match_type TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'starts_with', 'regex')),
      direction TEXT NOT NULL DEFAULT 'any' CHECK (direction IN ('any', 'debit', 'credit')),
      min_amount_cents INTEGER,
      max_amount_cents INTEGER,
      target_account_id INTEGER NOT NULL,
      merchant_name TEXT,
      tax_code_id INTEGER,
      department_id INTEGER,
      project_id INTEGER,
      location_id INTEGER,
      priority INTEGER NOT NULL DEFAULT 100,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (target_account_id) REFERENCES accounts(id)
    );
    CREATE INDEX IF NOT EXISTS idx_bank_rules_ledger_priority
      ON bank_categorization_rules(ledger_id, is_active, priority, id);
  `);
}

function mapRuleRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    ledgerId: Number(r.ledger_id),
    name: r.name,
    pattern: r.pattern,
    matchType: r.match_type,
    direction: r.direction,
    minAmountCents: r.min_amount_cents === null || r.min_amount_cents === undefined ? null : Number(r.min_amount_cents),
    maxAmountCents: r.max_amount_cents === null || r.max_amount_cents === undefined ? null : Number(r.max_amount_cents),
    targetAccountId: Number(r.target_account_id),
    targetAccountCode: r.target_account_code || null,
    targetAccountName: r.target_account_name || null,
    merchantName: r.merchant_name || null,
    taxCodeId: r.tax_code_id ? Number(r.tax_code_id) : null,
    departmentId: r.department_id ? Number(r.department_id) : null,
    projectId: r.project_id ? Number(r.project_id) : null,
    locationId: r.location_id ? Number(r.location_id) : null,
    priority: Number(r.priority),
    isActive: Boolean(r.is_active),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function validateRuleInput(db, ledgerId, input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.name !== undefined) {
    const name = String(input.name || '').trim();
    if (!name) throw new LedgerError('Rule name is required.', 400);
    out.name = name;
  }
  if (!partial || input.pattern !== undefined) {
    const pattern = String(input.pattern || '').trim();
    if (!pattern) throw new LedgerError('Narration match pattern is required.', 400);
    out.pattern = pattern;
  }
  if (!partial || input.matchType !== undefined) {
    const matchType = String(input.matchType || 'contains').trim().toLowerCase();
    if (!VALID_MATCH_TYPES.has(matchType)) {
      throw new LedgerError(`Invalid matchType "${matchType}". Use contains, starts_with, or regex.`, 400);
    }
    out.matchType = matchType;
  }
  if ((out.matchType === 'regex' || (!partial && out.matchType === 'regex')) && out.pattern) {
    try {
      // eslint-disable-next-line no-new
      new RegExp(out.pattern, 'i');
    } catch {
      throw new LedgerError(`Invalid regular expression pattern "${out.pattern}".`, 400);
    }
  }
  if (!partial || input.direction !== undefined) {
    const direction = String(input.direction || 'any').trim().toLowerCase();
    if (!VALID_DIRECTIONS.has(direction)) {
      throw new LedgerError(`Invalid direction "${direction}". Use any, debit, or credit.`, 400);
    }
    out.direction = direction;
  }
  if (!partial || input.targetAccountId !== undefined) {
    const targetAccountId = Number(input.targetAccountId);
    if (!Number.isInteger(targetAccountId) || targetAccountId <= 0) {
      throw new LedgerError('A valid targetAccountId is required.', 400);
    }
    const acc = db.prepare('SELECT id, is_active FROM accounts WHERE id = ? AND ledger_id = ?').get(targetAccountId, ledgerId);
    if (!acc) throw new LedgerError(`Target account #${targetAccountId} not found in ledger.`, 404);
    if (acc.is_active === 0) throw new LedgerError('Target account is inactive.', 400);
    out.targetAccountId = targetAccountId;
  }
  if (input.minAmountCents !== undefined) {
    out.minAmountCents = input.minAmountCents === null || input.minAmountCents === '' ? null : Math.abs(Math.round(Number(input.minAmountCents)));
  }
  if (input.maxAmountCents !== undefined) {
    out.maxAmountCents = input.maxAmountCents === null || input.maxAmountCents === '' ? null : Math.abs(Math.round(Number(input.maxAmountCents)));
  }
  if (input.merchantName !== undefined) {
    out.merchantName = String(input.merchantName || '').trim() || null;
  }
  if (input.taxCodeId !== undefined) {
    out.taxCodeId = input.taxCodeId ? Number(input.taxCodeId) : null;
  }
  if (input.departmentId !== undefined) {
    out.departmentId = input.departmentId ? Number(input.departmentId) : null;
  }
  if (input.projectId !== undefined) {
    out.projectId = input.projectId ? Number(input.projectId) : null;
  }
  if (input.locationId !== undefined) {
    out.locationId = input.locationId ? Number(input.locationId) : null;
  }
  if (!partial || input.priority !== undefined) {
    const prio = input.priority === undefined || input.priority === '' ? 100 : Math.round(Number(input.priority));
    out.priority = Number.isFinite(prio) ? prio : 100;
  }
  if (input.isActive !== undefined) {
    out.isActive = input.isActive ? 1 : 0;
  }
  return out;
}

export function listBankRules(db, ledgerId = 1) {
  ensureBankRulesSchema(db);
  const rows = db
    .prepare(
      `SELECT r.*, a.code AS target_account_code, a.name AS target_account_name
       FROM bank_categorization_rules r
       LEFT JOIN accounts a ON a.id = r.target_account_id
       WHERE r.ledger_id = ?
       ORDER BY r.priority ASC, r.id ASC`
    )
    .all(Number(ledgerId));
  return rows.map(mapRuleRow);
}

export function createBankRule(db, ledgerId = 1, input = {}) {
  ensureBankRulesSchema(db);
  const v = validateRuleInput(db, Number(ledgerId), input);
  const now = utcNowIso();
  const res = db
    .prepare(
      `INSERT INTO bank_categorization_rules
        (ledger_id, name, pattern, match_type, direction, min_amount_cents, max_amount_cents,
         target_account_id, merchant_name, tax_code_id, department_id, project_id, location_id,
         priority, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(ledgerId),
      v.name,
      v.pattern,
      v.matchType,
      v.direction,
      v.minAmountCents ?? null,
      v.maxAmountCents ?? null,
      v.targetAccountId,
      v.merchantName ?? null,
      v.taxCodeId ?? null,
      v.departmentId ?? null,
      v.projectId ?? null,
      v.locationId ?? null,
      v.priority,
      v.isActive === undefined ? 1 : v.isActive,
      now,
      now
    );
  const row = db
    .prepare(
      `SELECT r.*, a.code AS target_account_code, a.name AS target_account_name
       FROM bank_categorization_rules r
       LEFT JOIN accounts a ON a.id = r.target_account_id
       WHERE r.id = ?`
    )
    .get(Number(res.lastInsertRowid));
  return mapRuleRow(row);
}

export function updateBankRule(db, ledgerId = 1, ruleId, input = {}) {
  ensureBankRulesSchema(db);
  const existing = db
    .prepare('SELECT * FROM bank_categorization_rules WHERE id = ? AND ledger_id = ?')
    .get(Number(ruleId), Number(ledgerId));
  if (!existing) throw new LedgerError(`Bank rule #${ruleId} not found.`, 404);

  const merged = {
    name: input.name !== undefined ? input.name : existing.name,
    pattern: input.pattern !== undefined ? input.pattern : existing.pattern,
    matchType: input.matchType !== undefined ? input.matchType : existing.match_type,
    direction: input.direction !== undefined ? input.direction : existing.direction,
    targetAccountId: input.targetAccountId !== undefined ? input.targetAccountId : existing.target_account_id,
    minAmountCents: input.minAmountCents !== undefined ? input.minAmountCents : existing.min_amount_cents,
    maxAmountCents: input.maxAmountCents !== undefined ? input.maxAmountCents : existing.max_amount_cents,
    merchantName: input.merchantName !== undefined ? input.merchantName : existing.merchant_name,
    taxCodeId: input.taxCodeId !== undefined ? input.taxCodeId : existing.tax_code_id,
    departmentId: input.departmentId !== undefined ? input.departmentId : existing.department_id,
    projectId: input.projectId !== undefined ? input.projectId : existing.project_id,
    locationId: input.locationId !== undefined ? input.locationId : existing.location_id,
    priority: input.priority !== undefined ? input.priority : existing.priority,
    isActive: input.isActive !== undefined ? input.isActive : Boolean(existing.is_active),
  };
  const v = validateRuleInput(db, Number(ledgerId), merged);
  const now = utcNowIso();
  db.prepare(
    `UPDATE bank_categorization_rules
     SET name = ?, pattern = ?, match_type = ?, direction = ?, min_amount_cents = ?, max_amount_cents = ?,
         target_account_id = ?, merchant_name = ?, tax_code_id = ?, department_id = ?, project_id = ?, location_id = ?,
         priority = ?, is_active = ?, updated_at = ?
     WHERE id = ? AND ledger_id = ?`
  ).run(
    v.name,
    v.pattern,
    v.matchType,
    v.direction,
    v.minAmountCents ?? null,
    v.maxAmountCents ?? null,
    v.targetAccountId,
    v.merchantName ?? null,
    v.taxCodeId ?? null,
    v.departmentId ?? null,
    v.projectId ?? null,
    v.locationId ?? null,
    v.priority,
    v.isActive,
    now,
    Number(ruleId),
    Number(ledgerId)
  );
  const row = db
    .prepare(
      `SELECT r.*, a.code AS target_account_code, a.name AS target_account_name
       FROM bank_categorization_rules r
       LEFT JOIN accounts a ON a.id = r.target_account_id
       WHERE r.id = ?`
    )
    .get(Number(ruleId));
  return mapRuleRow(row);
}

export function deleteBankRule(db, ledgerId = 1, ruleId) {
  ensureBankRulesSchema(db);
  const res = db
    .prepare('DELETE FROM bank_categorization_rules WHERE id = ? AND ledger_id = ?')
    .run(Number(ruleId), Number(ledgerId));
  if (res.changes === 0) throw new LedgerError(`Bank rule #${ruleId} not found.`, 404);
  return { deleted: true, id: Number(ruleId) };
}

/**
 * Pure rule matcher: returns the first active rule matching a statement line.
 * Convention: signedAmountCents < 0 => outflow ('credit' on bank asset / 'debit' expense),
 * signedAmountCents > 0 => inflow ('debit' on bank asset / 'credit' income).
 * Callers can also explicitly pass `direction: 'debit' | 'credit'`.
 */
export function matchBankRule(rules = [], line = {}) {
  const narration = String(line.description || line.narration || '').trim();
  const narrationLower = narration.toLowerCase();
  const signedCents = Math.round(Number(line.amountCents ?? line.signedAmountCents ?? 0));
  const absCents = Math.abs(signedCents);
  const lineDir = line.direction
    ? String(line.direction).toLowerCase()
    : signedCents < 0
      ? 'debit'
      : 'credit';

  const ordered = [...rules]
    .filter((r) => r && r.isActive !== false)
    .sort((a, b) => Number(a.priority ?? 100) - Number(b.priority ?? 100) || Number(a.id ?? 0) - Number(b.id ?? 0));

  for (const rule of ordered) {
    if (rule.direction && rule.direction !== 'any' && rule.direction !== lineDir) continue;
    if (rule.minAmountCents !== null && rule.minAmountCents !== undefined && absCents < Number(rule.minAmountCents)) continue;
    if (rule.maxAmountCents !== null && rule.maxAmountCents !== undefined && absCents > Number(rule.maxAmountCents)) continue;

    const pat = String(rule.pattern || '').trim();
    if (!pat) continue;
    let matched = false;
    if (rule.matchType === 'starts_with') {
      matched = narrationLower.startsWith(pat.toLowerCase());
    } else if (rule.matchType === 'regex') {
      try {
        matched = new RegExp(pat, 'i').test(narration);
      } catch {
        matched = false;
      }
    } else {
      matched = narrationLower.includes(pat.toLowerCase());
    }
    if (matched) return rule;
  }
  return null;
}

function daysBetweenIso(d1, d2) {
  const t1 = Date.parse(`${String(d1 || '').slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${String(d2 || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return Infinity;
  return Math.abs(Math.round((t1 - t2) / (1000 * 60 * 60 * 24)));
}

/**
 * Automatically detect inter-account transfers (e.g., credit-card repayments, offset sweeps)
 * by matching equal-and-opposite amounts on OTHER asset/liability accounts within ±windowDays.
 */
export function detectInterAccountTransfers(
  db,
  ledgerId = 1,
  sourceAccountId,
  statementLines = [],
  { windowDays = 3 } = {}
) {
  const srcId = Number(sourceAccountId);
  if (!statementLines.length) return [];

  // Pull candidate posted journal lines on OTHER asset/liability accounts in this ledger
  const candidates = db
    .prepare(
      `SELECT je.id AS journal_entry_id, je.entry_date, je.description,
              jl.id AS journal_line_id, jl.account_id, jl.debit_cents, jl.credit_cents,
              a.code AS account_code, a.name AS account_name, a.type AS account_type
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NULL
         AND COALESCE(je.approval_status, 'approved') != 'pending'
         AND jl.account_id != ?
         AND a.type IN ('asset', 'liability')
       ORDER BY je.entry_date DESC, je.id DESC
       LIMIT 2000`
    )
    .all(Number(ledgerId), srcId);

  const usedLineIds = new Set();

  return statementLines.map((line) => {
    const signedCents = Math.round(Number(line.amountCents ?? line.signedAmountCents ?? 0));
    const absCents = Math.abs(signedCents);
    const txDate = String(line.date || line.txDate || '').slice(0, 10);
    if (absCents === 0 || !txDate) {
      return { isTransferCandidate: false, transferMatch: null };
    }

    // Bank outflow (signedCents < 0) means money left this bank account -> counterpart account was DEBITED
    // Bank inflow (signedCents > 0) means money entered this bank account -> counterpart account was CREDITED
    const expectCounterpartDebit = signedCents < 0;

    let best = null;
    let bestDiff = Infinity;
    for (const c of candidates) {
      if (usedLineIds.has(c.journal_line_id)) continue;
      const amtMatch = expectCounterpartDebit
        ? Number(c.debit_cents) === absCents
        : Number(c.credit_cents) === absCents;
      if (!amtMatch) continue;
      const diff = daysBetweenIso(txDate, c.entry_date);
      if (diff <= windowDays && diff < bestDiff) {
        best = c;
        bestDiff = diff;
      }
    }

    if (best) {
      usedLineIds.add(best.journal_line_id);
      return {
        isTransferCandidate: true,
        transferMatch: {
          journalEntryId: Number(best.journal_entry_id),
          journalLineId: Number(best.journal_line_id),
          counterpartAccountId: Number(best.account_id),
          counterpartAccountCode: best.account_code,
          counterpartAccountName: best.account_name,
          entryDate: String(best.entry_date).slice(0, 10),
          description: best.description,
          dateDiffDays: bestDiff,
        },
      };
    }

    return { isTransferCandidate: false, transferMatch: null };
  });
}

/**
 * Categorize imported bank statement lines:
 * 1. Inter-account transfer pairing takes precedence (prevents double-counting sweeps/repayments).
 * 2. Otherwise applies highest-priority matching bank categorization rule.
 */
export function categorizeStatementLines(
  db,
  ledgerId = 1,
  sourceAccountId,
  statementLines = [],
  { windowDays = 3 } = {}
) {
  const rules = listBankRules(db, ledgerId);
  const transfers = detectInterAccountTransfers(db, ledgerId, sourceAccountId, statementLines, { windowDays });

  let transferCandidateCount = 0;
  let categorizedCount = 0;
  let uncategorizedCount = 0;

  const lines = statementLines.map((line, idx) => {
    const tr = transfers[idx] || { isTransferCandidate: false, transferMatch: null };
    if (tr.isTransferCandidate) {
      transferCandidateCount += 1;
      return {
        ...line,
        classification: 'TRANSFER',
        isTransferCandidate: true,
        transferMatch: tr.transferMatch,
        matchedRule: null,
        suggestedAccountId: tr.transferMatch.counterpartAccountId,
        suggestedAccountCode: tr.transferMatch.counterpartAccountCode,
        suggestedAccountName: tr.transferMatch.counterpartAccountName,
      };
    }
    const rule = matchBankRule(rules, line);
    if (rule) {
      categorizedCount += 1;
      return {
        ...line,
        classification: 'RULE_MATCHED',
        isTransferCandidate: false,
        transferMatch: null,
        matchedRule: { id: rule.id, name: rule.name, pattern: rule.pattern, matchType: rule.matchType },
        suggestedAccountId: rule.targetAccountId,
        suggestedAccountCode: rule.targetAccountCode,
        suggestedAccountName: rule.targetAccountName,
        suggestedMerchantName: rule.merchantName,
        suggestedTaxCodeId: rule.taxCodeId,
        suggestedDepartmentId: rule.departmentId,
        suggestedProjectId: rule.projectId,
        suggestedLocationId: rule.locationId,
      };
    }
    uncategorizedCount += 1;
    return {
      ...line,
      classification: 'UNCATEGORIZED',
      isTransferCandidate: false,
      transferMatch: null,
      matchedRule: null,
      suggestedAccountId: null,
    };
  });

  return {
    sourceAccountId: Number(sourceAccountId),
    summary: {
      totalLines: lines.length,
      transferCandidateCount,
      categorizedCount,
      uncategorizedCount,
    },
    lines,
  };
}
