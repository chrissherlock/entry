/**
 * Single validated journal-entry posting choke point (#927).
 *
 * Every journal_entries INSERT in Entry.Books (standard, adjusting, opening,
 * closing, reversal, itemized expense, auto-reversal, and change-package
 * promotion) MUST route through postValidatedJournalEntry().
 *
 * Enforces:
 * - Valid ledger ID, entry date, description, and entry type.
 * - Balanced integer-cent double-entry lines (>= 2 lines, debits === credits > 0).
 * - Same-ledger account ownership for every line.
 * - Optional period-lock guard (unless explicit documented system-origin bypass).
 * - Post-insert SQLite double-entry balance verification.
 */

const VALID_ENTRY_TYPES = new Set(['standard', 'opening', 'adjusting', 'closing', 'reversal']);

/**
 * Validate and insert a journal entry header + lines atomically.
 *
 * @param {object} db - SQLite DatabaseSync handle (caller manages transaction)
 * @param {object} params
 * @param {object} params.header - journal_entries fields
 * @param {Array<object>} params.lines - normalized lines with accountId, debitCents, creditCents
 * @param {Function} [params.insertLines] - optional custom line inserter (entryId) => void
 * @param {Function} [params.assertPeriodOpen] - optional period-lock callback
 * @param {boolean} [params.allowClosedPeriod=false] - explicit system-origin bypass
 * @param {string} [params.systemOriginReason=null] - documented reason when bypassing guards
 * @param {Function} [params.ErrorClass=Error] - domain error constructor
 * @returns {{ entryId: number, totalDebitCents: number, totalCreditCents: number }}
 */
