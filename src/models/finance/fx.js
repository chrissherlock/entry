/**
 * Multi-currency registry, deterministic BigInt nanounit FX conversion math
 * (half-to-even rounding), exchange rate CRUD and CSV import, rate lookup
 * (exact, prior-date fallback, inverse), and default FX account seeding.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { defaultNormalBalanceForType } from '../ledger/db.js';
import { LedgerError } from '../ledger/ledger.js';
import { actorHasPermission } from '../auth/permissions.js';
import { assertBoundedTextInput } from '../../security/file-hardening.js';
import {
  formatMinorUnits,
  normalizeCurrencyCode,
  parseAmountToMinorUnits,
} from '../ledger/money.js';
import {
  ISO_4217_CURRENCIES,
  ensureFxSchema,
  seedDefaultCurrencies,
} from './fx-schema.js';

export { ISO_4217_CURRENCIES, ensureFxSchema, seedDefaultCurrencies };

export const FX_RATE_DECIMALS = 9;
export const FX_RATE_SCALE = 1_000_000_000n;
export const FX_RATE_IDENTITY_NANOS = 1_000_000_000;
export const VALID_RATE_TYPES = Object.freeze(['spot', 'period_end', 'average']);

const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/;
const POSITIVE_DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

const DEFAULT_FX_ACCOUNTS = Object.freeze([
  {
    code: '4900',
    name: 'Realized FX Gain',
    type: 'income',
    subtype: 'other_income',
    isContra: 0,
    cashFlowBucket: 'operating',
  },
  {
    code: '4910',
    name: 'Unrealized FX Gain',
    type: 'income',
    subtype: 'other_income',
    isContra: 0,
    cashFlowBucket: 'operating',
  },
  {
    code: '5900',
    name: 'Realized FX Loss',
    type: 'expense',
    subtype: 'other_expense',
    isContra: 0,
    cashFlowBucket: 'operating',
  },
  {
    code: '5910',
    name: 'Unrealized FX Loss',
    type: 'expense',
    subtype: 'other_expense',
    isContra: 0,
    cashFlowBucket: 'operating',
  },
]);

/**
 * Exact BigInt division using IEEE-754 banker's rounding (round half to even).
 */
export function roundHalfEvenBigInt(numerator, denominator) {
  const num = BigInt(numerator);
  const den = BigInt(denominator);
  if (den <= 0n) {
    throw new LedgerError('Rounding denominator must be greater than zero.', 400);
  }
  if (num === 0n) return 0n;

  const negative = num < 0n;
  const absNum = negative ? -num : num;
  const quotient = absNum / den;
  const remainder = absNum % den;
  const twiceRem = remainder * 2n;

  let rounded = quotient;
  if (twiceRem > den) {
    rounded = quotient + 1n;
  } else if (twiceRem === den && quotient % 2n !== 0n) {
    rounded = quotient + 1n;
  }

  return negative ? -rounded : rounded;
}

/**
 * Parse a positive decimal exchange rate into integer nanounits (1.0 = 1_000_000_000).
 * Convention: 1 unit of quote currency = rate units of base currency.
 */
export function parseFxRateToNanos(value, label = 'Exchange rate') {
  if (value === undefined || value === null || value === '') {
    throw new LedgerError(`${label} is required.`, 400);
  }

  let rawStr;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      throw new LedgerError(`${label} must be a positive finite number.`, 400);
    }
    rawStr = value.toString();
    if (/[eE]/.test(rawStr)) {
      rawStr = value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
    }
  } else if (typeof value === 'string') {
    rawStr = value.trim();
  } else {
    throw new LedgerError(`${label} must be a positive number or decimal string.`, 400);
  }

  const match = rawStr.match(POSITIVE_DECIMAL_RE);
  if (!match) {
    throw new LedgerError(`${label} "${value}" must be a positive decimal number.`, 400);
  }

  const wholePart = match[1];
  const fracPart = match[2] || '';

  let nanos;
  if (fracPart.length <= FX_RATE_DECIMALS) {
    const padded = fracPart.padEnd(FX_RATE_DECIMALS, '0');
    nanos = BigInt(wholePart) * FX_RATE_SCALE + BigInt(padded || '0');
  } else {
    const extraDigits = fracPart.length - FX_RATE_DECIMALS;
    const unrounded = BigInt(wholePart + fracPart);
    nanos = roundHalfEvenBigInt(unrounded, 10n ** BigInt(extraDigits));
  }

  if (nanos <= 0n) {
    throw new LedgerError(`${label} must be greater than zero.`, 400);
  }
  if (nanos > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LedgerError(`${label} exceeds maximum supported magnitude.`, 400);
  }

  return Number(nanos);
}

