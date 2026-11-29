import {
  DEFAULT_ACCOUNTING_METHOD,
  DEFAULT_CURRENCY,
  DEFAULT_FISCAL_YEAR_START_MONTH,
  DEFAULT_TIMEZONE,
  formatLocalTimestampWithOffset,
  normalizeUtcTimestamp,
  OPENING_EQUITY_CODE,
  seedDefaultAccounts,
  utcNowIso,
} from './db.js';

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
export const ACCOUNTING_METHODS = ['accrual', 'cash'];
export const DEFAULT_FISCAL_YEAR_BY_CURRENCY = {
  AUD: { month: 7, day: 1 }, // Australia: 1 July – 30 June
  GBP: { month: 4, day: 6 }, // United Kingdom: 6 April – 5 April
  NZD: { month: 4, day: 1 }, // New Zealand: 1 April – 31 March
  JPY: { month: 4, day: 1 }, // Japan: 1 April – 31 March
  USD: { month: 1, day: 1 }, // United States: 1 January – 31 December
  EUR: { month: 1, day: 1 }, // Eurozone: 1 January – 31 December
  CAD: { month: 1, day: 1 }, // Canada: 1 January – 31 December
  SGD: { month: 1, day: 1 }, // Singapore: 1 January – 31 December
};
const DEBIT_NORMAL_TYPES = new Set(['asset', 'expense']);

export function computeDefaultFiscalYear(currency, referenceIso = utcNowIso()) {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : DEFAULT_CURRENCY;
  const preset = DEFAULT_FISCAL_YEAR_BY_CURRENCY[code] || { month: 1, day: 1 };
  const refDate = new Date(normalizeUtcTimestamp(referenceIso));
  const refYear = Number.isNaN(refDate.getTime()) ? new Date().getUTCFullYear() : refDate.getUTCFullYear();
  const refMonth = Number.isNaN(refDate.getTime()) ? 1 : refDate.getUTCMonth() + 1;
  const refDay = Number.isNaN(refDate.getTime()) ? 1 : refDate.getUTCDate();

  const beforeStart =
    refMonth < preset.month || (refMonth === preset.month && refDay < preset.day);
  const startYear = beforeStart ? refYear - 1 : refYear;

  const startUtc = new Date(Date.UTC(startYear, preset.month - 1, preset.day, 0, 0, 0));
  // Day before the next fiscal year starts
  const endUtc = new Date(Date.UTC(startYear + 1, preset.month - 1, preset.day - 1, 0, 0, 0));

  return {
    fiscalYearStart: startUtc.toISOString(),
    fiscalYearEnd: endUtc.toISOString(),
    fiscalYearStartMonth: preset.month,
  };
}

export class LedgerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'LedgerError';
    this.status = status;
  }
}

export function isDebitNormal(type) {
  return DEBIT_NORMAL_TYPES.has(type);
}

/**
 * Parses a decimal currency input (string or number) into exact integer cents.
 * Rejects invalid formats and more than 2 decimal places.
 */
export function parseAmountToCents(value) {
  if (value === null || value === undefined || value === '') {
    return 0;
  }

  const raw = String(value).trim().replace(/[$,\s]/g, '');
  if (raw === '' || raw === '-' || raw === '+') {
    return 0;
  }

  if (!/^[+-]?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw)) {
    throw new LedgerError(`Invalid amount "${value}". Use up to 2 decimal places.`);
  }

  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  const [wholePart = '0', fracPart = ''] = unsigned.split('.');
  const centsStr = fracPart.padEnd(2, '0');
  const cents = Number(wholePart) * 100 + Number(centsStr);

  if (!Number.isSafeInteger(cents)) {
    throw new LedgerError(`Amount "${value}" is out of supported range.`);
  }

  return negative && cents !== 0 ? -cents : cents;
}

export function validateDate(dateStr) {
  if (typeof dateStr !== 'string' || !dateStr.trim()) {
    throw new LedgerError('Date must be in YYYY-MM-DD or ISO-8601 UTC format.');
  }

  const trimmed = dateStr.trim();

  // Bare YYYY-MM-DD calendar date -> canonical UTC midnight ISO string
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new LedgerError(`Invalid calendar date "${dateStr}".`);
    }
    return parsed.toISOString();
  }

  // Full ISO-8601 timestamp with Z or explicit offset -> normalize to UTC ISO-8601
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new LedgerError(`Invalid date/time "${dateStr}".`);
    }
    return parsed.toISOString();
  }

  throw new LedgerError('Date must be in YYYY-MM-DD or ISO-8601 UTC format.');
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore if transaction was already rolled back by SQLite
    }
    throw err;
  }
}

function mapCreatedBy(row) {
  const id =
    row.createdByUserId !== null && row.createdByUserId !== undefined
      ? Number(row.createdByUserId)
      : null;
  const username = row.createdByUsername || row.userUsername || 'system';
  const displayName = row.userDisplayName || row.createdByUsername || 'System';
  const timezone = row.createdByTimezone || DEFAULT_TIMEZONE;
  const tzName = row.createdByTzName || '';
  return { id, username, displayName, timezone, tzName };
}

function mapRecordedTimestamps(row) {
  const createdAt = normalizeUtcTimestamp(row.createdAt);
  const timezone = row.createdByTimezone || DEFAULT_TIMEZONE;
  const fallback =
    !row.createdAtLocal || !row.createdByTzName
      ? formatLocalTimestampWithOffset(createdAt, timezone)
      : null;
  return {
    createdAt,
    createdAtLocal: row.createdAtLocal || fallback.localIso,
    createdByTimezone: timezone,
    createdByTzName: row.createdByTzName || fallback.tzName,
  };
}

