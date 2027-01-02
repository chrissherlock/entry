/**
 * Configurable Posting Rules Engine (Event Intent -> Journal)
 * (`src/models/accounting/posting-rules.js`).
 *
 * Maps `(module_key, event_type, role_scope, tax_treatment)` tuples to explicit
 * General Ledger accounts (debit, credit, optional tax clearing/collected) so
 * Tier 3 operational modules (Entry.Lease, Entry.Loan, Entry.Stock, Entry.Pay)
 * emit pure business intent without hardcoding Chart of Accounts IDs or relying
 * on regex fallbacks.
 */

import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';
import { formatCentsToDecimal } from '../ledger/accounting-helpers.js';
import {
  CONTROL_ACCOUNT_ERROR_CODES,
  getOwnerModuleLabel,
  normalizeOwnerModuleKey,
} from '../ledger/control-accounts.js';
import { resolveCanonicalModuleId } from '../shared/module-registry.js';
import { getPairedLedgerEventType } from '../shared/books-ledger-event-types.js';
import { createSchemaTiming } from '../shared/schema-timing.js';

export const POSTING_RULE_ERROR_CODES = Object.freeze({
  UNMAPPED_EVENT_TYPE: 'UNMAPPED_EVENT_TYPE',
  ACCOUNT_INACTIVE: 'ACCOUNT_INACTIVE',
});

export const ALLOWED_TAX_TREATMENTS = Object.freeze([
  'NONE',
  'TAX_INCLUSIVE',
  'TAX_EXCLUSIVE',
  'GST_FREE',
  'INPUT_TAXED',
]);

export const ALLOWED_ROLE_SCOPES = Object.freeze([
  '*',
  'LESSEE',
  'LESSOR',
  'NOVATING_EMPLOYER',
]);

export function normalizeRuleModuleKey(raw, { strict = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) {
    if (strict) {
      return resolveCanonicalModuleId(raw, { allowWildcard: true, allowExternal: true, strict: true });
    }
    return '*';
  }
  if (s === '*') return '*';
  const resolved = resolveCanonicalModuleId(s, {
    allowWildcard: true,
    allowExternal: true,
    strict,
  });
  return resolved || (strict ? null : s.toLowerCase());
}

export function normalizeRuleEventType(raw) {
  return String(raw || '').trim().toLowerCase();
}

export function normalizeRoleScope(raw) {
  const s = String(raw || '*').trim().toUpperCase();
  if (!s || s === 'ALL' || s === 'ANY') return '*';
  return s;
}

export function normalizeTaxTreatment(raw) {
  const s = String(raw || 'NONE').trim().toUpperCase();
  return ALLOWED_TAX_TREATMENTS.includes(s) ? s : 'NONE';
}

/**
 * Forward-only `books.db` v3 migration: creates the `posting_rules` table and
 * lookup indexes.
 */
export function applyPostingRulesMigrationV3(db) {
  const timing = createSchemaTiming('applyPostingRulesMigrationV3', { dbName: 'books', version: 3 });
  try {
    timing.measure('tableDdlMs', () => db.exec(`
      CREATE TABLE IF NOT EXISTS posting_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        module_key TEXT NOT NULL,
        event_type TEXT NOT NULL,
        role_scope TEXT NOT NULL DEFAULT '*',
        tax_treatment TEXT NOT NULL DEFAULT 'NONE',
        debit_account_id INTEGER NOT NULL REFERENCES accounts(id),
        credit_account_id INTEGER NOT NULL REFERENCES accounts(id),
        tax_account_id INTEGER DEFAULT NULL REFERENCES accounts(id),
        tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
        description_template TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        priority INTEGER NOT NULL DEFAULT 100,
        created_by TEXT DEFAULT NULL,
        updated_by TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(ledger_id, module_key, event_type, role_scope, tax_treatment)
      );
    `));
    timing.measure('indexDdlMs', () => db.exec(`
      CREATE INDEX IF NOT EXISTS idx_posting_rules_lookup
        ON posting_rules(ledger_id, is_active, event_type, module_key);
    `));
  } finally {
    timing.emit();
  }
}

