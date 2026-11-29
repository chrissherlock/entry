import { OPENING_EQUITY_CODE } from './db.js';

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
const DEBIT_NORMAL_TYPES = new Set(['asset', 'expense']);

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
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new LedgerError('Date must be in YYYY-MM-DD format.');
  }

  const [year, month, day] = dateStr.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new LedgerError(`Invalid calendar date "${dateStr}".`);
  }

  return dateStr;
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function createLedger(db) {
  const selectAccountsWithTotals = db.prepare(`
    SELECT
      a.id,
      a.code,
      a.name,
      a.type,
      a.is_system AS isSystem,
      COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
      COALESCE(SUM(jl.credit_cents), 0) AS creditCents
    FROM accounts a
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    GROUP BY a.id
    ORDER BY a.code ASC, a.id ASC
  `);

  const selectAccountById = db.prepare(
    'SELECT id, code, name, type, is_system AS isSystem FROM accounts WHERE id = ?'
  );

  const selectOpeningEquityAccount = db.prepare(
    'SELECT id, code, name, type, is_system AS isSystem FROM accounts WHERE code = ? OR is_system = 1 LIMIT 1'
  );

  function mapAccountRow(row) {
    const debitNormal = isDebitNormal(row.type);
    const debitCents = Number(row.debitCents ?? 0);
    const creditCents = Number(row.creditCents ?? 0);
    const balanceCents = debitNormal ? debitCents - creditCents : creditCents - debitCents;

    return {
      id: Number(row.id),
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

  function listAccounts() {
    return selectAccountsWithTotals.all().map(mapAccountRow);
  }

  function createAccount({ code, name, type }) {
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
      const info = db
        .prepare('INSERT INTO accounts (code, name, type, is_system) VALUES (?, ?, ?, 0)')
        .run(cleanCode, cleanName, cleanType);

      const created = selectAccountById.get(info.lastInsertRowid);
      return mapAccountRow({ ...created, debitCents: 0, creditCents: 0 });
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Account code "${cleanCode}" already exists.`, 409);
      }
      throw err;
    }
  }

  function deleteAccount(accountId) {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid account ID.');
    }

    const account = selectAccountById.get(id);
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

    db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    return { deletedId: id };
  }

  function getOpeningBalances() {
    const entry = db
      .prepare(
        "SELECT id, entry_date AS entryDate, description, entry_type AS entryType, created_at AS createdAt FROM journal_entries WHERE entry_type = 'opening' ORDER BY id DESC LIMIT 1"
      )
      .get();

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
        entryDate: entry.entryDate,
        description: entry.description,
        entryType: entry.entryType,
        createdAt: entry.createdAt,
        lines,
      },
      balances,
    };
  }

  function saveOpeningBalances({ entryDate, description = 'Opening Balances', balances = [] }) {
    const validDate = validateDate(entryDate);
    const cleanDescription =
      typeof description === 'string' && description.trim()
        ? description.trim()
        : 'Opening Balances';

    if (!Array.isArray(balances)) {
      throw new LedgerError('Balances must be an array.');
    }

    const openingEquity = selectOpeningEquityAccount.get(OPENING_EQUITY_CODE);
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

      const account = selectAccountById.get(accountId);
      if (!account) {
        throw new LedgerError(`Account ID ${accountId} does not exist.`);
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
        throw new LedgerError('Double-entry invariant violated: debits do not equal credits.', 500);
      }
    }

    runInTransaction(db, () => {
      db.prepare("DELETE FROM journal_entries WHERE entry_type = 'opening'").run();

      if (lines.length === 0) {
        return;
      }

      const entryInfo = db
        .prepare(
          "INSERT INTO journal_entries (entry_date, description, entry_type) VALUES (?, ?, 'opening')"
        )
        .run(validDate, cleanDescription);

      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const line of lines) {
        insertLine.run(
          entryInfo.lastInsertRowid,
          line.accountId,
          line.debitCents,
          line.creditCents,
          line.memo
        );
      }
    });

    return getOpeningBalances();
  }

  function getJournalEntryById(entryId) {
    const entry = db
      .prepare(`
        SELECT
          id,
          entry_date AS entryDate,
          description,
          entry_type AS entryType,
          created_at AS createdAt
        FROM journal_entries
        WHERE id = ?
      `)
      .get(entryId);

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

    return {
      id: Number(entry.id),
      entryDate: entry.entryDate,
      description: entry.description,
      entryType: entry.entryType,
      createdAt: entry.createdAt,
      totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
      totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
      lines,
    };
  }

  function createJournalEntry({ entryDate, description, lines = [] }) {
    const validDate = validateDate(entryDate);
    const cleanDescription = typeof description === 'string' ? description.trim() : '';

    if (!cleanDescription || cleanDescription.length > 200) {
      throw new LedgerError('Description is required (1–200 characters).');
    }
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new LedgerError('A journal entry requires at least two lines.');
    }

    const normalizedLines = [];

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const accountId = Number(rawLine?.accountId);
      if (!Number.isInteger(accountId) || accountId <= 0) {
        throw new LedgerError(`Line ${i + 1}: select a valid account.`);
      }

      const account = selectAccountById.get(accountId);
      if (!account) {
        throw new LedgerError(`Line ${i + 1}: account ID ${accountId} does not exist.`);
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
        throw new LedgerError(`Line ${i + 1}: debit amount must be a non-negative currency value.`);
      }
      if (!Number.isSafeInteger(creditCents) || creditCents < 0) {
        throw new LedgerError(`Line ${i + 1}: credit amount must be a non-negative currency value.`);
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

    const entryId = runInTransaction(db, () => {
      const entryInfo = db
        .prepare(
          "INSERT INTO journal_entries (entry_date, description, entry_type) VALUES (?, ?, 'standard')"
        )
        .run(validDate, cleanDescription);

      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const line of normalizedLines) {
        insertLine.run(
          entryInfo.lastInsertRowid,
          line.accountId,
          line.debitCents,
          line.creditCents,
          line.memo
        );
      }

      return Number(entryInfo.lastInsertRowid);
    });

    return getJournalEntryById(entryId);
  }

  function deleteJournalEntry(entryId) {
    const id = Number(entryId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid journal entry ID.');
    }

    const entry = db
      .prepare('SELECT id, entry_type AS entryType FROM journal_entries WHERE id = ?')
      .get(id);

    if (!entry) {
      throw new LedgerError('Journal entry not found.', 404);
    }
    if (entry.entryType === 'opening') {
      throw new LedgerError(
        'Opening balance entries should be updated or cleared from the Opening Balances tab.',
        400
      );
    }

    db.prepare('DELETE FROM journal_entries WHERE id = ?').run(id);
    return { deletedId: id };
  }

  function listJournalEntries() {
    const entries = db
      .prepare(`
        SELECT
          id,
          entry_date AS entryDate,
          description,
          entry_type AS entryType,
          created_at AS createdAt
        FROM journal_entries
        ORDER BY entry_date DESC, id DESC
      `)
      .all();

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

      return {
        id: Number(entry.id),
        entryDate: entry.entryDate,
        description: entry.description,
        entryType: entry.entryType,
        createdAt: entry.createdAt,
        totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
        totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
        lines,
      };
    });
  }

  function getSummary() {
    const accounts = listAccounts();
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
    listAccounts,
    createAccount,
    deleteAccount,
    getOpeningBalances,
    saveOpeningBalances,
    createJournalEntry,
    deleteJournalEntry,
    listJournalEntries,
    getSummary,
  };
}