/**
 * Format integer nanounits back to a clean decimal rate string.
 */
export function formatFxRateFromNanos(rateNanos, { minDecimals = 2, maxDecimals = 9 } = {}) {
  if (!Number.isInteger(rateNanos) || rateNanos <= 0) {
    throw new LedgerError('Exchange rate nanounits must be a positive integer.', 400);
  }
  const digits = String(rateNanos).padStart(FX_RATE_DECIMALS + 1, '0');
  const splitAt = digits.length - FX_RATE_DECIMALS;
  const whole = digits.slice(0, splitAt);
  let frac = digits.slice(splitAt, splitAt + Math.min(FX_RATE_DECIMALS, maxDecimals));
  frac = frac.replace(/0+$/, '');
  if (frac.length < minDecimals) {
    frac = frac.padEnd(minDecimals, '0');
  }
  return frac.length > 0 ? `${whole}.${frac}` : whole;
}

/**
 * Compute exact inverse rate in nanounits: roundHalfEven(10^18 / rateNanos).
 */
export function invertFxRateNanos(rateNanos) {
  if (!Number.isInteger(rateNanos) || rateNanos <= 0) {
    throw new LedgerError('Exchange rate nanounits must be a positive integer.', 400);
  }
  const inverted = roundHalfEvenBigInt(FX_RATE_SCALE * FX_RATE_SCALE, BigInt(rateNanos));
  if (inverted <= 0n || inverted > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new LedgerError('Inverted exchange rate is out of representable bounds.', 400);
  }
  return Number(inverted);
}

/**
 * Convert an integer amount in foreign (quote) minor units to base minor units.
 */
export function convertForeignToBaseMinor(
  foreignMinor,
  rateNanos,
  foreignDecimals = 2,
  baseDecimals = 2
) {
  if (!Number.isInteger(foreignMinor)) {
    throw new LedgerError('Foreign minor amount must be an integer.', 400);
  }
  if (!Number.isInteger(rateNanos) || rateNanos <= 0) {
    throw new LedgerError('Exchange rate nanounits must be a positive integer.', 400);
  }
  if (![0, 2, 3].includes(foreignDecimals) || ![0, 2, 3].includes(baseDecimals)) {
    throw new LedgerError('Currency decimals must be 0, 2, or 3.', 400);
  }

  const numerator = BigInt(foreignMinor) * BigInt(rateNanos) * 10n ** BigInt(baseDecimals);
  const denominator = 10n ** BigInt(foreignDecimals) * FX_RATE_SCALE;
  const result = roundHalfEvenBigInt(numerator, denominator);

  if (
    result > BigInt(Number.MAX_SAFE_INTEGER) ||
    result < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new LedgerError('Converted base amount exceeds safe integer bounds.', 400);
  }
  return Number(result);
}

/**
 * Convert an integer amount in base minor units to foreign (quote) minor units.
 */