function renderDescriptionTemplate(template, vars = {}) {
  const raw = String(template || '').trim();
  if (!raw) return '';
  return raw.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
    const val = vars[key];
    return val === undefined || val === null ? '' : String(val);
  }).slice(0, 200);
}

/**
 * Computes balanced integer-cent journal lines from a resolved posting rule.
 *
 * Tax handling (integer-cent exact):
 * - NONE / GST_FREE / INPUT_TAXED (or taxRateBps === 0):
 *     Dr DebitAccount  = amountCents
 *     Cr CreditAccount = amountCents
 * - TAX_INCLUSIVE (taxAccountId required, taxRateBps > 0):
 *     taxCents = Math.round(amountCents * bps / (10000 + bps))
 *     netCents = amountCents - taxCents
 *     If taxAccount.type === 'liability' (output tax / GST Collected):
 *       Dr DebitAccount  = amountCents
 *       Cr CreditAccount = netCents
 *       Cr TaxAccount    = taxCents
 *     Else (input tax / GST Paid clearing asset):
 *       Dr DebitAccount  = netCents
 *       Dr TaxAccount    = taxCents
 *       Cr CreditAccount = amountCents
 * - TAX_EXCLUSIVE (taxAccountId required, taxRateBps > 0):
 *     taxCents   = Math.round(amountCents * bps / 10000)
 *     grossCents = amountCents + taxCents
 *     If taxAccount.type === 'liability':
 *       Dr DebitAccount  = grossCents
 *       Cr CreditAccount = amountCents
 *       Cr TaxAccount    = taxCents
 *     Else:
 *       Dr DebitAccount  = amountCents
 *       Dr TaxAccount    = taxCents
 *       Cr CreditAccount = grossCents
 */
export function buildLinesFromPostingRule(
  rule,
  amountCents,
  { taxAccountType = null, taxAccountIsContra = null, taxAccountNormalBalance = null } = {}
) {
  const cents = Number(amountCents);
  if (!Number.isInteger(cents) || cents <= 0) {
    throw new LedgerError('Event amount must be a positive integer in cents.', 400);
  }

  const taxTreatment = normalizeTaxTreatment(rule.taxTreatment);
  const bps = Number(rule.taxRateBps || 0);
  const hasTaxSplit =
    rule.taxAccountId &&
    bps > 0 &&
    (taxTreatment === 'TAX_INCLUSIVE' || taxTreatment === 'TAX_EXCLUSIVE');

  if (!hasTaxSplit) {
    const dec = formatCentsToDecimal(cents);
    return [
      { accountId: Number(rule.debitAccountId), debit: dec, credit: '0' },
      { accountId: Number(rule.creditAccountId), debit: '0', credit: dec },
    ];
  }

  const effectiveTaxType = String(taxAccountType || rule.taxAccountType || '').toLowerCase();
  const effectiveIsContra =
    taxAccountIsContra !== null && taxAccountIsContra !== undefined
      ? Boolean(taxAccountIsContra)
      : Boolean(rule.taxAccountIsContra);
  const effectiveNormal = String(
    taxAccountNormalBalance || rule.taxAccountNormalBalance || ''
  ).toLowerCase();
  const isOutputTax =
    effectiveNormal === 'credit'
      ? true
      : effectiveNormal === 'debit'
        ? false
        : effectiveTaxType === 'liability' && !effectiveIsContra;

  const isNonZeroLine = (l) => Number(l.debit) > 0 || Number(l.credit) > 0;

  if (taxTreatment === 'TAX_INCLUSIVE') {
    const num = BigInt(cents) * BigInt(bps);
    const den = BigInt(10000 + bps);
    const taxCents = Number((num * 2n + den) / (2n * den));
    const netCents = cents - taxCents;
    if (isOutputTax) {
      return [
        { accountId: Number(rule.debitAccountId), debit: formatCentsToDecimal(cents), credit: '0' },
        { accountId: Number(rule.creditAccountId), debit: '0', credit: formatCentsToDecimal(netCents) },
        { accountId: Number(rule.taxAccountId), debit: '0', credit: formatCentsToDecimal(taxCents) },
      ].filter(isNonZeroLine);
    }
    return [
      { accountId: Number(rule.debitAccountId), debit: formatCentsToDecimal(netCents), credit: '0' },
      { accountId: Number(rule.taxAccountId), debit: formatCentsToDecimal(taxCents), credit: '0' },
      { accountId: Number(rule.creditAccountId), debit: '0', credit: formatCentsToDecimal(cents) },
    ].filter(isNonZeroLine);
  }

  // TAX_EXCLUSIVE
  const taxCents = Number((BigInt(cents) * BigInt(bps) * 2n + 10000n) / 20000n);
  const grossCents = cents + taxCents;
  if (isOutputTax) {
    return [
      { accountId: Number(rule.debitAccountId), debit: formatCentsToDecimal(grossCents), credit: '0' },
      { accountId: Number(rule.creditAccountId), debit: '0', credit: formatCentsToDecimal(cents) },
      { accountId: Number(rule.taxAccountId), debit: '0', credit: formatCentsToDecimal(taxCents) },
    ].filter(isNonZeroLine);
  }
  return [
    { accountId: Number(rule.debitAccountId), debit: formatCentsToDecimal(cents), credit: '0' },
    { accountId: Number(rule.taxAccountId), debit: formatCentsToDecimal(taxCents), credit: '0' },
    { accountId: Number(rule.creditAccountId), debit: '0', credit: formatCentsToDecimal(grossCents) },
  ].filter(isNonZeroLine);
}

