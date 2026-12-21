/**
 * Account `access_tier` Data Scoping & Masked Contra-Line Projection
 * (`src/models/ledger/account-scoping.js`)
 *
 * Implements UX Plan Stage 4.4:
 * - Four canonical account confidentiality tiers: general, payroll, banking, executive.
 * - Cross-tier journal entries mask restricted accounts into anonymized contra lines
 *   while preserving exact integer-cent balance (Total Debits === Total Credits).
 * - Statutory statements / Trial Balance aggregate restricted accounts by account type
 *   so Full CoA, Partially Scoped CoA, and Empty CoA all remain mathematically balanced.
 */

export const VALID_ACCESS_TIERS = Object.freeze(['general', 'payroll', 'banking', 'executive']);

export function normalizeAccessTiers(tiers = ['general']) {
  const list = Array.isArray(tiers) ? tiers : [tiers];
  const valid = [...new Set(list.map((t) => String(t || '').trim().toLowerCase()).filter((t) => VALID_ACCESS_TIERS.includes(t)))];
  return valid;
}

export function ensureAccountAccessTierColumn(db) {
  const cols = db.prepare('PRAGMA table_info(accounts)').all();
  if (!cols.some((c) => c.name === 'access_tier')) {
    db.exec(
      "ALTER TABLE accounts ADD COLUMN access_tier TEXT NOT NULL DEFAULT 'general' CHECK (access_tier IN ('general', 'payroll', 'banking', 'executive'));"
    );
  }
}

export function setAccountAccessTier(db, accountId, tier) {
  const normalized = String(tier || '').trim().toLowerCase();
  if (!VALID_ACCESS_TIERS.includes(normalized)) {
    const err = new Error(`Invalid account access_tier "${tier}". Must be one of: ${VALID_ACCESS_TIERS.join(', ')}.`);
    err.status = 400;
    err.code = 'INVALID_ACCESS_TIER';
    throw err;
  }
  const res = db.prepare('UPDATE accounts SET access_tier = ? WHERE id = ?').run(normalized, Number(accountId));
  if (!res.changes) {
    const err = new Error(`Account ${accountId} not found.`);
    err.status = 404;
    err.code = 'ACCOUNT_NOT_FOUND';
    throw err;
  }
  return db.prepare('SELECT id, code, name, type, access_tier AS accessTier FROM accounts WHERE id = ?').get(Number(accountId));
}

export function filterAccountsByAccessTier(accounts = [], actorAccessTiers = VALID_ACCESS_TIERS) {
  const allowed = new Set(normalizeAccessTiers(actorAccessTiers));
  return accounts.filter((a) => allowed.has(String(a.accessTier || a.access_tier || 'general').toLowerCase()));
}

/**
 * Projects a journal entry for an actor's permitted `access_tier` set.
 * Restricted lines are collapsed into anonymized masked contra lines so:
 * 1. Confidential account names/IDs/memos are never leaked.
 * 2. Total Debits ALWAYS equal Total Credits in exact integer cents.
 */
export function projectScopedJournalEntry(entry, actorAccessTiers = VALID_ACCESS_TIERS) {
  const allowed = new Set(normalizeAccessTiers(actorAccessTiers));
  const lines = Array.isArray(entry?.lines) ? entry.lines : [];

  const visibleLines = [];
  let maskedDebitCents = 0;
  let maskedCreditCents = 0;
  let maskedLineCount = 0;

  for (const line of lines) {
    const tier = String(line.accessTier || line.access_tier || 'general').toLowerCase();
    if (allowed.has(tier)) {
      visibleLines.push({ ...line, masked: false });
    } else {
      maskedDebitCents += Number(line.debitCents ?? line.debit_cents ?? 0);
      maskedCreditCents += Number(line.creditCents ?? line.credit_cents ?? 0);
      maskedLineCount += 1;
    }
  }

  // If the actor has zero visibility into any line of this journal, still emit
  // balanced masked summary lines if requested, or mark entry fully masked.
  const projectedLines = [...visibleLines];
  if (maskedDebitCents > 0) {
    projectedLines.push({
      id: null,
      accountId: null,
      accountCode: 'RESTRICTED',
      accountName: 'Restricted Account (Confidential Contra)',
      accessTier: 'restricted',
      debitCents: maskedDebitCents,
      creditCents: 0,
      memo: '[Masked by account access tier]',
      masked: true,
      maskedLineCount,
    });
  }
  if (maskedCreditCents > 0) {
    projectedLines.push({
      id: null,
      accountId: null,
      accountCode: 'RESTRICTED',
      accountName: 'Restricted Account (Confidential Contra)',
      accessTier: 'restricted',
      debitCents: 0,
      creditCents: maskedCreditCents,
      memo: '[Masked by account access tier]',
      masked: true,
      maskedLineCount,
    });
  }

  return {
    ...entry,
    hasMaskedLines: maskedLineCount > 0,
    maskedLineCount,
    lines: projectedLines,
  };
}

/**
 * Projects Trial Balance rows under an actor's permitted `access_tier` set.
 * Restricted accounts are aggregated by account type into anonymized summary rows
 * so Total Debits === Total Credits across Full CoA, Partially Scoped CoA, and Empty CoA.
 */
export function projectScopedTrialBalance(rows = [], actorAccessTiers = VALID_ACCESS_TIERS) {
  const allowed = new Set(normalizeAccessTiers(actorAccessTiers));
  const visibleRows = [];
  const restrictedByType = new Map();

  for (const row of rows) {
    const tier = String(row.accessTier || row.access_tier || 'general').toLowerCase();
    if (allowed.has(tier)) {
      visibleRows.push({ ...row, masked: false });
    } else {
      const type = String(row.type || 'other').toLowerCase();
      const prev = restrictedByType.get(type) || { debitCents: 0, creditCents: 0, count: 0 };
      prev.debitCents += Number(row.debitCents ?? 0);
      prev.creditCents += Number(row.creditCents ?? 0);
      prev.count += 1;
      restrictedByType.set(type, prev);
    }
  }

  for (const [type, agg] of restrictedByType.entries()) {
    if (agg.debitCents === 0 && agg.creditCents === 0) continue;
    visibleRows.push({
      accountId: null,
      code: 'RESTRICTED',
      name: `Restricted ${type.charAt(0).toUpperCase() + type.slice(1)} Accounts (Summarised)`,
      type,
      accessTier: 'restricted',
      debitCents: agg.debitCents,
      creditCents: agg.creditCents,
      masked: true,
      maskedAccountCount: agg.count,
    });
  }

  const totalDebitCents = visibleRows.reduce((s, r) => s + Number(r.debitCents ?? 0), 0);
  const totalCreditCents = visibleRows.reduce((s, r) => s + Number(r.creditCents ?? 0), 0);

  return {
    rows: visibleRows,
    totalDebitCents,
    totalCreditCents,
    balanced: totalDebitCents === totalCreditCents,
    hasMaskedRows: restrictedByType.size > 0,
  };
}