export function convertBaseToForeignMinor(
  baseMinor,
  rateNanos,
  foreignDecimals = 2,
  baseDecimals = 2
) {
  if (!Number.isInteger(baseMinor)) {
    throw new LedgerError('Base minor amount must be an integer.', 400);
  }
  if (!Number.isInteger(rateNanos) || rateNanos <= 0) {
    throw new LedgerError('Exchange rate nanounits must be a positive integer.', 400);
  }
  if (![0, 2, 3].includes(foreignDecimals) || ![0, 2, 3].includes(baseDecimals)) {
    throw new LedgerError('Currency decimals must be 0, 2, or 3.', 400);
  }

  const numerator = BigInt(baseMinor) * 10n ** BigInt(foreignDecimals) * FX_RATE_SCALE;
  const denominator = BigInt(rateNanos) * 10n ** BigInt(baseDecimals);
  const result = roundHalfEvenBigInt(numerator, denominator);

  if (
    result > BigInt(Number.MAX_SAFE_INTEGER) ||
    result < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new LedgerError('Converted foreign amount exceeds safe integer bounds.', 400);
  }
  return Number(result);
}

function validateCalendarDate(value, label = 'Rate date') {
  const raw = String(value ?? '').trim();
  const match = raw.match(CALENDAR_DATE_RE);
  if (!match) {
    throw new LedgerError(`${label} must be in YYYY-MM-DD format.`, 400);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new LedgerError(`${label} "${raw}" is not a valid calendar date.`, 400);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function validateRateType(rateType) {
  const normalized = String(rateType || 'spot').trim().toLowerCase();
  if (!VALID_RATE_TYPES.includes(normalized)) {
    throw new LedgerError(
      `Invalid rate type "${rateType}". Expected one of: ${VALID_RATE_TYPES.join(', ')}.`,
      400
    );
  }
  return normalized;
}

function assertFxPermission(actor, permissionKey) {
  if (!actor) return;
  if (!actorHasPermission(actor, permissionKey)) {
    throw new LedgerError(`Insufficient permissions: ${permissionKey} is required.`, 403);
  }
}

function resolveLedgerBaseCurrency(ledgerObj) {
  const raw =
    ledgerObj?.baseCurrency ||
    ledgerObj?.currency ||
    ledgerObj?.base_currency ||
    'AUD';
  return normalizeCurrencyCode(raw, 'Ledger base currency');
}

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function seedDefaultFxAccounts(db, ledgerId) {
  const columns = db.prepare('PRAGMA table_info(accounts)').all();
  const colNames = new Set(columns.map((c) => c.name));
  const now = utcNowIso();
  const created = [];

  for (const spec of DEFAULT_FX_ACCOUNTS) {
    const existing = db
      .prepare('SELECT id, code, name FROM accounts WHERE ledger_id = ? AND (code = ? OR name = ?)')
      .get(ledgerId, spec.code, spec.name);
    if (existing) continue;

    const record = {
      ledger_id: ledgerId,
      code: spec.code,
      name: spec.name,
      type: spec.type,
    };

    if (colNames.has('subtype')) record.subtype = spec.subtype;
    if (colNames.has('normal_balance')) {
      record.normal_balance = defaultNormalBalanceForType(spec.type, Boolean(spec.isContra));
    }
    if (colNames.has('is_contra')) record.is_contra = spec.isContra;
    if (colNames.has('cash_flow_bucket')) record.cash_flow_bucket = spec.cashFlowBucket;
    if (colNames.has('is_system')) record.is_system = 0;
    if (colNames.has('is_active')) record.is_active = 1;
    if (colNames.has('created_at')) record.created_at = now;
    if (colNames.has('updated_at')) record.updated_at = now;

    const keys = Object.keys(record);
    const placeholders = keys.map(() => '?').join(', ');
    const info = db
      .prepare(`INSERT INTO accounts (${keys.join(', ')}) VALUES (${placeholders})`)
      .run(...keys.map((k) => record[k]));

    created.push({
      id: Number(info.lastInsertRowid),
      code: spec.code,
      name: spec.name,
      type: spec.type,
    });
  }

  return created;
}

export function createFx(db, ledger) {
  ensureFxSchema(db);

  function getCurrency(code) {
    const normalized = normalizeCurrencyCode(code);
    const row = db
      .prepare(`
        SELECT code, name, symbol, minor_units AS minorUnits, is_active AS isActive
        FROM currencies
        WHERE code = ?
      `)
      .get(normalized);
    if (!row) {
      throw new LedgerError(`Currency "${normalized}" is not registered.`, 404);
    }
    return { ...row, isActive: Boolean(row.isActive) };
  }

  function listCurrencies({ includeInactive = false } = {}) {
    const rows = db
      .prepare(`
        SELECT code, name, symbol, minor_units AS minorUnits, is_active AS isActive
        FROM currencies
        ${includeInactive ? '' : 'WHERE is_active = 1'}
        ORDER BY code ASC
      `)
      .all();
    return rows.map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
  }

  function upsertCurrency(payload, actor = null) {
    assertFxPermission(actor, 'fx.rates.manage');
    const code = normalizeCurrencyCode(payload?.code);
    const name = String(payload?.name ?? '').trim();
    if (!name) {
      throw new LedgerError('Currency name is required.', 400);
    }
    const symbol = String(payload?.symbol ?? '').trim().slice(0, 8);
    const minorUnits = Number(payload?.minorUnits ?? payload?.minor_units ?? 2);
    if (!Number.isInteger(minorUnits) || ![0, 2, 3].includes(minorUnits)) {
      throw new LedgerError('Currency minorUnits must be 0, 2, or 3.', 400);
    }
    const isActive = payload?.isActive === false ? 0 : 1;

    db.prepare(`
      INSERT INTO currencies (code, name, symbol, minor_units, is_active)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        name = excluded.name,
        symbol = excluded.symbol,
        minor_units = excluded.minor_units,
        is_active = excluded.is_active
    `).run(code, name, symbol, minorUnits, isActive);

    return getCurrency(code);
  }

  function setCurrencyActive(code, isActive, actor = null) {
    assertFxPermission(actor, 'fx.rates.manage');
    const existing = getCurrency(code);
    db.prepare('UPDATE currencies SET is_active = ? WHERE code = ?').run(
      isActive ? 1 : 0,
      existing.code
    );
    return getCurrency(existing.code);
  }

  function formatRateRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      baseCurrency: row.baseCurrency,
      quoteCurrency: row.quoteCurrency,
      rateDate: row.rateDate,
      rateType: row.rateType,
      rateNanos: Number(row.rateNanos),
      rate: formatFxRateFromNanos(Number(row.rateNanos)),
      source: row.source,
      createdBy: row.createdBy ? Number(row.createdBy) : null,
      createdAt: row.createdAt,
    };
  }

  function recordExchangeRate(ledgerId, payload, actor = null) {
    assertFxPermission(actor, 'fx.rates.manage');
    const activeLedger = ledger.resolveLedger(ledgerId);
    const baseCurrency = normalizeCurrencyCode(
      payload?.baseCurrency || resolveLedgerBaseCurrency(activeLedger),
      'Base currency'
    );
    const quoteCurrency = normalizeCurrencyCode(payload?.quoteCurrency, 'Quote currency');

    if (baseCurrency === quoteCurrency) {
      throw new LedgerError(
        `Cannot store an exchange rate where baseCurrency and quoteCurrency are both ${baseCurrency}.`,
        400
      );
    }

    getCurrency(baseCurrency);
    getCurrency(quoteCurrency);

    const rateDate = validateCalendarDate(payload?.rateDate, 'Rate date');
    const rateType = validateRateType(payload?.rateType || 'spot');
    const rateNanos =
      payload?.rateNanos !== undefined
        ? Number(payload.rateNanos)
        : parseFxRateToNanos(payload?.rate, 'Exchange rate');

    if (!Number.isInteger(rateNanos) || rateNanos <= 0) {
      throw new LedgerError('Exchange rate nanounits must be a positive integer.', 400);
    }

    const source = String(payload?.source || 'manual').trim().slice(0, 64) || 'manual';
    const createdBy = actor?.id && !actor?.isServiceToken ? Number(actor.id) : null;
    const now = utcNowIso();

    db.prepare(`
      INSERT INTO exchange_rates (
        ledger_id, base_currency, quote_currency, rate_date, rate_type,
        rate_nanos, source, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ledger_id, base_currency, quote_currency, rate_date, rate_type)
      DO UPDATE SET
        rate_nanos = excluded.rate_nanos,
        source = excluded.source,
        created_by = excluded.created_by,
        created_at = excluded.created_at
    `).run(
      activeLedger.id,
      baseCurrency,
      quoteCurrency,
      rateDate,
      rateType,
      rateNanos,
      source,
      createdBy,
      now
    );

    const row = db
      .prepare(`
        SELECT id, ledger_id AS ledgerId, base_currency AS baseCurrency,
               quote_currency AS quoteCurrency, rate_date AS rateDate,
               rate_type AS rateType, rate_nanos AS rateNanos, source,
               created_by AS createdBy, created_at AS createdAt
        FROM exchange_rates
        WHERE ledger_id = ? AND base_currency = ? AND quote_currency = ?
          AND rate_date = ? AND rate_type = ?
      `)
      .get(activeLedger.id, baseCurrency, quoteCurrency, rateDate, rateType);

    return formatRateRow(row);
  }

  function importExchangeRatesCsv(ledgerId, csvText, actor = null) {
    assertFxPermission(actor, 'fx.rates.manage');
    assertBoundedTextInput(csvText, { label: 'FX rate CSV payload' });
    const activeLedger = ledger.resolveLedger(ledgerId);
    const defaultBase = resolveLedgerBaseCurrency(activeLedger);

    const lines = String(csvText)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      throw new LedgerError('FX rate CSV must include a header row and at least one rate row.', 400);
    }

    const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
    const idxDate = header.findIndex((h) => h === 'rate_date' || h === 'date');
    const idxQuote = header.findIndex(
      (h) => h === 'quote_currency' || h === 'currency' || h === 'from_currency'
    );
    const idxBase = header.findIndex((h) => h === 'base_currency' || h === 'to_currency');
    const idxRate = header.findIndex((h) => h === 'rate' || h === 'fx_rate');
    const idxType = header.findIndex((h) => h === 'rate_type' || h === 'type');
    const idxSource = header.findIndex((h) => h === 'source');

    if (idxDate === -1 || idxQuote === -1 || idxRate === -1) {
      throw new LedgerError(
        'FX rate CSV header must include date (or rate_date), currency (or quote_currency), and rate.',
        400
      );
    }

    const imported = runInTransaction(db, () => {
      const results = [];
      for (let i = 1; i < lines.length; i += 1) {
        const cols = splitCsvLine(lines[i]);
        const rateRecord = recordExchangeRate(
          activeLedger.id,
          {
            baseCurrency: idxBase >= 0 && cols[idxBase] ? cols[idxBase] : defaultBase,
            quoteCurrency: cols[idxQuote],
            rateDate: cols[idxDate],
            rate: cols[idxRate],
            rateType: idxType >= 0 && cols[idxType] ? cols[idxType] : 'spot',
            source: idxSource >= 0 && cols[idxSource] ? cols[idxSource] : 'csv_import',
          },
          actor
        );
        results.push(rateRecord);
      }
      return results;
    });

    return { importedCount: imported.length, rates: imported };
  }

  function listExchangeRates(
    ledgerId,
    { quoteCurrency = null, baseCurrency = null, rateType = null, fromDate = null, toDate = null } = {}
  ) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [activeLedger.id];

    if (baseCurrency) {
      clauses.push('base_currency = ?');
      params.push(normalizeCurrencyCode(baseCurrency, 'Base currency'));
    }
    if (quoteCurrency) {
      clauses.push('quote_currency = ?');
      params.push(normalizeCurrencyCode(quoteCurrency, 'Quote currency'));
    }
    if (rateType) {
      clauses.push('rate_type = ?');
      params.push(validateRateType(rateType));
    }
    if (fromDate) {
      clauses.push('rate_date >= ?');
      params.push(validateCalendarDate(fromDate, 'From date'));
    }
    if (toDate) {
      clauses.push('rate_date <= ?');
      params.push(validateCalendarDate(toDate, 'To date'));
    }

    const rows = db
      .prepare(`
        SELECT id, ledger_id AS ledgerId, base_currency AS baseCurrency,
               quote_currency AS quoteCurrency, rate_date AS rateDate,
               rate_type AS rateType, rate_nanos AS rateNanos, source,
               created_by AS createdBy, created_at AS createdAt
        FROM exchange_rates
        WHERE ${clauses.join(' AND ')}
        ORDER BY rate_date DESC, quote_currency ASC, rate_type ASC
      `)
      .all(...params);

    return rows.map(formatRateRow);
  }

  function deleteExchangeRate(ledgerId, rateId, actor = null) {
    assertFxPermission(actor, 'fx.rates.manage');
    const activeLedger = ledger.resolveLedger(ledgerId);
    const id = Number(rateId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid exchange rate ID.', 400);
    }

    const info = db
      .prepare('DELETE FROM exchange_rates WHERE id = ? AND ledger_id = ?')
      .run(id, activeLedger.id);
    if (info.changes === 0) {
      throw new LedgerError('Exchange rate not found.', 404);
    }
    return { deleted: true, id };
  }

  function lookupExchangeRate(
    ledgerId,
    quoteCurrency,
    rateDate,
    {
      baseCurrency = null,
      rateType = 'spot',
      fallbackToPrior = true,
      allowInverse = true,
    } = {}
  ) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const resolvedBase = normalizeCurrencyCode(
      baseCurrency || resolveLedgerBaseCurrency(activeLedger),
      'Base currency'
    );
    const resolvedQuote = normalizeCurrencyCode(quoteCurrency, 'Quote currency');
    const resolvedDate = validateCalendarDate(rateDate, 'Rate date');
    const resolvedType = validateRateType(rateType);

    getCurrency(resolvedBase);
    getCurrency(resolvedQuote);

    if (resolvedQuote === resolvedBase) {
      return {
        baseCurrency: resolvedBase,
        quoteCurrency: resolvedQuote,
        rateDate: resolvedDate,
        rateType: resolvedType,
        rateNanos: FX_RATE_IDENTITY_NANOS,
        rate: formatFxRateFromNanos(FX_RATE_IDENTITY_NANOS),
        source: 'identity',
        inverted: false,
        exactDateMatch: true,
      };
    }

    const operator = fallbackToPrior ? '<=' : '=';
    const direct = db
      .prepare(`
        SELECT id, rate_date AS rateDate, rate_type AS rateType,
               rate_nanos AS rateNanos, source
        FROM exchange_rates
        WHERE ledger_id = ? AND base_currency = ? AND quote_currency = ?
          AND rate_type = ? AND rate_date ${operator} ?
        ORDER BY rate_date DESC
        LIMIT 1
      `)
      .get(activeLedger.id, resolvedBase, resolvedQuote, resolvedType, resolvedDate);

    if (direct) {
      const rateNanos = Number(direct.rateNanos);
      return {
        id: Number(direct.id),
        baseCurrency: resolvedBase,
        quoteCurrency: resolvedQuote,
        rateDate: direct.rateDate,
        rateType: direct.rateType,
        rateNanos,
        rate: formatFxRateFromNanos(rateNanos),
        source: direct.source,
        inverted: false,
        exactDateMatch: direct.rateDate === resolvedDate,
      };
    }

    if (allowInverse) {
      const reverse = db
        .prepare(`
          SELECT id, rate_date AS rateDate, rate_type AS rateType,
                 rate_nanos AS rateNanos, source
          FROM exchange_rates
          WHERE ledger_id = ? AND base_currency = ? AND quote_currency = ?
            AND rate_type = ? AND rate_date ${operator} ?
          ORDER BY rate_date DESC
          LIMIT 1
        `)
        .get(activeLedger.id, resolvedQuote, resolvedBase, resolvedType, resolvedDate);

      if (reverse) {
        const invertedNanos = invertFxRateNanos(Number(reverse.rateNanos));
        return {
          id: Number(reverse.id),
          baseCurrency: resolvedBase,
          quoteCurrency: resolvedQuote,
          rateDate: reverse.rateDate,
          rateType: reverse.rateType,
          rateNanos: invertedNanos,
          rate: formatFxRateFromNanos(invertedNanos),
          source: `${reverse.source} (inverted)`,
          inverted: true,
          exactDateMatch: reverse.rateDate === resolvedDate,
        };
      }
    }

    throw new LedgerError(
      `No ${resolvedType} exchange rate found for ${resolvedQuote} -> ${resolvedBase} on or before ${resolvedDate}.`,
      404
    );
  }

  function convertAmount(
    ledgerId,
    {
      amount = undefined,
      amountMinor = undefined,
      fromCurrency,
      toCurrency = null,
      rateDate,
      rateType = 'spot',
      fxRate = undefined,
      fallbackToPrior = true,
    } = {}
  ) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const quoteCode = normalizeCurrencyCode(fromCurrency, 'Source currency');
    const baseCode = normalizeCurrencyCode(
      toCurrency || resolveLedgerBaseCurrency(activeLedger),
      'Target currency'
    );

    const quoteCurr = getCurrency(quoteCode);
    const baseCurr = getCurrency(baseCode);

    let sourceMinor;
    if (amountMinor !== undefined && amountMinor !== null) {
      if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor)) {
        throw new LedgerError('amountMinor must be a safe integer.', 400);
      }
      sourceMinor = amountMinor;
    } else {
      sourceMinor = parseAmountToMinorUnits(amount, quoteCurr.minorUnits, 'Amount');
    }

    let rateNanos;
    let rateMeta;
    if (fxRate !== undefined && fxRate !== null && fxRate !== '') {
      rateNanos = parseFxRateToNanos(fxRate, 'Override FX rate');
      rateMeta = {
        rateDate: rateDate ? validateCalendarDate(rateDate, 'Rate date') : null,
        rateType,
        source: 'override',
        inverted: false,
        exactDateMatch: true,
      };
    } else if (quoteCode === baseCode) {
      rateNanos = FX_RATE_IDENTITY_NANOS;
      rateMeta = {
        rateDate: rateDate ? validateCalendarDate(rateDate, 'Rate date') : null,
        rateType,
        source: 'identity',
        inverted: false,
        exactDateMatch: true,
      };
    } else {
      const resolved = lookupExchangeRate(activeLedger.id, quoteCode, rateDate, {
        baseCurrency: baseCode,
        rateType,
        fallbackToPrior,
      });
      rateNanos = resolved.rateNanos;
      rateMeta = resolved;
    }

    const convertedMinor = convertForeignToBaseMinor(
      sourceMinor,
      rateNanos,
      quoteCurr.minorUnits,
      baseCurr.minorUnits
    );

    return {
      fromCurrency: quoteCode,
      toCurrency: baseCode,
      fromMinor: sourceMinor,
      fromFormatted: formatMinorUnits(sourceMinor, quoteCurr.minorUnits),
      toMinor: convertedMinor,
      toFormatted: formatMinorUnits(convertedMinor, baseCurr.minorUnits),
      rateNanos,
      rate: formatFxRateFromNanos(rateNanos),
      rateDate: rateMeta.rateDate,
      rateType: rateMeta.rateType,
      source: rateMeta.source,
      inverted: rateMeta.inverted,
    };
  }

  function ensureLedgerFxAccounts(ledgerId) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    return seedDefaultFxAccounts(db, activeLedger.id);
  }

  return {
    listCurrencies,
    getCurrency,
    upsertCurrency,
    setCurrencyActive,
    recordExchangeRate,
    importExchangeRatesCsv,
    listExchangeRates,
    deleteExchangeRate,
    lookupExchangeRate,
    convertAmount,
    ensureLedgerFxAccounts,
  };
}
