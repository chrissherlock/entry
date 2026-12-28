/**
 * Core general ledger engine (`Entry.Books`, `books.db` v4) managing ERP ledgers, hierarchical chart
 * of accounts, cost centers/departments, opening balances, immutable journal
 * entries, attachments, period locks, and fiscal year-end close.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  QUANTITY_SCALE,
  parseQuantityScaled,
  multiplyCentsByScaledQuantity,
  divideCentsByScaledQuantity,
} from '../../../packages/shared-runtime/index.js';
import {
  ACCOUNT_SUBTYPE_LABELS,
  ACCOUNT_SUBTYPES_BY_TYPE,
  CASH_FLOW_BUCKETS,
  DEFAULT_ACCOUNTING_METHOD,
  DEFAULT_ATTACHMENTS_DIR,
  DEFAULT_CURRENCY,
  DEFAULT_FISCAL_YEAR_START_MONTH,
  DEFAULT_TIMEZONE,
  defaultNormalBalanceForType,
  formatLocalTimestampWithOffset,
  inferDefaultAccountTaxonomy,
  normalizeUtcTimestamp,
  OPENING_EQUITY_CODE,
  RETAINED_EARNINGS_CODE,
  seedDefaultAccounts,
  utcNowIso,
  runInTransaction,
  resolveBooksSystemCurrency,
} from './db.js';
import { actorHasPermission } from '../auth/permissions.js';
import {
  buildGovernanceAuditEnvelope,
  recordGovernanceAuditIntentInTransaction,
  dispatchGovernanceAuditOutbox,
  listGovernanceAuditOutbox,
  getGovernanceAuditOutboxSummary,
  replayDeadLetterGovernanceAuditIntent,
} from './governance-audit-outbox.js';
import { GOVERNANCE_AUDIT_TARGET_KINDS } from '../erp/governance-audit-receiver.js';
import { createControlAccountRoleMutationService } from './control-account-role-mutations.js';
import { resolvePostingControlAccount } from './control-account-role-resolver.js';

import {
  assertBalancedLines,
  assertImmutableEntryMutationAllowed,
  verifyLedgerIntegrity,
} from './accounting-integrity.js';
import {
  actorHasControlConfigAdminDuty,
  assertReversalOrigin,
  CONTROL_ACCOUNT_ERROR_CODES,
  getOwnerModuleLabel,
  normalizeOwnerModuleKey,
  validateControlAccountLines,
} from './control-accounts.js';
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per file
export const MAX_ATTACHMENTS_PER_ENTRY = 20;
export const ALLOWED_ATTACHMENT_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
];

export function detectAttachmentMimeType(buf) {
  if (!buf || buf.length < 4) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a or GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (
    buf.length >= 5 &&
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  return null;
}

const ATTACHMENT_EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};

function sanitizeAttachmentFilename(rawName, mimeType) {
  const fallbackExt = ATTACHMENT_EXT_BY_MIME[mimeType] || '';
  const base = String(rawName || '')
    .split(/[\\/]/)
    .pop()
    .replace(/[\x00-\x1f\x7f"<>|:*?]/g, '')
    .trim()
    .slice(0, 160);
  if (!base) {
    return `receipt${fallbackExt}`;
  }
  return base;
}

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
  const preset = DEFAULT_FISCAL_YEAR_BY_CURRENCY[code] || { month: DEFAULT_FISCAL_YEAR_START_MONTH, day: 1 };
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
  constructor(message, status = 400, code = null, details = null) {
    super(message);
    this.name = 'LedgerError';
    this.status = status;
    if (code) this.code = code;
    if (details) this.details = details;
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

export function createLedger(db, options = {}) {
  const attachmentsDir = path.resolve(
    options.attachmentsDir || db.attachmentsDir || DEFAULT_ATTACHMENTS_DIR
  );

  function resolveAttachmentFilePath(storageKey) {
    const safeBase = path.basename(String(storageKey || ''));
    if (!safeBase || safeBase !== storageKey || safeBase.includes('..')) {
      throw new LedgerError('Invalid attachment storage key.', 500);
    }
    const fullPath = path.resolve(attachmentsDir, safeBase);
    if (!fullPath.startsWith(`${attachmentsDir}${path.sep}`)) {
      throw new LedgerError('Invalid attachment storage path.', 500);
    }
    return fullPath;
  }

  function removeUnreferencedAttachmentFiles(storageKeys) {
    const uniqueKeys = [...new Set((storageKeys || []).filter(Boolean))];
    for (const key of uniqueKeys) {
      const refCount = Number(
        db
          .prepare('SELECT COUNT(*) AS count FROM entry_attachments WHERE storage_key = ?')
          .get(key).count
      );
      if (refCount === 0) {
        try {
          fs.rmSync(resolveAttachmentFilePath(key), { force: true });
        } catch {
          // ignore filesystem cleanup errors
        }
      }
    }
  }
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
      l.lock_through_date AS lockThroughDate,
      l.is_archived AS isArchived,
      l.created_at AS createdAt,
      COUNT(DISTINCT je.id) AS entryCount
    FROM ledgers l
    LEFT JOIN journal_entries je ON je.ledger_id = l.id
    GROUP BY l.id
    ORDER BY l.is_archived ASC, l.id ASC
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
      lock_through_date AS lockThroughDate,
      is_archived AS isArchived,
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
      lock_through_date AS lockThroughDate,
      is_archived AS isArchived,
      created_at AS createdAt
    FROM ledgers
    ORDER BY is_archived ASC, id ASC
    LIMIT 1
  `);

  const selectAccountsWithTotals = db.prepare(`
    SELECT
      a.id,
      a.ledger_id AS ledgerId,
      a.code,
      a.name,
      a.type,
      a.subtype,
      a.is_contra AS isContra,
      a.normal_balance AS normalBalance,
      a.cash_flow_bucket AS cashFlowBucket,
      a.is_non_cash AS isNonCash,
      a.is_active AS isActive,
      a.parent_account_id AS parentAccountId,
      a.is_system AS isSystem,
      a.is_control_account AS isControlAccount,
      a.owner_module_key AS ownerModuleKey,
      a.owner_module_guid AS ownerModuleGuid,
      a.allow_manual_override AS allowManualOverride,
      COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
      COALESCE(SUM(jl.credit_cents), 0) AS creditCents
    FROM accounts a
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    WHERE a.ledger_id = ?
    GROUP BY a.id
    ORDER BY a.code ASC, a.id ASC
  `);

  const selectAccountByIdAndLedger = db.prepare(`
    SELECT
      id,
      ledger_id AS ledgerId,
      code,
      name,
      type,
      subtype,
      is_contra AS isContra,
      normal_balance AS normalBalance,
      cash_flow_bucket AS cashFlowBucket,
      is_non_cash AS isNonCash,
      is_active AS isActive,
      parent_account_id AS parentAccountId,
      is_system AS isSystem,
      is_control_account AS isControlAccount,
      owner_module_key AS ownerModuleKey,
      owner_module_guid AS ownerModuleGuid,
      allow_manual_override AS allowManualOverride
    FROM accounts
    WHERE id = ? AND ledger_id = ?
  `);

  const selectDepartmentByIdAndLedger = db.prepare(`
    SELECT
      id,
      ledger_id AS ledgerId,
      code,
      name,
      description,
      is_active AS isActive,
      created_at AS createdAt
    FROM departments
    WHERE id = ? AND ledger_id = ?
  `);

  const selectOpeningEquityAccount = db.prepare(
    'SELECT id, ledger_id AS ledgerId, code, name, type, is_system AS isSystem FROM accounts WHERE ledger_id = ? AND (code = ? OR is_system = 1) ORDER BY CASE WHEN code = ? THEN 0 ELSE 1 END LIMIT 1'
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
    if (actor.isServiceToken || actor.isIntegration) {
      return {
        id: null,
        username: String(actor.username || 'integration').slice(0, 80),
        timezone: actor.timezone || DEFAULT_TIMEZONE,
      };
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
    let currency;
    let systemCurrency;
    try {
      if (typeof row.currency !== 'string' ||
          !row.currency.trim() ||
          row.currency !== row.currency.trim().toUpperCase()) {
        throw new Error('Persisted ledger currency is empty or not in canonical uppercase form.');
      }
      currency = validateCurrency(row.currency);
      systemCurrency = resolveBooksSystemCurrency(db, { allowProvisioning: true }).currency;
    } catch {
      throw new LedgerError(
        'Persisted ledger functional currency is missing, invalid or unbound.',
        409,
        'LEDGER_CURRENCY_UNAVAILABLE'
      );
    }
    if (currency !== systemCurrency) {
      throw new LedgerError(
        'Persisted ledger functional currency does not match the authoritative Bookkeeping System currency.',
        409,
        'LEDGER_CURRENCY_AUTHORITY_MISMATCH'
      );
    }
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
      lockThroughDate: row.lockThroughDate ? normalizeUtcTimestamp(row.lockThroughDate) : null,
      isArchived: Boolean(row.isArchived),
      createdAt,
    };
  }

  function assertDateNotLocked(ledger, dateIso, { entryType = 'standard', actor = null } = {}) {
    const normalizedIso = normalizeUtcTimestamp(dateIso);
    const dateYmd = normalizedIso.slice(0, 10);
    if (ledger?.lockThroughDate) {
      const lockYmd = normalizeUtcTimestamp(ledger.lockThroughDate).slice(0, 10);
      if (dateYmd <= lockYmd) {
        throw new LedgerError(
          `This accounting period is locked through ${lockYmd}. Choose a later date or have an administrator adjust the period lock.`,
          423,
          'PERIOD_LOCKED',
          { nonRetryable: true, lockThroughDate: lockYmd }
        );
      }
    }

    if (!ledger?.id) return;
    const period = db
      .prepare(`
        SELECT id, label, start_date AS startDate, end_date AS endDate, status
        FROM fiscal_periods
        WHERE ledger_id = ?
          AND start_date <= ?
          AND end_date >= ?
        LIMIT 1
      `)
      .get(ledger.id, dateYmd, dateYmd);

    if (!period || period.status === 'open') return;

    if (period.status === 'closed') {
      throw new LedgerError(
        `Fiscal period ${period.label} (${period.startDate} to ${period.endDate}) is permanently closed. Reopen the period or choose an open date.`,
        423,
        'PERIOD_LOCKED',
        { nonRetryable: true, periodId: period.id, periodLabel: period.label, periodStatus: 'closed' }
      );
    }

    if (period.status === 'soft_closed') {
      const isAdjustingOrClosing = entryType === 'adjusting' || entryType === 'closing';
      const hasOverridePerm =
        !actor ||
        actorHasPermission(actor, 'period.close_year') ||
        actorHasPermission(actor, 'period.lock');
      if (isAdjustingOrClosing && hasOverridePerm) {
        return;
      }
      throw new LedgerError(
        `Fiscal period ${period.label} is soft-closed. Routine entries are blocked; only adjusting or closing entries by users with period.lock or period.close_year permission are permitted.`,
        423,
        'PERIOD_LOCKED',
        { nonRetryable: true, periodId: period.id, periodLabel: period.label, periodStatus: 'soft_closed' }
      );
    }
  }

  function addYearsToIso(isoStr, years = 1) {
    const d = new Date(normalizeUtcTimestamp(isoStr));
    const origMonth = d.getUTCMonth();
    d.setUTCFullYear(d.getUTCFullYear() + years);
    // Guard Feb 29 -> Feb 28 in non-leap years
    if (d.getUTCMonth() !== origMonth) {
      d.setUTCDate(0);
    }
    return d.toISOString();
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

  function listLedgers({ includeArchived = false } = {}) {
    const rows = selectAllLedgers.all().map((row) => ({
      ...mapLedgerRow(row),
      entryCount: Number(row.entryCount ?? 0),
    }));
    return includeArchived ? rows : rows.filter((r) => !r.isArchived);
  }

  function createLedgerSystem(
    {
      name,
      currency,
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

    let systemCurrency;
    try {
      systemCurrency = resolveBooksSystemCurrency(db).currency;
    } catch (error) {
      throw new LedgerError(
        error?.message || 'The owning Bookkeeping System currency is unavailable.',
        409,
        error?.code || 'BOOKS_SYSTEM_CURRENCY_UNAVAILABLE'
      );
    }
    const cleanCurrency = currency === undefined || currency === null || currency === ''
      ? systemCurrency
      : validateCurrency(currency);
    if (cleanCurrency !== systemCurrency) {
      throw new LedgerError(
        'A ledger must inherit the owning Bookkeeping System functional currency.',
        409,
        'LEDGER_CURRENCY_MISMATCH'
      );
    }
    const hasOpeningBalances = Array.isArray(openingBalances) && openingBalances.length > 0;
    if (actor && !actorHasPermission(actor, 'systems.create')) {
      throw new LedgerError('Permission "systems.create" is required to create a bookkeeping system.', 403);
    }
    if (hasOpeningBalances && actor && !actorHasPermission(actor, 'opening_balances.manage')) {
      throw new LedgerError('Permission "opening_balances.manage" is required to set opening balances.', 403);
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
          const insertAcc = db.prepare(`
            INSERT INTO accounts (
              ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
          `);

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

            const tax = inferDefaultAccountTaxonomy({
              type: cleanType,
              name: cleanAccName,
              code: cleanCode,
              subtype: raw?.subtype || '',
              isContra: raw?.isContra !== undefined ? Boolean(raw.isContra) : null,
              cashFlowBucket: raw?.cashFlowBucket || '',
              isNonCash: raw?.isNonCash !== undefined ? Boolean(raw.isNonCash) : null,
            });

            const accInfo = insertAcc.run(
              ledgerId,
              cleanCode,
              cleanAccName,
              cleanType,
              tax.subtype,
              tax.isContra ? 1 : 0,
              tax.normalBalance,
              tax.cashFlowBucket,
              tax.isNonCash ? 1 : 0,
              isSystem ? 1 : 0,
              nowIso
            );
            codeToAccount.set(cleanCode, {
              id: Number(accInfo.lastInsertRowid),
              code: cleanCode,
              name: cleanAccName,
              type: cleanType,
              normalBalance: tax.normalBalance,
              isContra: tax.isContra,
              isSystem,
            });
          }

          if (!hasSystemOpeningEquity) {
            const eqInfo = insertAcc.run(
              ledgerId,
              OPENING_EQUITY_CODE,
              'Opening Balance Equity',
              'equity',
              'paid_in_capital',
              0,
              'credit',
              'none',
              0,
              1,
              nowIso
            );
            codeToAccount.set(OPENING_EQUITY_CODE, {
              id: Number(eqInfo.lastInsertRowid),
              code: OPENING_EQUITY_CODE,
              name: 'Opening Balance Equity',
              type: 'equity',
              normalBalance: 'credit',
              isContra: false,
              isSystem: true,
            });
          }
        } else {
          seedDefaultAccounts(db, ledgerId);
          for (const row of db
            .prepare(
              'SELECT id, code, name, type, is_contra AS isContra, normal_balance AS normalBalance, is_system AS isSystem FROM accounts WHERE ledger_id = ?'
            )
            .all(ledgerId)) {
            codeToAccount.set(row.code, {
              id: Number(row.id),
              code: row.code,
              name: row.name,
              type: row.type,
              isContra: Boolean(row.isContra),
              normalBalance: row.normalBalance || defaultNormalBalanceForType(row.type, Boolean(row.isContra)),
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

            const debitNormal = account.normalBalance
              ? account.normalBalance === 'debit'
              : isDebitNormal(account.type);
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

  function setLedgerArchived(ledgerId, isArchived) {
    return runInTransaction(db, () => {
      const target = resolveLedger(ledgerId);
      const nextArchived = Boolean(isArchived);
      if (nextArchived && !target.isArchived) {
        const activeCount = Number(
          db.prepare('SELECT COUNT(*) AS count FROM ledgers WHERE is_archived = 0').get().count
        );
        if (activeCount <= 1) {
          throw new LedgerError('At least one active bookkeeping system is required.', 400);
        }
      }
      db.prepare('UPDATE ledgers SET is_archived = ? WHERE id = ?').run(
        nextArchived ? 1 : 0,
        target.id
      );
      return resolveLedger(target.id);
    });
  }

  function deleteLedgerSystem(ledgerId) {
    let storageKeysToCheck = [];
    const result = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const total = Number(db.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count);
      if (total <= 1) {
        throw new LedgerError('Cannot delete the only bookkeeping system.', 400);
      }
      if (!ledger.isArchived) {
        const activeCount = Number(
          db.prepare('SELECT COUNT(*) AS count FROM ledgers WHERE is_archived = 0').get().count
        );
        if (activeCount <= 1) {
          throw new LedgerError(
            'Cannot delete the only active bookkeeping system. Restore another system first.',
            400
          );
        }
      }

      storageKeysToCheck = db
        .prepare('SELECT DISTINCT storage_key AS storageKey FROM entry_attachments WHERE ledger_id = ?')
        .all(ledger.id)
        .map((r) => r.storageKey);

      // Delete entries first so journal_lines and entry_attachments cascade cleanly before accounts are removed
      db.prepare('DELETE FROM journal_entries WHERE ledger_id = ?').run(ledger.id);
      db.prepare('DELETE FROM accounts WHERE ledger_id = ?').run(ledger.id);
      db.prepare('DELETE FROM ledgers WHERE id = ?').run(ledger.id);

      return { deletedId: ledger.id, deletedName: ledger.name };
    });

    removeUnreferencedAttachmentFiles(storageKeysToCheck);
    return result;
  }

  function accountRowIsDebitNormal(row) {
    if (row?.normalBalance === 'debit' || row?.normalSide === 'debit') return true;
    if (row?.normalBalance === 'credit' || row?.normalSide === 'credit') return false;
    return defaultNormalBalanceForType(row?.type || row?.accountType, Boolean(row?.isContra)) === 'debit';
  }

  function validateAccountTaxonomyInput({
    type,
    name = '',
    code = '',
    subtype,
    isContra,
    cashFlowBucket,
    isNonCash,
  }) {
    const allowedSubtypes = ACCOUNT_SUBTYPES_BY_TYPE[type] || [];
    const cleanSubtype =
      subtype !== undefined && subtype !== null && String(subtype).trim() !== ''
        ? String(subtype).trim().toLowerCase()
        : '';
    if (cleanSubtype && !allowedSubtypes.includes(cleanSubtype)) {
      throw new LedgerError(
        `Invalid subtype "${cleanSubtype}" for ${type} account. Allowed: ${allowedSubtypes.join(', ')}.`
      );
    }

    const cleanBucket =
      cashFlowBucket !== undefined && cashFlowBucket !== null && String(cashFlowBucket).trim() !== ''
        ? String(cashFlowBucket).trim().toLowerCase()
        : '';
    if (cleanBucket && !CASH_FLOW_BUCKETS.includes(cleanBucket)) {
      throw new LedgerError(
        `Invalid cash flow bucket "${cleanBucket}". Allowed: ${CASH_FLOW_BUCKETS.join(', ')}.`
      );
    }

    return inferDefaultAccountTaxonomy({
      type,
      name,
      code,
      subtype: cleanSubtype,
      isContra: isContra !== undefined && isContra !== null ? Boolean(isContra) : null,
      cashFlowBucket: cleanBucket,
      isNonCash: isNonCash !== undefined && isNonCash !== null ? Boolean(isNonCash) : null,
    });
  }

  function resolveValidatedDepartmentId(rawDepartmentId, ledgerId, { allowInactive = false } = {}) {
    if (rawDepartmentId === undefined || rawDepartmentId === null || rawDepartmentId === '') {
      return null;
    }
    const deptId = Number(rawDepartmentId);
    if (!Number.isInteger(deptId) || deptId <= 0) {
      throw new LedgerError('Invalid cost center / tag ID.');
    }
    const dept = selectDepartmentByIdAndLedger.get(deptId, ledgerId);
    if (!dept) {
      throw new LedgerError('Selected cost center / tag does not exist in this system.', 404);
    }
    if (!allowInactive && !dept.isActive) {
      throw new LedgerError(`Cost center "${dept.name}" is archived. Restore it or select an active tag.`);
    }
    return Number(dept.id);
  }

  function mapAccountRow(row) {
    const isContra = Boolean(row.isContra);
    const debitNormal = accountRowIsDebitNormal(row);
    const categoryDebitNormal = isDebitNormal(row.type);
    const debitCents = Number(row.debitCents ?? 0);
    const creditCents = Number(row.creditCents ?? 0);
    const balanceCents = debitNormal ? debitCents - creditCents : creditCents - debitCents;
    const categorySignedBalanceCents = categoryDebitNormal
      ? debitCents - creditCents
      : creditCents - debitCents;
    const taxFallback =
      !row.subtype || !row.cashFlowBucket
        ? inferDefaultAccountTaxonomy({
            type: row.type,
            name: row.name,
            code: row.code,
            subtype: row.subtype,
            isContra,
            cashFlowBucket: row.cashFlowBucket,
            isNonCash: Boolean(row.isNonCash),
          })
        : null;
    const subtype = row.subtype || taxFallback.subtype;
    const cashFlowBucket = row.cashFlowBucket || taxFallback.cashFlowBucket;
    const isNonCash = Boolean(row.isNonCash);
    const isActive = row.isActive === undefined ? true : Boolean(row.isActive);
    const isTemporary =
      row.type === 'income' || row.type === 'expense' || subtype === 'dividends_draws';

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      code: row.code,
      name: row.name,
      type: row.type,
      subtype,
      subtypeLabel: ACCOUNT_SUBTYPE_LABELS[subtype] || subtype,
      isContra,
      normalSide: debitNormal ? 'debit' : 'credit',
      cashFlowBucket,
      isNonCash,
      isTemporary,
      isActive,
      parentAccountId:
        row.parentAccountId !== null && row.parentAccountId !== undefined
          ? Number(row.parentAccountId)
          : null,
      isSystem: Boolean(row.isSystem),
      isControlAccount: Boolean(row.isControlAccount),
      ownerModuleKey: row.ownerModuleKey || null,
      ownerModuleLabel: row.ownerModuleKey ? getOwnerModuleLabel(row.ownerModuleKey) : null,
      ownerModuleGuid: row.ownerModuleGuid || null,
      allowManualOverride:
        row.allowManualOverride === undefined || row.allowManualOverride === null
          ? true
          : Boolean(row.allowManualOverride),
      debitCents,
      creditCents,
      balanceCents,
      categorySignedBalanceCents,
      rollupDebitCents: debitCents,
      rollupCreditCents: creditCents,
      rollupBalanceCents: balanceCents,
      depth: 0,
      fullPath: row.name,
      hasChildren: false,
      childCount: 0,
      descendantIds: [],
    };
  }

  function buildAccountTreeList(flatAccounts) {
    const byId = new Map();
    const childrenByParent = new Map();

    for (const acc of flatAccounts) {
      byId.set(acc.id, acc);
    }
    for (const acc of flatAccounts) {
      const parentKey =
        acc.parentAccountId !== null && byId.has(acc.parentAccountId) ? acc.parentAccountId : null;
      if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
      childrenByParent.get(parentKey).push(acc);
    }

    // Sort siblings consistently by code then id
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }) || a.id - b.id);
    }

    // Recursive post-order rollup + pre-order flattened tree
    const ordered = [];
    const visited = new Set();

    function walk(node, depth, pathPrefix) {
      if (visited.has(node.id)) return { debit: 0, credit: 0, descendants: [] };
      visited.add(node.id);

      const children = childrenByParent.get(node.id) || [];
      node.depth = depth;
      node.fullPath = pathPrefix ? `${pathPrefix} › ${node.name}` : node.name;
      node.childCount = children.length;
      node.hasChildren = children.length > 0;
      ordered.push(node);

      let totalDebit = node.debitCents;
      let totalCredit = node.creditCents;
      const descendants = [];

      for (const child of children) {
        descendants.push(child.id);
        const sub = walk(child, depth + 1, node.fullPath);
        totalDebit += sub.debit;
        totalCredit += sub.credit;
        descendants.push(...sub.descendants);
      }

      const debitNormal = node.normalSide === 'debit';
      node.rollupDebitCents = totalDebit;
      node.rollupCreditCents = totalCredit;
      node.rollupBalanceCents = debitNormal ? totalDebit - totalCredit : totalCredit - totalDebit;
      node.descendantIds = descendants;

      return { debit: totalDebit, credit: totalCredit, descendants };
    }

    const roots = childrenByParent.get(null) || [];
    for (const root of roots) {
      walk(root, 0, '');
    }

    // Defensive fallback if any account had an orphaned cycle
    for (const acc of flatAccounts) {
      if (!visited.has(acc.id)) {
        walk(acc, 0, '');
      }
    }

    return ordered;
  }

  function listAccounts(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const flat = selectAccountsWithTotals.all(ledger.id).map(mapAccountRow);
    return buildAccountTreeList(flat);
  }

  function resolveValidatedParentId(rawParentId, accountType, ledgerId, selfId = null) {
    if (rawParentId === undefined || rawParentId === null || rawParentId === '') {
      return null;
    }
    const parentId = Number(rawParentId);
    if (!Number.isInteger(parentId) || parentId <= 0) {
      throw new LedgerError('Invalid parent account ID.');
    }
    if (selfId !== null && parentId === selfId) {
      throw new LedgerError('An account cannot be its own parent.');
    }

    const parent = selectAccountByIdAndLedger.get(parentId, ledgerId);
    if (!parent) {
      throw new LedgerError('Parent account not found in this bookkeeping system.', 404);
    }
    if (parent.isSystem) {
      throw new LedgerError('Cannot create sub-accounts under a system account.');
    }
    if (!parent.isActive) {
      throw new LedgerError(`Parent account "${parent.code} ${parent.name}" is archived. Restore it first.`);
    }
    if (parent.type !== accountType) {
      throw new LedgerError(
        `Sub-account must have the same type as its parent (${parent.type}).`
      );
    }

    // Cycle check when moving an existing account
    if (selfId !== null) {
      let cursor = parent;
      const seen = new Set([selfId]);
      while (cursor && cursor.parentAccountId !== null && cursor.parentAccountId !== undefined) {
        const nextId = Number(cursor.parentAccountId);
        if (seen.has(nextId)) {
          throw new LedgerError('Cannot move an account under one of its own sub-accounts.');
        }
        seen.add(nextId);
        cursor = selectAccountByIdAndLedger.get(nextId, ledgerId);
      }
    }

    return parentId;
  }

  function createAccount(
    {
      code,
      name,
      type,
      parentAccountId = null,
      subtype,
      isContra,
      cashFlowBucket,
      isNonCash,
      isControlAccount = false,
      ownerModuleKey = null,
      ownerModuleGuid = null,
      allowManualOverride = true,
    },
    ledgerId,
    options = {}
  ) {
    const cleanCode = typeof code === 'string' ? code.trim() : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';
    const wantControl = Boolean(isControlAccount);
    const normOwnerKey = wantControl ? normalizeOwnerModuleKey(ownerModuleKey) : null;
    const cleanOwnerGuid =
      wantControl && typeof ownerModuleGuid === 'string' && ownerModuleGuid.trim()
        ? ownerModuleGuid.trim()
        : null;
    const cleanAllowOverride = allowManualOverride === undefined ? true : Boolean(allowManualOverride);

    if (wantControl) {
      if (options.actor && !actorHasControlConfigAdminDuty(options.actor, options.erpStore || null)) {
        throw new LedgerError(
          'Admin Duty (ERP Admin or Entry.Books Module Admin) is required to configure Control Accounts.',
          403,
          CONTROL_ACCOUNT_ERROR_CODES.ADMIN_DUTY_REQUIRED
        );
      }
      if (!normOwnerKey) {
        throw new LedgerError('Control accounts must specify a valid ownerModuleKey (e.g., entry.lease).', 400);
      }
    }

    if (!cleanCode || cleanCode.length > 20) {
      throw new LedgerError('Account code is required (1–20 characters).');
    }
    if (!cleanName || cleanName.length > 100) {
      throw new LedgerError('Account name is required (1–100 characters).');
    }
    if (!ACCOUNT_TYPES.includes(cleanType)) {
      throw new LedgerError(`Account type must be one of: ${ACCOUNT_TYPES.join(', ')}.`);
    }

    const tax = validateAccountTaxonomyInput({
      type: cleanType,
      name: cleanName,
      code: cleanCode,
      subtype,
      isContra,
      cashFlowBucket,
      isNonCash,
    });

    try {
      const { newId, resolvedLedgerId } = runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const validParentId = resolveValidatedParentId(parentAccountId, cleanType, ledger.id, null);
        const info = db
          .prepare(`
            INSERT INTO accounts (
              ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, parent_account_id, is_system,
              is_control_account, owner_module_key, owner_module_guid, allow_manual_override, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, ?, ?, ?, ?, ?)
          `)
          .run(
            ledger.id,
            cleanCode,
            cleanName,
            cleanType,
            tax.subtype,
            tax.isContra ? 1 : 0,
            tax.normalBalance,
            tax.cashFlowBucket,
            tax.isNonCash ? 1 : 0,
            validParentId,
            wantControl ? 1 : 0,
            normOwnerKey,
            cleanOwnerGuid,
            cleanAllowOverride ? 1 : 0,
            utcNowIso()
          );

        return { newId: Number(info.lastInsertRowid), resolvedLedgerId: ledger.id };
      });
      return listAccounts(resolvedLedgerId).find((a) => a.id === newId);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Account code "${cleanCode}" already exists in this system.`, 409);
      }
      throw err;
    }
  }

  function updateAccount(
    accountId,
    {
      code,
      name,
      parentAccountId,
      subtype,
      isContra,
      cashFlowBucket,
      isNonCash,
      isActive,
      isControlAccount,
      ownerModuleKey,
      ownerModuleGuid,
      allowManualOverride,
      confirmNonZeroBalance = false,
    } = {},
    ledgerId,
    options = {}
  ) {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid account ID.');
    }

    try {
      const resolvedLedgerId = runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const existing = selectAccountByIdAndLedger.get(id, ledger.id);
        if (!existing) {
          throw new LedgerError('Account not found.', 404);
        }
        if (existing.isSystem) {
          throw new LedgerError('System accounts cannot be modified.', 400);
        }

        const nextCode =
          code !== undefined ? (typeof code === 'string' ? code.trim() : '') : existing.code;
        const nextName =
          name !== undefined ? (typeof name === 'string' ? name.trim() : '') : existing.name;

        if (!nextCode || nextCode.length > 20) {
          throw new LedgerError('Account code is required (1–20 characters).');
        }
        if (!nextName || nextName.length > 100) {
          throw new LedgerError('Account name is required (1–100 characters).');
        }

        const nextIsActive = isActive !== undefined ? Boolean(isActive) : Boolean(existing.isActive);

        if (!nextIsActive) {
          const activeChildren = db
            .prepare(
              'SELECT COUNT(*) AS count FROM accounts WHERE parent_account_id = ? AND ledger_id = ? AND is_active = 1'
            )
            .get(id, ledger.id);
          if (Number(activeChildren.count) > 0) {
            throw new LedgerError(
              'Cannot archive an account that has active sub-accounts. Archive or move its sub-accounts first.',
              409
            );
          }
        }

        const nextParentId =
          parentAccountId !== undefined
            ? resolveValidatedParentId(parentAccountId, existing.type, ledger.id, id)
            : existing.parentAccountId !== null && existing.parentAccountId !== undefined
              ? Number(existing.parentAccountId)
              : null;

        if (nextIsActive && nextParentId !== null) {
          const parentAcc = selectAccountByIdAndLedger.get(nextParentId, ledger.id);
          if (parentAcc && !parentAcc.isActive) {
            throw new LedgerError(
              `Cannot restore "${nextCode} ${nextName}" while its parent account "${parentAcc.code} ${parentAcc.name}" is archived.`,
              409
            );
          }
        }

        const nextSubtypeInput = subtype !== undefined ? subtype : existing.subtype;
        const nextIsContraInput = isContra !== undefined ? Boolean(isContra) : Boolean(existing.isContra);
        const nextCashFlowInput = cashFlowBucket !== undefined ? cashFlowBucket : existing.cashFlowBucket;
        const nextIsNonCashInput = isNonCash !== undefined ? Boolean(isNonCash) : Boolean(existing.isNonCash);

        const tax = validateAccountTaxonomyInput({
          type: existing.type,
          name: nextName,
          code: nextCode,
          subtype: nextSubtypeInput,
          isContra: nextIsContraInput,
          cashFlowBucket: nextCashFlowInput,
          isNonCash: nextIsNonCashInput,
        });

        const prevControl = Boolean(existing.isControlAccount);
        const prevOwnerKey = existing.ownerModuleKey || null;
        const prevOwnerGuid = existing.ownerModuleGuid || null;
        const prevAllowOverride =
          existing.allowManualOverride === undefined || existing.allowManualOverride === null
            ? true
            : Boolean(existing.allowManualOverride);

        const nextControl = isControlAccount !== undefined ? Boolean(isControlAccount) : prevControl;
        const nextOwnerKey = nextControl
          ? ownerModuleKey !== undefined
            ? normalizeOwnerModuleKey(ownerModuleKey)
            : prevOwnerKey
          : null;
        const nextOwnerGuid = nextControl
          ? ownerModuleGuid !== undefined
            ? typeof ownerModuleGuid === 'string' && ownerModuleGuid.trim()
              ? ownerModuleGuid.trim()
              : null
            : prevOwnerGuid
          : null;
        const nextAllowOverride =
          allowManualOverride !== undefined ? Boolean(allowManualOverride) : prevAllowOverride;

        const controlConfigChanged =
          nextControl !== prevControl ||
          nextOwnerKey !== prevOwnerKey ||
          nextOwnerGuid !== prevOwnerGuid ||
          nextAllowOverride !== prevAllowOverride;

        if (controlConfigChanged) {
          if (options.actor && !actorHasControlConfigAdminDuty(options.actor, options.erpStore || null)) {
            throw new LedgerError(
              'Admin Duty (ERP Admin or Entry.Books Module Admin) is required to change Control Account settings.',
              403,
              CONTROL_ACCOUNT_ERROR_CODES.ADMIN_DUTY_REQUIRED
            );
          }
          if (nextControl && !nextOwnerKey) {
            throw new LedgerError(
              'Control accounts must specify a valid ownerModuleKey (e.g., entry.lease).',
              400
            );
          }
          if (!prevControl && nextControl && !confirmNonZeroBalance) {
            const balRow = db
              .prepare(
                'SELECT COALESCE(SUM(debit_cents), 0) AS debits, COALESCE(SUM(credit_cents), 0) AS credits FROM journal_lines WHERE account_id = ?'
              )
              .get(id);
            const netBal = Number(balRow?.debits || 0) - Number(balRow?.credits || 0);
            if (netBal !== 0) {
              throw new LedgerError(
                `Account "${nextCode} ${nextName}" has an existing non-zero balance ($${(Math.abs(netBal) / 100).toFixed(2)}). Confirm tie-out against the owning subledger by passing confirmNonZeroBalance: true.`,
                409,
                CONTROL_ACCOUNT_ERROR_CODES.NON_ZERO_BALANCE_CONFIRMATION_REQUIRED,
                {
                  accountId: id,
                  accountCode: nextCode,
                  balanceCents: netBal,
                  requiresConfirmation: true,
                }
              );
            }
          }
        }

        db.prepare(`
          UPDATE accounts
          SET
            code = ?,
            name = ?,
            subtype = ?,
            is_contra = ?,
            normal_balance = ?,
            cash_flow_bucket = ?,
            is_non_cash = ?,
            is_active = ?,
            parent_account_id = ?,
            is_control_account = ?,
            owner_module_key = ?,
            owner_module_guid = ?,
            allow_manual_override = ?
          WHERE id = ? AND ledger_id = ?
        `).run(
          nextCode,
          nextName,
          tax.subtype,
          tax.isContra ? 1 : 0,
          tax.normalBalance,
          tax.cashFlowBucket,
          tax.isNonCash ? 1 : 0,
          nextIsActive ? 1 : 0,
          nextParentId,
          nextControl ? 1 : 0,
          nextOwnerKey,
          nextOwnerGuid,
          nextAllowOverride ? 1 : 0,
          id,
          ledger.id
        );

        if (controlConfigChanged) {
          if (
            (options.requireGovernanceAuditAdapter || options.erpStore) &&
            typeof options.erpStore?.receiveBooksGovernanceAuditIntent !== 'function'
          ) {
            throw new LedgerError(
              'A valid ERP governance audit receiver adapter (receiveBooksGovernanceAuditIntent) is required for control-account configuration changes.',
              500,
              'GOVERNANCE_AUDIT_ADAPTER_REQUIRED'
            );
          }
          const envelope = buildGovernanceAuditEnvelope({
            targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
            ledgerId: ledger.id,
            accountId: id,
            scope: options.accountingScope || null,
            actor: options.actor || 'system',
            activeDuty: options.activeDuty || 'admin',
            reason:
              options.reason ||
              `Control account configuration updated for account ${nextCode} ${nextName}`,
            requestId: options.requestId || null,
            correlationId: options.correlationId || options.requestId || null,
            before: {
              isControlAccount: prevControl,
              ownerModuleKey: prevOwnerKey,
              ownerModuleGuid: prevOwnerGuid,
              allowManualOverride: prevAllowOverride,
            },
            after: {
              isControlAccount: nextControl,
              ownerModuleKey: nextOwnerKey,
              ownerModuleGuid: nextOwnerGuid,
              allowManualOverride: nextAllowOverride,
            },
          });
          recordGovernanceAuditIntentInTransaction(db, {
            ledgerId: ledger.id,
            accountId: id,
            envelope,
          });
        }

        return ledger.id;
      });

      return listAccounts(resolvedLedgerId).find((a) => a.id === id);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Account code "${code}" already exists in this system.`, 409);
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

      const children = db
        .prepare('SELECT COUNT(*) AS count FROM accounts WHERE parent_account_id = ? AND ledger_id = ?')
        .get(id, ledger.id);
      if (Number(children.count) > 0) {
        throw new LedgerError(
          'Cannot delete an account that has sub-accounts. Reassign or delete its sub-accounts first.',
          409
        );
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

      const receiptUsage = db
        .prepare('SELECT COUNT(*) AS count FROM receipt_items WHERE account_id = ?')
        .get(id);
      if (Number(receiptUsage.count) > 0) {
        throw new LedgerError(
          'Cannot delete an account referenced by itemized receipt items.',
          409
        );
      }

      db.prepare('DELETE FROM accounts WHERE id = ? AND ledger_id = ?').run(id, ledger.id);
      return { deletedId: id };
    });
  }

  function listDepartments(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          d.id,
          d.ledger_id AS ledgerId,
          d.code,
          d.name,
          d.description,
          d.is_active AS isActive,
          d.created_at AS createdAt,
          COUNT(jl.id) AS usageCount
        FROM departments d
        LEFT JOIN journal_lines jl ON jl.department_id = d.id
        WHERE d.ledger_id = ?
        GROUP BY d.id
        ORDER BY d.is_active DESC, d.code ASC, d.name COLLATE NOCASE ASC, d.id ASC
      `)
      .all(ledger.id);

    return rows.map((row) => ({
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      code: row.code || '',
      name: row.name,
      description: row.description || '',
      isActive: Boolean(row.isActive),
      usageCount: Number(row.usageCount || 0),
      createdAt: normalizeUtcTimestamp(row.createdAt),
    }));
  }

  function createDepartment({ code = '', name, description = '' } = {}, ledgerId) {
    const cleanCode = typeof code === 'string' ? code.trim().slice(0, 20) : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 200) : '';

    if (!cleanName || cleanName.length > 60) {
      throw new LedgerError('Cost center / tag name is required (1–60 characters).');
    }

    try {
      const { newId, resolvedLedgerId } = runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const info = db
          .prepare(
            'INSERT INTO departments (ledger_id, code, name, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
          )
          .run(ledger.id, cleanCode, cleanName, cleanDesc, utcNowIso());
        return { newId: Number(info.lastInsertRowid), resolvedLedgerId: ledger.id };
      });
      return listDepartments(resolvedLedgerId).find((d) => d.id === newId);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Cost center / tag "${cleanName}" already exists in this system.`, 409);
      }
      throw err;
    }
  }

  function updateDepartment(departmentId, { code, name, description, isActive } = {}, ledgerId) {
    const id = Number(departmentId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid cost center / tag ID.');
    }

    try {
      const resolvedLedgerId = runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const existing = selectDepartmentByIdAndLedger.get(id, ledger.id);
        if (!existing) {
          throw new LedgerError('Cost center / tag not found.', 404);
        }

        const nextCode =
          code !== undefined ? (typeof code === 'string' ? code.trim().slice(0, 20) : '') : existing.code;
        const nextName =
          name !== undefined ? (typeof name === 'string' ? name.trim() : '') : existing.name;
        const nextDesc =
          description !== undefined
            ? typeof description === 'string'
              ? description.trim().slice(0, 200)
              : ''
            : existing.description;
        const nextActive = isActive !== undefined ? Boolean(isActive) : Boolean(existing.isActive);

        if (!nextName || nextName.length > 60) {
          throw new LedgerError('Cost center / tag name is required (1–60 characters).');
        }

        db.prepare(
          'UPDATE departments SET code = ?, name = ?, description = ?, is_active = ? WHERE id = ? AND ledger_id = ?'
        ).run(nextCode, nextName, nextDesc, nextActive ? 1 : 0, id, ledger.id);

        return ledger.id;
      });
      return listDepartments(resolvedLedgerId).find((d) => d.id === id);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Cost center / tag "${name}" already exists in this system.`, 409);
      }
      throw err;
    }
  }

  function deleteDepartment(departmentId, ledgerId) {
    const id = Number(departmentId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid cost center / tag ID.');
    }

    return runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const existing = selectDepartmentByIdAndLedger.get(id, ledger.id);
      if (!existing) {
        throw new LedgerError('Cost center / tag not found.', 404);
      }

      const usage = db
        .prepare('SELECT COUNT(*) AS count FROM journal_lines WHERE department_id = ?')
        .get(id);
      if (Number(usage.count) > 0) {
        throw new LedgerError(
          'Cannot delete a cost center / tag that is used in journal entries. Archive it instead.',
          409
        );
      }

      db.prepare('DELETE FROM departments WHERE id = ? AND ledger_id = ?').run(id, ledger.id);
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
        WHERE je.ledger_id = ? AND je.entry_type = 'opening' AND je.voided_by_entry_id IS NULL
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
          a.is_contra AS isContra,
          a.normal_balance AS normalBalance,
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
        isContra: Boolean(line.isContra),
        normalBalance: line.normalBalance,
        isSystem: Boolean(line.isSystem),
        debitCents: Number(line.debitCents),
        creditCents: Number(line.creditCents),
        memo: line.memo,
      }));

    const balances = lines
      .filter((line) => !line.isSystem)
      .map((line) => {
        const balanceCents = accountRowIsDebitNormal(line)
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
    { entryDate, description = 'Opening Balances', balances = [], controlOverride = null },
    ledgerId,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'opening_balances.manage')) {
      throw new LedgerError('Permission "opening_balances.manage" is required to set opening balances.', 403);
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

      assertDateNotLocked(ledger, validDate, { entryType: 'opening', actor });
      const existingOpening = db
        .prepare("SELECT entry_date AS entryDate FROM journal_entries WHERE ledger_id = ? AND entry_type = 'opening' LIMIT 1")
        .get(ledger.id);
      if (existingOpening?.entryDate) {
        assertDateNotLocked(ledger, normalizeUtcTimestamp(existingOpening.entryDate), {
          entryType: 'opening',
          actor,
        });
      }

      const openingEquity = selectOpeningEquityAccount.get(
        ledger.id,
        OPENING_EQUITY_CODE,
        OPENING_EQUITY_CODE
      );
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
        if (!account.isActive) {
          throw new LedgerError(
            `Account "${account.code} ${account.name}" is archived and cannot receive an opening balance.`
          );
        }

        const debitNormal = accountRowIsDebitNormal(account);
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
        // Enforce ADR-0006 control account guards on opening balances (#77)
        validateControlAccountLines(
          db,
          { lines, controlOverride },
          { channel: 'MANUAL_UI', actor }
        );
      }

      // Preserve ledger immutability: reverse prior active opening entries instead of hard-deleting (#77)
      const priorOpenings = db
        .prepare(
          "SELECT id, entry_date AS entryDate, description FROM journal_entries WHERE ledger_id = ? AND entry_type = 'opening' AND voided_by_entry_id IS NULL ORDER BY id ASC"
        )
        .all(ledger.id);

      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
      );

      for (const prior of priorOpenings) {
        const priorLines = db
          .prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents, memo FROM journal_lines WHERE entry_id = ? ORDER BY id ASC')
          .all(prior.id);
        const revInfo = db
          .prepare(
            "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type, reverses_entry_id, created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at) VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?)"
          )
          .run(
            ledger.id,
            validDate,
            `Reversal of Opening Balances #${prior.id} (superseded)`,
            prior.id,
            resolvedActor.id,
            resolvedActor.username,
            localStamp.timezone,
            localStamp.tzName,
            localStamp.localIso,
            nowIso
          );
        const revId = Number(revInfo.lastInsertRowid);
        for (const pl of priorLines) {
          insertLine.run(revId, pl.accountId, Number(pl.creditCents), Number(pl.debitCents), `Reversal: ${pl.memo || ''}`.slice(0, 200));
        }
        verifyEntryBalancedInDb(revId);
        db.prepare('UPDATE journal_entries SET voided_by_entry_id = ? WHERE id = ?').run(revId, prior.id);
      }

      if (lines.length === 0) {
        return ledger.id;
      }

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

      for (const line of lines) {
        insertLine.run(entryId, line.accountId, line.debitCents, line.creditCents, line.memo);
      }

      // Verify double-entry balance inside the same database transaction before commit
      verifyEntryBalancedInDb(entryId);
      return ledger.id;
    });

    return getOpeningBalances(savedLedgerId);
  }

  const selectReceiptItemsByEntry = db.prepare(`
    SELECT
      ri.id,
      ri.account_id AS accountId,
      a.code AS accountCode,
      a.name AS accountName,
      a.type AS accountType,
      ri.item_name AS itemName,
      ri.quantity,
      ri.unit_price_cents AS unitPriceCents,
      ri.line_total_cents AS lineTotalCents,
      ri.notes
    FROM receipt_items ri
    JOIN accounts a ON a.id = ri.account_id
    WHERE ri.entry_id = ?
    ORDER BY ri.id ASC
  `);

  const selectAttachmentsByEntry = db.prepare(`
    SELECT
      id,
      ledger_id AS ledgerId,
      entry_id AS entryId,
      filename,
      mime_type AS mimeType,
      size_bytes AS sizeBytes,
      sha256,
      storage_key AS storageKey,
      uploaded_by_user_id AS uploadedByUserId,
      uploaded_by_username AS uploadedByUsername,
      created_at AS createdAt
    FROM entry_attachments
    WHERE entry_id = ?
    ORDER BY id ASC
  `);

  function mapAttachmentMeta(row) {
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      entryId: Number(row.entryId),
      filename: row.filename,
      mimeType: row.mimeType,
      sizeBytes: Number(row.sizeBytes),
      sha256: row.sha256,
      storageKey: row.storageKey,
      uploadedByUserId:
        row.uploadedByUserId !== null && row.uploadedByUserId !== undefined
          ? Number(row.uploadedByUserId)
          : null,
      uploadedByUsername: row.uploadedByUsername || 'system',
      createdAt: normalizeUtcTimestamp(row.createdAt),
    };
  }

  function getAttachmentsForEntry(entryId) {
    return selectAttachmentsByEntry.all(entryId).map(mapAttachmentMeta);
  }

  function addEntryAttachment(entryId, { filename = '', buffer } = {}, ledgerId, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to upload attachments.', 403);
    }

    const id = Number(entryId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid journal entry ID.');
    }

    const bytes = Buffer.isBuffer(buffer)
      ? buffer
      : buffer instanceof Uint8Array
        ? Buffer.from(buffer)
        : null;
    if (!bytes || bytes.length === 0) {
      throw new LedgerError('Attachment file is empty.');
    }
    if (bytes.length > MAX_ATTACHMENT_BYTES) {
      throw new LedgerError('Attachment exceeds the 10 MB size limit.', 413);
    }

    const detectedMime = detectAttachmentMimeType(bytes);
    if (!detectedMime) {
      throw new LedgerError(
        'Unsupported file type. Only JPEG, PNG, WebP, GIF images and PDF files are allowed.',
        400
      );
    }

    const cleanFilename = sanitizeAttachmentFilename(filename, detectedMime);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const storageKey = `${sha256}${ATTACHMENT_EXT_BY_MIME[detectedMime] || ''}`;
    const targetPath = resolveAttachmentFilePath(storageKey);

    // Ensure disk folder exists and write file atomically (deduplicated by SHA-256)
    fs.mkdirSync(attachmentsDir, { recursive: true });
    let wroteNewFile = false;
    if (!fs.existsSync(targetPath)) {
      const tmpPath = `${targetPath}.tmp.${crypto.randomBytes(6).toString('hex')}`;
      fs.writeFileSync(tmpPath, bytes);
      fs.renameSync(tmpPath, targetPath);
      wroteNewFile = true;
    }

    let newAttId;
    try {
      newAttId = runInTransaction(db, () => {
        const ledger = resolveLedger(ledgerId);
        const resolvedActor = resolveActor(actor);

        const entry = db
          .prepare('SELECT id, ledger_id AS ledgerId FROM journal_entries WHERE id = ? AND ledger_id = ?')
          .get(id, ledger.id);
        if (!entry) {
          throw new LedgerError('Journal entry not found in this bookkeeping system.', 404);
        }

        const countRow = db
          .prepare('SELECT COUNT(*) AS count FROM entry_attachments WHERE entry_id = ?')
          .get(id);
        if (Number(countRow.count) >= MAX_ATTACHMENTS_PER_ENTRY) {
          throw new LedgerError(
            `Maximum of ${MAX_ATTACHMENTS_PER_ENTRY} attachments per journal entry reached.`,
            400
          );
        }

        const info = db
          .prepare(`
            INSERT INTO entry_attachments (
              ledger_id,
              entry_id,
              filename,
              mime_type,
              size_bytes,
              sha256,
              storage_key,
              uploaded_by_user_id,
              uploaded_by_username,
              created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            ledger.id,
            id,
            cleanFilename,
            detectedMime,
            bytes.length,
            sha256,
            storageKey,
            resolvedActor.id,
            resolvedActor.username,
            utcNowIso()
          );

        return Number(info.lastInsertRowid);
      });
    } catch (err) {
      if (wroteNewFile) {
        removeUnreferencedAttachmentFiles([storageKey]);
      }
      throw err;
    }

    const row = db
      .prepare(`
        SELECT
          id,
          ledger_id AS ledgerId,
          entry_id AS entryId,
          filename,
          mime_type AS mimeType,
          size_bytes AS sizeBytes,
          sha256,
          storage_key AS storageKey,
          uploaded_by_user_id AS uploadedByUserId,
          uploaded_by_username AS uploadedByUsername,
          created_at AS createdAt
        FROM entry_attachments
        WHERE id = ?
      `)
      .get(newAttId);

    return mapAttachmentMeta(row);
  }

  function getEntryAttachment(attachmentId) {
    const id = Number(attachmentId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid attachment ID.');
    }

    const row = db
      .prepare(`
        SELECT
          id,
          ledger_id AS ledgerId,
          entry_id AS entryId,
          filename,
          mime_type AS mimeType,
          size_bytes AS sizeBytes,
          sha256,
          storage_key AS storageKey,
          uploaded_by_user_id AS uploadedByUserId,
          uploaded_by_username AS uploadedByUsername,
          created_at AS createdAt
        FROM entry_attachments
        WHERE id = ?
      `)
      .get(id);

    if (!row) {
      throw new LedgerError('Attachment not found.', 404);
    }

    const filePath = resolveAttachmentFilePath(row.storageKey);
    if (!fs.existsSync(filePath)) {
      throw new LedgerError('Attachment file is missing from disk storage.', 404);
    }

    return {
      ...mapAttachmentMeta(row),
      data: fs.readFileSync(filePath),
    };
  }

  function deleteEntryAttachment(attachmentId, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.void')) {
      throw new LedgerError('Permission "journal.void" is required to remove attachments.', 403);
    }

    const id = Number(attachmentId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid attachment ID.');
    }

    const deleted = runInTransaction(db, () => {
      resolveActor(actor);
      const row = db
        .prepare(`
          SELECT
            ea.id,
            ea.ledger_id AS ledgerId,
            ea.entry_id AS entryId,
            ea.filename,
            ea.storage_key AS storageKey,
            je.entry_date AS entryDate
          FROM entry_attachments ea
          JOIN journal_entries je ON je.id = ea.entry_id
          WHERE ea.id = ?
        `)
        .get(id);

      if (!row) {
        throw new LedgerError('Attachment not found.', 404);
      }

      const ledger = resolveLedger(row.ledgerId);
      assertDateNotLocked(ledger, normalizeUtcTimestamp(row.entryDate));

      db.prepare('DELETE FROM entry_attachments WHERE id = ?').run(id);
      return {
        deletedId: id,
        ledgerId: Number(row.ledgerId),
        entryId: Number(row.entryId),
        filename: row.filename,
        storageKey: row.storageKey,
      };
    });

    removeUnreferencedAttachmentFiles([deleted.storageKey]);
    return {
      deletedId: deleted.deletedId,
      ledgerId: deleted.ledgerId,
      entryId: deleted.entryId,
      filename: deleted.filename,
    };
  }

  function getReceiptItemsForEntry(entryId) {
    return selectReceiptItemsByEntry.all(entryId).map((item) => ({
      id: Number(item.id),
      accountId: Number(item.accountId),
      accountCode: item.accountCode,
      accountName: item.accountName,
      accountType: item.accountType,
      itemName: item.itemName,
      quantity: Number(item.quantity),
      unitPriceCents: Number(item.unitPriceCents),
      lineTotalCents: Number(item.lineTotalCents),
      notes: item.notes || '',
    }));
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
          je.adjusting_category AS adjustingCategory,
          je.auto_reverse AS autoReverse,
          je.reverse_date AS reverseDate,
          je.auto_reversed_by_entry_id AS autoReversedByEntryId,
          je.merchant,
          je.receipt_number AS receiptNumber,
          je.reverses_entry_id AS reversesEntryId,
          je.voided_by_entry_id AS voidedByEntryId,
          je.void_reason AS voidReason,
          je.source_channel AS sourceChannel,
          je.source_module_key AS sourceModuleKey,
          je.source_module_guid AS sourceModuleGuid,
          je.override_category AS overrideCategory,
          je.override_reason AS overrideReason,
          je.override_authorized_by AS overrideAuthorizedBy,
          je.override_authorized_at AS overrideAuthorizedAt,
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
          jl.memo,
          jl.is_reconciled AS isReconciled,
          jl.reconciliation_id AS reconciliationId,
          jl.department_id AS departmentId,
          d.code AS departmentCode,
          d.name AS departmentName,
          jl.merchant_name AS merchantName,
          jl.merchant_category AS merchantCategory,
          jl.receipt_ref AS receiptRef,
          jl.is_tax_deductible AS isTaxDeductible,
          jl.gift_receipt_ref AS giftReceiptRef,
          jl.gift_notes AS giftNotes,
          jl.tx_currency AS txCurrency,
          jl.tx_amount_cents AS txAmountCents,
          jl.fx_rate AS fxRate,
          jl.fx_rate_date AS fxRateDate,
          jl.fx_rate_source AS fxRateSource,
          jl.fx_rounding_cents AS fxRoundingCents,
          jl.source_correlation_ref AS sourceCorrelationRef
        FROM journal_lines jl
        JOIN accounts a ON a.id = jl.account_id
        LEFT JOIN departments d ON d.id = jl.department_id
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
        departmentId: line.departmentId !== null && line.departmentId !== undefined ? Number(line.departmentId) : null,
        departmentCode: line.departmentCode || '',
        departmentName: line.departmentName || '',
        merchantName: line.merchantName ?? null,
        merchantCategory: line.merchantCategory ?? null,
        receiptRef: line.receiptRef ?? null,
        isTaxDeductible:
          line.isTaxDeductible === null || line.isTaxDeductible === undefined
            ? null
            : Boolean(line.isTaxDeductible),
        giftReceiptRef: line.giftReceiptRef ?? null,
        giftNotes: line.giftNotes ?? null,
        txCurrency: line.txCurrency ?? null,
        txAmountCents:
          line.txAmountCents !== null && line.txAmountCents !== undefined
            ? Number(line.txAmountCents)
            : null,
        fxRate:
          line.fxRate !== null && line.fxRate !== undefined
            ? Number(line.fxRate)
            : null,
        fxRateDate: line.fxRateDate ?? null,
        fxRateSource: line.fxRateSource ?? null,
        fxRoundingCents:
          line.fxRoundingCents !== null && line.fxRoundingCents !== undefined
            ? Number(line.fxRoundingCents)
            : null,
        sourceCorrelationRef: line.sourceCorrelationRef ?? null,
      }));

    const reversesEntryId = entry.reversesEntryId !== null ? Number(entry.reversesEntryId) : null;
    const voidedByEntryId = entry.voidedByEntryId !== null ? Number(entry.voidedByEntryId) : null;
    const autoReversedByEntryId =
      entry.autoReversedByEntryId !== null && entry.autoReversedByEntryId !== undefined
        ? Number(entry.autoReversedByEntryId)
        : null;
    const receiptItems = getReceiptItemsForEntry(entry.id);

    return {
      id: Number(entry.id),
      entryDate: normalizeUtcTimestamp(entry.entryDate),
      description: entry.description,
      entryType: entry.entryType,
      adjustingCategory: entry.adjustingCategory || '',
      autoReverse: Boolean(entry.autoReverse),
      reverseDate: entry.reverseDate ? normalizeUtcTimestamp(entry.reverseDate) : null,
      autoReversedByEntryId,
      merchant: entry.merchant || '',
      receiptNumber: entry.receiptNumber || '',
      reversesEntryId,
      voidedByEntryId,
      isVoided: voidedByEntryId !== null,
      voidReason: entry.voidReason || '',
      sourceChannel: entry.sourceChannel || 'MANUAL_UI',
      sourceModuleKey: entry.sourceModuleKey || null,
      sourceModuleGuid: entry.sourceModuleGuid || null,
      overrideCategory: entry.overrideCategory || null,
      overrideReason: entry.overrideReason || null,
      overrideAuthorizedBy: entry.overrideAuthorizedBy || null,
      overrideAuthorizedAt: entry.overrideAuthorizedAt || null,
      ...mapRecordedTimestamps(entry),
      createdBy: mapCreatedBy(entry),
      totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
      totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
      lines,
      receiptItems,
      attachments: getAttachmentsForEntry(entry.id),
    };
  }

  function firstDayOfNextMonthIso(dateIso) {
    const d = new Date(normalizeUtcTimestamp(dateIso));
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0)).toISOString();
  }

  const ALLOWED_ADJUSTING_CATEGORIES = new Set([
    '',
    'accrued_revenue',
    'accrued_expense',
    'deferred_revenue',
    'deferred_expense',
    'depreciation',
    'other',
  ]);

  function createJournalEntry(
    {
      entryDate,
      description,
      entryType = 'standard',
      adjustingCategory = '',
      autoReverse = false,
      reverseDate = null,
      merchant = '',
      receiptNumber = '',
      lines = [],
      controlOverride = null,
    },
    ledgerId,
    actor = null,
    callerOptions = {}
  ) {
    // Internal-only capability: ledger-events sets this only after Books verifies the module HMAC and namespace. HTTP callers cannot supply callerOptions.
    if (actor && !actorHasPermission(actor, 'journal.create') && callerOptions.trustedModuleProducer !== true) {
      throw new LedgerError('Permission "journal.create" is required to post journal entries.', 403);
    }
    const cleanEntryType = entryType === 'adjusting' ? 'adjusting' : 'standard';
    const cleanAdjCategory =
      cleanEntryType === 'adjusting' && typeof adjustingCategory === 'string'
        ? adjustingCategory.trim().toLowerCase()
        : '';
    if (!ALLOWED_ADJUSTING_CATEGORIES.has(cleanAdjCategory)) {
      throw new LedgerError(`Invalid adjusting entry category "${cleanAdjCategory}".`);
    }

    const validDate = validateDate(entryDate);
    const wantAutoReverse = Boolean(autoReverse);
    const validReverseDate = wantAutoReverse
      ? reverseDate && String(reverseDate).trim()
        ? validateDate(reverseDate)
        : firstDayOfNextMonthIso(validDate)
      : '';
    if (wantAutoReverse && Date.parse(validReverseDate) <= Date.parse(validDate)) {
      throw new LedgerError('Auto-reverse date must be after the entry date.');
    }

    const cleanMerchant = typeof merchant === 'string' ? merchant.trim().slice(0, 120) : '';
    const cleanReceiptNumber =
      typeof receiptNumber === 'string' ? receiptNumber.trim().slice(0, 60) : '';
    const cleanDescription =
      typeof description === 'string' && description.trim()
        ? description.trim()
        : cleanMerchant;

    if (!cleanDescription || cleanDescription.length > 200) {
      throw new LedgerError('Description is required (1–200 characters).');
    }
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new LedgerError('A journal entry requires at least two lines.');
    }

    const { entryId, resolvedLedgerId } = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);
      assertDateNotLocked(ledger, validDate, { entryType: cleanEntryType, actor });
      const normalizedLines = [];
      let hasBSAccount = false;
      let hasISAccount = false;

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
        if (!account.isActive) {
          throw new LedgerError(
            `Line ${i + 1}: account "${account.code} ${account.name}" is archived and cannot receive new postings.`
          );
        }

        if (cleanEntryType === 'adjusting') {
          if (account.cashFlowBucket === 'cash' || account.subtype === 'cash_bank') {
            throw new LedgerError(
              `Adjusting entries cannot involve Cash/Bank account "${account.code} ${account.name}". Use a standard entry for cash transactions.`
            );
          }
          if (account.type === 'asset' || account.type === 'liability' || account.type === 'equity') {
            hasBSAccount = true;
          }
          if (account.type === 'income' || account.type === 'expense') {
            hasISAccount = true;
          }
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
        const departmentId = resolveValidatedDepartmentId(rawLine.departmentId, ledger.id);
        const projectId =
          rawLine.projectId !== undefined && rawLine.projectId !== null && rawLine.projectId !== ''
            ? Number(rawLine.projectId)
            : null;
        const locationId =
          rawLine.locationId !== undefined && rawLine.locationId !== null && rawLine.locationId !== ''
            ? Number(rawLine.locationId)
            : null;
        const normalizeOptText = (v, max = 120) => {
          if (typeof v !== 'string') return null;
          const trimmed = v.trim().slice(0, max);
          return trimmed.length ? trimmed : null;
        };
        const merchantName = normalizeOptText(rawLine.merchantName ?? rawLine.merchant_name, 120);
        const merchantCategory = normalizeOptText(rawLine.merchantCategory ?? rawLine.merchant_category, 80);
        const receiptRef = normalizeOptText(rawLine.receiptRef ?? rawLine.receipt_ref, 80);
        const rawDeductible =
          rawLine.isTaxDeductible !== undefined ? rawLine.isTaxDeductible : rawLine.is_tax_deductible;
        let isTaxDeductible = null;
        if (rawDeductible === true || rawDeductible === 1 || rawDeductible === '1' || rawDeductible === 'true') {
          isTaxDeductible = 1;
        } else if (rawDeductible === false || rawDeductible === 0 || rawDeductible === '0' || rawDeductible === 'false') {
          isTaxDeductible = 0;
        } else if (String(account.code || '').trim() === '5720' && rawDeductible === undefined) {
          isTaxDeductible = 1;
        }
        const giftReceiptRef = normalizeOptText(rawLine.giftReceiptRef ?? rawLine.gift_receipt_ref, 80);
        const giftNotes = normalizeOptText(rawLine.giftNotes ?? rawLine.gift_notes, 300);

        const rawTxCurrency = rawLine.txCurrency ?? rawLine.tx_currency;
        const txCurrency = rawTxCurrency ? String(rawTxCurrency).trim().toUpperCase() : null;
        if (txCurrency && !/^[A-Z]{3}$/.test(txCurrency)) {
          throw new LedgerError(`Invalid ISO-4217 transaction currency "${txCurrency}".`, 400);
        }
        const rawTxAmt = rawLine.txAmountCents ?? rawLine.tx_amount_cents;
        const txAmountCents =
          rawTxAmt !== undefined && rawTxAmt !== null && rawTxAmt !== ''
            ? Math.round(Number(rawTxAmt))
            : null;
        const rawFxRate = rawLine.fxRate ?? rawLine.fx_rate;
        const fxRate =
          rawFxRate !== undefined && rawFxRate !== null && rawFxRate !== ''
            ? Number(rawFxRate)
            : null;
        if (fxRate !== null && (!Number.isFinite(fxRate) || fxRate <= 0)) {
          throw new LedgerError('fxRate must be a positive finite number.', 400);
        }
        const fxRateDate = normalizeOptText(rawLine.fxRateDate ?? rawLine.fx_rate_date, 20);
        const fxRateSource = normalizeOptText(rawLine.fxRateSource ?? rawLine.fx_rate_source, 60);
        const rawFxRound = rawLine.fxRoundingCents ?? rawLine.fx_rounding_cents;
        const fxRoundingCents =
          rawFxRound !== undefined && rawFxRound !== null && rawFxRound !== ''
            ? Math.round(Number(rawFxRound))
            : null;
        const sourceCorrelationRef = normalizeOptText(
          rawLine.sourceCorrelationRef ?? rawLine.source_correlation_ref ?? rawLine.payrollPostingLineRef,
          120
        );

        normalizedLines.push({
          accountId: Number(account.id),
          debitCents,
          creditCents,
          memo,
          departmentId,
          projectId: Number.isInteger(projectId) && projectId > 0 ? projectId : null,
          locationId: Number.isInteger(locationId) && locationId > 0 ? locationId : null,
          merchantName,
          merchantCategory,
          receiptRef,
          isTaxDeductible,
          giftReceiptRef,
          giftNotes,
          txCurrency,
          txAmountCents,
          sourceCorrelationRef,
          fxRate,
          fxRateDate,
          fxRateSource,
          fxRoundingCents,
        });
      }

      if (cleanEntryType === 'adjusting' && (!hasBSAccount || !hasISAccount)) {
        throw new LedgerError(
          'Adjusting entries must touch at least one Balance Sheet account (Asset/Liability/Equity) and at least one Income Statement account (Income/Expense), with zero Cash accounts.'
        );
      }

      const totalDebitCents = normalizedLines.reduce((sum, l) => sum + l.debitCents, 0);
      const totalCreditCents = normalizedLines.reduce((sum, l) => sum + l.creditCents, 0);

      if (totalDebitCents === 0 || totalDebitCents !== totalCreditCents) {
        throw new LedgerError(
          `Entry is out of balance: debits ($${(totalDebitCents / 100).toFixed(2)}) must equal credits ($${(totalCreditCents / 100).toFixed(2)}).`
        );
      }

      const provenance = validateControlAccountLines(
        db,
        { lines: normalizedLines, controlOverride },
        {
          channel: callerOptions.channel || 'MANUAL_UI',
          moduleKey: callerOptions.moduleKey || null,
          moduleGuid: callerOptions.moduleGuid || null,
          settlementContract: callerOptions.settlementContract || null,
          actor,
          erpStore: callerOptions.erpStore || null,
        },
        LedgerError
      );

      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
      const entryInfo = db
        .prepare(`
          INSERT INTO journal_entries (
            ledger_id, entry_date, description, entry_type,
            adjusting_category, auto_reverse, reverse_date,
            merchant, receipt_number,
            source_channel, source_module_key, source_module_guid,
            override_category, override_reason, override_authorized_by, override_authorized_at,
            created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          ledger.id,
          validDate,
          cleanDescription,
          cleanEntryType,
          cleanAdjCategory,
          wantAutoReverse ? 1 : 0,
          validReverseDate,
          cleanMerchant,
          cleanReceiptNumber,
          provenance.sourceChannel,
          provenance.sourceModuleKey,
          provenance.sourceModuleGuid,
          provenance.overrideCategory,
          provenance.overrideReason,
          provenance.overrideAuthorizedBy,
          provenance.overrideAuthorizedAt,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const newEntryId = Number(entryInfo.lastInsertRowid);
      const jlCols = new Set(db.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
      const hasDimCols = jlCols.has('project_id') && jlCols.has('location_id');
      const hasMerchantCols = jlCols.has('merchant_name') && jlCols.has('merchant_category') && jlCols.has('receipt_ref');
      const hasGivingCols = jlCols.has('is_tax_deductible') && jlCols.has('gift_receipt_ref') && jlCols.has('gift_notes');
      const hasTxCurrencyCols = jlCols.has('tx_currency') && jlCols.has('tx_amount_cents') && jlCols.has('fx_rate');
      const hasCorrelationCol = jlCols.has('source_correlation_ref');

      const insertCols = ['entry_id', 'account_id', 'debit_cents', 'credit_cents', 'memo', 'department_id'];
      if (hasDimCols) insertCols.push('project_id', 'location_id');
      if (hasMerchantCols) insertCols.push('merchant_name', 'merchant_category', 'receipt_ref');
      if (hasGivingCols) insertCols.push('is_tax_deductible', 'gift_receipt_ref', 'gift_notes');
      if (hasTxCurrencyCols) {
        insertCols.push('tx_currency', 'tx_amount_cents', 'fx_rate', 'fx_rate_date', 'fx_rate_source', 'fx_rounding_cents');
      }
      if (hasCorrelationCol) insertCols.push('source_correlation_ref');
      const insertLine = db.prepare(
        `INSERT INTO journal_lines (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`
      );

      assertBalancedLines(normalizedLines);
      for (const line of normalizedLines) {
        const vals = [
          newEntryId,
          line.accountId,
          line.debitCents,
          line.creditCents,
          line.memo,
          line.departmentId,
        ];
        if (hasDimCols) vals.push(line.projectId, line.locationId);
        if (hasMerchantCols) vals.push(line.merchantName, line.merchantCategory, line.receiptRef);
        if (hasGivingCols) vals.push(line.isTaxDeductible, line.giftReceiptRef, line.giftNotes);
        if (hasTxCurrencyCols) {
          vals.push(
            line.txCurrency,
            line.txAmountCents,
            line.fxRate,
            line.fxRateDate,
            line.fxRateSource,
            line.fxRoundingCents
          );
        }
        if (hasCorrelationCol) vals.push(line.sourceCorrelationRef ?? null);
        insertLine.run(...vals);
      }

      // Verify double-entry balance inside the same database transaction before commit
      verifyEntryBalancedInDb(newEntryId);

      if (provenance.overrideCategory && callerOptions.erpStore?.recordErpAudit) {
        callerOptions.erpStore.recordErpAudit(
          actor || 'system',
          'books.control_account.override_posted',
          'journal_entry',
          String(newEntryId),
          {
            ledgerId: ledger.id,
            entryDate: validDate,
            description: cleanDescription,
            overrideCategory: provenance.overrideCategory,
            overrideReason: provenance.overrideReason,
            touchedControlAccounts: provenance.touchedControlAccounts,
            requestId: callerOptions.requestId || '',
          }
        );
      }

      return { entryId: newEntryId, resolvedLedgerId: ledger.id };
    });

    return getJournalEntryById(entryId, resolvedLedgerId);
  }

  function createItemizedExpense(
    {
      entryDate,
      merchant = '',
      receiptNumber = '',
      description = '',
      paidFromAccountId,
      departmentId = null,
      items = [],
      controlOverride = null,
    } = {},
    ledgerId,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to post journal entries.', 403);
    }

    const validDate = validateDate(entryDate);
    const cleanMerchant = typeof merchant === 'string' ? merchant.trim().slice(0, 120) : '';
    const cleanReceiptNumber =
      typeof receiptNumber === 'string' ? receiptNumber.trim().slice(0, 60) : '';
    const cleanDescription =
      typeof description === 'string' && description.trim()
        ? description.trim().slice(0, 200)
        : cleanMerchant || 'Itemized Receipt';

    if (!Array.isArray(items) || items.length === 0) {
      throw new LedgerError('Add at least one item to the receipt.');
    }
    if (items.length > 200) {
      throw new LedgerError('A single receipt can contain at most 200 items.');
    }

    const paidFromId = Number(paidFromAccountId);
    if (!Number.isInteger(paidFromId) || paidFromId <= 0) {
      throw new LedgerError('Select a valid "Paid From" account.');
    }

    const { entryId, resolvedLedgerId } = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);
      assertDateNotLocked(ledger, validDate, { entryType: 'standard', actor });

      const paidFromAcc = selectAccountByIdAndLedger.get(paidFromId, ledger.id);
      if (!paidFromAcc || paidFromAcc.isSystem) {
        throw new LedgerError('Selected "Paid From" account does not exist in this system.');
      }
      if (!paidFromAcc.isActive) {
        throw new LedgerError(
          `Selected "Paid From" account "${paidFromAcc.code} ${paidFromAcc.name}" is archived.`
        );
      }
      const validDepartmentId = resolveValidatedDepartmentId(departmentId, ledger.id);

      const normalizedItems = [];
      const accountBuckets = new Map(); // accountId -> { totalCents, itemNames: [] }
      let netReceiptTotalCents = 0;

      for (let i = 0; i < items.length; i++) {
        const raw = items[i];
        const itemName = typeof raw?.itemName === 'string' ? raw.itemName.trim() : '';
        if (!itemName || itemName.length > 150) {
          throw new LedgerError(`Item #${i + 1}: item name is required (1–150 characters).`);
        }

        const accountId = Number(raw?.accountId);
        if (!Number.isInteger(accountId) || accountId <= 0) {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): select a valid account.`);
        }
        if (accountId === paidFromId) {
          throw new LedgerError(
            `Item #${i + 1} ("${itemName}"): item account must differ from the "Paid From" account.`
          );
        }

        const itemAcc = selectAccountByIdAndLedger.get(accountId, ledger.id);
        if (!itemAcc || itemAcc.isSystem) {
          throw new LedgerError(
            `Item #${i + 1} ("${itemName}"): selected account does not exist in this system.`
          );
        }
        if (!itemAcc.isActive) {
          throw new LedgerError(
            `Item #${i + 1} ("${itemName}"): account "${itemAcc.code} ${itemAcc.name}" is archived.`
          );
        }

        const qtyInput =
          raw.quantity === undefined || raw.quantity === null || raw.quantity === ''
            ? 1
            : raw.quantity;
        const qtyRaw = Number(qtyInput);
        if (!Number.isFinite(qtyRaw) || qtyRaw <= 0 || qtyRaw > 100000) {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): quantity must be greater than 0.`);
        }
        const qtyScaled = parseQuantityScaled(qtyInput);
        if (qtyScaled <= 0n) {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): quantity must be greater than 0.`);
        }
        const quantity = Number(qtyScaled) / Number(QUANTITY_SCALE);

        let unitPriceCents;
        let lineTotalCents;

        if (raw.unitPriceCents !== undefined && raw.unitPriceCents !== null && raw.unitPriceCents !== '') {
          unitPriceCents = Number(raw.unitPriceCents);
        } else if (raw.unitPrice !== undefined && raw.unitPrice !== null && String(raw.unitPrice).trim() !== '') {
          unitPriceCents = parseAmountToCents(raw.unitPrice);
        } else if (raw.lineTotalCents !== undefined && raw.lineTotalCents !== null && raw.lineTotalCents !== '') {
          lineTotalCents = Number(raw.lineTotalCents);
          unitPriceCents = divideCentsByScaledQuantity(lineTotalCents, qtyScaled);
        } else if (raw.amount !== undefined && raw.amount !== null && String(raw.amount).trim() !== '') {
          lineTotalCents = parseAmountToCents(raw.amount);
          unitPriceCents = divideCentsByScaledQuantity(lineTotalCents, qtyScaled);
        } else {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): enter a unit price or amount.`);
        }

        if (lineTotalCents === undefined) {
          if (raw.lineTotalCents !== undefined && raw.lineTotalCents !== null && raw.lineTotalCents !== '') {
            lineTotalCents = Number(raw.lineTotalCents);
          } else {
            lineTotalCents = multiplyCentsByScaledQuantity(unitPriceCents, qtyScaled);
          }
        }

        if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents === 0) {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): enter a non-zero price.`);
        }
        if (!Number.isSafeInteger(lineTotalCents) || lineTotalCents === 0) {
          throw new LedgerError(`Item #${i + 1} ("${itemName}"): line total must be non-zero.`);
        }

        const notes = typeof raw?.notes === 'string' ? raw.notes.trim().slice(0, 200) : '';
        normalizedItems.push({
          accountId: Number(itemAcc.id),
          itemName,
          quantity,
          unitPriceCents,
          lineTotalCents,
          notes,
        });

        netReceiptTotalCents += lineTotalCents;
        if (!accountBuckets.has(Number(itemAcc.id))) {
          accountBuckets.set(Number(itemAcc.id), { totalCents: 0, itemNames: [] });
        }
        const bucket = accountBuckets.get(Number(itemAcc.id));
        bucket.totalCents += lineTotalCents;
        bucket.itemNames.push(itemName);
      }

      if (netReceiptTotalCents <= 0) {
        throw new LedgerError('Receipt total must be greater than $0.00.');
      }

      // Build clean auto-rolled-up journal lines (1 line per distinct category + 1 payment line)
      const journalLines = [];
      for (const [accId, bucket] of accountBuckets.entries()) {
        if (bucket.totalCents === 0) continue;
        const previewNames =
          bucket.itemNames.length <= 3
            ? bucket.itemNames.join(', ')
            : `${bucket.itemNames.slice(0, 3).join(', ')} (+${bucket.itemNames.length - 3} more)`;
        journalLines.push({
          accountId: accId,
          debitCents: bucket.totalCents > 0 ? bucket.totalCents : 0,
          creditCents: bucket.totalCents < 0 ? -bucket.totalCents : 0,
          memo: previewNames.slice(0, 200),
        });
      }

      if (journalLines.length === 0) {
        throw new LedgerError('Receipt items net to zero across all accounts.');
      }

      journalLines.push({
        accountId: paidFromId,
        debitCents: 0,
        creditCents: netReceiptTotalCents,
        memo: cleanMerchant
          ? `Payment to ${cleanMerchant}`.slice(0, 200)
          : `Itemized receipt (${normalizedItems.length} item${normalizedItems.length === 1 ? '' : 's'})`,
      });

      // Enforce ADR-0006 control account guards on itemized expenses (#77)
      validateControlAccountLines(
        db,
        { lines: journalLines, controlOverride },
        { channel: 'MANUAL_UI', actor }
      );

      const nowIso = utcNowIso();
      const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
      const entryInfo = db
        .prepare(
          "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type, merchant, receipt_number, created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at) VALUES (?, ?, ?, 'standard', ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(
          ledger.id,
          validDate,
          cleanDescription,
          cleanMerchant,
          cleanReceiptNumber,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const newEntryId = Number(entryInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo, department_id) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const line of journalLines) {
        const lineDeptId = line.accountId === paidFromId ? null : validDepartmentId;
        insertLine.run(
          newEntryId,
          line.accountId,
          line.debitCents,
          line.creditCents,
          line.memo,
          lineDeptId
        );
      }

      const insertReceiptItem = db.prepare(`
        INSERT INTO receipt_items (entry_id, account_id, item_name, quantity, unit_price_cents, line_total_cents, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of normalizedItems) {
        insertReceiptItem.run(
          newEntryId,
          item.accountId,
          item.itemName,
          item.quantity,
          item.unitPriceCents,
          item.lineTotalCents,
          item.notes
        );
      }

      verifyEntryBalancedInDb(newEntryId);
      return { entryId: newEntryId, resolvedLedgerId: ledger.id };
    });

    return getJournalEntryById(entryId, resolvedLedgerId);
  }

  function voidJournalEntry(
    entryId,
    { reason = '', reversalDate = null, controlOverride = null } = {},
    ledgerId,
    actor = null,
    callerOptions = {}
  ) {
    if (actor && !actorHasPermission(actor, 'journal.void')) {
      throw new LedgerError('Permission "journal.void" is required to void journal entries.', 403);
    }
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
            voided_by_entry_id AS voidedByEntryId,
            source_channel AS sourceChannel,
            source_module_key AS sourceModuleKey,
            source_module_guid AS sourceModuleGuid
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
      if (original.entryType === 'closing') {
        throw new LedgerError('Year-end closing entries cannot be voided.', 400);
      }
      if (original.voidedByEntryId !== null) {
        throw new LedgerError('This journal entry has already been voided.', 409);
      }
      assertImmutableEntryMutationAllowed(original, 'void');

      const originalLines = db
        .prepare(`
          SELECT
            jl.id,
            jl.account_id AS accountId,
            jl.debit_cents AS debitCents,
            jl.credit_cents AS creditCents,
            jl.memo,
            jl.department_id AS departmentId,
            jl.is_reconciled AS isReconciled,
            jl.reconciliation_id AS reconciliationId,
            br.status AS reconciliationStatus
          FROM journal_lines jl
          LEFT JOIN bank_reconciliations br ON br.id = jl.reconciliation_id
          WHERE jl.entry_id = ?
          ORDER BY jl.id ASC
        `)
        .all(id);

      if (originalLines.length < 2) {
        throw new LedgerError('Original journal entry has no valid lines to reverse.', 500);
      }

      const reconciledLine = originalLines.find(
        (l) => Boolean(l.isReconciled) && l.reconciliationStatus === 'completed'
      );
      if (reconciledLine) {
        throw new LedgerError(
          `Cannot void an entry that has already been reconciled (Reconciliation #${reconciledLine.reconciliationId}). Reopen that reconciliation first or post a correcting adjustment entry.`,
          409
        );
      }

      const validReversalDate =
        reversalDate !== null && reversalDate !== undefined && reversalDate !== ''
          ? validateDate(reversalDate)
          : normalizeUtcTimestamp(original.entryDate);

      assertDateNotLocked(ledger, validReversalDate, { entryType: 'reversal', actor });

      const reversalOverrideMeta = assertReversalOrigin(
        db,
        original,
        originalLines,
        {
          channel: callerOptions.channel || 'MANUAL_UI',
          moduleKey: callerOptions.moduleKey || null,
          moduleGuid: callerOptions.moduleGuid || null,
          actor,
          erpStore: callerOptions.erpStore || null,
        },
        controlOverride,
        LedgerError
      );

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
            source_channel,
            source_module_key,
            source_module_guid,
            override_category,
            override_reason,
            override_authorized_by,
            override_authorized_at,
            created_by_user_id,
            created_by_username,
            created_by_timezone,
            created_by_tz_name,
            created_at_local,
            created_at
          ) VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          ledger.id,
          validReversalDate,
          reversalDesc,
          id,
          cleanReason,
          callerOptions.channel || 'MANUAL_UI',
          callerOptions.moduleKey || null,
          callerOptions.moduleGuid || null,
          reversalOverrideMeta?.overrideCategory || null,
          reversalOverrideMeta?.overrideReason || null,
          reversalOverrideMeta?.overrideAuthorizedBy || null,
          reversalOverrideMeta?.overrideAuthorizedAt || null,
          resolvedActor.id,
          resolvedActor.username,
          localStamp.timezone,
          localStamp.tzName,
          localStamp.localIso,
          nowIso
        );

      const newReversalId = Number(reversalInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo, department_id) VALUES (?, ?, ?, ?, ?, ?)'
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
          reversalMemo,
          line.departmentId !== null && line.departmentId !== undefined ? Number(line.departmentId) : null
        );
      }

      verifyEntryBalancedInDb(newReversalId);

      db.prepare(
        'UPDATE journal_entries SET voided_by_entry_id = ?, void_reason = ? WHERE id = ? AND ledger_id = ?'
      ).run(newReversalId, cleanReason, id, ledger.id);

      if (reversalOverrideMeta && callerOptions.erpStore?.recordErpAudit) {
        callerOptions.erpStore.recordErpAudit(
          actor || 'system',
          'books.control_account.override_reversal',
          'journal_entry',
          String(newReversalId),
          {
            ledgerId: ledger.id,
            originalEntryId: id,
            reversalEntryId: newReversalId,
            overrideCategory: reversalOverrideMeta.overrideCategory,
            overrideReason: reversalOverrideMeta.overrideReason,
            requestId: callerOptions.requestId || '',
          }
        );
      }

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
          je.adjusting_category AS adjustingCategory,
          je.auto_reverse AS autoReverse,
          je.reverse_date AS reverseDate,
          je.auto_reversed_by_entry_id AS autoReversedByEntryId,
          je.merchant,
          je.receipt_number AS receiptNumber,
          je.reverses_entry_id AS reversesEntryId,
          je.voided_by_entry_id AS voidedByEntryId,
          je.void_reason AS voidReason,
          je.source_channel AS sourceChannel,
          je.source_module_key AS sourceModuleKey,
          je.source_module_guid AS sourceModuleGuid,
          je.override_category AS overrideCategory,
          je.override_reason AS overrideReason,
          je.override_authorized_by AS overrideAuthorizedBy,
          je.override_authorized_at AS overrideAuthorizedAt,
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
        jl.memo,
        jl.department_id AS departmentId,
        d.code AS departmentCode,
        d.name AS departmentName
      FROM journal_lines jl
      JOIN accounts a ON a.id = jl.account_id
      LEFT JOIN departments d ON d.id = jl.department_id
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
        departmentId: line.departmentId !== null && line.departmentId !== undefined ? Number(line.departmentId) : null,
        departmentCode: line.departmentCode || '',
        departmentName: line.departmentName || '',
      }));

      const reversesEntryId =
        entry.reversesEntryId !== null ? Number(entry.reversesEntryId) : null;
      const voidedByEntryId =
        entry.voidedByEntryId !== null ? Number(entry.voidedByEntryId) : null;
      const autoReversedByEntryId =
        entry.autoReversedByEntryId !== null && entry.autoReversedByEntryId !== undefined
          ? Number(entry.autoReversedByEntryId)
          : null;

      return {
        id: Number(entry.id),
        entryDate: normalizeUtcTimestamp(entry.entryDate),
        description: entry.description,
        entryType: entry.entryType,
        adjustingCategory: entry.adjustingCategory || '',
        autoReverse: Boolean(entry.autoReverse),
        reverseDate: entry.reverseDate ? normalizeUtcTimestamp(entry.reverseDate) : null,
        autoReversedByEntryId,
        merchant: entry.merchant || '',
        receiptNumber: entry.receiptNumber || '',
        reversesEntryId,
        voidedByEntryId,
        isVoided: voidedByEntryId !== null,
        voidReason: entry.voidReason || '',
        ...mapRecordedTimestamps(entry),
        createdBy: mapCreatedBy(entry),
        totalDebitCents: lines.reduce((sum, l) => sum + l.debitCents, 0),
        totalCreditCents: lines.reduce((sum, l) => sum + l.creditCents, 0),
        lines,
        receiptItems: getReceiptItemsForEntry(entry.id),
        attachments: getAttachmentsForEntry(entry.id),
      };
    });
  }

  function getAccountLedger(
    accountId,
    { startDate = null, endDate = null, includeSubaccounts = true } = {},
    ledgerId
  ) {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid account ID.');
    }

    const ledger = resolveLedger(ledgerId);
    const allAccounts = listAccounts(ledger.id);
    const accountObj = allAccounts.find((a) => a.id === id);
    if (!accountObj) {
      throw new LedgerError('Account not found in this bookkeeping system.', 404);
    }

    const validStart =
      startDate !== null && startDate !== undefined && String(startDate).trim() !== ''
        ? validateDate(String(startDate))
        : null;
    const validEnd =
      endDate !== null && endDate !== undefined && String(endDate).trim() !== ''
        ? validateDate(String(endDate))
        : null;

    const useSubaccounts = Boolean(includeSubaccounts) && accountObj.hasChildren;
    const includedAccountIds = useSubaccounts ? [id, ...accountObj.descendantIds] : [id];
    const placeholders = includedAccountIds.map(() => '?').join(', ');

    const debitNormal = accountObj.normalSide === 'debit';
    const rows = db
      .prepare(`
        SELECT
          jl.id AS lineId,
          jl.account_id AS lineAccountId,
          a.code AS lineAccountCode,
          a.name AS lineAccountName,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents,
          jl.memo,
          jl.is_reconciled AS isReconciled,
          jl.reconciliation_id AS reconciliationId,
          jl.department_id AS departmentId,
          d.code AS departmentCode,
          d.name AS departmentName,
          je.id AS entryId,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          je.adjusting_category AS adjustingCategory,
          je.auto_reverse AS autoReverse,
          je.reverse_date AS reverseDate,
          je.auto_reversed_by_entry_id AS autoReversedByEntryId,
          je.merchant,
          je.receipt_number AS receiptNumber,
          je.reverses_entry_id AS reversesEntryId,
          je.voided_by_entry_id AS voidedByEntryId,
          je.void_reason AS voidReason,
          je.source_channel AS sourceChannel,
          je.source_module_key AS sourceModuleKey,
          je.source_module_guid AS sourceModuleGuid,
          je.override_category AS overrideCategory,
          je.override_reason AS overrideReason,
          je.override_authorized_by AS overrideAuthorizedBy,
          je.override_authorized_at AS overrideAuthorizedAt,
          je.created_by_user_id AS createdByUserId,
          je.created_by_username AS createdByUsername,
          je.created_by_timezone AS createdByTimezone,
          je.created_by_tz_name AS createdByTzName,
          je.created_at_local AS createdAtLocal,
          je.created_at AS createdAt,
          u.username AS userUsername,
          u.display_name AS userDisplayName
        FROM journal_lines jl
        JOIN accounts a ON a.id = jl.account_id
        JOIN journal_entries je ON je.id = jl.entry_id
        LEFT JOIN departments d ON d.id = jl.department_id
        LEFT JOIN users u ON u.id = je.created_by_user_id
        WHERE jl.account_id IN (${placeholders}) AND je.ledger_id = ?
        ORDER BY je.entry_date ASC, je.id ASC, jl.id ASC
      `)
      .all(...includedAccountIds, ledger.id);

    const selectCounterparties = db.prepare(`
      SELECT a.code, a.name
      FROM journal_lines jl
      JOIN accounts a ON a.id = jl.account_id
      WHERE jl.entry_id = ? AND jl.account_id != ?
      ORDER BY a.code ASC, jl.id ASC
    `);

    let runningBalanceCents = 0;
    let openingCarryForwardCents = 0;
    let totalDebitCents = 0;
    let totalCreditCents = 0;
    const periodNetByAccount = new Map();
    const entries = [];

    for (const row of rows) {
      const entryDate = normalizeUtcTimestamp(row.entryDate);
      const debitCents = Number(row.debitCents);
      const creditCents = Number(row.creditCents);
      const deltaCents = debitNormal ? debitCents - creditCents : creditCents - debitCents;

      if (validStart && Date.parse(entryDate) < Date.parse(validStart)) {
        runningBalanceCents += deltaCents;
        openingCarryForwardCents = runningBalanceCents;
        continue;
      }
      if (validEnd && Date.parse(entryDate) > Date.parse(validEnd)) {
        continue;
      }

      runningBalanceCents += deltaCents;
      totalDebitCents += debitCents;
      totalCreditCents += creditCents;

      const lineAccId = Number(row.lineAccountId);
      periodNetByAccount.set(lineAccId, (periodNetByAccount.get(lineAccId) || 0) + deltaCents);

      const others = selectCounterparties.all(row.entryId, lineAccId);
      const uniqueOthers = [];
      const seenCodes = new Set();
      for (const o of others) {
        if (!seenCodes.has(o.code)) {
          seenCodes.add(o.code);
          uniqueOthers.push(`${o.code} ${o.name}`);
        }
      }
      const counterpartySummary =
        uniqueOthers.length === 0
          ? '—'
          : uniqueOthers.length === 1
            ? uniqueOthers[0]
            : `Split (${uniqueOthers.length} accounts): ${uniqueOthers.slice(0, 2).join(', ')}${uniqueOthers.length > 2 ? '…' : ''}`;

      const reversesEntryId =
        row.reversesEntryId !== null ? Number(row.reversesEntryId) : null;
      const voidedByEntryId =
        row.voidedByEntryId !== null ? Number(row.voidedByEntryId) : null;

      entries.push({
        lineId: Number(row.lineId),
        lineAccountId: lineAccId,
        lineAccountCode: row.lineAccountCode,
        lineAccountName: row.lineAccountName,
        entryId: Number(row.entryId),
        entryDate,
        description: row.description,
        memo: row.memo || '',
        isReconciled: Boolean(row.isReconciled),
        reconciliationId:
          row.reconciliationId !== null && row.reconciliationId !== undefined
            ? Number(row.reconciliationId)
            : null,
        departmentId: row.departmentId !== null && row.departmentId !== undefined ? Number(row.departmentId) : null,
        departmentCode: row.departmentCode || '',
        departmentName: row.departmentName || '',
        entryType: row.entryType,
        merchant: row.merchant || '',
        receiptNumber: row.receiptNumber || '',
        reversesEntryId,
        voidedByEntryId,
        isVoided: voidedByEntryId !== null,
        voidReason: row.voidReason || '',
        counterpartySummary,
        debitCents,
        creditCents,
        runningBalanceCents,
        receiptItems: getReceiptItemsForEntry(row.entryId),
        attachments: getAttachmentsForEntry(row.entryId),
        ...mapRecordedTimestamps(row),
        createdBy: mapCreatedBy(row),
      });
    }

    // Build per-subaccount breakdown for parent accounts (great for category/diet spend ratios!)
    const subaccountBreakdown = [];
    if (useSubaccounts) {
      const periodTotalNet = [...periodNetByAccount.values()].reduce((s, v) => s + v, 0);
      for (const accId of includedAccountIds) {
        const net = periodNetByAccount.get(accId) || 0;
        if (net === 0 && accId === id) continue; // omit parent row if it only has child postings
        const meta = allAccounts.find((a) => a.id === accId);
        if (!meta) continue;
        subaccountBreakdown.push({
          accountId: meta.id,
          code: meta.code,
          name: meta.name,
          fullPath: meta.fullPath,
          isParentDirect: meta.id === id,
          balanceCents: net,
          percent:
            periodTotalNet > 0 && net > 0
              ? Math.round((net / periodTotalNet) * 1000) / 10
              : 0,
        });
      }
    }

    return {
      account: {
        id: accountObj.id,
        ledgerId: accountObj.ledgerId,
        code: accountObj.code,
        name: accountObj.name,
        fullPath: accountObj.fullPath,
        type: accountObj.type,
        subtype: accountObj.subtype,
        subtypeLabel: accountObj.subtypeLabel,
        isContra: accountObj.isContra,
        isActive: accountObj.isActive,
        normalSide: accountObj.normalSide,
        isSystem: accountObj.isSystem,
        hasChildren: accountObj.hasChildren,
        childCount: accountObj.childCount,
      },
      includeSubaccounts: useSubaccounts,
      includedAccountIds,
      subaccountBreakdown,
      openingCarryForwardCents,
      closingBalanceCents: runningBalanceCents,
      totalDebitCents,
      totalCreditCents,
      entries,
    };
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
          assetsCents += account.categorySignedBalanceCents;
          break;
        case 'liability':
          liabilitiesCents += account.categorySignedBalanceCents;
          break;
        case 'equity':
          equityCents += account.categorySignedBalanceCents;
          break;
        case 'income':
          incomeCents += account.categorySignedBalanceCents;
          break;
        case 'expense':
          expensesCents += account.categorySignedBalanceCents;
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

  function listFiscalCloses(ledgerId) {
    const ledger = resolveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          id,
          ledger_id AS ledgerId,
          period_start AS periodStart,
          period_end AS periodEnd,
          closing_entry_id AS closingEntryId,
          net_income_cents AS netIncomeCents,
          closed_by_user_id AS closedByUserId,
          closed_by_username AS closedByUsername,
          closed_at AS closedAt
        FROM fiscal_year_closes
        WHERE ledger_id = ?
        ORDER BY period_end DESC, id DESC
      `)
      .all(ledger.id);

    return rows.map((row) => ({
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      periodStart: normalizeUtcTimestamp(row.periodStart),
      periodEnd: normalizeUtcTimestamp(row.periodEnd),
      closingEntryId: row.closingEntryId !== null ? Number(row.closingEntryId) : null,
      netIncomeCents: Number(row.netIncomeCents),
      closedByUserId: row.closedByUserId !== null ? Number(row.closedByUserId) : null,
      closedByUsername: row.closedByUsername || 'system',
      closedAt: normalizeUtcTimestamp(row.closedAt),
    }));
  }

  function findRetainedEarningsAccount(ledgerId) {
    const byCode = db
      .prepare(
        "SELECT id, code, name, type FROM accounts WHERE ledger_id = ? AND code = ? AND type = 'equity' LIMIT 1"
      )
      .get(ledgerId, RETAINED_EARNINGS_CODE);
    if (byCode) {
      return {
        id: Number(byCode.id),
        code: byCode.code,
        name: byCode.name,
        type: byCode.type,
      };
    }

    const byName = db
      .prepare(
        "SELECT id, code, name, type FROM accounts WHERE ledger_id = ? AND type = 'equity' AND LOWER(name) LIKE '%retained earnings%' ORDER BY code ASC LIMIT 1"
      )
      .get(ledgerId);
    if (byName) {
      return {
        id: Number(byName.id),
        code: byName.code,
        name: byName.name,
        type: byName.type,
      };
    }
    return null;
  }

  function ensureRetainedEarningsAccount(ledgerId) {
    const existing = findRetainedEarningsAccount(ledgerId);
    if (existing) return existing;

    // Pick code '3200' if available, else pick next available 32xx code
    let code = RETAINED_EARNINGS_CODE;
    let suffix = 1;
    while (
      db.prepare('SELECT id FROM accounts WHERE ledger_id = ? AND code = ?').get(ledgerId, code)
    ) {
      code = String(Number(RETAINED_EARNINGS_CODE) + suffix);
      suffix += 1;
    }

    const info = db
      .prepare(`
        INSERT INTO accounts (
          ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system, created_at
        ) VALUES (?, ?, 'Retained Earnings', 'equity', 'retained_earnings', 0, 'credit', 'none', 0, 1, 0, ?)
      `)
      .run(ledgerId, code, utcNowIso());

    return {
      id: Number(info.lastInsertRowid),
      code,
      name: 'Retained Earnings',
      type: 'equity',
    };
  }

  function computeClosingLinesForPeriod(ledgerId, periodEndIso) {
    const rows = db
      .prepare(`
        SELECT
          a.id,
          a.code,
          a.name,
          a.type,
          a.subtype,
          COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
          COALESCE(SUM(jl.credit_cents), 0) AS creditCents
        FROM accounts a
        JOIN journal_lines jl ON jl.account_id = a.id
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE a.ledger_id = ?
          AND (
            a.type IN ('income', 'expense')
            OR (a.type = 'equity' AND a.subtype = 'dividends_draws')
          )
          AND substr(je.entry_date, 1, 10) <= ?
        GROUP BY a.id
        ORDER BY
          CASE a.type WHEN 'income' THEN 1 WHEN 'expense' THEN 2 ELSE 3 END ASC,
          a.code ASC,
          a.id ASC
      `)
      .all(ledgerId, String(periodEndIso).slice(0, 10));

    const closingLines = [];
    let totalIncomeCents = 0;
    let totalExpensesCents = 0;
    let totalDividendsDrawsCents = 0;

    for (const row of rows) {
      const debit = Number(row.debitCents);
      const credit = Number(row.creditCents);

      if (row.type === 'income') {
        const netIncomeAccount = credit - debit; // credit-normal
        totalIncomeCents += netIncomeAccount;
        if (netIncomeAccount !== 0) {
          closingLines.push({
            accountId: Number(row.id),
            accountCode: row.code,
            accountName: row.name,
            accountType: row.type,
            debitCents: netIncomeAccount > 0 ? netIncomeAccount : 0,
            creditCents: netIncomeAccount < 0 ? -netIncomeAccount : 0,
            memo: 'Year-end close of income account',
          });
        }
      } else if (row.type === 'expense') {
        const netExpenseAccount = debit - credit; // debit-normal
        totalExpensesCents += netExpenseAccount;
        if (netExpenseAccount !== 0) {
          closingLines.push({
            accountId: Number(row.id),
            accountCode: row.code,
            accountName: row.name,
            accountType: row.type,
            debitCents: netExpenseAccount < 0 ? -netExpenseAccount : 0,
            creditCents: netExpenseAccount > 0 ? netExpenseAccount : 0,
            memo: 'Year-end close of expense account',
          });
        }
      } else if (row.type === 'equity' && row.subtype === 'dividends_draws') {
        const netDraws = debit - credit; // debit-normal contra-equity
        totalDividendsDrawsCents += netDraws;
        if (netDraws !== 0) {
          closingLines.push({
            accountId: Number(row.id),
            accountCode: row.code,
            accountName: row.name,
            accountType: row.type,
            debitCents: netDraws < 0 ? -netDraws : 0,
            creditCents: netDraws > 0 ? netDraws : 0,
            memo: 'Year-end close of dividends / owner draws',
          });
        }
      }
    }

    const netIncomeCents = totalIncomeCents - totalExpensesCents;
    const retainedEarningsTransferCents = netIncomeCents - totalDividendsDrawsCents;
    return {
      closingLines,
      totalIncomeCents,
      totalExpensesCents,
      totalDividendsDrawsCents,
      netIncomeCents,
      retainedEarningsTransferCents,
    };
  }

  function setPeriodLock(ledgerId, { lockThroughDate = '' } = {}, actor = null) {
    if (actor && !actorHasPermission(actor, 'period.lock')) {
      throw new LedgerError('Permission "period.lock" is required to change period locks.', 403);
    }

    const result = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      resolveActor(actor);

      const latestCloseRow = db
        .prepare('SELECT MAX(period_end) AS latestClose FROM fiscal_year_closes WHERE ledger_id = ?')
        .get(ledger.id);
      const latestClose = latestCloseRow?.latestClose
        ? normalizeUtcTimestamp(latestCloseRow.latestClose)
        : null;

      const raw = lockThroughDate === null || lockThroughDate === undefined
        ? ''
        : String(lockThroughDate).trim();

      let nextLock = null;
      if (!raw) {
        if (latestClose) {
          throw new LedgerError(
            `Cannot unlock before the latest closed fiscal year (${latestClose.slice(0, 10)}).`,
            409
          );
        }
      } else {
        nextLock = validateDate(raw);
        if (latestClose && Date.parse(nextLock) < Date.parse(latestClose)) {
          throw new LedgerError(
            `Cannot move the period lock earlier than the latest closed fiscal year (${latestClose.slice(0, 10)}).`,
            409
          );
        }
      }

      db.prepare('UPDATE ledgers SET lock_through_date = ? WHERE id = ?').run(
        nextLock || '',
        ledger.id
      );

      return {
        ledgerId: ledger.id,
        previousLockThroughDate: ledger.lockThroughDate,
        lockThroughDate: nextLock,
      };
    });

    return {
      activeLedger: resolveLedger(result.ledgerId),
      previousLockThroughDate: result.previousLockThroughDate,
      lockThroughDate: result.lockThroughDate,
    };
  }

  function previewYearEndClose(ledgerId, { periodEnd = null } = {}) {
    const ledger = resolveLedger(ledgerId);
    const targetEnd =
      periodEnd !== null && periodEnd !== undefined && periodEnd !== ''
        ? validateDate(periodEnd)
        : ledger.fiscalYearEnd;
    const targetStart = ledger.fiscalYearStart;

    const existingClose = db
      .prepare('SELECT id FROM fiscal_year_closes WHERE ledger_id = ? AND period_end = ?')
      .get(ledger.id, targetEnd);

    const {
      closingLines,
      totalIncomeCents,
      totalExpensesCents,
      totalDividendsDrawsCents,
      netIncomeCents,
      retainedEarningsTransferCents,
    } = computeClosingLinesForPeriod(ledger.id, targetEnd);

    const retainedAccount = findRetainedEarningsAccount(ledger.id) || {
      id: null,
      code: RETAINED_EARNINGS_CODE,
      name: 'Retained Earnings',
      type: 'equity',
      willCreate: true,
    };

    const previewLines = [...closingLines];
    if (retainedEarningsTransferCents !== 0) {
      previewLines.push({
        accountId: retainedAccount.id,
        accountCode: retainedAccount.code,
        accountName: retainedAccount.name,
        accountType: 'equity',
        debitCents: retainedEarningsTransferCents < 0 ? -retainedEarningsTransferCents : 0,
        creditCents: retainedEarningsTransferCents > 0 ? retainedEarningsTransferCents : 0,
        memo:
          retainedEarningsTransferCents > 0
            ? 'Close net income (net of dividends/draws) to Retained Earnings'
            : 'Close net loss / excess draws to Retained Earnings',
        isRetainedEarnings: true,
      });
    }

    const totalDebitCents = previewLines.reduce((sum, l) => sum + l.debitCents, 0);
    const totalCreditCents = previewLines.reduce((sum, l) => sum + l.creditCents, 0);

    return {
      ledgerId: ledger.id,
      periodStart: targetStart,
      periodEnd: targetEnd,
      alreadyClosed: Boolean(existingClose),
      retainedEarningsAccount: retainedAccount,
      totalIncomeCents,
      totalExpensesCents,
      totalDividendsDrawsCents,
      netIncomeCents,
      retainedEarningsTransferCents,
      lines: previewLines,
      totalDebitCents,
      totalCreditCents,
      nextFiscalYearStart: addYearsToIso(targetStart, 1),
      nextFiscalYearEnd: addYearsToIso(targetEnd, 1),
    };
  }

  function closeFiscalYear(ledgerId, { periodEnd = null, description = '' } = {}, actor = null) {
    if (actor && !actorHasPermission(actor, 'period.close_year')) {
      throw new LedgerError('Permission "period.close_year" is required to close a fiscal year.', 403);
    }

    const result = runInTransaction(db, () => {
      const ledger = resolveLedger(ledgerId);
      const resolvedActor = resolveActor(actor);

      const targetEnd =
        periodEnd !== null && periodEnd !== undefined && periodEnd !== ''
          ? validateDate(periodEnd)
          : ledger.fiscalYearEnd;
      const targetStart = ledger.fiscalYearStart;

      const existingClose = db
        .prepare('SELECT id FROM fiscal_year_closes WHERE ledger_id = ? AND period_end = ?')
        .get(ledger.id, targetEnd);
      if (existingClose) {
        throw new LedgerError('This fiscal year end date has already been closed.', 409);
      }

      const latestCloseRow = db
        .prepare('SELECT MAX(period_end) AS latestClose FROM fiscal_year_closes WHERE ledger_id = ?')
        .get(ledger.id);
      if (
        latestCloseRow?.latestClose &&
        Date.parse(targetEnd) <= Date.parse(normalizeUtcTimestamp(latestCloseRow.latestClose))
      ) {
        throw new LedgerError(
          `Cannot close a period on or before the last closed fiscal year (${normalizeUtcTimestamp(latestCloseRow.latestClose).slice(0, 10)}).`,
          400
        );
      }

      const {
        closingLines,
        netIncomeCents,
        retainedEarningsTransferCents,
      } = computeClosingLinesForPeriod(ledger.id, targetEnd);
      const retainedAccount = ensureRetainedEarningsAccount(ledger.id);

      const finalLines = [...closingLines];
      if (retainedEarningsTransferCents !== 0) {
        finalLines.push({
          accountId: retainedAccount.id,
          debitCents: retainedEarningsTransferCents < 0 ? -retainedEarningsTransferCents : 0,
          creditCents: retainedEarningsTransferCents > 0 ? retainedEarningsTransferCents : 0,
          memo:
            retainedEarningsTransferCents > 0
              ? 'Close net income (net of dividends/draws) to Retained Earnings'
              : 'Close net loss / excess draws to Retained Earnings',
        });
      }

      const nowIso = utcNowIso();
      let closingEntryId = null;

      if (finalLines.length > 0) {
        const cleanDesc =
          typeof description === 'string' && description.trim()
            ? description.trim().slice(0, 200)
            : `Year-End Closing Entry (${targetEnd.slice(0, 10)})`;

        const localStamp = formatLocalTimestampWithOffset(nowIso, resolvedActor.timezone);
        const entryInfo = db
          .prepare(`
            INSERT INTO journal_entries (
              ledger_id,
              entry_date,
              description,
              entry_type,
              source_channel,
              created_by_user_id,
              created_by_username,
              created_by_timezone,
              created_by_tz_name,
              created_at_local,
              created_at
            ) VALUES (?, ?, ?, 'closing', 'SYSTEM_CLOSE', ?, ?, ?, ?, ?, ?)
          `)
          .run(
            ledger.id,
            targetEnd,
            cleanDesc,
            resolvedActor.id,
            resolvedActor.username,
            localStamp.timezone,
            localStamp.tzName,
            localStamp.localIso,
            nowIso
          );

        closingEntryId = Number(entryInfo.lastInsertRowid);
        const insertLine = db.prepare(
          'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES (?, ?, ?, ?, ?)'
        );
        for (const line of finalLines) {
          insertLine.run(closingEntryId, line.accountId, line.debitCents, line.creditCents, line.memo);
        }
        verifyEntryBalancedInDb(closingEntryId);
      }

      const closeInfo = db
        .prepare(`
          INSERT INTO fiscal_year_closes (
            ledger_id,
            period_start,
            period_end,
            closing_entry_id,
            net_income_cents,
            closed_by_user_id,
            closed_by_username,
            closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          ledger.id,
          targetStart,
          targetEnd,
          closingEntryId,
          netIncomeCents,
          resolvedActor.id,
          resolvedActor.username,
          nowIso
        );

      // Auto-lock through at least targetEnd
      const nextLock =
        ledger.lockThroughDate && Date.parse(ledger.lockThroughDate) > Date.parse(targetEnd)
          ? ledger.lockThroughDate
          : targetEnd;

      // Advance the active fiscal year to the next year
      const nextFyStart = addYearsToIso(targetStart, 1);
      const nextFyEnd = addYearsToIso(targetEnd, 1);

      db.prepare(`
        UPDATE ledgers
        SET lock_through_date = ?, fiscal_year_start = ?, fiscal_year_end = ?
        WHERE id = ?
      `).run(nextLock, nextFyStart, nextFyEnd, ledger.id);

      // Phase 6: Mark all 12 monthly fiscal periods of the closed fiscal year as permanently closed
      const closedFyYear = new Date(normalizeUtcTimestamp(targetEnd)).getUTCFullYear();
      const startMonth = ledger.fiscalYearStartMonth || DEFAULT_FISCAL_YEAR_START_MONTH;
      const startCalendarYear = startMonth === 1 ? closedFyYear : closedFyYear - 1;
      const MONTH_SHORT = [
        'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
      ];
      const upsertClosedPeriod = db.prepare(`
        INSERT INTO fiscal_periods (
          ledger_id, fiscal_year, period_number, label, start_date, end_date,
          status, closed_by_user_id, closed_by_username, closed_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'closed', ?, ?, ?)
        ON CONFLICT (ledger_id, fiscal_year, period_number) DO UPDATE SET
          status = 'closed',
          closed_by_user_id = COALESCE(fiscal_periods.closed_by_user_id, excluded.closed_by_user_id),
          closed_by_username = CASE WHEN fiscal_periods.closed_by_username = '' THEN excluded.closed_by_username ELSE fiscal_periods.closed_by_username END,
          closed_at = COALESCE(fiscal_periods.closed_at, excluded.closed_at)
      `);
      for (let p = 1; p <= 12; p++) {
        const mZero = (startMonth - 1) + (p - 1);
        const calYear = startCalendarYear + Math.floor(mZero / 12);
        const calMonth = (mZero % 12) + 1;
        const pStart = `${calYear}-${String(calMonth).padStart(2, '0')}-01`;
        const lastDay = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
        const pEnd = `${calYear}-${String(calMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const pLabel = `${MONTH_SHORT[calMonth - 1]} ${calYear}`;
        upsertClosedPeriod.run(
          ledger.id,
          closedFyYear,
          p,
          pLabel,
          pStart,
          pEnd,
          resolvedActor.id,
          resolvedActor.username,
          nowIso
        );
      }

      return {
        ledgerId: ledger.id,
        closeId: Number(closeInfo.lastInsertRowid),
        closingEntryId,
      };
    });

    const closes = listFiscalCloses(result.ledgerId);
    const closeRecord = closes.find((c) => c.id === result.closeId) || closes[0];
    const closingEntry = result.closingEntryId
      ? getJournalEntryById(result.closingEntryId, result.ledgerId)
      : null;

    return {
      closeRecord,
      closingEntry,
      activeLedger: resolveLedger(result.ledgerId),
      fiscalCloses: closes,
    };
  }

  function getCategorizationHistory(ledgerId = null) {
    const ledger = resolveLedger(ledgerId);
    const norm = (val) =>
      String(val || '')
        .toLowerCase()
        .replace(/[^a-z0-9&\s'-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const itemRows = db
      .prepare(`
        SELECT
          ri.item_name AS itemName,
          ri.account_id AS accountId,
          COUNT(*) AS useCount,
          MAX(je.id) AS lastEntryId
        FROM receipt_items ri
        JOIN journal_entries je ON je.id = ri.entry_id
        JOIN accounts a ON a.id = ri.account_id
        WHERE je.ledger_id = ?
          AND je.voided_by_entry_id IS NULL
          AND je.entry_type = 'standard'
          AND a.type = 'expense'
          AND a.is_system = 0
          AND a.is_active = 1
        GROUP BY LOWER(TRIM(ri.item_name)), ri.account_id
        ORDER BY useCount DESC, lastEntryId DESC
      `)
      .all(ledger.id);

    const itemAccounts = new Map();
    for (const row of itemRows) {
      const key = norm(row.itemName);
      if (key && !itemAccounts.has(key)) {
        itemAccounts.set(key, Number(row.accountId));
      }
    }

    const merchantRows = db
      .prepare(`
        SELECT
          je.merchant AS merchant,
          jl.account_id AS accountId,
          COUNT(*) AS useCount,
          MAX(je.id) AS lastEntryId
        FROM journal_entries je
        JOIN journal_lines jl ON jl.entry_id = je.id
        JOIN accounts a ON a.id = jl.account_id
        WHERE je.ledger_id = ?
          AND je.merchant != ''
          AND je.voided_by_entry_id IS NULL
          AND je.entry_type = 'standard'
          AND jl.debit_cents > 0
          AND a.type = 'expense'
          AND a.is_system = 0
          AND a.is_active = 1
        GROUP BY LOWER(TRIM(je.merchant)), jl.account_id
        ORDER BY useCount DESC, lastEntryId DESC
      `)
      .all(ledger.id);

    const merchantAccounts = new Map();
    for (const row of merchantRows) {
      const key = norm(row.merchant);
      if (key && !merchantAccounts.has(key)) {
        merchantAccounts.set(key, Number(row.accountId));
      }
    }

    return { itemAccounts, merchantAccounts };
  }

  function listMerchantSuggestions(ledgerId = 1, { prefix = '', limit = 30 } = {}) {
    const ledger = resolveLedger(ledgerId);
    const cleanPrefix = String(prefix || '').trim().toLowerCase();
    const lim = Math.max(1, Math.min(100, Number(limit) || 30));
    const rows = db
      .prepare(`
        SELECT merchantName, COUNT(*) AS usageCount, MAX(entryDate) AS lastUsedAt
        FROM (
          SELECT TRIM(jl.merchant_name) AS merchantName, je.entry_date AS entryDate
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE je.ledger_id = ? AND je.voided_by_entry_id IS NULL
            AND jl.merchant_name IS NOT NULL AND TRIM(jl.merchant_name) != ''
          UNION ALL
          SELECT TRIM(je.merchant) AS merchantName, je.entry_date AS entryDate
          FROM journal_entries je
          WHERE je.ledger_id = ? AND je.voided_by_entry_id IS NULL
            AND je.merchant IS NOT NULL AND TRIM(je.merchant) != ''
        )
        GROUP BY LOWER(merchantName)
        ORDER BY usageCount DESC, lastUsedAt DESC, merchantName ASC
      `)
      .all(ledger.id, ledger.id);
    const filtered = cleanPrefix
      ? rows.filter((r) => String(r.merchantName).toLowerCase().startsWith(cleanPrefix))
      : rows;
    return filtered.slice(0, lim).map((r) => ({
      merchantName: r.merchantName,
      usageCount: Number(r.usageCount),
      lastUsedAt: normalizeUtcTimestamp(r.lastUsedAt),
    }));
  }

  function getExpensesByBusiness(
    ledgerId = 1,
    { startDate = '', endDate = '', accountId = null, merchantCategory = '' } = {}
  ) {
    const ledger = resolveLedger(ledgerId);
    const conditions = [
      'je.ledger_id = ?',
      'je.voided_by_entry_id IS NULL',
      "a.type = 'expense'",
    ];
    const params = [ledger.id];
    if (startDate) {
      conditions.push('substr(je.entry_date, 1, 10) >= ?');
      params.push(String(startDate).slice(0, 10));
    }
    if (endDate) {
      conditions.push('substr(je.entry_date, 1, 10) <= ?');
      params.push(String(endDate).slice(0, 10));
    }
    if (accountId !== null && accountId !== undefined && accountId !== '') {
      conditions.push('jl.account_id = ?');
      params.push(Number(accountId));
    }
    if (merchantCategory && String(merchantCategory).trim()) {
      conditions.push('LOWER(COALESCE(jl.merchant_category, \'\')) = LOWER(?)');
      params.push(String(merchantCategory).trim());
    }

    const rows = db
      .prepare(`
        SELECT
          COALESCE(NULLIF(TRIM(jl.merchant_name), ''), NULLIF(TRIM(je.merchant), ''), 'Unspecified Business') AS merchantName,
          COALESCE(MAX(NULLIF(TRIM(jl.merchant_category), '')), '') AS merchantCategory,
          COUNT(*) AS lineCount,
          SUM(jl.debit_cents) AS totalDebitCents,
          SUM(jl.credit_cents) AS totalCreditCents,
          SUM(jl.debit_cents - jl.credit_cents) AS netCents
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        JOIN accounts a ON a.id = jl.account_id
        WHERE ${conditions.join(' AND ')}
        GROUP BY LOWER(COALESCE(NULLIF(TRIM(jl.merchant_name), ''), NULLIF(TRIM(je.merchant), ''), 'Unspecified Business'))
        ORDER BY netCents DESC, merchantName ASC
      `)
      .all(...params);

    const businesses = rows.map((r) => ({
      merchantName: r.merchantName,
      merchantCategory: r.merchantCategory || null,
      lineCount: Number(r.lineCount),
      totalDebitCents: Number(r.totalDebitCents),
      totalCreditCents: Number(r.totalCreditCents),
      netCents: Number(r.netCents),
    }));

    return {
      ledgerId: ledger.id,
      startDate: startDate ? String(startDate).slice(0, 10) : null,
      endDate: endDate ? String(endDate).slice(0, 10) : null,
      totalNetCents: businesses.reduce((sum, b) => sum + b.netCents, 0),
      businesses,
    };
  }

  function getAustralianFinancialYear(dateIso) {
    const clean = String(dateIso || '').slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const startYear = month >= 7 ? year : year - 1;
    const endYear = startYear + 1;
    return {
      startYear,
      endYear,
      code: `${startYear}-${String(endYear).slice(-2)}`,
      label: `FY ${startYear}–${String(endYear).slice(-2)}`,
      startDate: `${startYear}-07-01`,
      endDate: `${endYear}-06-30`,
    };
  }

  function getTaxDeductibleGivingReport(
    ledgerId = 1,
    { financialYear = '', startDate = '', endDate = '' } = {}
  ) {
    const ledger = resolveLedger(ledgerId);
    let resolvedStart = startDate ? String(startDate).slice(0, 10) : '';
    let resolvedEnd = endDate ? String(endDate).slice(0, 10) : '';
    let fyLabel = null;
    if (financialYear) {
      const m = /^(\d{4})/.exec(String(financialYear).trim());
      if (m) {
        const sy = Number(m[1]);
        const ey = sy + 1;
        resolvedStart = `${sy}-07-01`;
        resolvedEnd = `${ey}-06-30`;
        fyLabel = `FY ${sy}–${String(ey).slice(-2)}`;
      }
    }

    const conditions = [
      'je.ledger_id = ?',
      'je.voided_by_entry_id IS NULL',
      `(jl.is_tax_deductible IS NOT NULL OR a.code IN ('5710', '5720', '5730'))`,
    ];
    const params = [ledger.id];
    if (resolvedStart) {
      conditions.push('substr(je.entry_date, 1, 10) >= ?');
      params.push(resolvedStart);
    }
    if (resolvedEnd) {
      conditions.push('substr(je.entry_date, 1, 10) <= ?');
      params.push(resolvedEnd);
    }

    const rows = db
      .prepare(`
        SELECT
          jl.id AS lineId,
          je.id AS entryId,
          substr(je.entry_date, 1, 10) AS entryDate,
          je.description,
          a.code AS accountCode,
          a.name AS accountName,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents,
          jl.is_tax_deductible AS isTaxDeductible,
          COALESCE(NULLIF(TRIM(jl.merchant_name), ''), NULLIF(TRIM(je.merchant), ''), je.description, 'Unspecified Recipient') AS recipientName,
          COALESCE(NULLIF(TRIM(jl.gift_receipt_ref), ''), NULLIF(TRIM(jl.receipt_ref), ''), NULLIF(TRIM(je.receipt_number), ''), '') AS receiptRef,
          COALESCE(jl.gift_notes, '') AS giftNotes
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        JOIN accounts a ON a.id = jl.account_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY je.entry_date ASC, jl.id ASC
      `)
      .all(...params);

    const deductibleLines = [];
    const nonDeductibleLines = [];
    const byRecipientMap = new Map();
    const byFyMap = new Map();
    let missingReceiptCount = 0;

    for (const r of rows) {
      const fy = getAustralianFinancialYear(r.entryDate);
      const netCents = Number(r.debitCents) - Number(r.creditCents);
      const isDed = r.isTaxDeductible === 1 || (r.isTaxDeductible === null && r.accountCode === '5720');
      const hasReceipt = Boolean(r.receiptRef || r.giftNotes);
      const item = {
        lineId: Number(r.lineId),
        entryId: Number(r.entryId),
        entryDate: r.entryDate,
        financialYear: fy?.label || '',
        accountCode: r.accountCode,
        accountName: r.accountName,
        recipientName: r.recipientName,
        netCents,
        isTaxDeductible: isDed,
        receiptRef: r.receiptRef || null,
        giftNotes: r.giftNotes || null,
        hasReceipt,
      };

      if (isDed) {
        deductibleLines.push(item);
        if (!hasReceipt && netCents > 0) missingReceiptCount++;
        const recKey = r.recipientName.toLowerCase();
        const curRec = byRecipientMap.get(recKey) || {
          recipientName: r.recipientName,
          netCents: 0,
          giftCount: 0,
          missingReceiptCount: 0,
        };
        curRec.netCents += netCents;
        curRec.giftCount += 1;
        if (!hasReceipt && netCents > 0) curRec.missingReceiptCount += 1;
        byRecipientMap.set(recKey, curRec);

        const fyKey = fy?.code || 'unknown';
        const curFy = byFyMap.get(fyKey) || {
          code: fyKey,
          label: fy?.label || 'Unknown',
          deductibleNetCents: 0,
          nonDeductibleNetCents: 0,
        };
        curFy.deductibleNetCents += netCents;
        byFyMap.set(fyKey, curFy);
      } else {
        nonDeductibleLines.push(item);
        const fyKey = fy?.code || 'unknown';
        const curFy = byFyMap.get(fyKey) || {
          code: fyKey,
          label: fy?.label || 'Unknown',
          deductibleNetCents: 0,
          nonDeductibleNetCents: 0,
        };
        curFy.nonDeductibleNetCents += netCents;
        byFyMap.set(fyKey, curFy);
      }
    }

    return {
      ledgerId: ledger.id,
      financialYear: fyLabel,
      startDate: resolvedStart || null,
      endDate: resolvedEnd || null,
      deductibleTotalCents: deductibleLines.reduce((s, x) => s + x.netCents, 0),
      nonDeductibleTotalCents: nonDeductibleLines.reduce((s, x) => s + x.netCents, 0),
      missingReceiptCount,
      byFinancialYear: [...byFyMap.values()].sort((a, b) => b.code.localeCompare(a.code)),
      byRecipient: [...byRecipientMap.values()].sort((a, b) => b.netCents - a.netCents),
      deductibleLines,
      nonDeductibleLines,
    };
  }

  return {
    verifyIntegrity: (ledgerId = 1) => verifyLedgerIntegrity(db, ledgerId),
    resolveLedger,
    getLedger: resolveLedger,
    listLedgers,
    createLedgerSystem,
    setLedgerArchived,
    deleteLedgerSystem,
    listAccounts,
    createAccount,
    updateAccount,
    deleteAccount,
    listDepartments,
    createDepartment,
    updateDepartment,
    deleteDepartment,
    getOpeningBalances,
    saveOpeningBalances,
    createJournalEntry,
    createItemizedExpense,
    addEntryAttachment,
    getEntryAttachment,
    deleteEntryAttachment,
    getCategorizationHistory,
    listMerchantSuggestions,
    getExpensesByBusiness,
    getAustralianFinancialYear,
    getTaxDeductibleGivingReport,
    voidJournalEntry,
    listJournalEntries,
    getAccountLedger,
    getSummary,
    listFiscalCloses,
    setPeriodLock,
    previewYearEndClose,
    closeFiscalYear,
    dispatchGovernanceAuditOutbox: (opts = {}) => dispatchGovernanceAuditOutbox(db, opts),
    listGovernanceAuditOutbox: (opts = {}) => listGovernanceAuditOutbox(db, opts),
    getGovernanceAuditOutboxSummary: (opts = {}) => getGovernanceAuditOutboxSummary(db, opts),
    replayDeadLetterGovernanceAuditIntent: (sourceEventId) => replayDeadLetterGovernanceAuditIntent(db, sourceEventId),
    ...createControlAccountRoleMutationService(db),
    resolvePostingControlAccount: (opts) => resolvePostingControlAccount(db, opts),
  };
}