export function createPostingRulesService(db, ledger) {
  function mapRuleRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      moduleKey: row.moduleKey,
      moduleLabel: row.moduleKey === '*' ? 'Any Module (*)' : getOwnerModuleLabel(row.moduleKey),
      eventType: row.eventType,
      roleScope: row.roleScope || '*',
      taxTreatment: row.taxTreatment || 'NONE',
      debitAccountId: Number(row.debitAccountId),
      debitAccountCode: row.debitAccountCode || '',
      debitAccountName: row.debitAccountName || '',
      debitAccountActive: row.debitAccountActive === undefined ? true : Boolean(row.debitAccountActive),
      creditAccountId: Number(row.creditAccountId),
      creditAccountCode: row.creditAccountCode || '',
      creditAccountName: row.creditAccountName || '',
      creditAccountActive: row.creditAccountActive === undefined ? true : Boolean(row.creditAccountActive),
      taxAccountId: row.taxAccountId ? Number(row.taxAccountId) : null,
      taxAccountCode: row.taxAccountCode || null,
      taxAccountName: row.taxAccountName || null,
      taxAccountType: row.taxAccountType || null,
      taxAccountIsContra:
        row.taxAccountId == null ? null : Boolean(row.taxAccountIsContra),
      taxAccountNormalBalance: row.taxAccountNormalBalance || null,
      taxAccountActive:
        row.taxAccountId == null
          ? null
          : row.taxAccountActive === undefined
            ? true
            : Boolean(row.taxAccountActive),
      taxRateBps: Number(row.taxRateBps || 0),
      descriptionTemplate: row.descriptionTemplate || '',
      isActive: Boolean(row.isActive),
      priority: Number(row.priority || 100),
      createdBy: row.createdBy || null,
      updatedBy: row.updatedBy || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  const BASE_SELECT = `
    SELECT
      r.id,
      r.ledger_id AS ledgerId,
      r.module_key AS moduleKey,
      r.event_type AS eventType,
      r.role_scope AS roleScope,
      r.tax_treatment AS taxTreatment,
      r.debit_account_id AS debitAccountId,
      da.code AS debitAccountCode,
      da.name AS debitAccountName,
      da.is_active AS debitAccountActive,
      r.credit_account_id AS creditAccountId,
      ca.code AS creditAccountCode,
      ca.name AS creditAccountName,
      ca.is_active AS creditAccountActive,
      r.tax_account_id AS taxAccountId,
      ta.code AS taxAccountCode,
      ta.name AS taxAccountName,
      ta.type AS taxAccountType,
      ta.is_contra AS taxAccountIsContra,
      ta.normal_balance AS taxAccountNormalBalance,
      ta.is_active AS taxAccountActive,
      r.tax_rate_bps AS taxRateBps,
      r.description_template AS descriptionTemplate,
      r.is_active AS isActive,
      r.priority,
      r.created_by AS createdBy,
      r.updated_by AS updatedBy,
      r.created_at AS createdAt,
      r.updated_at AS updatedAt
    FROM posting_rules r
    JOIN accounts da ON da.id = r.debit_account_id
    JOIN accounts ca ON ca.id = r.credit_account_id
    LEFT JOIN accounts ta ON ta.id = r.tax_account_id
  `;

  function assertAccountValidForRule(ledgerId, accountId, label, moduleKey, eventType = '') {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError(`${label} is required.`, 400);
    }
    const acc = db
      .prepare(
        `SELECT id, code, name, type, is_active AS isActive,
                is_control_account AS isControlAccount, owner_module_key AS ownerModuleKey
         FROM accounts
         WHERE id = ? AND ledger_id = ?`
      )
      .get(id, Number(ledgerId));
    if (!acc) {
      throw new LedgerError(`${label} (id=${id}) was not found in this ledger.`, 404);
    }
    if (!acc.isActive) {
      throw new LedgerError(
        `${label} "${acc.code} ${acc.name}" is archived/inactive and cannot be mapped in a posting rule.`,
        422,
        POSTING_RULE_ERROR_CODES.ACCOUNT_INACTIVE,
        { accountId: id, accountCode: acc.code, nonRetryable: true }
      );
    }
    if (acc.isControlAccount) {
      const owner = normalizeOwnerModuleKey(acc.ownerModuleKey);
      const approvedProviderPaymentDebit =
        label === 'Debit account' &&
        eventType === 'treasury_provider_payment_posted' &&
        moduleKey === 'entry.treasury' &&
        owner === 'entry.pay' &&
        acc.type === 'liability' &&
        /novated.*(pre.?tax|post.?tax|deduction).*clearing|payroll\s+clearing/i.test(`${acc.code} ${acc.name}`);
      if (owner && (moduleKey === '*' || owner !== moduleKey) && !approvedProviderPaymentDebit) {
        throw new LedgerError(
          `Cannot map ${label} "${acc.code} ${acc.name}" (Control Account owned by ${getOwnerModuleLabel(owner)}) to a posting rule for "${moduleKey}".`,
          403,
          CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH,
          {
            accountId: id,
            accountCode: acc.code,
            ownerModuleKey: owner,
            ruleModuleKey: moduleKey,
            nonRetryable: true,
          }
        );
      }
    }
    return acc;
  }

  function listPostingRules(ledgerId, { moduleKey = '', eventType = '', includeInactive = true } = {}) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const clauses = ['r.ledger_id = ?'];
    const params = [resolvedLedger.id];
    if (moduleKey) {
      clauses.push('r.module_key = ?');
      params.push(normalizeRuleModuleKey(moduleKey));
    }
    if (eventType) {
      clauses.push('r.event_type = ?');
      params.push(normalizeRuleEventType(eventType));
    }
    if (!includeInactive) {
      clauses.push('r.is_active = 1');
    }
    const rows = db
      .prepare(
        `${BASE_SELECT}
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.module_key ASC, r.event_type ASC, r.priority ASC, r.id ASC`
      )
      .all(...params);
    return rows.map(mapRuleRow);
  }

  function getPostingRule(ruleId, ledgerId) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const row = db
      .prepare(`${BASE_SELECT} WHERE r.id = ? AND r.ledger_id = ?`)
      .get(Number(ruleId), resolvedLedger.id);
    if (!row) {
      throw new LedgerError(`Posting rule #${ruleId} not found.`, 404);
    }
    return mapRuleRow(row);
  }

  function upsertPostingRule(
    {
      moduleKey = '*',
      eventType,
      roleScope = '*',
      taxTreatment = 'NONE',
      debitAccountId,
      creditAccountId,
      taxAccountId = null,
      taxRateBps = 0,
      descriptionTemplate = '',
      isActive = true,
      priority = 100,
    } = {},
    ledgerId,
    actor = null
  ) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const normModule = normalizeRuleModuleKey(moduleKey, { strict: true });
    const normEvent = normalizeRuleEventType(eventType);
    if (!normEvent || normEvent.length > 100 || !/^[a-z0-9._:-]+$/.test(normEvent)) {
      throw new LedgerError(
        'eventType is required (1-100 chars: lowercase letters, digits, dots, underscores, hyphens, or colons).',
        400
      );
    }
    const normRole = normalizeRoleScope(roleScope);
    const normTax = normalizeTaxTreatment(taxTreatment);
    const bps = Number(taxRateBps || 0);
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) {
      throw new LedgerError('taxRateBps must be an integer between 0 and 10000 (basis points).', 400);
    }
    const prio = Number.isInteger(Number(priority)) ? Number(priority) : 100;

    assertAccountValidForRule(resolvedLedger.id, debitAccountId, 'Debit account', normModule, normEvent);
    assertAccountValidForRule(resolvedLedger.id, creditAccountId, 'Credit account', normModule, normEvent);
    if (Number(debitAccountId) === Number(creditAccountId)) {
      throw new LedgerError('Debit account and Credit account must be different.', 400);
    }

    let cleanTaxAccountId = null;
    if (normTax === 'TAX_INCLUSIVE' || normTax === 'TAX_EXCLUSIVE') {
      if (bps > 0) {
        if (!taxAccountId) {
          throw new LedgerError(
            `taxAccountId is required when taxTreatment is ${normTax} with taxRateBps > 0.`,
            400
          );
        }
        assertAccountValidForRule(resolvedLedger.id, taxAccountId, 'Tax account', normModule, normEvent);
        cleanTaxAccountId = Number(taxAccountId);
      }
    } else if (taxAccountId) {
      assertAccountValidForRule(resolvedLedger.id, taxAccountId, 'Tax account', normModule, normEvent);
      cleanTaxAccountId = Number(taxAccountId);
    }

    const now = utcNowIso();
    const actorName = actor?.username || String(actor?.id || 'system');
    const cleanTpl = String(descriptionTemplate || '').trim().slice(0, 200);

    const ruleId = withTransaction(db, () => {
      const existing = db
        .prepare(
          `SELECT id FROM posting_rules
           WHERE ledger_id = ? AND module_key = ? AND event_type = ? AND role_scope = ? AND tax_treatment = ?`
        )
        .get(resolvedLedger.id, normModule, normEvent, normRole, normTax);

      if (existing) {
        db.prepare(
          `UPDATE posting_rules
           SET debit_account_id = ?, credit_account_id = ?, tax_account_id = ?,
               tax_rate_bps = ?, description_template = ?, is_active = ?,
               priority = ?, updated_by = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          Number(debitAccountId),
          Number(creditAccountId),
          cleanTaxAccountId,
          bps,
          cleanTpl,
          isActive ? 1 : 0,
          prio,
          actorName,
          now,
          existing.id
        );
        return Number(existing.id);
      }

      const info = db
        .prepare(
          `INSERT INTO posting_rules (
             ledger_id, module_key, event_type, role_scope, tax_treatment,
             debit_account_id, credit_account_id, tax_account_id, tax_rate_bps,
             description_template, is_active, priority,
             created_by, updated_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resolvedLedger.id,
          normModule,
          normEvent,
          normRole,
          normTax,
          Number(debitAccountId),
          Number(creditAccountId),
          cleanTaxAccountId,
          bps,
          cleanTpl,
          isActive ? 1 : 0,
          prio,
          actorName,
          actorName,
          now,
          now
        );
      return Number(info.lastInsertRowid);
    });

    return getPostingRule(ruleId, resolvedLedger.id);
  }

  function updatePostingRule(ruleId, updates = {}, ledgerId, actor = null) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const existing = getPostingRule(ruleId, resolvedLedger.id);
    const nextModule =
      updates.moduleKey !== undefined
        ? normalizeRuleModuleKey(updates.moduleKey, { strict: true })
        : existing.moduleKey;
    const nextEvent = updates.eventType !== undefined ? normalizeRuleEventType(updates.eventType) : existing.eventType;
    const nextRole = updates.roleScope !== undefined ? normalizeRoleScope(updates.roleScope) : existing.roleScope;
    const nextTax = updates.taxTreatment !== undefined ? normalizeTaxTreatment(updates.taxTreatment) : existing.taxTreatment;
    const nextDebit = updates.debitAccountId !== undefined ? Number(updates.debitAccountId) : existing.debitAccountId;
    const nextCredit = updates.creditAccountId !== undefined ? Number(updates.creditAccountId) : existing.creditAccountId;
    const nextTaxAcc = updates.taxAccountId !== undefined ? (updates.taxAccountId ? Number(updates.taxAccountId) : null) : existing.taxAccountId;
    const nextBps = updates.taxRateBps !== undefined ? Number(updates.taxRateBps) : existing.taxRateBps;
    const nextTpl = updates.descriptionTemplate !== undefined ? String(updates.descriptionTemplate || '').trim().slice(0, 200) : existing.descriptionTemplate;
    const nextActive = updates.isActive !== undefined ? Boolean(updates.isActive) : existing.isActive;
    const nextPriority = updates.priority !== undefined ? Number(updates.priority) : existing.priority;

    if (!nextEvent || nextEvent.length > 100 || !/^[a-z0-9._:-]+$/.test(nextEvent)) {
      throw new LedgerError('Valid eventType is required.', 400);
    }
    if (!Number.isInteger(nextBps) || nextBps < 0 || nextBps > 10000) {
      throw new LedgerError('taxRateBps must be an integer between 0 and 10000.', 400);
    }
    assertAccountValidForRule(resolvedLedger.id, nextDebit, 'Debit account', nextModule);
    assertAccountValidForRule(resolvedLedger.id, nextCredit, 'Credit account', nextModule);
    if (nextDebit === nextCredit) {
      throw new LedgerError('Debit account and Credit account must be different.', 400);
    }
    if ((nextTax === 'TAX_INCLUSIVE' || nextTax === 'TAX_EXCLUSIVE') && nextBps > 0 && !nextTaxAcc) {
      throw new LedgerError(`taxAccountId is required when taxTreatment is ${nextTax} with taxRateBps > 0.`, 400);
    }
    if (nextTaxAcc) {
      assertAccountValidForRule(resolvedLedger.id, nextTaxAcc, 'Tax account', nextModule);
    }

    const now = utcNowIso();
    const actorName = actor?.username || String(actor?.id || 'system');
    withTransaction(db, () => {
      db.prepare(
        `UPDATE posting_rules
         SET module_key = ?, event_type = ?, role_scope = ?, tax_treatment = ?,
             debit_account_id = ?, credit_account_id = ?, tax_account_id = ?,
             tax_rate_bps = ?, description_template = ?, is_active = ?,
             priority = ?, updated_by = ?, updated_at = ?
         WHERE id = ? AND ledger_id = ?`
      ).run(
        nextModule,
        nextEvent,
        nextRole,
        nextTax,
        nextDebit,
        nextCredit,
        nextTaxAcc,
        nextBps,
        nextTpl,
        nextActive ? 1 : 0,
        nextPriority,
        actorName,
        now,
        Number(ruleId),
        resolvedLedger.id
      );
    });
    return getPostingRule(ruleId, resolvedLedger.id);
  }

  function deletePostingRule(ruleId, ledgerId) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const existing = getPostingRule(ruleId, resolvedLedger.id);
    withTransaction(db, () => {
      db.prepare('DELETE FROM posting_rules WHERE id = ? AND ledger_id = ?').run(
        existing.id,
        resolvedLedger.id
      );
    });
    return { deleted: true, id: existing.id };
  }

  /**
   * Resolves the highest-specificity active posting rule for a given
   * `(ledgerId, moduleKey, eventType, roleScope, taxTreatment)`.
   */
  function resolvePostingRule(
    ledgerId,
    { moduleKey = '*', eventType, roleScope = '*', taxTreatment = 'NONE' } = {}
  ) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const normModule = normalizeRuleModuleKey(moduleKey, { strict: true });
    const normEvent = normalizeRuleEventType(eventType);
    const normRole = normalizeRoleScope(roleScope);
    const normTax = normalizeTaxTreatment(taxTreatment);
    if (!normEvent) return null;

    const queryCandidates = (evt) => db
      .prepare(
        `${BASE_SELECT}
         WHERE r.ledger_id = ?
           AND r.is_active = 1
           AND r.event_type = ?
           AND r.module_key IN (?, '*')
           AND r.role_scope IN (?, '*')
           AND r.tax_treatment IN (?, 'NONE')`
      )
      .all(resolvedLedger.id, evt, normModule, normRole, normTax);

    let candidates = queryCandidates(normEvent);
    if (candidates.length === 0) {
      const pairedEvent = getPairedLedgerEventType(eventType);
      const normPaired = pairedEvent ? normalizeRuleEventType(pairedEvent) : '';
      if (normPaired && normPaired !== normEvent) {
        candidates = queryCandidates(normPaired);
      }
    }

    if (candidates.length === 0) return null;

    const score = (r) => {
      let s = 0;
      if (r.moduleKey === normModule && normModule !== '*') s += 1000;
      if (r.roleScope === normRole && normRole !== '*') s += 100;
      if (r.taxTreatment === normTax && normTax !== 'NONE') s += 10;
      return s;
    };

    candidates.sort((a, b) => {
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      const prioDiff = Number(a.priority || 100) - Number(b.priority || 100);
      if (prioDiff !== 0) return prioDiff;
      return Number(a.id) - Number(b.id);
    });

    const chosen = mapRuleRow(candidates[0]);
    if (!chosen.debitAccountActive || !chosen.creditAccountActive || chosen.taxAccountActive === false) {
      throw new LedgerError(
        `Matched posting rule #${chosen.id} (${chosen.moduleKey} / ${chosen.eventType}) references an archived/inactive account.`,
        422,
        POSTING_RULE_ERROR_CODES.ACCOUNT_INACTIVE,
        { postingRuleId: chosen.id, nonRetryable: true }
      );
    }
    return chosen;
  }

  function previewPostingRule(
    {
      moduleKey = '*',
      eventType,
      roleScope = '*',
      taxTreatment = 'NONE',
      amountCents,
      description = '',
      externalRef = '',
      draftRule = null,
      debitAccountId = null,
      creditAccountId = null,
      taxAccountId = null,
      taxRateBps = null,
      descriptionTemplate = '',
    } = {},
    ledgerId
  ) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const effectiveDraft =
      draftRule && typeof draftRule === 'object'
        ? draftRule
        : debitAccountId || creditAccountId
          ? {
              moduleKey,
              eventType,
              roleScope,
              taxTreatment,
              debitAccountId,
              creditAccountId,
              taxAccountId,
              taxRateBps,
              descriptionTemplate,
            }
          : null;

    let rule = null;
    if (effectiveDraft) {
      const normModule = normalizeRuleModuleKey(effectiveDraft.moduleKey ?? moduleKey);
      const normEvent = normalizeRuleEventType(effectiveDraft.eventType ?? eventType);
      if (!normEvent || normEvent.length > 100 || !/^[a-z0-9._:-]+$/.test(normEvent)) {
        throw new LedgerError('Valid eventType is required to preview a draft posting rule.', 400);
      }
      const normRole = normalizeRoleScope(effectiveDraft.roleScope ?? roleScope);
      const normTax = normalizeTaxTreatment(effectiveDraft.taxTreatment ?? taxTreatment);
      const bps = Number(effectiveDraft.taxRateBps ?? 0);
      if (!Number.isInteger(bps) || bps < 0 || bps > 10000) {
        throw new LedgerError('taxRateBps must be an integer between 0 and 10000.', 400);
      }
      const debitAcc = assertAccountValidForRule(
        resolvedLedger.id,
        effectiveDraft.debitAccountId,
        'Debit account',
        normModule
      );
      const creditAcc = assertAccountValidForRule(
        resolvedLedger.id,
        effectiveDraft.creditAccountId,
        'Credit account',
        normModule
      );
      if (Number(debitAcc.id) === Number(creditAcc.id)) {
        throw new LedgerError('Debit account and Credit account must be different.', 400);
      }
      let taxAccRow = null;
      if ((normTax === 'TAX_INCLUSIVE' || normTax === 'TAX_EXCLUSIVE') && bps > 0) {
        if (!effectiveDraft.taxAccountId) {
          throw new LedgerError(
            `taxAccountId is required when taxTreatment is ${normTax} with taxRateBps > 0.`,
            400
          );
        }
        assertAccountValidForRule(resolvedLedger.id, effectiveDraft.taxAccountId, 'Tax account', normModule);
        taxAccRow = db
          .prepare(
            'SELECT id, code, name, type, is_contra AS isContra, normal_balance AS normalBalance FROM accounts WHERE id = ? AND ledger_id = ?'
          )
          .get(Number(effectiveDraft.taxAccountId), resolvedLedger.id);
      } else if (effectiveDraft.taxAccountId) {
        assertAccountValidForRule(resolvedLedger.id, effectiveDraft.taxAccountId, 'Tax account', normModule);
        taxAccRow = db
          .prepare(
            'SELECT id, code, name, type, is_contra AS isContra, normal_balance AS normalBalance FROM accounts WHERE id = ? AND ledger_id = ?'
          )
          .get(Number(effectiveDraft.taxAccountId), resolvedLedger.id);
      }
      rule = {
        id: null,
        isDraft: true,
        ledgerId: resolvedLedger.id,
        moduleKey: normModule,
        moduleLabel: normModule === '*' ? 'Any Module (*)' : getOwnerModuleLabel(normModule),
        eventType: normEvent,
        roleScope: normRole,
        taxTreatment: normTax,
        debitAccountId: Number(debitAcc.id),
        debitAccountCode: debitAcc.code,
        debitAccountName: debitAcc.name,
        creditAccountId: Number(creditAcc.id),
        creditAccountCode: creditAcc.code,
        creditAccountName: creditAcc.name,
        taxAccountId: taxAccRow ? Number(taxAccRow.id) : null,
        taxAccountCode: taxAccRow?.code || null,
        taxAccountName: taxAccRow?.name || null,
        taxAccountType: taxAccRow?.type || null,
        taxAccountIsContra: taxAccRow ? Boolean(taxAccRow.isContra) : null,
        taxAccountNormalBalance: taxAccRow?.normalBalance || null,
        taxRateBps: bps,
        descriptionTemplate: String(effectiveDraft.descriptionTemplate || '').trim().slice(0, 200),
      };
    } else {
      rule = resolvePostingRule(resolvedLedger.id, {
        moduleKey,
        eventType,
        roleScope,
        taxTreatment,
      });
    }

    if (!rule) {
      throw new LedgerError(
        `No active posting rule matches (${normalizeRuleModuleKey(moduleKey)}, ${normalizeRuleEventType(eventType)}, role=${normalizeRoleScope(roleScope)}, tax=${normalizeTaxTreatment(taxTreatment)}).`,
        422,
        POSTING_RULE_ERROR_CODES.UNMAPPED_EVENT_TYPE,
        {
          moduleKey: normalizeRuleModuleKey(moduleKey),
          eventType: normalizeRuleEventType(eventType),
          roleScope: normalizeRoleScope(roleScope),
          taxTreatment: normalizeTaxTreatment(taxTreatment),
          nonRetryable: true,
        }
      );
    }

    const lines = buildLinesFromPostingRule(rule, amountCents);
    const renderedDescription =
      String(description || '').trim() ||
      renderDescriptionTemplate(rule.descriptionTemplate, {
        moduleKey: rule.moduleKey,
        eventType: rule.eventType,
        externalRef: externalRef || '',
        role: normalizeRoleScope(roleScope),
      }) ||
      `[${rule.moduleKey}] ${rule.eventType}${externalRef ? ` (${externalRef})` : ''}`;

    return {
      rule,
      isDraft: Boolean(rule.isDraft),
      description: renderedDescription,
      lines,
    };
  }

  return {
    listPostingRules,
    getPostingRule,
    upsertPostingRule,
    updatePostingRule,
    deletePostingRule,
    resolvePostingRule,
    previewPostingRule,
    renderDescriptionTemplate,
  };
}