export function postValidatedJournalEntry(
  db,
  {
    header,
    lines,
    insertLines = null,
    assertPeriodOpen = null,
    allowClosedPeriod = false,
    systemOriginReason = null,
    ErrorClass = Error,
  }
) {
  if (!header || !Number.isInteger(Number(header.ledgerId)) || Number(header.ledgerId) <= 0) {
    throw new ErrorClass('Valid ledgerId is required to post a journal entry.', 400);
  }
  const ledgerId = Number(header.ledgerId);
  const entryType = String(header.entryType || 'standard');
  if (!VALID_ENTRY_TYPES.has(entryType)) {
    throw new ErrorClass(`Unsupported journal entry_type "${entryType}".`, 400);
  }
  if (!header.entryDate || typeof header.entryDate !== 'string') {
    throw new ErrorClass('Valid entryDate is required to post a journal entry.', 400);
  }
  if (!header.description || typeof header.description !== 'string' || !header.description.trim()) {
    throw new ErrorClass('Valid description is required to post a journal entry.', 400);
  }

  if (allowClosedPeriod && !systemOriginReason) {
    throw new ErrorClass('System-origin period-lock bypass requires an explicit systemOriginReason.', 400);
  }
  if (!allowClosedPeriod && typeof assertPeriodOpen === 'function') {
    assertPeriodOpen();
  }

  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ErrorClass('A journal entry must contain at least two lines.', 400);
  }

  let totalDebitCents = 0;
  let totalCreditCents = 0;
  const accountIds = new Set();

  for (const line of lines) {
    const accountId = Number(line.accountId);
    const debitCents = Number(line.debitCents || 0);
    const creditCents = Number(line.creditCents || 0);
    if (!Number.isInteger(accountId) || accountId <= 0) {
      throw new ErrorClass('Every journal line must reference a valid accountId.', 400);
    }
    if (!Number.isInteger(debitCents) || debitCents < 0 || !Number.isInteger(creditCents) || creditCents < 0) {
      throw new ErrorClass('Journal line debitCents and creditCents must be non-negative integer cents.', 400);
    }
    if ((debitCents > 0 && creditCents > 0) || (debitCents === 0 && creditCents === 0)) {
      throw new ErrorClass('Each journal line must have either a positive debit or a positive credit.', 400);
    }
    totalDebitCents += debitCents;
    totalCreditCents += creditCents;
    accountIds.add(accountId);
  }

  if (totalDebitCents <= 0 || totalDebitCents !== totalCreditCents) {
    throw new ErrorClass(
      `Journal entry is not balanced (debits=${totalDebitCents}, credits=${totalCreditCents}).`,
      400
    );
  }

  // Enforce same-ledger account ownership for every referenced account
  const idList = Array.from(accountIds);
  const placeholders = idList.map(() => '?').join(', ');
  const foundAccounts = db
    .prepare(`SELECT id, ledger_id AS ledgerId FROM accounts WHERE id IN (${placeholders})`)
    .all(...idList);
  if (foundAccounts.length !== idList.length) {
    throw new ErrorClass('One or more journal line accounts do not exist.', 400);
  }
  for (const acc of foundAccounts) {
    if (Number(acc.ledgerId) !== ledgerId) {
      throw new ErrorClass(
        `Account #${acc.id} belongs to ledger #${acc.ledgerId}, not target ledger #${ledgerId}.`,
        400
      );
    }
  }

  // Build column-aware INSERT INTO journal_entries (supports both full and minimal schemas)
  const jeCols = new Set(db.prepare('PRAGMA table_info(journal_entries)').all().map((c) => c.name));
  const candidateFields = [
    ['ledger_id', ledgerId],
    ['entry_date', header.entryDate],
    ['description', header.description],
    ['entry_type', entryType],
    ['reverses_entry_id', header.reversesEntryId],
    ['void_reason', header.voidReason],
    ['adjusting_category', header.adjustingCategory],
    ['auto_reverse', header.autoReverse !== undefined ? (header.autoReverse ? 1 : 0) : undefined],
    ['reverse_date', header.reverseDate],
    ['merchant', header.merchant],
    ['receipt_number', header.receiptNumber],
    ['source_channel', header.sourceChannel],
    ['source_module_key', header.sourceModuleKey],
    ['source_module_guid', header.sourceModuleGuid],
    ['override_category', header.overrideCategory],
    ['override_reason', header.overrideReason],
    ['override_authorized_by', header.overrideAuthorizedBy],
    ['override_authorized_at', header.overrideAuthorizedAt],
    ['created_by_user_id', header.createdByUserId],
    ['created_by_username', header.createdByUsername],
    ['created_by_timezone', header.createdByTimezone],
    ['created_by_tz_name', header.createdByTzName],
    ['created_at_local', header.createdAtLocal],
    ['created_at', header.createdAt],
  ];

  const cols = [];
  const vals = [];
  for (const [col, val] of candidateFields) {
    if (val === undefined) continue;
    if (!jeCols.has(col)) continue;
    cols.push(col);
    vals.push(val);
  }

  const entryInfo = db
    .prepare(`INSERT INTO journal_entries (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...vals);
  const entryId = Number(entryInfo.lastInsertRowid);

  if (typeof insertLines === 'function') {
    insertLines(entryId);
  } else {
    const jlCols = new Set(db.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
    const hasDept = jlCols.has('department_id') && lines.some((l) => l.departmentId !== undefined);
    const stmt = hasDept
      ? db.prepare('INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo, department_id) VALUES (?, ?, ?, ?, ?, ?)')
      : db.prepare('INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)');
    for (const line of lines) {
      if (hasDept) {
        stmt.run(
          entryId,
          Number(line.accountId),
          Number(line.debitCents || 0),
          Number(line.creditCents || 0),
          line.memo ?? '',
          line.departmentId ?? null
        );
      } else {
        stmt.run(
          entryId,
          Number(line.accountId),
          Number(line.debitCents || 0),
          Number(line.creditCents || 0),
          line.memo ?? ''
        );
      }
    }
  }

  // Post-insert database double-entry balance check
  const check = db
    .prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(SUM(debit_cents), 0) AS dr, COALESCE(SUM(credit_cents), 0) AS cr FROM journal_lines WHERE entry_id = ?'
    )
    .get(entryId);
  if (!check || Number(check.cnt) < 2 || Number(check.dr) <= 0 || Number(check.dr) !== Number(check.cr)) {
    throw new ErrorClass(
      `Persisted journal entry #${entryId} failed double-entry balance verification (dr=${check?.dr}, cr=${check?.cr}).`,
      500
    );
  }

  return { entryId, totalDebitCents, totalCreditCents };
}