export function createLedger(db) {
  const selectAllLedgers = db.prepare(`
    SELECT
      l.id,
      l.name,
      l.currency,
      l.fiscal_year_start_month AS fiscalYearStartMonth,
      l.fiscal_year_start AS fiscalYearStart,
      l.fiscal_year_end AS fiscalYearEnd,
      l.accounting_method AS accountingMethod,
      l.description,
      l.created_at AS createdAt,
      COUNT(DISTINCT je.id) AS entryCount
    FROM ledgers l
    LEFT JOIN journal_entries je ON je.ledger_id = l.id
    GROUP BY l.id
    ORDER BY l.id ASC
  `);

  const selectLedgerById = db.prepare(`
    SELECT
      id,
      name,
      currency,
      fiscal_year_start_month AS fiscalYearStartMonth,
      fiscal_year_start AS fiscalYearStart,
      fiscal_year_end AS fiscalYearEnd,
      accounting_method AS accountingMethod,
      description,
      created_at AS createdAt
    FROM ledgers
    WHERE id = ?
  `);

  const selectFirstLedger = db.prepare(`
    SELECT
      id,
      name,
      currency,
      fiscal_year_start_month AS fiscalYearStartMonth,
      fiscal_year_start AS fiscalYearStart,
      fiscal_year_end AS fiscalYearEnd,
      accounting_method AS accountingMethod,
      description,
      created_at AS createdAt
    FROM ledgers
    ORDER BY id ASC
    LIMIT 1
  `);

  const selectAccountsWithTotals = db.prepare(`
    SELECT
      a.id,
      a.ledger_id AS ledgerId,
      a.code,
      a.name,
      a.type,
      a.is_system AS isSystem,
      COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
      COALESCE(SUM(jl.credit_cents), 0) AS creditCents
    FROM accounts a
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    WHERE a.ledger_id = ?
    GROUP BY a.id
    ORDER BY a.code ASC, a.id ASC
  `);

  const selectAccountByIdAndLedger = db.prepare(
    'SELECT id, ledger_id AS ledgerId, code, name, type, is_system AS isSystem FROM accounts WHERE id = ? AND ledger_id = ?'
  );

  const selectOpeningEquityAccount = db.prepare(
    'SELECT id, ledger_id AS ledgerId, code, name, type, is_system AS isSystem FROM accounts WHERE ledger_id = ? AND (code = ? OR is_system = 1) LIMIT 1'
  );

  const selectActiveUserById = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.display_name AS displayName,
      u.is_disabled AS isDisabled,
      CASE
        WHEN u.use_system_regional = 1 THEN COALESCE((SELECT timezone FROM system_settings WHERE id = 1), u.timezone)
        ELSE u.timezone
      END AS timezone
    FROM users u
    WHERE u.id = ?
  `);

  const selectEntryBalanceCheck = db.prepare(`
    SELECT
      COUNT(*) AS lineCount,
      COALESCE(SUM(debit_cents), 0) AS totalDebit,
      COALESCE(SUM(credit_cents), 0) AS totalCredit
    FROM journal_lines
    WHERE entry_id = ?
  `);

  function resolveActor(actor) {
    if (!actor) {
      return { id: null, username: 'system', timezone: DEFAULT_TIMEZONE };
    }
    const userId = Number(actor.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new LedgerError('Invalid acting user for transaction.', 401);
    }
    const row = selectActiveUserById.get(userId);
    if (!row) {
      throw new LedgerError('Acting user no longer exists.', 401);
    }
    if (row.isDisabled) {
      throw new LedgerError('Disabled users cannot record transactions.', 403);
    }
    return {
      id: Number(row.id),
      username: row.username,
      timezone: row.timezone || DEFAULT_TIMEZONE,
    };
  }

  function verifyEntryBalancedInDb(entryId) {
    const check = selectEntryBalanceCheck.get(entryId);
    const lineCount = Number(check.lineCount);
    const totalDebit = Number(check.totalDebit);
    const totalCredit = Number(check.totalCredit);
    if (lineCount < 2 || totalDebit <= 0 || totalDebit !== totalCredit) {
      throw new LedgerError(
        'Double-entry invariant failed in database transaction; rolled back.',
        500
      );
    }
  }

  function mapLedgerRow(row) {
    const currency = row.currency || DEFAULT_CURRENCY;
    const createdAt = normalizeUtcTimestamp(row.createdAt);
    const fallbackFy = computeDefaultFiscalYear(currency, createdAt);
    return {
      id: Number(row.id),
      name: row.name,
      currency,
      fiscalYearStartMonth: Number(row.fiscalYearStartMonth ?? fallbackFy.fiscalYearStartMonth),
      fiscalYearStart: row.fiscalYearStart
        ? normalizeUtcTimestamp(row.fiscalYearStart)
        : fallbackFy.fiscalYearStart,
      fiscalYearEnd: row.fiscalYearEnd
        ? normalizeUtcTimestamp(row.fiscalYearEnd)
        : fallbackFy.fiscalYearEnd,
      accountingMethod: row.accountingMethod || DEFAULT_ACCOUNTING_METHOD,
      description: row.description || '',
      createdAt,
    };
  }

  function validateCurrency(currency) {
    const clean =
      typeof currency === 'string' && currency.trim()
        ? currency.trim().toUpperCase()
        : DEFAULT_CURRENCY;
    if (!/^[A-Z]{3}$/.test(clean)) {
      throw new LedgerError('Currency must be a 3-letter ISO code (e.g. AUD, USD, GBP, EUR).');
    }
    try {
      new Intl.NumberFormat('en-US', { style: 'currency', currency: clean });
      return clean;
    } catch {
      throw new LedgerError(`Unsupported currency code "${clean}".`);
    }
  }

  function resolveLedger(ledgerId) {
    if (ledgerId === undefined || ledgerId === null || ledgerId === '') {
      const first = selectFirstLedger.get();
      if (!first) {
        throw new LedgerError('No bookkeeping system exists.', 500);
      }
      return mapLedgerRow(first);
    }

    const id = Number(ledgerId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid system ID.', 400);
    }

    const found = selectLedgerById.get(id);
    if (!found) {
      throw new LedgerError('Bookkeeping system not found.', 404);
    }

    return mapLedgerRow(found);
  }

  function listLedgers() {
    return selectAllLedgers.all().map((row) => ({
      ...mapLedgerRow(row),
      entryCount: Number(row.entryCount ?? 0),
    }));
  }

  function createLedgerSystem(
    {
      name,
      currency = DEFAULT_CURRENCY,
      fiscalYearStart,
      fiscalYearEnd,
      fiscalYearStartMonth,
      accountingMethod = DEFAULT_ACCOUNTING_METHOD,
      description = '',
      accounts = null,
      openingDate = null,
      openingDescription = 'Opening Balances',
      openingBalances = [],
    },
    actor = null
  ) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 80) {
      throw new LedgerError('System name is required (1–80 characters).');
    }

    const cleanCurrency = validateCurrency(currency);
    const hasOpeningBalances = Array.isArray(openingBalances) && openingBalances.length > 0;
    if (hasOpeningBalances && actor?.role && actor.role !== 'admin') {
      throw new LedgerError('Administrator access required to set opening balances.', 403);
    }
    const validOpeningDate = hasOpeningBalances
      ? validateDate(openingDate || utcNowIso())
      : openingDate
        ? validateDate(openingDate)
        : null;

    const defaultFy = computeDefaultFiscalYear(cleanCurrency, validOpeningDate || utcNowIso());
    const validFyStart = fiscalYearStart ? validateDate(fiscalYearStart) : defaultFy.fiscalYearStart;
    const validFyEnd = fiscalYearEnd ? validateDate(fiscalYearEnd) : defaultFy.fiscalYearEnd;

    if (Date.parse(validFyEnd) <= Date.parse(validFyStart)) {
      throw new LedgerError('Fiscal year end date must be after the fiscal year start date.');
    }

    const cleanMonth =
      fiscalYearStartMonth !== undefined &&
      fiscalYearStartMonth !== null &&
      fiscalYearStartMonth !== ''
        ? Number(fiscalYearStartMonth)
        : new Date(validFyStart).getUTCMonth() + 1;
    if (!Number.isInteger(cleanMonth) || cleanMonth < 1 || cleanMonth > 12) {
      throw new LedgerError('Fiscal year start month must be between 1 and 12.');
    }

    const cleanMethod =
      typeof accountingMethod === 'string' && accountingMethod.trim()
        ? accountingMethod.trim().toLowerCase()
        : DEFAULT_ACCOUNTING_METHOD;
    if (!ACCOUNTING_METHODS.includes(cleanMethod)) {
      throw new LedgerError(`Accounting method must be one of: ${ACCOUNTING_METHODS.join(', ')}.`);
    }

    const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 300) : '';
    const cleanOpeningDesc =
      typeof openingDescription === 'string' && openingDescription.trim()
        ? openingDescription.trim().slice(0, 200)
        : 'Opening Balances';

    try {
      const newId = runInTransaction(db, () => {
        const resolvedActor = resolveActor(actor);
        const nowIso = utcNowIso();

        const info = db
          .prepare(
            'INSERT INTO ledgers (name, currency, fiscal_year_start_month, fiscal_year_start, fiscal_year_end, accounting_method, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            cleanName,
            cleanCurrency,
            cleanMonth,
            validFyStart,
            validFyEnd,
            cleanMethod,
            cleanDesc,
            nowIso
          );
        const ledgerId = Number(info.lastInsertRowid);

        const codeToAccount = new Map();

        if (Array.isArray(accounts)) {
          if (accounts.length === 0) {
            throw new LedgerError('Provide at least one account in the Chart of Accounts.');
          }
          const seenCodes = new Set();
          let hasSystemOpeningEquity = false;
          const insertAcc = db.prepare(
            'INSERT INTO accounts (ledger_id, code, name, type, is_system, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          );

          for (let i = 0; i < accounts.length; i++) {
            const raw = accounts[i];
            const cleanCode = typeof raw?.code === 'string' ? raw.code.trim() : '';
            const cleanAccName = typeof raw?.name === 'string' ? raw.name.trim() : '';
            const cleanType = typeof raw?.type === 'string' ? raw.type.trim().toLowerCase() : '';
            const isSystem = Boolean(raw?.isSystem) || cleanCode === OPENING_EQUITY_CODE;

            if (!cleanCode || cleanCode.length > 20) {
              throw new LedgerError(`Account #${i + 1}: code is required (1–20 characters).`);
            }
            if (!cleanAccName || cleanAccName.length > 100) {
              throw new LedgerError(`Account "${cleanCode}": name is required (1–100 characters).`);
            }
            if (!ACCOUNT_TYPES.includes(cleanType)) {
              throw new LedgerError(
                `Account "${cleanCode}": type must be one of ${ACCOUNT_TYPES.join(', ')}.`
              );
            }
            if (seenCodes.has(cleanCode)) {
              throw new LedgerError(`Duplicate account code "${cleanCode}" in Chart of Accounts.`);
            }
            seenCodes.add(cleanCode);

            if (isSystem) {
              if (cleanType !== 'equity') {
                throw new LedgerError('Opening Balance Equity must be an equity account.');
              }
              hasSystemOpeningEquity = true;
            }

            const accInfo = insertAcc.run(
              ledgerId,
              cleanCode,
              cleanAccName,
              cleanType,
              isSystem ? 1 : 0,
              nowIso
            );
            codeToAccount.set(cleanCode, {
              id: Number(accInfo.lastInsertRowid),
              code: cleanCode,
              name: cleanAccName,
              type: cleanType,
              isSystem,
            });
          }

          if (!hasSystemOpeningEquity) {
            const eqInfo = insertAcc.run(
              ledgerId,
              OPENING_EQUITY_CODE,
              'Opening Balance Equity',
              'equity',
              1,
              nowIso
            );
            codeToAccount.set(OPENING_EQUITY_CODE, {
              id: Number(eqInfo.lastInsertRowid),
              code: OPENING_EQUITY_CODE,
              name: 'Opening Balance Equity',
              type: 'equity',
              isSystem: true,
            });
          }
        } else {
          seedDefaultAccounts(db, ledgerId);
          for (const row of db
            .prepare(
              'SELECT id, code, name, type, is_system AS isSystem FROM accounts WHERE ledger_id = ?'
            )
            .all(ledgerId)) {
            codeToAccount.set(row.code, {
              id: Number(row.id),
              code: row.code,
              name: row.name,
              type: row.type,
              isSystem: Boolean(row.isSystem),
            });
          }
        }

        // Optional initial opening balances posted atomically in the same DB transaction
        if (hasOpeningBalances) {
          const openingEquity =
            [...codeToAccount.values()].find((a) => a.isSystem) ||
            codeToAccount.get(OPENING_EQUITY_CODE);

          const seenCodes = new Set();
          const lines = [];

          for (const item of openingBalances) {
            const code = typeof item?.accountCode === 'string' ? item.accountCode.trim() : '';
            const account = codeToAccount.get(code);
            if (!account) {
              throw new LedgerError(
                `Opening balance references unknown account code "${code}".`
              );
            }
            if (seenCodes.has(code)) {
              throw new LedgerError(`Duplicate opening balance for account "${code}".`);
            }
            seenCodes.add(code);

            const cents =
              item.balanceCents !== undefined
                ? Number(item.balanceCents)
                : parseAmountToCents(item.amount);
            if (!Number.isSafeInteger(cents)) {
              throw new LedgerError(`Invalid opening balance for account "${account.name}".`);
            }
            if (account.isSystem) {
              if (cents !== 0) {
                throw new LedgerError(
                  `${account.name} is automatically calculated as the offsetting equity entry.`
                );
              }
              continue;
            }
            if (cents === 0) continue;

            const debitNormal = isDebitNormal(account.type);
            lines.push({
              accountId: account.id,
              debitCents: debitNormal ? (cents > 0 ? cents : 0) : cents < 0 ? -cents : 0,
              creditCents: debitNormal ? (cents < 0 ? -cents : 0) : cents > 0 ? cents : 0,
              memo: 'Opening balance',
            });
          }

          if (lines.length > 0) {
            const totalDebit = lines.reduce((s, l) => s + l.debitCents, 0);
            const totalCredit = lines.reduce((s, l) => s + l.creditCents, 0);
            if (totalDebit !== totalCredit) {
              const diff = totalDebit - totalCredit;
              lines.push({
                accountId: openingEquity.id,
                debitCents: diff < 0 ? -diff : 0,
                creditCents: diff > 0 ? diff : 0,
                memo: 'Auto-offset to balance opening entry',
              });
            }

            const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
            const entryInfo = db
              .prepare(
                "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type, created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at) VALUES (?, ?, ?, 'opening', ?, ?, ?, ?, ?, ?)"
              )
              .run(
                ledgerId,
                validOpeningDate,
                cleanOpeningDesc,
                resolvedActor.id,
                resolvedActor.username,
                localStamp.timezone,
                localStamp.tzName,
                localStamp.localIso,
                nowIso
              );
            const entryId = Number(entryInfo.lastInsertRowid);
            const insertLine = db.prepare(
              'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
            );
            for (const line of lines) {
              insertLine.run(entryId, line.accountId, line.debitCents, line.creditCents, line.memo);
            }
            verifyEntryBalancedInDb(entryId);
          }
        }

        return ledgerId;
      });
      return resolveLedger(newId);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`A bookkeeping system named "${cleanName}" already exists.`, 409);
      }
      throw err;
    }
  }

  function deleteLedgerSystem(ledgerId) {
    return runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const total = Number(db.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count);
      if (total <= 1) {
        throw new LedgerError('Cannot delete the only bookkeeping system.', 400);
      }

      // Delete entries first so journal_lines cascade cleanly before accounts are removed
      db.prepare('DELETE FROM journal_entries WHERE ledger_id = ?').run(ledger.id);
      db.prepare('DELETE FROM accounts WHERE ledger_id = ?').run(ledger.id);
      db.prepare('DELETE FROM ledgers WHERE id = ?').run(ledger.id);

      return { deletedId: ledger.id, deletedName: ledger.name };
    });
  }

  function mapAccountRow(row) {
    const debitNormal = isDebitNormal(row.type);
    const debitCents = Number(row.debitCents ?? 0);
    const creditCents = Number(row.creditCents ?? 0);
    const balanceCents = debitNormal ? debitCents - creditCents : creditCents - debitCents;

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      code: row.code,
      name: row.name,
      type: row.type,
      isSystem: Boolean(row.isSystem),
      normalSide: debitNormal ? 'debit' : 'credit',
      debitCents,
      creditCents,
      balanceCents,
    };
  }

  function listAccounts(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    return selectAccountsWithTotals.all(ledger.id).map(mapAccountRow);
  }

  function createAccount({ code, name, type }, ledgerId) {
    const cleanCode = typeof code === 'string' ? code.trim() : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';

    if (!cleanCode || cleanCode.length > 20) {
      throw new LedgerError('Account code is required (1–20 characters).');
    }
    if (!cleanName || cleanName.length > 100) {
      throw new LedgerError('Account name is required (1–100 characters).');
    }
    if (!ACCOUNT_TYPES.includes(cleanType)) {
      throw new LedgerError(`Account type must be one of: ${ACCOUNT_TYPES.join(', ')}.`);
    }

    try {
      return runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const info = db
          .prepare(
            'INSERT INTO accounts (ledger_id, code, name, type, is_system, created_at) VALUES (?, ?, ?, ?, 0, ?)'
          )
          .run(ledger.id, cleanCode, cleanName, cleanType, utcNowIso());

        const created = selectAccountByIdAndLedger.get(info.lastInsertRowid, ledger.id);
        return mapAccountRow({ ...created, debitCents: 0, creditCents: 0 });
      });
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Account code "${cleanCode}" already exists in this system.`, 409);
      }
      throw err;
    }
  }

  function deleteAccount(accountId, ledgerId) {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid account ID.');
    }

    return runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const account = selectAccountByIdAndLedger.get(id, ledger.id);
      if (!account) {
        throw new LedgerError('Account not found.', 404);
      }
      if (account.isSystem) {
        throw new LedgerError('System accounts cannot be deleted.', 400);
      }

      const usage = db
        .prepare('SELECT COUNT(*) AS count FROM journal_lines WHERE account_id = ?')
        .get(id);
      if (Number(usage.count) > 0) {
        throw new LedgerError(
          'Cannot delete an account that is used in journal entries. Set its balance to 0 first.',
          409
        );
      }

      db.prepare('DELETE FROM accounts WHERE id = ? AND ledger_id = ?').run(id, ledger.id);
      return { deletedId: id };
    });
  }

  function getOpeningBalances(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const entry = db
      .prepare(`
        SELECT
          je.id,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          je.created_by_user_id AS createdByUserId,
          je.created_by_username AS createdByUsername,
          je.created_by_timezone AS createdByTimezone,
          je.created_by_tz_name AS createdByTzName,
          je.created_at_local AS createdAtLocal,
          je.created_at AS createdAt,
          u.username AS userUsername,
          u.display_name AS userDisplayName
        FROM journal_entries je
        LEFT JOIN users u ON u.id = je.created_by_user_id
        WHERE je.ledger_id = ? AND je.entry_type = 'opening'
        ORDER BY je.id DESC
        LIMIT 1
      `)
      .get(ledger.id);

    if (!entry) {
      return {
        entry: null,
        balances: [],
      };
    }

    const lines = db
      .prepare(`
        SELECT
          jl.id,
          jl.account_id AS accountId,
          a.code AS accountCode,
          a.name AS accountName,
          a.type AS accountType,
          a.is_system AS isSystem,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents,
          jl.memo
        FROM journal_lines jl
        JOIN accounts a ON a.id = jl.account_id
        WHERE jl.entry_id = ?
        ORDER BY a.code ASC, jl.id ASC
      `)
      .all(entry.id)
      .map((line) => ({
        id: Number(line.id),
        accountId: Number(line.accountId),
        accountCode: line.accountCode,
        accountName: line.accountName,
        accountType: line.accountType,
        isSystem: Boolean(line.isSystem),
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        memo: line.memo,
      }));

    const balances = lines
      .filter((line) => !line.isSystem)
      .map((line) => {
        const balanceCents = isDebitNormal(line.accountType)
          ? line.debitCents - line.creditCents
          : line.creditCents - line.debitCents;
        return {
          accountId: line.accountId,
          balanceCents,
        };
      });

    return {
      entry: {
        id: Number(entry.id),
        entryDate: normalizeUtcTimestamp(entry.entryDate),
        description: entry.description,
        entryType: entry.entryType,
        ...mapRecordedTimestamps(entry),
        createdBy: mapCreatedBy(entry),
        lines,
      },
      balances,
    };
  }

  function saveOpeningBalances(
    { entryDate, description = 'Opening Balances', balances = [] },
    ledgerId,
    actor = null
  ) {
    if (actor?.role && actor.role !== 'admin') {
      throw new LedgerError('Administrator access required to set opening balances.', 403);
    }

    const validDate = validateDate(entryDate);
    const cleanDescription =
      typeof description === 'string' && description.trim()
        ? description.trim()
        : 'Opening Balances';

    if (!Array.isArray(balances)) {
      throw new LedgerError('Balances must be an array.');
    }

    const savedLedgerId = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);

      const openingEquity = selectOpeningEquityAccount.get(ledger.id, OPENING_EQUITY_CODE);
      if (!openingEquity) {
        throw new LedgerError('Opening Balance Equity system account is missing.', 500);
      }

      const seenAccountIds = new Set();
      const lines = [];

      for (const item of balances) {
        const accountId = Number(item?.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          throw new LedgerError('Each opening balance must specify a valid accountId.');
        }
        if (seenAccountIds.has(accountId)) {
          throw new LedgerError(`Duplicate accountId ${accountId} in opening balances.`);
        }
        seenAccountIds.add(accountId);

        const account = selectAccountByIdAndLedger.get(accountId, ledger.id);
        if (!account) {
          throw new LedgerError(`Account ID ${accountId} does not exist in this system.`);
        }

        const cents =
          item.balanceCents !== undefined
            ? Number(item.balanceCents)
            : parseAmountToCents(item.amount);

        if (!Number.isSafeInteger(cents)) {
          throw new LedgerError(`Invalid balanceCents for account "${account.name}".`);
        }

        if (account.isSystem) {
          if (cents !== 0) {
            throw new LedgerError(
              `${account.name} is automatically calculated as the offsetting equity entry.`
            );
          }
          continue;
        }

        if (cents === 0) {
          continue;
        }

        const debitNormal = isDebitNormal(account.type);
        const debitCents = debitNormal ? (cents > 0 ? cents : 0) : cents < 0 ? -cents : 0;
        const creditCents = debitNormal ? (cents < 0 ? -cents : 0) : cents > 0 ? cents : 0;

        lines.push({
          accountId: Number(account.id),
          debitCents,
          creditCents,
          memo: 'Opening balance',
        });
      }

      let totalDebitCents = lines.reduce((sum, l) => sum + l.debitCents, 0);
      let totalCreditCents = lines.reduce((sum, l) => sum + l.creditCents, 0);

      if (lines.length > 0 && totalDebitCents !== totalCreditCents) {
        const diff = totalDebitCents - totalCreditCents;
        lines.push({
          accountId: Number(openingEquity.id),
          debitCents: diff < 0 ? -diff : 0,
          creditCents: diff > 0 ? diff : 0,
          memo: 'Auto-offset to balance opening entry',
        });
        totalDebitCents = lines.reduce((sum, l) => sum + l.debitCents, 0);
        totalCreditCents = lines.reduce((sum, l) => sum + l.creditCents, 0);
      }

      if (lines.length > 0) {
        if (lines.length < 2) {
          throw new LedgerError('A journal entry must have at least two lines.');
        }
        if (totalDebitCents !== totalCreditCents) {
          throw new LedgerError(
            'Double-entry invariant violated: debits do not equal credits.',
            500
          );
        }
      }

      db.prepare("DELETE FROM journal_entries WHERE ledger_id = ? AND entry_type = 'opening'").run(
        ledger.id
      );

      if (lines.length === 0) {
        return ledger.id;
      }

      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
      const entryInfo = db
        .prepare(
          "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type, created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at) VALUES (?, ?, ?, 'opening', ?, ?, ?, ?, ?, ?)"
        )
        .run(
          ledger.id,
          validDate,
          cleanDescription,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const entryId = Number(entryInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const line of lines) {
        insertLine.run(entryId, line.accountId, line.debitCents, line.creditCents, line.memo);
      }

      // Verify double-entry balance inside the same database transaction before commit
      verifyEntryBalancedInDb(entryId);
      return ledger.id;
    });

    return getOpeningBalances(savedLedgerId);
  }

  function getJournalEntryById(entryId, ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const entry = db
      .prepare(`
        SELECT
          je.id,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          je.reverses_entry_id AS reversesEntryId,
          je.voided_by_entry_id AS voidedByEntryId,
          je.void_reason AS voidReason,
          je.created_by_user_id AS createdByUserId,
          je.created_by_username AS createdByUsername,
          je.created_by_timezone AS createdByTimezone,
          je.created_by_tz_name AS createdByTzName,
          je.created_at_local AS createdAtLocal,
          je.created_at AS createdAt,
          u.username AS userUsername,
          u.display_name AS userDisplayName
        FROM journal_entries je
        LEFT JOIN users u ON u.id = je.created_by_user_id
        WHERE je.id = ? AND je.ledger_id = ?
      `)
      .get(entryId, ledger.id);

    if (!entry) return null;

    const lines = db
      .prepare(`
        SELECT
          jl.id,
          jl.account_id AS accountId,
          a.code AS accountCode,
          a.name AS accountName,
          a.type AS accountType,
          a.is_system AS isSystem,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents,
          jl.memo
        FROM journal_lines jl
        JOIN accounts a ON a.id = jl.account_id
        WHERE jl.entry_id = ?
        ORDER BY jl.debit_cents DESC, a.code ASC, jl.id ASC
      `)
      .all(entry.id)
      .map((line) => ({
        id: Number(line.id),
        accountId: Number(line.accountId),
        accountCode: line.accountCode,
        accountName: line.accountName,
        accountType: line.accountType,
        isSystem: Boolean(line.isSystem),
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        memo: line.memo,
      }));

    const reversesEntryId = entry.reversesEntryId !== null ? Number(entry.reversesEntryId) : null;
    const voidedByEntryId = entry.voidedByEntryId !== null ? Number(entry.voidedByEntryId) : null;

    return {
      id: Number(entry.id),
      entryDate: normalizeUtcTimestamp(entry.entryDate),
      description: entry.description,
      entryType: entry.entryType,
      reversesEntryId,
      voidedByEntryId,
      isVoided: voidedByEntryId !== null,
      voidReason: entry.voidReason || '',
      ...mapRecordedTimestamps(entry),
      createdBy: mapCreatedBy(entry),
      totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
      totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
      lines,
    };
  }

  function createJournalEntry({ entryDate, description, lines = [] }, ledgerId, actor = null) {
    const validDate = validateDate(entryDate);
    const cleanDescription = typeof description === 'string' ? description.trim() : '';

    if (!cleanDescription || cleanDescription.length > 200) {
      throw new LedgerError('Description is required (1–200 characters).');
    }
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new LedgerError('A journal entry requires at least two lines.');
    }

    const { entryId, resolvedLedgerId } = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);
      const normalizedLines = [];

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const accountId = Number(rawLine?.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          throw new LedgerError(`Line ${i + 1}: select a valid account.`);
        }

        const account = selectAccountByIdAndLedger.get(accountId, ledger.id);
        if (!account) {
          throw new LedgerError(
            `Line ${i + 1}: account ID ${accountId} does not exist in this system.`
          );
        }

        const debitCents =
          rawLine.debitCents !== undefined
            ? Number(rawLine.debitCents)
            : parseAmountToCents(rawLine.debit);
        const creditCents =
          rawLine.creditCents !== undefined
            ? Number(rawLine.creditCents)
            : parseAmountToCents(rawLine.credit);

        if (!Number.isSafeInteger(debitCents) || debitCents < 0) {
          throw new LedgerError(
            `Line ${i + 1}: debit amount must be a non-negative currency value.`
          );
        }
        if (!Number.isSafeInteger(creditCents) || creditCents < 0) {
          throw new LedgerError(
            `Line ${i + 1}: credit amount must be a non-negative currency value.`
          );
        }
        if (debitCents > 0 && creditCents > 0) {
          throw new LedgerError(`Line ${i + 1}: enter either a debit or a credit, not both.`);
        }
        if (debitCents === 0 && creditCents === 0) {
          throw new LedgerError(`Line ${i + 1}: enter an amount greater than $0.00.`);
        }

        const memo = typeof rawLine.memo === 'string' ? rawLine.memo.trim().slice(0, 200) : '';
        normalizedLines.push({
          accountId: Number(account.id),
          debitCents,
          creditCents,
          memo,
        });
      }

      const totalDebitCents = normalizedLines.reduce((sum, l) => sum + l.debitCents, 0);
      const totalCreditCents = normalizedLines.reduce((sum, l) => sum + l.creditCents, 0);

      if (totalDebitCents === 0 || totalDebitCents !== totalCreditCents) {
        throw new LedgerError(
          `Entry is out of balance: debits ($${(totalDebitCents / 100).toFixed(2)}) must equal credits ($${(totalCreditCents / 100).toFixed(2)}).`
        );
      }

      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
      const entryInfo = db
        .prepare(
          "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type, created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at) VALUES (?, ?, ?, 'standard', ?, ?, ?, ?, ?, ?)"
        )
        .run(
          ledger.id,
          validDate,
          cleanDescription,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const newEntryId = Number(entryInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const line of normalizedLines) {
        insertLine.run(newEntryId, line.accountId, line.debitCents, line.creditCents, line.memo);
      }

      // Verify double-entry balance inside the same database transaction before commit
      verifyEntryBalancedInDb(newEntryId);

      return { entryId: newEntryId, resolvedLedgerId: ledger.id };
    });

    return getJournalEntryById(entryId, resolvedLedgerId);
  }

  function voidJournalEntry(
    entryId,
    { reason = '', reversalDate = null } = {},
    ledgerId,
    actor = null
  ) {
    const id = Number(entryId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid journal entry ID.');
    }

    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';

    const { resolvedLedgerId, reversalId } = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);

      const original = db
        .prepare(`
          SELECT
            id,
            entry_date AS entryDate,
            description,
            entry_type AS entryType,
            voided_by_entry_id AS voidedByEntryId
          FROM journal_entries
          WHERE id = ? AND ledger_id = ?
        `)
        .get(id, ledger.id);

      if (!original) {
        throw new LedgerError('Journal entry not found.', 404);
      }
      if (original.entryType === 'opening') {
        throw new LedgerError(
          'Opening balance entries should be updated or cleared from Opening Balances.',
          400
        );
      }
      if (original.entryType === 'reversal') {
        throw new LedgerError('Reversing entries cannot be voided.', 400);
      }
      if (original.voidedByEntryId !== null) {
        throw new LedgerError('This journal entry has already been voided.', 409);
      }

      const originalLines = db
        .prepare(`
          SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents, memo
          FROM journal_lines
          WHERE entry_id = ?
          ORDER BY id ASC
        `)
        .all(id);

      if (originalLines.length < 2) {
        throw new LedgerError('Original journal entry has no valid lines to reverse.', 500);
      }

      const validReversalDate =
        reversalDate !== null && reversalDate !== undefined && reversalDate !== ''
          ? validateDate(reversalDate)
          : normalizeUtcTimestamp(original.entryDate);

      const reversalDesc = `Void: ${original.description}`.slice(0, 200);
      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);

      const reversalInfo = db
        .prepare(`
          INSERT INTO journal_entries (
            ledger_id,
            entry_date,
            description,
            entry_type,
            reverses_entry_id,
            void_reason,
            created_by_user_id,
            created_by_username,
            created_by_timezone,
            created_by_tz_name,
            created_at_local,
            created_at
          ) VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          ledger.id,
          validReversalDate,
          reversalDesc,
          id,
          cleanReason,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const newReversalId = Number(reversalInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const line of originalLines) {
        const reversalMemo = line.memo
          ? `Reversal: ${line.memo}`.slice(0, 200)
          : `Reversal of entry #${id}`;
        // Swap debit and credit on every line so net account effect returns to zero
        insertLine.run(
          newReversalId,
          Number(line.accountId),
          Number(line.creditCents),
          Number(line.debitCents),
          reversalMemo
        );
      }

      verifyEntryBalancedInDb(newReversalId);

      db.prepare(
        'UPDATE journal_entries SET voided_by_entry_id = ?, void_reason = ? WHERE id = ? AND ledger_id = ?'
      ).run(newReversalId, cleanReason, id, ledger.id);

      return { resolvedLedgerId: ledger.id, reversalId: newReversalId };
    });

    return {
      originalEntry: getJournalEntryById(id, resolvedLedgerId),
      reversalEntry: getJournalEntryById(reversalId, resolvedLedgerId),
    };
  }

  function listJournalEntries(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const entries = db
      .prepare(`
        SELECT
          je.id,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          je.reverses_entry_id AS reversesEntryId,
          je.voided_by_entry_id AS voidedByEntryId,
          je.void_reason AS voidReason,
          je.created_by_user_id AS createdByUserId,
          je.created_by_username AS createdByUsername,
          je.created_by_timezone AS createdByTimezone,
          je.created_by_tz_name AS createdByTzName,
          je.created_at_local AS createdAtLocal,
          je.created_at AS createdAt,
          u.username AS userUsername,
          u.display_name AS userDisplayName
        FROM journal_entries je
        LEFT JOIN users u ON u.id = je.created_by_user_id
        WHERE je.ledger_id = ?
        ORDER BY je.entry_date DESC, je.id DESC
      `)
      .all(ledger.id);

    const selectLines = db.prepare(`
      SELECT
        jl.id,
        jl.account_id AS accountId,
        a.code AS accountCode,
        a.name AS accountName,
        a.type AS accountType,
        a.is_system AS isSystem,
        jl.debit_cents AS debitCents,
        jl.credit_cents AS creditCents,
        jl.memo
      FROM journal_lines jl
      JOIN accounts a ON a.id = jl.account_id
      WHERE jl.entry_id = ?
      ORDER BY jl.debit_cents DESC, a.code ASC, jl.id ASC
    `);

    return entries.map((entry) => {
      const lines = selectLines.all(entry.id).map((line) => ({
        id: Number(line.id),
        accountId: Number(line.accountId),
        accountCode: line.accountCode,
        accountName: line.accountName,
        accountType: line.accountType,
        isSystem: Boolean(line.isSystem),
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        memo: line.memo,
      }));

      const reversesEntryId =
        entry.reversesEntryId !== null ? Number(entry.reversesEntryId) : null;
      const voidedByEntryId =
        entry.voidedByEntryId !== null ? Number(entry.voidedByEntryId) : null;

      return {
        id: Number(entry.id),
        entryDate: normalizeUtcTimestamp(entry.entryDate),
        description: entry.description,
        entryType: entry.entryType,
        reversesEntryId,
        voidedByEntryId,
        isVoided: voidedByEntryId !== null,
        voidReason: entry.voidReason || '',
        ...mapRecordedTimestamps(entry),
        createdBy: mapCreatedBy(entry),
        totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
        totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
        lines,
      };
    });
  }

  function getSummary(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const accounts = listAccounts(ledger.id);
    let totalDebitCents = 0;
    let totalCreditCents = 0;
    let assetsCents = 0;
    let liabilitiesCents = 0;
    let equityCents = 0;
    let incomeCents = 0;
    let expensesCents = 0;

    for (const account of accounts) {
      totalDebitCents += account.debitCents;
      totalCreditCents += account.creditCents;

      switch (account.type) {
        case 'asset':
          assetsCents += account.balanceCents;
          break;
        case 'liability':
          liabilitiesCents += account.balanceCents;
          break;
        case 'equity':
          equityCents += account.balanceCents;
          break;
        case 'income':
          incomeCents += account.balanceCents;
          break;
        case 'expense':
          expensesCents += account.balanceCents;
          break;
      }
    }

    const netIncomeCents = incomeCents - expensesCents;

    return {
      activeLedger: ledger,
      accounts,
      totals: {
        totalDebitCents,
        totalCreditCents,
        isTrialBalanceBalanced: totalDebitCents === totalCreditCents,
        assetsCents,
        liabilitiesCents,
        equityCents,
        incomeCents,
        expensesCents,
        netIncomeCents,
        isAccountingEquationBalanced:
          assetsCents === liabilitiesCents + equityCents + netIncomeCents,
      },
    };
  }

  return {
    resolveLedger,
    listLedgers,
    createLedgerSystem,
    deleteLedgerSystem,
    listAccounts,
    createAccount,
    deleteAccount,
    getOpeningBalances,
    saveOpeningBalances,
    createJournalEntry,
    voidJournalEntry,
    listJournalEntries,
    getSummary,
  };
}
