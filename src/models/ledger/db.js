/**
 * SQLite schema initialization, additive migrations, transaction helpers,
 * UTC/local timestamp formatting, and account taxonomy/default seeding.
 */

import crypto from 'node:crypto';
// Generic transaction/time primitives are owned by shared-runtime.
import {
  runInTransaction,
  withTransaction,
  utcNowIso,
} from '../../../packages/shared-runtime/index.js';
import { recordCurrentTraceEvent } from '../../middleware/request-tracing.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from '../auth/password.js';
import {
  validateUsername,
  validateEmail,
  validateNamePart,
} from '../auth/identity-validation.js';
import { DEFAULT_USER_ROLE, PREDEFINED_ROLES } from '../auth/permissions.js';
import { ensureFxSchema } from '../finance/fx-schema.js';
import { ensureLoanAuditSchema } from '../finance/loan-audit-schema.js';
import { ensureNovatedLeaseSchema } from '../finance/novated-lease-schema.js';
import { getSchemaVersion, runMigrations } from '../shared/migrations.js';
import { createSchemaTiming } from '../shared/schema-timing.js';
import { APP_VERSION } from '../shared/compatibility.js';
import { applyControlAccountMigrationV2 } from './control-accounts.js';
import { applyPostingRulesMigrationV3 } from '../accounting/posting-rules.js';
import { ensureAccountAccessTierColumn } from './account-scoping.js';

// Preserve the public Books DB facade while keeping one shared implementation.
// The request-tracing import above registers the shared-runtime tracing bridge.
export { runInTransaction, withTransaction, utcNowIso };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, '..', '..', 'data', 'ledger.db');
export const DEFAULT_ATTACHMENTS_DIR = path.resolve(__dirname, '..', '..', 'data', 'attachments');

export const OPENING_EQUITY_CODE = '3900';
export const RETAINED_EARNINGS_CODE = '3200';
export const DEFAULT_LEDGER_NAME = 'Default';
export const DEFAULT_CURRENCY = 'AUD';
export const DEFAULT_FISCAL_YEAR_START_MONTH = 7;
export const DEFAULT_ACCOUNTING_METHOD = 'accrual';
export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = 'admin';
export const DEFAULT_TIMEZONE = 'UTC';



export function hashSetupToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function verifySetupTokenHash(token, expectedHash) {
  if (!token || !expectedHash) return false;
  const actualHex = hashSetupToken(String(token).trim());
  const expected = String(expectedHash).trim();
  if (actualHex.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actualHex, 'hex'), Buffer.from(expected, 'hex'));
}

export function generateSetupToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function readFirstRunSetupTokenFile(dirPath) {
  if (!dirPath) throw new Error('A first-run setup-token directory is required.');
  const tokenPath = path.join(path.resolve(dirPath), '.first-run-setup-token');
  const pathStat = fs.lstatSync(tokenPath);
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw new Error('First-run setup token must be a regular, non-symlink file.');
  }
  const fd = fs.openSync(tokenPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let contents;
  try {
    const openedStat = fs.fstatSync(fd);
    if (!openedStat.isFile() || openedStat.dev !== pathStat.dev || openedStat.ino !== pathStat.ino) {
      throw new Error('First-run setup token changed during validation; refusing to adopt it.');
    }
    if (openedStat.size > 513) {
      throw new Error('First-run setup token file is unexpectedly large; refusing to adopt it.');
    }
    if (process.platform !== 'win32' && (openedStat.mode & 0o077) !== 0) {
      throw new Error('First-run setup token file permissions are not private; refusing to adopt it.');
    }
    if (typeof process.getuid === 'function' && openedStat.uid !== process.getuid()) {
      throw new Error('First-run setup token file is not owned by the current user; refusing to adopt it.');
    }
    contents = fs.readFileSync(fd, 'utf8');
    const afterStat = fs.lstatSync(tokenPath);
    if (afterStat.isSymbolicLink() || afterStat.dev !== openedStat.dev || afterStat.ino !== openedStat.ino) {
      throw new Error('First-run setup token changed during validation; refusing to adopt it.');
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!contents.endsWith('\n')) {
    throw new Error('First-run setup token file is incomplete; refusing to adopt it.');
  }
  const token = contents.slice(0, -1);
  if (!token || token.length > 512 || /[\r\n\t ]/.test(token)) {
    throw new Error('First-run setup token file has an invalid format; refusing to adopt it.');
  }
  return token;
}

export function retireFirstRunSetupTokenFile(tokenPath, expectedHash) {
  if (!tokenPath) return 'not-configured';

  let originalStat;
  try {
    originalStat = fs.lstatSync(tokenPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return 'already-absent';
    throw error;
  }

  if (originalStat.isSymbolicLink() || !originalStat.isFile()) {
    const error = new Error('First-run setup token retirement requires the expected regular, non-symlink file; preserving the entry.');
    error.code = 'ERR_SETUP_TOKEN_FILE_UNSAFE';
    throw error;
  }

  const token = readFirstRunSetupTokenFile(path.dirname(tokenPath));
  if (!verifySetupTokenHash(token, expectedHash)) {
    const error = new Error('First-run setup token file does not match the pending retirement hash; preserving the entry.');
    error.code = 'ERR_SETUP_TOKEN_FILE_HASH_MISMATCH';
    throw error;
  }

  let currentStat;
  try {
    currentStat = fs.lstatSync(tokenPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return 'already-absent';
    throw error;
  }

  if (currentStat.isSymbolicLink()
    || !currentStat.isFile()
    || currentStat.dev !== originalStat.dev
    || currentStat.ino !== originalStat.ino
    || currentStat.uid !== originalStat.uid
    || currentStat.gid !== originalStat.gid
    || currentStat.mode !== originalStat.mode
    || currentStat.size !== originalStat.size) {
    const error = new Error('First-run setup token changed during retirement; preserving the current entry.');
    error.code = 'ERR_SETUP_TOKEN_FILE_CHANGED';
    throw error;
  }

  fs.unlinkSync(tokenPath);
  try {
    fs.lstatSync(tokenPath);
    const error = new Error('First-run setup token path was recreated during retirement; preserving the new entry.');
    error.code = 'ERR_SETUP_TOKEN_FILE_RECREATED';
    throw error;
  } catch (error) {
    if (error?.code === 'ENOENT') return 'removed';
    throw error;
  }
}

function warnPendingSetupTokenRetirement(tokenPath, error) {
  console.warn(
    '[Books setup] Administrator creation is committed, but first-run setup-token retirement remains pending. Correct the filesystem issue and restart Entry to retry.',
    {
      path: tokenPath,
      code: error?.code || 'SETUP_TOKEN_RETIREMENT_FAILED',
    },
  );
}

export function writeFirstRunSetupTokenFile(dirPath, token) {
  if (!dirPath || !token) return null;
  const resolvedDir = path.resolve(dirPath);
  const tokenPath = path.join(resolvedDir, '.first-run-setup-token');
  fs.mkdirSync(resolvedDir, { recursive: true });

  let fd;
  let createdIdentity = null;
  let writeError = null;
  try {
    // O_CREAT | O_EXCL semantics refuse every existing directory entry,
    // including symlinks, rather than following or truncating it.
    fd = fs.openSync(tokenPath, 'wx', 0o600);
    createdIdentity = fs.fstatSync(fd);
    if (process.platform !== 'win32') {
      // Apply the private mode to the opened file descriptor, never by
      // resolving the pathname again after creation.
      fs.fchmodSync(fd, 0o600);
    }
    fs.writeFileSync(fd, `${token}\n`);
  } catch (error) {
    writeError = error;
  }

  if (fd !== undefined) {
    try {
      fs.closeSync(fd);
    } catch (error) {
      if (!writeError) writeError = error;
    }
  }

  if (writeError) {
    if (createdIdentity) {
      try {
        const currentIdentity = fs.lstatSync(tokenPath);
        if (currentIdentity.isFile()
          && !currentIdentity.isSymbolicLink()
          && currentIdentity.dev === createdIdentity.dev
          && currentIdentity.ino === createdIdentity.ino) {
          fs.unlinkSync(tokenPath);
        }
      } catch (cleanupError) {
        // Preserve the original creation/write error while retaining cleanup
        // failure detail for diagnostics without exposing the token value.
        try {
          Object.defineProperty(writeError, 'cleanupError', {
            value: cleanupError,
            configurable: true,
          });
        } catch {
          // The original error remains authoritative.
        }
      }
    }
    throw writeError;
  }

  return tokenPath;
}
export function resolveInitialAdminFromEnv(options = {}) {
  const opt = options.initialAdmin;
  if (opt !== undefined && opt !== null) {
    if (typeof opt !== 'object' || Array.isArray(opt)) {
      throw new Error('Initial administrator configuration must be an object.');
    }
    const hasAnyOptionField = [
      'username',
      'password',
      'displayName',
      'givenName',
      'familyName',
      'email',
      'mustChangePassword',
    ].some((key) => Object.prototype.hasOwnProperty.call(opt, key));
    if (!hasAnyOptionField || typeof opt.username !== 'string' || !opt.username.trim()
      || typeof opt.password !== 'string' || !opt.password) {
      throw new Error(
        'Initial administrator configuration is incomplete; provide both username and password.',
      );
    }
    return validateInitialAdmin({
      username: opt.username,
      password: opt.password,
      displayName: opt.displayName || opt.givenName || opt.username,
      givenName: opt.givenName || opt.displayName || opt.username,
      familyName: opt.familyName || '',
      email: opt.email || '',
      mustChangePassword: Boolean(opt.mustChangePassword),
    });
  }

  if (options.skipEnvInitialAdmin) return null;

  const read = (name) => Object.prototype.hasOwnProperty.call(process.env, name)
    ? process.env[name]
    : undefined;
  const newUsername = read('ENTRY_INITIAL_ADMIN_USERNAME');
  const newPassword = read('ENTRY_INITIAL_ADMIN_PASSWORD');
  const legacyUsername = read('ENTRY_ADMIN_USERNAME');
  const legacyPassword = read('ENTRY_ADMIN_PASSWORD');
  const optionalNames = [
    'ENTRY_INITIAL_ADMIN_NAME',
    'ENTRY_INITIAL_ADMIN_EMAIL',
    'ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD',
  ];
  const optionalValues = optionalNames.map(read);
  const anySupplied = [
    newUsername, newPassword, legacyUsername, legacyPassword, ...optionalValues,
  ].some((value) => value !== undefined);
  if (!anySupplied) return null;

  const newPairSupplied = newUsername !== undefined || newPassword !== undefined;
  const legacyPairSupplied = legacyUsername !== undefined || legacyPassword !== undefined;
  if (newPairSupplied && (newUsername === undefined || newPassword === undefined)) {
    throw new Error(
      'Initial administrator configuration is incomplete; ENTRY_INITIAL_ADMIN_USERNAME and ENTRY_INITIAL_ADMIN_PASSWORD must be supplied together.',
    );
  }
  if (legacyPairSupplied && (legacyUsername === undefined || legacyPassword === undefined)) {
    throw new Error(
      'Legacy initial administrator configuration is incomplete; ENTRY_ADMIN_USERNAME and ENTRY_ADMIN_PASSWORD must be supplied together.',
    );
  }
  if (!newPairSupplied && !legacyPairSupplied) {
    throw new Error(
      'Initial administrator configuration is incomplete; provide a complete username/password pair.',
    );
  }
  if (newPairSupplied && legacyPairSupplied
    && (String(newUsername).trim() !== String(legacyUsername).trim()
      || newPassword !== legacyPassword)) {
    throw new Error(
      'Conflicting initial administrator credentials were supplied through ENTRY_INITIAL_ADMIN_* and legacy ENTRY_ADMIN_* settings.',
    );
  }

  const username = newPairSupplied ? newUsername : legacyUsername;
  const password = newPairSupplied ? newPassword : legacyPassword;
  const name = read('ENTRY_INITIAL_ADMIN_NAME');
  const email = read('ENTRY_INITIAL_ADMIN_EMAIL');
  const mustChange = read('ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD');
  if (mustChange !== undefined && mustChange !== '0' && mustChange !== '1') {
    throw new Error('ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD must be 0 or 1.');
  }

  return validateInitialAdmin({
    username,
    password,
    displayName: name || username,
    givenName: name || username,
    familyName: '',
    email: email || '',
    mustChangePassword: mustChange === '1',
  });
}

function validateInitialAdmin(input) {
  const username = validateUsername(input.username);
  const password = input.password;
  if (typeof password !== 'string' || password.length < 10 || password.toLowerCase() === 'admin') {
    throw new Error(
      'Initial administrator password must be at least 10 characters and cannot be "admin".',
    );
  }
  const givenName = validateNamePart(input.givenName || username, 'First / given name', 80);
  const familyName = validateNamePart(input.familyName || '', 'Surname', 80);
  const displayName = validateNamePart(
    input.displayName || givenName || username,
    'Display name',
    80,
  );
  const email = validateEmail(input.email || '').toLowerCase();
  return {
    username,
    password,
    displayName: displayName || username,
    givenName: givenName || username,
    familyName,
    email,
    mustChangePassword: Boolean(input.mustChangePassword),
  };
}

export function normalizeUtcTimestamp(value) {
  if (!value) return utcNowIso();
  const str = String(value).trim();
  // Already ISO-8601 with Z or explicit offset
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(str)) {
    return new Date(str).toISOString();
  }
  // Legacy SQLite datetime('now'): "YYYY-MM-DD HH:MM:SS" (UTC)
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
    return `${str.replace(' ', 'T')}Z`;
  }
  // Legacy calendar date: "YYYY-MM-DD" -> UTC midnight
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return `${str}T00:00:00.000Z`;
  }
  return str;
}

/**
 * Formats a UTC instant into the user's local ISO-8601 timestamp with explicit UTC/DST offset
 * (e.g. "2026-11-29T20:52:14+11:00") plus the IANA timezone and long DST/standard name.
 */
export function formatLocalTimestampWithOffset(utcIso, timeZone = DEFAULT_TIMEZONE) {
  const iso = normalizeUtcTimestamp(utcIso);
  const date = new Date(iso);
  let safeZone = DEFAULT_TIMEZONE;
  if (typeof timeZone === 'string' && timeZone.trim()) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() });
      safeZone = timeZone.trim();
    } catch {
      safeZone = DEFAULT_TIMEZONE;
    }
  }

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour);
  const minute = Number(map.minute);
  const second = Number(map.second);

  const zonedAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const actualWholeSecMs = Math.floor(date.getTime() / 1000) * 1000;
  const offsetMin = Math.round((zonedAsUtcMs - actualWholeSecMs) / 60000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
  const offM = String(absMin % 60).padStart(2, '0');
  const utcOffset = `${sign}${offH}:${offM}`;

  const longParts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeZone,
    timeZoneName: 'long',
  }).formatToParts(date);
  const tzName = longParts.find((p) => p.type === 'timeZoneName')?.value || safeZone;

  const localIso = `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}:${map.second}${utcOffset}`;

  return {
    timezone: safeZone,
    tzName,
    utcOffset,
    localIso,
  };
}

export const ACCOUNT_SUBTYPES_BY_TYPE = {
  asset: [
    'cash_bank',
    'short_term_investment',
    'current_asset',
    'long_term_investment',
    'ppe',
    'intangible',
    'other_asset',
  ],
  liability: ['current_liability', 'short_term_debt', 'long_term_liability'],
  equity: [
    'paid_in_capital',
    'retained_earnings',
    'aoci',
    'treasury_stock',
    'dividends_draws',
  ],
  income: ['operating_revenue', 'non_operating_revenue'],
  expense: ['cogs', 'operating_expense', 'non_operating_expense'],
};

export const ACCOUNT_SUBTYPE_LABELS = {
  cash_bank: 'Cash & Bank',
  short_term_investment: 'Short-Term Investment',
  current_asset: 'Current Asset',
  long_term_investment: 'Long-Term Investment',
  ppe: 'Property, Plant & Equipment',
  intangible: 'Intangible Asset',
  other_asset: 'Other Noncurrent Asset',
  current_liability: 'Current Liability',
  short_term_debt: 'Short-Term Debt / Loan',
  long_term_liability: 'Noncurrent / Long-Term Liability',
  paid_in_capital: 'Paid-In / Owner Capital',
  retained_earnings: 'Retained Earnings',
  aoci: 'Accumulated Other Comprehensive Income',
  treasury_stock: 'Treasury Stock (Contra)',
  dividends_draws: 'Dividends / Owner Draws (Contra)',
  operating_revenue: 'Operating Revenue',
  non_operating_revenue: 'Non-Operating Revenue & Gains',
  cogs: 'Cost of Goods Sold (COGS)',
  operating_expense: 'Operating Expense',
  non_operating_expense: 'Non-Operating Expense & Losses',
};

export const CASH_FLOW_BUCKETS = ['cash', 'operating', 'investing', 'financing', 'none'];

export function defaultNormalBalanceForType(type, isContra = false) {
  const baseDebit = type === 'asset' || type === 'expense';
  const debit = isContra ? !baseDebit : baseDebit;
  return debit ? 'debit' : 'credit';
}

export function inferDefaultAccountTaxonomy({
  type,
  name = '',
  code = '',
  subtype = '',
  isContra = null,
  cashFlowBucket = '',
  isNonCash = null,
} = {}) {
  const cleanType = String(type || '').toLowerCase();
  const allowedSubtypes = ACCOUNT_SUBTYPES_BY_TYPE[cleanType] || [];
  const lowerName = String(name || '').toLowerCase();
  const cleanCode = String(code || '').trim();

  let resolvedSubtype = allowedSubtypes.includes(subtype) ? subtype : '';
  if (!resolvedSubtype) {
    if (cleanType === 'asset') {
      if (
        /\b(?:cash|checking|cheque|savings|bank|petty\s+cash|undeposited)\b/.test(lowerName) ||
        ['1000', '1100', '1200'].includes(cleanCode)
      ) {
        resolvedSubtype = 'cash_bank';
      } else if (/\b(?:accumulated\s+depreciation|equipment|building|land|vehicle|furniture|property|plant|machinery)\b/.test(lowerName)) {
        resolvedSubtype = 'ppe';
      } else if (/\b(?:goodwill|patent|trademark|copyright|intangible)\b/.test(lowerName)) {
        resolvedSubtype = 'intangible';
      } else if (/\b(?:short[\s-]?term\s+invest|cd\b|marketable)\b/.test(lowerName)) {
        resolvedSubtype = 'short_term_investment';
      } else if (/\b(?:long[\s-]?term\s+invest)\b/.test(lowerName)) {
        resolvedSubtype = 'long_term_investment';
      } else {
        resolvedSubtype = 'current_asset';
      }
    } else if (cleanType === 'liability') {
      if (/\b(?:mortgage|long[\s-]?term|bonds?\s+payable|installment\s+loan|deferred\s+income\s+tax)\b/.test(lowerName)) {
        resolvedSubtype = 'long_term_liability';
      } else if (/\b(?:short[\s-]?term\s+loan|notes?\s+payable|current\s+portion|line\s+of\s+credit)\b/.test(lowerName)) {
        resolvedSubtype = 'short_term_debt';
      } else {
        resolvedSubtype = 'current_liability';
      }
    } else if (cleanType === 'equity') {
      if (cleanCode === RETAINED_EARNINGS_CODE || /\bretained\s+earnings\b/.test(lowerName)) {
        resolvedSubtype = 'retained_earnings';
      } else if (/\btreasury\s+stock\b/.test(lowerName)) {
        resolvedSubtype = 'treasury_stock';
      } else if (/\b(?:dividend|draw|drawing|distribution)\b/.test(lowerName)) {
        resolvedSubtype = 'dividends_draws';
      } else if (/\b(?:aoci|comprehensive\s+income)\b/.test(lowerName)) {
        resolvedSubtype = 'aoci';
      } else {
        resolvedSubtype = 'paid_in_capital';
      }
    } else if (cleanType === 'income') {
      if (/\b(?:interest\s+income|investment\s+income|dividend\s+income|gain\s+on)\b/.test(lowerName)) {
        resolvedSubtype = 'non_operating_revenue';
      } else {
        resolvedSubtype = 'operating_revenue';
      }
    } else if (cleanType === 'expense') {
      if (/\b(?:cogs|cost\s+of\s+goods|cost\s+of\s+sales)\b/.test(lowerName)) {
        resolvedSubtype = 'cogs';
      } else if (/\b(?:interest\s+expense|loss\s+on|lawsuit)\b/.test(lowerName)) {
        resolvedSubtype = 'non_operating_expense';
      } else {
        resolvedSubtype = 'operating_expense';
      }
    }
  }

  let resolvedContra;
  if (typeof isContra === 'boolean') {
    resolvedContra = isContra;
  } else if (isContra === 0 || isContra === 1) {
    resolvedContra = Boolean(isContra);
  } else {
    resolvedContra =
      resolvedSubtype === 'treasury_stock' ||
      resolvedSubtype === 'dividends_draws' ||
      /\b(?:accumulated\s+depreciation|accumulated\s+amortization|allowance\s+for\s+doubtful|sales\s+returns|sales\s+discounts|purchase\s+returns|purchase\s+discounts|treasury\s+stock|contra)\b/.test(
        lowerName
      );
  }

  const resolvedNormalBalance = defaultNormalBalanceForType(cleanType, resolvedContra);

  let resolvedCashFlow = CASH_FLOW_BUCKETS.includes(cashFlowBucket) ? cashFlowBucket : '';
  if (!resolvedCashFlow) {
    if (cleanType === 'asset') {
      if (resolvedSubtype === 'cash_bank') {
        resolvedCashFlow = 'cash';
      } else if (
        resolvedSubtype === 'ppe' ||
        resolvedSubtype === 'intangible' ||
        resolvedSubtype === 'long_term_investment' ||
        resolvedSubtype === 'short_term_investment'
      ) {
        resolvedCashFlow = 'investing';
      } else {
        resolvedCashFlow = 'operating';
      }
    } else if (cleanType === 'liability') {
      if (resolvedSubtype === 'short_term_debt' || resolvedSubtype === 'long_term_liability') {
        resolvedCashFlow = 'financing';
      } else {
        resolvedCashFlow = 'operating';
      }
    } else if (cleanType === 'equity') {
      if (
        resolvedSubtype === 'paid_in_capital' ||
        resolvedSubtype === 'treasury_stock' ||
        resolvedSubtype === 'dividends_draws'
      ) {
        resolvedCashFlow = 'financing';
      } else {
        resolvedCashFlow = 'none';
      }
    } else {
      resolvedCashFlow = 'none';
    }
  }

  let resolvedNonCash;
  if (typeof isNonCash === 'boolean') {
    resolvedNonCash = isNonCash;
  } else if (isNonCash === 0 || isNonCash === 1) {
    resolvedNonCash = Boolean(isNonCash);
  } else {
    resolvedNonCash =
      cleanType === 'expense' &&
      /\b(?:depreciation|amortization|amortisation|depletion)\b/.test(lowerName);
  }

  return {
    subtype: resolvedSubtype,
    isContra: resolvedContra,
    normalBalance: resolvedNormalBalance,
    cashFlowBucket: resolvedCashFlow,
    isNonCash: resolvedNonCash,
  };
}

export const DEFAULT_ACCOUNTS = [
  { code: '1000', name: 'Cash', type: 'asset', subtype: 'cash_bank', cashFlowBucket: 'cash', isSystem: 0 },
  { code: '1100', name: 'Checking Account', type: 'asset', subtype: 'cash_bank', cashFlowBucket: 'cash', isSystem: 0 },
  { code: '1200', name: 'Savings Account', type: 'asset', subtype: 'cash_bank', cashFlowBucket: 'cash', isSystem: 0 },
  { code: '2000', name: 'Credit Card', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isSystem: 0 },
  { code: '2100', name: 'Accounts Payable', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isSystem: 0 },
  { code: '3000', name: "Owner's Equity", type: 'equity', subtype: 'paid_in_capital', cashFlowBucket: 'financing', isSystem: 0 },
  { code: RETAINED_EARNINGS_CODE, name: 'Retained Earnings', type: 'equity', subtype: 'retained_earnings', cashFlowBucket: 'none', isSystem: 0 },
  { code: OPENING_EQUITY_CODE, name: 'Opening Balance Equity', type: 'equity', subtype: 'paid_in_capital', cashFlowBucket: 'none', isSystem: 1 },
  { code: '4000', name: 'Sales / Income', type: 'income', subtype: 'operating_revenue', cashFlowBucket: 'none', isSystem: 0 },
  { code: '5000', name: 'General Expenses', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isSystem: 0 },
];

export function seedDefaultAccounts(db, ledgerId) {
  const insertAccount = db.prepare(`
    INSERT INTO accounts (
      ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  for (const account of DEFAULT_ACCOUNTS) {
    const tax = inferDefaultAccountTaxonomy({
      type: account.type,
      name: account.name,
      code: account.code,
      subtype: account.subtype,
      cashFlowBucket: account.cashFlowBucket,
    });
    insertAccount.run(
      ledgerId,
      account.code,
      account.name,
      account.type,
      tax.subtype,
      tax.isContra ? 1 : 0,
      tax.normalBalance,
      tax.cashFlowBucket,
      tax.isNonCash ? 1 : 0,
      account.isSystem
    );
  }
}

function createIndexes(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_accounts_ledger ON accounts(ledger_id);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_ledger_date ON journal_entries(ledger_id, entry_date);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_user ON journal_entries(created_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(entry_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
  `);
}

function ensureAccountHierarchyColumn(db) {
  const cols = db.prepare('PRAGMA table_info(accounts)').all();
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('parent_account_id')) {
    db.exec(
      'ALTER TABLE accounts ADD COLUMN parent_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL;'
    );
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_accounts_parent ON accounts(parent_account_id);');
}

function ensureAccountTaxonomyColumns(db) {
  const cols = db.prepare('PRAGMA table_info(accounts)').all();
  const names = new Set(cols.map((c) => c.name));

  let addedTaxonomy = false;
  if (!names.has('subtype')) {
    db.exec("ALTER TABLE accounts ADD COLUMN subtype TEXT NOT NULL DEFAULT '';");
    addedTaxonomy = true;
  }
  if (!names.has('is_contra')) {
    db.exec('ALTER TABLE accounts ADD COLUMN is_contra INTEGER NOT NULL DEFAULT 0 CHECK (is_contra IN (0, 1));');
    addedTaxonomy = true;
  }
  if (!names.has('normal_balance')) {
    db.exec("ALTER TABLE accounts ADD COLUMN normal_balance TEXT NOT NULL DEFAULT '' CHECK (normal_balance IN ('', 'debit', 'credit'));");
    addedTaxonomy = true;
  }
  if (!names.has('cash_flow_bucket')) {
    db.exec("ALTER TABLE accounts ADD COLUMN cash_flow_bucket TEXT NOT NULL DEFAULT '' CHECK (cash_flow_bucket IN ('', 'cash', 'operating', 'investing', 'financing', 'none'));");
    addedTaxonomy = true;
  }
  if (!names.has('is_non_cash')) {
    db.exec('ALTER TABLE accounts ADD COLUMN is_non_cash INTEGER NOT NULL DEFAULT 0 CHECK (is_non_cash IN (0, 1));');
    addedTaxonomy = true;
  }
  if (!names.has('is_active')) {
    db.exec('ALTER TABLE accounts ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1));');
  }

  // Backfill any rows that have blank taxonomy metadata (e.g. migrated legacy DBs)
  const needsBackfill = db
    .prepare(
      "SELECT id, code, name, type, subtype, is_contra AS isContra, normal_balance AS normalBalance, cash_flow_bucket AS cashFlowBucket, is_non_cash AS isNonCash FROM accounts WHERE subtype = '' OR normal_balance = '' OR cash_flow_bucket = ''"
    )
    .all();

  if (addedTaxonomy || needsBackfill.length > 0) {
    const updateStmt = db.prepare(`
      UPDATE accounts
      SET subtype = ?, is_contra = ?, normal_balance = ?, cash_flow_bucket = ?, is_non_cash = ?
      WHERE id = ?
    `);
    for (const row of needsBackfill) {
      const inferred = inferDefaultAccountTaxonomy({
        type: row.type,
        name: row.name,
        code: row.code,
        subtype: row.subtype,
        isContra: row.subtype ? Boolean(row.isContra) : null,
        cashFlowBucket: row.cashFlowBucket,
        isNonCash: row.subtype ? Boolean(row.isNonCash) : null,
      });
      updateStmt.run(
        inferred.subtype,
        inferred.isContra ? 1 : 0,
        inferred.normalBalance,
        inferred.cashFlowBucket,
        inferred.isNonCash ? 1 : 0,
        row.id
      );
    }
  }
}

function ensureDepartmentsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_departments_ledger ON departments(ledger_id);
  `);

  const jlCols = db.prepare('PRAGMA table_info(journal_lines)').all();
  const jlNames = new Set(jlCols.map((c) => c.name));
  if (!jlNames.has('department_id')) {
    db.exec(
      'ALTER TABLE journal_lines ADD COLUMN department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL;'
    );
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_journal_lines_department ON journal_lines(department_id);');
}

function ensureReconciliationSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bank_reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      statement_date TEXT NOT NULL,
      beginning_balance_cents INTEGER NOT NULL DEFAULT 0,
      statement_ending_balance_cents INTEGER NOT NULL,
      cleared_balance_cents INTEGER NOT NULL DEFAULT 0,
      difference_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
      notes TEXT NOT NULL DEFAULT '',
      reconciled_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reconciled_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      completed_at TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_bank_reconciliations_ledger_acc
      ON bank_reconciliations(ledger_id, account_id, statement_date DESC, id DESC);
  `);

  const jlCols = db.prepare('PRAGMA table_info(journal_lines)').all();
  const jlNames = new Set(jlCols.map((c) => c.name));
  if (!jlNames.has('is_reconciled')) {
    db.exec(
      'ALTER TABLE journal_lines ADD COLUMN is_reconciled INTEGER NOT NULL DEFAULT 0 CHECK (is_reconciled IN (0, 1));'
    );
  }
  if (!jlNames.has('reconciliation_id')) {
    db.exec(
      'ALTER TABLE journal_lines ADD COLUMN reconciliation_id INTEGER REFERENCES bank_reconciliations(id) ON DELETE SET NULL;'
    );
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_journal_lines_reconciliation ON journal_lines(reconciliation_id);'
  );
}

function ensureBudgetsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      fiscal_year INTEGER NOT NULL CHECK (fiscal_year BETWEEN 1990 AND 2099),
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, name, fiscal_year)
    );

    CREATE TABLE IF NOT EXISTS budget_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      budget_id INTEGER NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      period_month INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
      amount_cents INTEGER NOT NULL DEFAULT 0,
      UNIQUE (budget_id, account_id, period_month)
    );

    CREATE INDEX IF NOT EXISTS idx_budgets_ledger ON budgets(ledger_id, fiscal_year DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_budget_lines_budget ON budget_lines(budget_id, account_id);
  `);
}

function ensurePhase5JournalAndRecurringSchema(db) {
  const tableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'journal_entries'")
    .get();
  if (tableRow?.sql) {
    const cols = db.prepare('PRAGMA table_info(journal_entries)').all();
    const colNames = new Set(cols.map((c) => c.name));
    const hasAdjustingCheck = tableRow.sql.includes("'adjusting'");
    const hasPhase5Cols =
      colNames.has('adjusting_category') &&
      colNames.has('auto_reverse') &&
      colNames.has('reverse_date') &&
      colNames.has('auto_reversed_by_entry_id');

    if (!hasAdjustingCheck || !hasPhase5Cols) {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.exec(`
          CREATE TABLE journal_entries_v5 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
            entry_date TEXT NOT NULL,
            description TEXT NOT NULL,
            entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard', 'adjusting', 'reversal', 'closing')),
            adjusting_category TEXT NOT NULL DEFAULT '',
            auto_reverse INTEGER NOT NULL DEFAULT 0 CHECK (auto_reverse IN (0, 1)),
            reverse_date TEXT NOT NULL DEFAULT '',
            auto_reversed_by_entry_id INTEGER REFERENCES journal_entries_v5(id) ON DELETE SET NULL,
            merchant TEXT NOT NULL DEFAULT '',
            receipt_number TEXT NOT NULL DEFAULT '',
            reverses_entry_id INTEGER REFERENCES journal_entries_v5(id) ON DELETE SET NULL,
            voided_by_entry_id INTEGER REFERENCES journal_entries_v5(id) ON DELETE SET NULL,
            void_reason TEXT NOT NULL DEFAULT '',
            created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_by_username TEXT NOT NULL DEFAULT '',
            created_by_timezone TEXT NOT NULL DEFAULT 'UTC',
            created_by_tz_name TEXT NOT NULL DEFAULT '',
            created_at_local TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
          );
        `);

        const adjCatExpr = colNames.has('adjusting_category') ? 'adjusting_category' : "''";
        const autoRevExpr = colNames.has('auto_reverse') ? 'auto_reverse' : '0';
        const revDateExpr = colNames.has('reverse_date') ? 'reverse_date' : "''";
        const autoRevByExpr = colNames.has('auto_reversed_by_entry_id') ? 'auto_reversed_by_entry_id' : 'NULL';
        const merchantExpr = colNames.has('merchant') ? 'merchant' : "''";
        const receiptNoExpr = colNames.has('receipt_number') ? 'receipt_number' : "''";

        db.exec(`
          INSERT INTO journal_entries_v5 (
            id, ledger_id, entry_date, description, entry_type,
            adjusting_category, auto_reverse, reverse_date, auto_reversed_by_entry_id,
            merchant, receipt_number,
            reverses_entry_id, voided_by_entry_id, void_reason,
            created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at
          )
          SELECT
            id, ledger_id, entry_date, description, entry_type,
            ${adjCatExpr}, ${autoRevExpr}, ${revDateExpr}, ${autoRevByExpr},
            ${merchantExpr}, ${receiptNoExpr},
            reverses_entry_id, voided_by_entry_id, void_reason,
            created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at
          FROM journal_entries;

          DROP TABLE journal_entries;
          ALTER TABLE journal_entries_v5 RENAME TO journal_entries;
        `);
        createIndexes(db);
        const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
        if (fkViolations.length > 0) {
          throw new Error(`Foreign key check failed after migration: ${JSON.stringify(fkViolations[0])}`);
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      } finally {
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_journal_entries_auto_reverse
      ON journal_entries(ledger_id, auto_reverse, reverse_date);

    CREATE TABLE IF NOT EXISTS recurring_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('standard', 'adjusting')),
      adjusting_category TEXT NOT NULL DEFAULT '',
      template_kind TEXT NOT NULL DEFAULT 'fixed' CHECK (template_kind IN ('fixed', 'formula')),
      frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly', 'fortnightly', 'monthly', 'quarterly', 'annual')),
      start_date TEXT NOT NULL,
      next_run_date TEXT NOT NULL,
      end_date TEXT NOT NULL DEFAULT '',
      auto_reverse INTEGER NOT NULL DEFAULT 0 CHECK (auto_reverse IN (0, 1)),
      lines_json TEXT NOT NULL DEFAULT '[]',
      formula_json TEXT NOT NULL DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, name)
    );

    CREATE TABLE IF NOT EXISTS recurring_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL REFERENCES recurring_templates(id) ON DELETE CASCADE,
      scheduled_date TEXT NOT NULL,
      entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      ran_by_username TEXT NOT NULL DEFAULT '',
      ran_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (template_id, scheduled_date)
    );

    CREATE INDEX IF NOT EXISTS idx_recurring_templates_ledger
      ON recurring_templates(ledger_id, is_active, next_run_date);
    CREATE INDEX IF NOT EXISTS idx_recurring_runs_template
      ON recurring_runs(template_id, scheduled_date DESC);
  `);
}

function ensureLedgerMetadataColumns(db) {
  const cols = db.prepare('PRAGMA table_info(ledgers)').all();
  const names = new Set(cols.map((c) => c.name));

  if (!names.has('currency')) {
    db.exec("ALTER TABLE ledgers ADD COLUMN currency TEXT NOT NULL DEFAULT 'AUD';");
  }
  if (!names.has('fiscal_year_start_month')) {
    db.exec(
      'ALTER TABLE ledgers ADD COLUMN fiscal_year_start_month INTEGER NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12);'
    );
  }
  if (!names.has('fiscal_year_start')) {
    db.exec("ALTER TABLE ledgers ADD COLUMN fiscal_year_start TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('fiscal_year_end')) {
    db.exec("ALTER TABLE ledgers ADD COLUMN fiscal_year_end TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('accounting_method')) {
    db.exec(
      "ALTER TABLE ledgers ADD COLUMN accounting_method TEXT NOT NULL DEFAULT 'accrual' CHECK (accounting_method IN ('accrual', 'cash'));"
    );
  }
  if (!names.has('description')) {
    db.exec("ALTER TABLE ledgers ADD COLUMN description TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('lock_through_date')) {
    db.exec("ALTER TABLE ledgers ADD COLUMN lock_through_date TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('is_archived')) {
    db.exec(
      'ALTER TABLE ledgers ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1));'
    );
  }
}

function ensureJournalEntryUserColumns(db) {
  const cols = db.prepare('PRAGMA table_info(journal_entries)').all();
  const names = new Set(cols.map((c) => c.name));

  if (!names.has('created_by_user_id')) {
    db.exec(
      'ALTER TABLE journal_entries ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;'
    );
  }
  if (!names.has('created_by_username')) {
    db.exec("ALTER TABLE journal_entries ADD COLUMN created_by_username TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('created_by_timezone')) {
    db.exec(
      "ALTER TABLE journal_entries ADD COLUMN created_by_timezone TEXT NOT NULL DEFAULT 'UTC';"
    );
  }
  if (!names.has('created_by_tz_name')) {
    db.exec("ALTER TABLE journal_entries ADD COLUMN created_by_tz_name TEXT NOT NULL DEFAULT '';");
  }
  if (!names.has('created_at_local')) {
    db.exec("ALTER TABLE journal_entries ADD COLUMN created_at_local TEXT NOT NULL DEFAULT '';");
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_journal_entries_user ON journal_entries(created_by_user_id);'
  );
}

function ensureJournalEntryReversalSchema(db) {
  const tableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'journal_entries'")
    .get();
  if (!tableRow?.sql) return;

  const cols = db.prepare('PRAGMA table_info(journal_entries)').all();
  const colNames = new Set(cols.map((c) => c.name));
  const hasReversalCheck = tableRow.sql.includes("'reversal'") && tableRow.sql.includes("'closing'");
  const hasReversalCols =
    colNames.has('reverses_entry_id') &&
    colNames.has('voided_by_entry_id') &&
    colNames.has('void_reason');

  if (hasReversalCheck && hasReversalCols) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE journal_entries_v3 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        entry_date TEXT NOT NULL,
        description TEXT NOT NULL,
        entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard', 'reversal', 'closing')),
        reverses_entry_id INTEGER REFERENCES journal_entries_v3(id) ON DELETE SET NULL,
        voided_by_entry_id INTEGER REFERENCES journal_entries_v3(id) ON DELETE SET NULL,
        void_reason TEXT NOT NULL DEFAULT '',
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_by_username TEXT NOT NULL DEFAULT '',
        created_by_timezone TEXT NOT NULL DEFAULT 'UTC',
        created_by_tz_name TEXT NOT NULL DEFAULT '',
        created_at_local TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `);

    const reversesExpr = colNames.has('reverses_entry_id') ? 'reverses_entry_id' : 'NULL';
    const voidedByExpr = colNames.has('voided_by_entry_id') ? 'voided_by_entry_id' : 'NULL';
    const voidReasonExpr = colNames.has('void_reason') ? 'void_reason' : "''";

    db.exec(`
      INSERT INTO journal_entries_v3 (
        id,
        ledger_id,
        entry_date,
        description,
        entry_type,
        reverses_entry_id,
        voided_by_entry_id,
        void_reason,
        created_by_user_id,
        created_by_username,
        created_by_timezone,
        created_by_tz_name,
        created_at_local,
        created_at
      )
      SELECT
        id,
        ledger_id,
        entry_date,
        description,
        entry_type,
        ${reversesExpr},
        ${voidedByExpr},
        ${voidReasonExpr},
        created_by_user_id,
        created_by_username,
        created_by_timezone,
        created_by_tz_name,
        created_at_local,
        created_at
      FROM journal_entries;

      DROP TABLE journal_entries;
      ALTER TABLE journal_entries_v3 RENAME TO journal_entries;
    `);

    createIndexes(db);
    const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
    if (fkViolations.length > 0) {
      throw new Error(`Foreign key check failed after migration: ${JSON.stringify(fkViolations[0])}`);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function ensureFiscalCloseTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fiscal_year_closes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      closing_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      net_income_cents INTEGER NOT NULL DEFAULT 0,
      closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_by_username TEXT NOT NULL DEFAULT '',
      closed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, period_end)
    );

    CREATE INDEX IF NOT EXISTS idx_fiscal_year_closes_ledger
      ON fiscal_year_closes(ledger_id, period_end DESC);
  `);
}

function ensureReceiptItemsTable(db) {
  const jeCols = db.prepare('PRAGMA table_info(journal_entries)').all();
  const jeColNames = new Set(jeCols.map((c) => c.name));
  if (!jeColNames.has('merchant')) {
    db.exec("ALTER TABLE journal_entries ADD COLUMN merchant TEXT NOT NULL DEFAULT '';");
  }
  if (!jeColNames.has('receipt_number')) {
    db.exec("ALTER TABLE journal_entries ADD COLUMN receipt_number TEXT NOT NULL DEFAULT '';");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS receipt_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1 CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents != 0),
      line_total_cents INTEGER NOT NULL CHECK (line_total_cents != 0),
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_receipt_items_entry ON receipt_items(entry_id);
    CREATE INDEX IF NOT EXISTS idx_receipt_items_account ON receipt_items(account_id);
  `);
}

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};

function ensureAttachmentsTable(db, attachmentsDir) {
  const existing = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'entry_attachments'")
    .get();

  if (existing) {
    const cols = db.prepare('PRAGMA table_info(entry_attachments)').all();
    const colNames = new Set(cols.map((c) => c.name));
    // Migrate from legacy BLOB storage (`data` column) to disk-based `storage_key`
    if (colNames.has('data') || !colNames.has('storage_key')) {
      fs.mkdirSync(attachmentsDir, { recursive: true });
      const legacyRows = db
        .prepare(`
          SELECT
            id, ledger_id, entry_id, filename, mime_type, size_bytes, sha256, data,
            uploaded_by_user_id, uploaded_by_username, created_at
          FROM entry_attachments
        `)
        .all();

      runInTransaction(db, () => {
        db.exec(`
          CREATE TABLE entry_attachments_disk (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
            entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
            sha256 TEXT NOT NULL,
            storage_key TEXT NOT NULL,
            uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            uploaded_by_username TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
          );
        `);

        const insertMigrated = db.prepare(`
          INSERT INTO entry_attachments_disk (
            id, ledger_id, entry_id, filename, mime_type, size_bytes, sha256, storage_key,
            uploaded_by_user_id, uploaded_by_username, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const r of legacyRows) {
          const ext = EXT_BY_MIME[r.mime_type] || '';
          const storageKey = `${r.sha256}${ext}`;
          const targetPath = path.join(attachmentsDir, storageKey);
          if (r.data && !fs.existsSync(targetPath)) {
            fs.writeFileSync(targetPath, Buffer.from(r.data));
          }
          insertMigrated.run(
            r.id,
            r.ledger_id,
            r.entry_id,
            r.filename,
            r.mime_type,
            r.size_bytes,
            r.sha256,
            storageKey,
            r.uploaded_by_user_id,
            r.uploaded_by_username,
            r.created_at
          );
        }

        db.exec(`
          DROP TABLE entry_attachments;
          ALTER TABLE entry_attachments_disk RENAME TO entry_attachments;
          CREATE INDEX IF NOT EXISTS idx_entry_attachments_entry ON entry_attachments(entry_id);
          CREATE INDEX IF NOT EXISTS idx_entry_attachments_ledger ON entry_attachments(ledger_id);
          CREATE INDEX IF NOT EXISTS idx_entry_attachments_key ON entry_attachments(storage_key);
        `);
      });
      return;
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS entry_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
      sha256 TEXT NOT NULL,
      storage_key TEXT NOT NULL,
      uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      uploaded_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_entry_attachments_entry ON entry_attachments(entry_id);
    CREATE INDEX IF NOT EXISTS idx_entry_attachments_ledger ON entry_attachments(ledger_id);
    CREATE INDEX IF NOT EXISTS idx_entry_attachments_key ON entry_attachments(storage_key);
  `);
}

function ensureRolesTable(db) {
  const timing = createSchemaTiming('ensureRolesTable', { dbName: 'books' });
  try {
    runInTransaction(db, () => {
      timing.measure('rolesTableDdlMs', () => db.exec(`
        CREATE TABLE IF NOT EXISTS roles (
          key TEXT PRIMARY KEY COLLATE NOCASE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
          permissions_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );
      `));

      const now = utcNowIso();
      const upsertSystemRole = timing.measure('roleUpsertPrepareMs', () => db.prepare(`
        INSERT INTO roles (key, name, description, is_system, permissions_json, created_at, updated_at)
        VALUES (?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          is_system = 1,
          permissions_json = excluded.permissions_json,
          updated_at = excluded.updated_at
      `));

      timing.measure('roleUpsertsMs', () => {
        for (const role of PREDEFINED_ROLES) {
          upsertSystemRole.run(
            role.key,
            role.name,
            role.description,
            JSON.stringify(role.permissions),
            now,
            now
          );
        }
      });
    });
  } finally {
    timing.emit();
  }
}

function ensureUsersRoleSchema(db) {
  const tableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!tableRow?.sql) return;

  // Migrate away from legacy CHECK (role IN ('admin', 'user')) constraint so any RBAC role key works
  const hasLegacyCheck = /CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'user'\s*\)\s*\)/i.test(
    tableRow.sql
  );
  if (!hasLegacyCheck) {
    // Still remap any stray legacy 'user' role values to DEFAULT_USER_ROLE
    db.prepare("UPDATE users SET role = ? WHERE role = 'user'").run(DEFAULT_USER_ROLE);
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE users_rbac (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        email TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        given_name TEXT NOT NULL DEFAULT '',
        middle_names TEXT NOT NULL DEFAULT '',
        family_name TEXT NOT NULL DEFAULT '',
        suffix TEXT NOT NULL DEFAULT '',
        is_mononym INTEGER NOT NULL DEFAULT 0 CHECK (is_mononym IN (0, 1)),
        name_order TEXT NOT NULL DEFAULT 'given_first' CHECK (name_order IN ('given_first', 'family_first')),
        full_name TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '${DEFAULT_USER_ROLE}' REFERENCES roles(key) ON DELETE RESTRICT,
        is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1)),
        has_default_password INTEGER NOT NULL DEFAULT 0 CHECK (has_default_password IN (0, 1)),
        must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
        pending_admin_confirmation INTEGER NOT NULL DEFAULT 0 CHECK (pending_admin_confirmation IN (0, 1)),
        use_system_regional INTEGER NOT NULL DEFAULT 1 CHECK (use_system_regional IN (0, 1)),
        country TEXT NOT NULL DEFAULT 'INTL',
        timezone TEXT NOT NULL DEFAULT 'UTC',
        locale TEXT NOT NULL DEFAULT 'en-US',
        date_format TEXT NOT NULL DEFAULT 'YMD',
        time_format TEXT NOT NULL DEFAULT '24h',
        default_currency TEXT NOT NULL DEFAULT 'AUD',
        theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'auto')),
        admin_role TEXT REFERENCES roles(key) ON DELETE RESTRICT,
        admin_password_hash TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      INSERT INTO users_rbac (
        id, username, email, title, given_name, middle_names, family_name, suffix,
        is_mononym, name_order, full_name, display_name, password_hash,
        role, is_disabled, has_default_password, must_change_password,
        pending_admin_confirmation, use_system_regional,
        country, timezone, locale, date_format, time_format, default_currency,
        theme, admin_role, admin_password_hash, created_at
      )
      SELECT
        id, username, email, title, given_name, middle_names, family_name, suffix,
        is_mononym, name_order, full_name, display_name, password_hash,
        CASE WHEN role = 'user' THEN '${DEFAULT_USER_ROLE}' ELSE role END,
        is_disabled, has_default_password, must_change_password,
        pending_admin_confirmation, use_system_regional,
        country, timezone, locale, date_format, time_format, default_currency,
        theme, admin_role, admin_password_hash, created_at
      FROM users;

      DROP TABLE users;
      ALTER TABLE users_rbac RENAME TO users;
    `);
    const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
    if (fkViolations.length > 0) {
      throw new Error(`Foreign key check failed after migration: ${JSON.stringify(fkViolations[0])}`);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function upgradeLegacyUsersThemeConstraint(db) {
  const usersMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (
    !usersMeta?.sql ||
    !/CHECK\s*\(\s*theme\s+IN\s*\(\s*'light'\s*,\s*'dark'\s*\)\s*\)/i.test(usersMeta.sql)
  ) {
    return;
  }
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    const upgradedSql = usersMeta.sql
      .replace(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?users"?)/i,
        'CREATE TABLE users_theme_upgrade'
      )
      .replace(
        /CHECK\s*\(\s*theme\s+IN\s*\(\s*'light'\s*,\s*'dark'\s*\)\s*\)/i,
        "CHECK (theme IN ('light', 'dark', 'auto'))"
      );
    const allCols = db
      .prepare('PRAGMA table_info(users)')
      .all()
      .map((c) => `"${c.name}"`)
      .join(', ');
    db.exec(upgradedSql);
    db.exec(`INSERT INTO users_theme_upgrade (${allCols}) SELECT ${allCols} FROM users;`);
    db.exec('DROP TABLE users;');
    db.exec('ALTER TABLE users_theme_upgrade RENAME TO users;');
    const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
    if (fkViolations.length > 0) {
      throw new Error(`Foreign key check failed after migration: ${JSON.stringify(fkViolations[0])}`);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function ensureUsersTableColumns(db) {
  // Migrate existing users table if role / is_disabled / timezone columns were added later
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  const colNames = new Set(userCols.map((c) => c.name));

  if (!colNames.has('email')) {
    db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('title')) {
    db.exec("ALTER TABLE users ADD COLUMN title TEXT NOT NULL DEFAULT '';");
  }
  if (!colNames.has('full_name')) {
    db.exec("ALTER TABLE users ADD COLUMN full_name TEXT NOT NULL DEFAULT '';");
    db.exec("UPDATE users SET full_name = display_name WHERE full_name = '' AND display_name != '';");
  }
  if (!colNames.has('given_name')) {
    db.exec("ALTER TABLE users ADD COLUMN given_name TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE users ADD COLUMN middle_names TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE users ADD COLUMN family_name TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE users ADD COLUMN suffix TEXT NOT NULL DEFAULT '';");
    db.exec(
      'ALTER TABLE users ADD COLUMN is_mononym INTEGER NOT NULL DEFAULT 0 CHECK (is_mononym IN (0, 1));'
    );
    db.exec(
      "ALTER TABLE users ADD COLUMN name_order TEXT NOT NULL DEFAULT 'given_first' CHECK (name_order IN ('given_first', 'family_first'));"
    );

    // Migrate any existing full_name values into structured fields
    const existingUsers = db
      .prepare('SELECT id, full_name AS fullName, display_name AS displayName FROM users')
      .all();
    const updateMigrated = db.prepare(
      'UPDATE users SET given_name = ?, middle_names = ?, family_name = ?, is_mononym = ? WHERE id = ?'
    );
    for (const u of existingUsers) {
      const raw = String(u.fullName || u.displayName || '').trim();
      if (!raw) continue;
      const parts = raw.split(/\s+/);
      if (parts.length === 1) {
        updateMigrated.run(parts[0], '', '', 1, u.id);
      } else if (parts.length === 2) {
        updateMigrated.run(parts[0], '', parts[1], 0, u.id);
      } else {
        updateMigrated.run(parts[0], parts.slice(1, -1).join(' '), parts[parts.length - 1], 0, u.id);
      }
    }
  }
  if (!colNames.has('role')) {
    db.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT '${DEFAULT_USER_ROLE}';`);
  }
  if (!colNames.has('is_disabled')) {
    db.exec('ALTER TABLE users ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1));');
  }
  if (!colNames.has('timezone')) {
    db.exec("ALTER TABLE users ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';");
  }
  if (!colNames.has('country')) {
    db.exec("ALTER TABLE users ADD COLUMN country TEXT NOT NULL DEFAULT 'INTL';");
  }
  if (!colNames.has('theme')) {
    db.exec("ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'auto'));");
  }
  if (!colNames.has('locale')) {
    db.exec("ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'en-US';");
  }
  if (!colNames.has('date_format')) {
    db.exec("ALTER TABLE users ADD COLUMN date_format TEXT NOT NULL DEFAULT 'YMD';");
  }
  if (!colNames.has('time_format')) {
    db.exec("ALTER TABLE users ADD COLUMN time_format TEXT NOT NULL DEFAULT '24h';");
  }
  if (!colNames.has('default_currency')) {
    db.exec("ALTER TABLE users ADD COLUMN default_currency TEXT NOT NULL DEFAULT 'AUD';");
  }
  if (!colNames.has('use_system_regional')) {
    db.exec(
      'ALTER TABLE users ADD COLUMN use_system_regional INTEGER NOT NULL DEFAULT 1 CHECK (use_system_regional IN (0, 1));'
    );
    // Preserve custom settings for any existing user who already customized their region
    db.exec(
      "UPDATE users SET use_system_regional = 0 WHERE country != 'INTL' OR timezone != 'UTC';"
    );
  }
  if (!colNames.has('has_default_password')) {
    db.exec(
      'ALTER TABLE users ADD COLUMN has_default_password INTEGER NOT NULL DEFAULT 0 CHECK (has_default_password IN (0, 1));'
    );
    // One-time check on migration: flag default admin if password is still the default 'admin'
    const existingAdmin = db
      .prepare('SELECT id, password_hash AS passwordHash FROM users WHERE username = ?')
      .get(DEFAULT_ADMIN_USERNAME);
    if (existingAdmin && verifyPassword(DEFAULT_ADMIN_PASSWORD, existingAdmin.passwordHash)) {
      db.prepare('UPDATE users SET has_default_password = 1 WHERE id = ?').run(existingAdmin.id);
    }
  }
  if (!colNames.has('admin_role')) {
    db.exec('ALTER TABLE users ADD COLUMN admin_role TEXT REFERENCES roles(key) ON DELETE RESTRICT;');
  }
  if (!colNames.has('admin_password_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN admin_password_hash TEXT;');
  }
  if (!colNames.has('must_change_password')) {
    db.exec(
      'ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1));'
    );
  }
  if (!colNames.has('pending_admin_confirmation')) {
    db.exec(
      'ALTER TABLE users ADD COLUMN pending_admin_confirmation INTEGER NOT NULL DEFAULT 0 CHECK (pending_admin_confirmation IN (0, 1));'
    );
  }
}

function getLegacyUsersSchemaRebuilds(db) {
  const usersMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  const sql = usersMeta?.sql || '';
  return {
    role: /CHECK\s*\(\s*role\s+IN\s*\(\s*'admin'\s*,\s*'user'\s*\)\s*\)/i.test(sql),
    theme: /CHECK\s*\(\s*theme\s+IN\s*\(\s*'light'\s*,\s*'dark'\s*\)\s*\)/i.test(sql),
  };
}

function hasLegacyUsersTableRebuild(db) {
  const rebuilds = getLegacyUsersSchemaRebuilds(db);
  return rebuilds.role || rebuilds.theme;
}

// Run only SQLite table replacements that require foreign-key enforcement to be
// disabled. Additive user-column migrations are committed first; bootstrap work
// remains in the caller's transaction after these preflight migrations.
function prepareLegacyUsersSchema(db) {
  const rebuilds = getLegacyUsersSchemaRebuilds(db);
  if (!rebuilds.role && !rebuilds.theme) return false;
  if (db.isTransaction) {
    throw new Error(
      'Legacy Books users-table rebuilds must complete before the auth/bootstrap transaction begins.'
    );
  }

  ensureRolesTable(db);
  runInTransaction(db, () => ensureUsersTableColumns(db));
  if (rebuilds.role) {
    ensureUsersRoleSchema(db);
  }
  if (rebuilds.theme) {
    upgradeLegacyUsersThemeConstraint(db);
  }
  return true;
}

export function ensureAuthTables(db, options = {}) {
  // Validate bootstrap configuration before any migration or schema mutation.
  const initialAdmin = resolveInitialAdminFromEnv(options);
  const timing = createSchemaTiming('ensureAuthTables', { dbName: 'books' });
  let pendingSetupToken = null;
  try {
    // Legacy SQLite table rebuilds toggle PRAGMA foreign_keys = OFF, which SQLite
    // only honors outside an active transaction. Run those rebuilds before opening
    // the batched schema transaction when upgrading a legacy users table.
    timing.measure('legacyUsersPreflightMs', () => prepareLegacyUsersSchema(db));
    const runAuthSetup = () => {
      timing.measure('roleSetupMs', () => ensureRolesTable(db));

      timing.measure('authSchemaDdlMs', () => db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          email TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          given_name TEXT NOT NULL DEFAULT '',
          middle_names TEXT NOT NULL DEFAULT '',
          family_name TEXT NOT NULL DEFAULT '',
          suffix TEXT NOT NULL DEFAULT '',
          is_mononym INTEGER NOT NULL DEFAULT 0 CHECK (is_mononym IN (0, 1)),
          name_order TEXT NOT NULL DEFAULT 'given_first' CHECK (name_order IN ('given_first', 'family_first')),
          full_name TEXT NOT NULL DEFAULT '',
          display_name TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT '${DEFAULT_USER_ROLE}' REFERENCES roles(key) ON DELETE RESTRICT,
          all_systems_access INTEGER NOT NULL DEFAULT 1 CHECK (all_systems_access IN (0, 1)),
          all_apps_access INTEGER NOT NULL DEFAULT 1 CHECK (all_apps_access IN (0, 1)),
          is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1)),
          has_default_password INTEGER NOT NULL DEFAULT 0 CHECK (has_default_password IN (0, 1)),
          must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
          pending_admin_confirmation INTEGER NOT NULL DEFAULT 0 CHECK (pending_admin_confirmation IN (0, 1)),
          use_system_regional INTEGER NOT NULL DEFAULT 1 CHECK (use_system_regional IN (0, 1)),
          country TEXT NOT NULL DEFAULT 'INTL',
          timezone TEXT NOT NULL DEFAULT 'UTC',
          locale TEXT NOT NULL DEFAULT 'en-US',
          date_format TEXT NOT NULL DEFAULT 'YMD',
          time_format TEXT NOT NULL DEFAULT '24h',
          default_currency TEXT NOT NULL DEFAULT 'AUD',
          theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'auto')),
          admin_role TEXT REFERENCES roles(key) ON DELETE RESTRICT,
          admin_password_hash TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS system_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          country TEXT NOT NULL DEFAULT 'INTL',
          timezone TEXT NOT NULL DEFAULT 'UTC',
          locale TEXT NOT NULL DEFAULT 'en-US',
          date_format TEXT NOT NULL DEFAULT 'YMD',
          time_format TEXT NOT NULL DEFAULT '24h',
          default_currency TEXT NOT NULL DEFAULT 'AUD',
          logo_data_url TEXT NOT NULL DEFAULT '',
          min_password_length INTEGER NOT NULL DEFAULT 8,
          reject_common_passwords INTEGER NOT NULL DEFAULT 1,
          login_max_attempts INTEGER NOT NULL DEFAULT 5,
          login_lockout_minutes INTEGER NOT NULL DEFAULT 15,
          disable_login_lockout INTEGER NOT NULL DEFAULT 0,
          first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          active_duty TEXT NOT NULL DEFAULT 'operator' CHECK (active_duty IN ('operator', 'admin')),
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          actor_username TEXT NOT NULL,
          actor_duty TEXT NOT NULL DEFAULT 'operator',
          actor_role TEXT NOT NULL DEFAULT '',
          actor_timezone TEXT NOT NULL DEFAULT 'UTC',
          actor_tz_name TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL DEFAULT '',
          target_label TEXT NOT NULL DEFAULT '',
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at_local TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS api_tokens (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          token_prefix TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          permissions_json TEXT NOT NULL,
          allowed_ledger_ids_json TEXT,
          created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_by_username TEXT NOT NULL,
          expires_at TEXT,
          last_used_at TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );
        CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);

        CREATE TABLE IF NOT EXISTS idempotency_keys (
          idempotency_key TEXT NOT NULL,
          scope_actor TEXT NOT NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          status_code INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (scope_actor, method, path, idempotency_key)
        );
        CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires ON idempotency_keys(expires_at);

        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs(target_type);
      `));

      timing.measure('usersColumnEnsureMs', () => ensureUsersTableColumns(db));

      const sessionCols = db.prepare('PRAGMA table_info(sessions)').all();
      const sessionColNames = new Set(sessionCols.map((c) => c.name));
      if (!sessionColNames.has('active_duty')) {
        db.exec(
          "ALTER TABLE sessions ADD COLUMN active_duty TEXT NOT NULL DEFAULT 'operator' CHECK (active_duty IN ('operator', 'admin'));"
        );
      }

      const sysSettingsCols = db.prepare('PRAGMA table_info(system_settings)').all();
      const sysSettingsColNames = new Set(sysSettingsCols.map((c) => c.name));
      if (!sysSettingsColNames.has('logo_data_url')) {
        db.exec("ALTER TABLE system_settings ADD COLUMN logo_data_url TEXT NOT NULL DEFAULT '';");
      }
      if (!sysSettingsColNames.has('min_password_length')) {
        db.exec('ALTER TABLE system_settings ADD COLUMN min_password_length INTEGER NOT NULL DEFAULT 8;');
      }
      if (!sysSettingsColNames.has('reject_common_passwords')) {
        db.exec('ALTER TABLE system_settings ADD COLUMN reject_common_passwords INTEGER NOT NULL DEFAULT 1;');
      }
      if (!sysSettingsColNames.has('login_max_attempts')) {
        db.exec('ALTER TABLE system_settings ADD COLUMN login_max_attempts INTEGER NOT NULL DEFAULT 5;');
      }
      if (!sysSettingsColNames.has('login_lockout_minutes')) {
        db.exec('ALTER TABLE system_settings ADD COLUMN login_lockout_minutes INTEGER NOT NULL DEFAULT 15;');
      }
      if (!sysSettingsColNames.has('disable_login_lockout')) {
        db.exec('ALTER TABLE system_settings ADD COLUMN disable_login_lockout INTEGER NOT NULL DEFAULT 0;');
      }
      if (!sysSettingsColNames.has('first_run_setup_token_hash')) {
        db.exec("ALTER TABLE system_settings ADD COLUMN first_run_setup_token_hash TEXT NOT NULL DEFAULT '';");
      }

      // Migrate legacy 2-role CHECK constraint on users.role to full RBAC roles foreign key
      timing.measure('legacyRoleSchemaMigrationMs', () => ensureUsersRoleSchema(db));

      // Per-user ledger access control
      const userColsAfterRole = db.prepare('PRAGMA table_info(users)').all();
      const userColNamesAfterRole = new Set(userColsAfterRole.map((c) => c.name));
      if (!userColNamesAfterRole.has('all_systems_access')) {
        db.exec(
          'ALTER TABLE users ADD COLUMN all_systems_access INTEGER NOT NULL DEFAULT 1 CHECK (all_systems_access IN (0, 1));'
        );
      }
      if (!userColNamesAfterRole.has('all_apps_access')) {
        db.exec(
          'ALTER TABLE users ADD COLUMN all_apps_access INTEGER NOT NULL DEFAULT 1 CHECK (all_apps_access IN (0, 1));'
        );
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_ledger_access (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
          PRIMARY KEY (user_id, ledger_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_ledger_access_ledger ON user_ledger_access(ledger_id);

        CREATE TABLE IF NOT EXISTS user_app_access (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          app_key TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
          PRIMARY KEY (user_id, app_key)
        );
        CREATE INDEX IF NOT EXISTS idx_user_app_access_key ON user_app_access(app_key);
      `);

      // Migrate existing audit_logs table if actor duty / role / timezone / local timestamp columns were added later
      const auditCols = db.prepare('PRAGMA table_info(audit_logs)').all();
      const auditColNames = new Set(auditCols.map((c) => c.name));
      if (!auditColNames.has('actor_duty')) {
        db.exec("ALTER TABLE audit_logs ADD COLUMN actor_duty TEXT NOT NULL DEFAULT 'operator';");
      }
      if (!auditColNames.has('actor_role')) {
        db.exec("ALTER TABLE audit_logs ADD COLUMN actor_role TEXT NOT NULL DEFAULT '';");
      }
      if (!auditColNames.has('actor_timezone')) {
        db.exec("ALTER TABLE audit_logs ADD COLUMN actor_timezone TEXT NOT NULL DEFAULT 'UTC';");
      }
      if (!auditColNames.has('actor_tz_name')) {
        db.exec("ALTER TABLE audit_logs ADD COLUMN actor_tz_name TEXT NOT NULL DEFAULT '';");
      }
      if (!auditColNames.has('created_at_local')) {
        db.exec("ALTER TABLE audit_logs ADD COLUMN created_at_local TEXT NOT NULL DEFAULT '';");
      }

      // Seed initial administrator on empty database ONLY from explicit initialAdmin/env or test opt-in;
      // never seed predictable admin/admin on fresh installations.
      const userCount = Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count);
      let seededInitialAdmin = false;
      if (userCount === 0) {
        if (initialAdmin) {
          const fullName = [initialAdmin.givenName, initialAdmin.familyName].filter(Boolean).join(' ') || initialAdmin.displayName;
          db.prepare(
            "INSERT INTO users (username, email, title, given_name, middle_names, family_name, suffix, is_mononym, name_order, full_name, display_name, password_hash, role, all_systems_access, is_disabled, has_default_password, must_change_password, use_system_regional, timezone, created_at) VALUES (?, ?, '', ?, '', ?, '', ?, 'given_first', ?, ?, ?, 'admin', 1, 0, 0, ?, 1, ?, ?)"
          ).run(
            initialAdmin.username,
            initialAdmin.email || '',
            initialAdmin.givenName,
            initialAdmin.familyName,
            initialAdmin.familyName ? 0 : 1,
            fullName,
            initialAdmin.displayName || fullName,
            hashPassword(initialAdmin.password),
            initialAdmin.mustChangePassword ? 1 : 0,
            DEFAULT_TIMEZONE,
            utcNowIso()
          );
          seededInitialAdmin = true;
        } else if (options.seedDefaultAdmin === true) {
          db.prepare(
            "INSERT INTO users (username, title, given_name, middle_names, family_name, suffix, is_mononym, name_order, full_name, display_name, password_hash, role, is_disabled, has_default_password, use_system_regional, timezone, created_at) VALUES (?, '', 'Administrator', '', '', '', 1, 'given_first', 'Administrator', 'Administrator', ?, 'admin', 0, 1, 1, ?, ?)"
          ).run(
            DEFAULT_ADMIN_USERNAME,
            hashPassword(DEFAULT_ADMIN_PASSWORD),
            DEFAULT_TIMEZONE,
            utcNowIso()
          );
          seededInitialAdmin = true;
        }
      } else {
        // Security invariant (#709): zero-admin Books databases are valid states at startup
        // (for example after deliberate demotion/deletion or an imported/restored DB).
        // Ordinary startup must NEVER silently promote an existing user to administrator.
        // Deliberate break-glass recovery must use explicit recoverBooksAdministrator().
      }

      const sysRow = db.prepare('SELECT id, first_run_setup_token_hash AS setupTokenHash FROM system_settings WHERE id = 1').get();
      if (!sysRow) {
        const firstAdmin = db
          .prepare(
            "SELECT country, timezone, locale, date_format AS dateFormat, time_format AS timeFormat, default_currency AS defaultCurrency FROM users WHERE role = 'admin' OR admin_role = 'admin' ORDER BY id ASC LIMIT 1"
          )
          .get();
        db.prepare(`
          INSERT INTO system_settings (id, country, timezone, locale, date_format, time_format, default_currency, first_run_setup_token_hash, updated_at)
          VALUES (1, ?, ?, ?, ?, ?, ?, '', ?)
        `).run(
          firstAdmin?.country || 'INTL',
          firstAdmin?.timezone || DEFAULT_TIMEZONE,
          firstAdmin?.locale || 'en-US',
          firstAdmin?.dateFormat || 'YMD',
          firstAdmin?.timeFormat || '24h',
          firstAdmin?.defaultCurrency || 'AUD',
          utcNowIso()
        );
      }

      // If no users exist after initialization, provision a high-entropy one-time setup token hash.
      const finalUserCount = Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count);
      if (finalUserCount === 0 && !seededInitialAdmin) {
        const currentHash = db
          .prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1')
          .get()?.hash;
        const tokenFileEnabled = options.writeSetupTokenFile !== false
          && options.dbPath && options.dbPath !== ':memory:';
        const tokenDir = tokenFileEnabled ? path.dirname(path.resolve(options.dbPath)) : null;
        const tokenPath = tokenDir ? path.join(tokenDir, '.first-run-setup-token') : null;
        const configuredToken = String(options.setupToken || process.env.ENTRY_SETUP_TOKEN || '').trim();

        if (!currentHash) {
          let rawToken;
          if (tokenFileEnabled && fs.existsSync(tokenPath)) {
            rawToken = readFirstRunSetupTokenFile(tokenDir);
            if (configuredToken && configuredToken !== rawToken) {
              throw new Error('An existing first-run setup token file conflicts with ENTRY_SETUP_TOKEN; refusing to replace either token.');
            }
            db._setupTokenFilePath = tokenPath;
          } else {
            rawToken = configuredToken || generateSetupToken();
            if (tokenFileEnabled) {
              db._setupTokenFilePath = writeFirstRunSetupTokenFile(tokenDir, rawToken);
            }
          }
          db.prepare('UPDATE system_settings SET first_run_setup_token_hash = ?, updated_at = ? WHERE id = 1').run(
            hashSetupToken(rawToken),
            utcNowIso()
          );
          pendingSetupToken = rawToken;
        } else if (tokenFileEnabled) {
          if (fs.existsSync(tokenPath)) {
            const existingToken = readFirstRunSetupTokenFile(tokenDir);
            if (!verifySetupTokenHash(existingToken, currentHash)) {
              throw new Error('The first-run setup token file does not match the committed token hash; refusing to replace or invalidate it.');
            }
            if (configuredToken && configuredToken !== existingToken) {
              throw new Error('ENTRY_SETUP_TOKEN conflicts with the existing valid first-run setup token; refusing to replace either token.');
            }
            db._setupTokenFilePath = tokenPath;
          } else {
            if (!configuredToken) {
              throw new Error('First-run setup token hash exists but its token file is missing. Set ENTRY_SETUP_TOKEN to the original token that matches the stored hash; the existing hash will not be rotated.');
            }
            if (!verifySetupTokenHash(configuredToken, currentHash)) {
              throw new Error('ENTRY_SETUP_TOKEN does not match the committed first-run setup token hash; refusing to replace or invalidate the existing token.');
            }
            db._setupTokenFilePath = writeFirstRunSetupTokenFile(tokenDir, configuredToken);
          }
        }
      } else {
        const currentHash = db
          .prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1')
          .get()?.hash;
        const tokenFileEnabled = options.writeSetupTokenFile !== false
          && options.dbPath && options.dbPath !== ':memory:';
        const tokenDir = tokenFileEnabled ? path.dirname(path.resolve(options.dbPath)) : null;
        const tokenPath = tokenDir ? path.join(tokenDir, '.first-run-setup-token') : null;

        if (currentHash && tokenFileEnabled) {
          db._setupTokenFilePath = tokenPath;
          try {
            retireFirstRunSetupTokenFile(tokenPath, currentHash);
            db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '', updated_at = ? WHERE id = 1")
              .run(utcNowIso());
            db._setupTokenFilePath = null;
          } catch (error) {
            warnPendingSetupTokenRetirement(tokenPath, error);
          }
        } else {
          if (currentHash) {
            // Staged/clone/migration database opens intentionally do not touch the live token file.
            db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '', updated_at = ? WHERE id = 1")
              .run(utcNowIso());
          }
          if (tokenFileEnabled && !currentHash) {
            try {
              fs.lstatSync(tokenPath);
              console.warn(
                '[Books setup] A first-run setup-token file remains after administrator setup, but its cleanup hash is unavailable. The file was preserved for operator review.',
                { path: tokenPath, code: 'SETUP_TOKEN_CLEANUP_HASH_MISSING' },
              );
            } catch (error) {
              if (error?.code !== 'ENOENT') {
                console.warn(
                  '[Books setup] Could not inspect the possible stale first-run setup-token path.',
                  { path: tokenPath, code: error?.code || 'SETUP_TOKEN_CLEANUP_INSPECTION_FAILED' },
                );
              }
            }
          }
        }
      }
    };

    timing.measure('authSetupTransactionMs', () => runInTransaction(db, runAuthSetup));

    if (pendingSetupToken) {
      db._initialSetupToken = pendingSetupToken;
    }
    return pendingSetupToken;
  } finally {
    timing.emit();
  }
}

/**
 * Explicit, operator-controlled, transactionally audited Books administrator
 * recovery (#709). Grants `admin_role = 'admin'` without overwriting the
 * target user's operational `role` and records a durable `audit_logs` entry
 * in the same SQLite transaction.
 */
export function recoverBooksAdministrator(db, {
  targetUsername,
  operatorActor,
  reason,
  allowWhenAdminExists = false,
} = {}) {
  const fail = (code, message, status = 409) => {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    throw error;
  };
  if (!db || typeof db.prepare !== 'function') {
    fail('BOOKS_RECOVERY_INVALID_INPUT', 'A Books SQLite database handle is required.', 400);
  }
  const cleanUsername = String(targetUsername ?? '').trim();
  const cleanOperator = String(operatorActor ?? '').trim();
  const cleanReason = String(reason ?? '').trim();
  if (!cleanUsername || cleanUsername.length > 160 ||
      !cleanOperator || cleanOperator.length > 120 ||
      !cleanReason || cleanReason.length > 500) {
    fail(
      'BOOKS_RECOVERY_INVALID_INPUT',
      'targetUsername, operatorActor, and reason (1..500 chars) are all required for administrator recovery.',
      400,
    );
  }

  return withTransaction(db, () => {
    if (!allowWhenAdminExists) {
      const activeAdminCount = Number(
        db.prepare("SELECT COUNT(*) AS count FROM users WHERE is_disabled = 0 AND (role = 'admin' OR admin_role = 'admin')").get().count
      );
      if (activeAdminCount > 0) {
        fail(
          'BOOKS_ADMIN_ALREADY_EXISTS',
          'An active Books administrator already exists; pass allowWhenAdminExists explicitly to override.',
          409,
        );
      }
    }

    const target = db.prepare(
      'SELECT id, username, role, admin_role AS adminRole, is_disabled AS isDisabled FROM users WHERE username = ? COLLATE NOCASE'
    ).get(cleanUsername);
    if (!target) {
      fail('BOOKS_RECOVERY_TARGET_NOT_FOUND', `Target Books user "${cleanUsername}" was not found.`, 404);
    }
    if (Number(target.isDisabled) !== 0) {
      fail('BOOKS_RECOVERY_TARGET_DISABLED', `Target Books user "${target.username}" is disabled and cannot be recovered as administrator.`, 409);
    }
    if (target.role === 'admin' || target.adminRole === 'admin') {
      fail('BOOKS_RECOVERY_TARGET_ALREADY_ADMIN', `Target Books user "${target.username}" already holds administrator privileges.`, 409);
    }

    const recordedAt = utcNowIso();
    db.prepare("UPDATE users SET admin_role = 'admin' WHERE id = ?").run(target.id);
    const auditInfo = db.prepare(`
      INSERT INTO audit_logs (
        actor_user_id, actor_username, actor_duty, actor_role, actor_timezone, actor_tz_name,
        action, target_type, target_id, target_label, details_json, created_at_local, created_at
      ) VALUES (NULL, ?, 'admin', 'operator_recovery', 'UTC', 'UTC', 'books.admin.recover', 'user', ?, ?, ?, ?, ?)
    `).run(
      cleanOperator,
      String(target.id),
      target.username,
      JSON.stringify({
        previousRole: target.role,
        previousAdminRole: target.adminRole ?? null,
        nextAdminRole: 'admin',
        reason: cleanReason,
        operatorActor: cleanOperator,
        recoveryChannel: 'explicit_operator_recovery',
      }),
      recordedAt,
      recordedAt,
    );

    return {
      recovered: true,
      targetUserId: Number(target.id),
      targetUsername: target.username,
      previousRole: target.role,
      previousAdminRole: target.adminRole ?? null,
      nextAdminRole: 'admin',
      auditLogId: Number(auditInfo.lastInsertRowid),
      recordedAt,
    };
  });
}

function ensurePhase6FiscalPeriodsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fiscal_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      fiscal_year INTEGER NOT NULL CHECK (fiscal_year BETWEEN 1990 AND 2099),
      period_number INTEGER NOT NULL CHECK (period_number BETWEEN 1 AND 12),
      label TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed')),
      closed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_by_username TEXT NOT NULL DEFAULT '',
      closed_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      UNIQUE (ledger_id, fiscal_year, period_number)
    );

    CREATE TABLE IF NOT EXISTS closing_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_id INTEGER NOT NULL REFERENCES fiscal_periods(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      action_link TEXT NOT NULL DEFAULT '',
      owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      relative_due_day INTEGER NOT NULL DEFAULT 1,
      depends_on_task_id INTEGER REFERENCES closing_tasks(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'skipped')),
      completed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      completed_by_username TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_fiscal_periods_ledger_year
      ON fiscal_periods(ledger_id, fiscal_year, period_number);

    CREATE INDEX IF NOT EXISTS idx_fiscal_periods_ledger_dates
      ON fiscal_periods(ledger_id, start_date, end_date);

    CREATE INDEX IF NOT EXISTS idx_closing_tasks_period
      ON closing_tasks(period_id, sort_order, id);
  `);
}

function ensurePhase7FixedAssetsAndSchedulesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fixed_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      asset_code TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      asset_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      accum_depr_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
      depr_expense_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
      purchase_date TEXT NOT NULL,
      cost_cents INTEGER NOT NULL CHECK (cost_cents > 0),
      salvage_value_cents INTEGER NOT NULL DEFAULT 0 CHECK (salvage_value_cents >= 0),
      useful_life_months INTEGER NOT NULL DEFAULT 0 CHECK (useful_life_months >= 0),
      method TEXT NOT NULL DEFAULT 'straight_line' CHECK (method IN ('straight_line')),
      is_land INTEGER NOT NULL DEFAULT 0 CHECK (is_land IN (0, 1)),
      accumulated_depreciation_cents INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_depreciation_cents >= 0),
      last_depreciated_month TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fully_depreciated', 'disposed')),
      disposal_date TEXT,
      disposal_proceeds_cents INTEGER,
      disposal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      disposal_gain_loss_cents INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fixed_asset_depreciation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL REFERENCES fixed_assets(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      period_month TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL,
      UNIQUE (asset_id, period_month)
    );

    CREATE TABLE IF NOT EXISTS amortization_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      schedule_type TEXT NOT NULL CHECK (schedule_type IN ('prepaid_expense', 'deferred_revenue')),
      balance_sheet_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      income_statement_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      start_date TEXT NOT NULL,
      total_amount_cents INTEGER NOT NULL CHECK (total_amount_cents > 0),
      total_months INTEGER NOT NULL CHECK (total_months >= 1),
      recognized_cents INTEGER NOT NULL DEFAULT 0 CHECK (recognized_cents >= 0),
      months_recognized INTEGER NOT NULL DEFAULT 0 CHECK (months_recognized >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
      notes TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS amortization_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER NOT NULL REFERENCES amortization_schedules(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      period_month TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL,
      UNIQUE (schedule_id, period_month)
    );

    CREATE INDEX IF NOT EXISTS idx_fixed_assets_ledger
      ON fixed_assets(ledger_id, status, id);

    CREATE INDEX IF NOT EXISTS idx_fixed_asset_runs_ledger
      ON fixed_asset_depreciation_runs(ledger_id, period_month);

    CREATE INDEX IF NOT EXISTS idx_amortization_schedules_ledger
      ON amortization_schedules(ledger_id, status, id);

    CREATE INDEX IF NOT EXISTS idx_amortization_runs_ledger
      ON amortization_runs(ledger_id, period_month);
  `);
}

function ensurePhase8ContactsAndAPSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      contact_type TEXT NOT NULL DEFAULT 'vendor' CHECK (contact_type IN ('vendor', 'customer', 'both')),
      name TEXT NOT NULL COLLATE NOCASE,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
      tax_id TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, name)
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      po_number TEXT NOT NULL,
      vendor_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      po_date TEXT NOT NULL,
      expected_date TEXT,
      description TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      lines_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('draft', 'open', 'billed', 'cancelled')),
      converted_bill_id INTEGER,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      vendor_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      ap_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      bill_number TEXT NOT NULL DEFAULT '',
      bill_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'void')),
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      po_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bill_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bill_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      vendor_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      payment_date TEXT NOT NULL,
      payment_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
      reference_number TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      notes TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bill_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES bill_payments(id) ON DELETE CASCADE,
      bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
    );

    CREATE INDEX IF NOT EXISTS idx_contacts_ledger_type
      ON contacts(ledger_id, contact_type, is_active);

    CREATE INDEX IF NOT EXISTS idx_purchase_orders_ledger
      ON purchase_orders(ledger_id, status, id);

    CREATE INDEX IF NOT EXISTS idx_bills_ledger_status
      ON bills(ledger_id, status, due_date);

    CREATE INDEX IF NOT EXISTS idx_bill_lines_bill
      ON bill_lines(bill_id);

    CREATE INDEX IF NOT EXISTS idx_bill_payments_ledger
      ON bill_payments(ledger_id, payment_date, id);

    CREATE INDEX IF NOT EXISTS idx_bill_payment_allocs_bill
      ON bill_payment_allocations(bill_id);
  `);

  const jlCols = db.prepare('PRAGMA table_info(journal_lines)').all();
  const jlNames = new Set(jlCols.map((c) => c.name));
  if (!jlNames.has('contact_id')) {
    db.exec('ALTER TABLE journal_lines ADD COLUMN contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_journal_lines_contact ON journal_lines(contact_id);');
}

function ensurePhase9ReceivablesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      ar_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      invoice_number TEXT NOT NULL DEFAULT '',
      invoice_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
      credited_cents INTEGER NOT NULL DEFAULT 0 CHECK (credited_cents >= 0),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'void')),
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      payment_date TEXT NOT NULL,
      deposit_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
      reference_number TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      notes TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES invoice_payments(id) ON DELETE CASCADE,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
    );

    CREATE TABLE IF NOT EXISTS credit_memos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      ar_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      returns_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      memo_number TEXT NOT NULL DEFAULT '',
      memo_date TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_ledger_status
      ON invoices(ledger_id, status, due_date);

    CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice
      ON invoice_lines(invoice_id);

    CREATE INDEX IF NOT EXISTS idx_invoice_payments_ledger
      ON invoice_payments(ledger_id, payment_date, id);

    CREATE INDEX IF NOT EXISTS idx_invoice_payment_allocs_inv
      ON invoice_payment_allocations(invoice_id);

    CREATE INDEX IF NOT EXISTS idx_credit_memos_ledger
      ON credit_memos(ledger_id, memo_date, id);
  `);
}

export function ensurePhase10EnterpriseModulesSchema(db) {
  // Group the multi-table DDL into one atomic write instead of autocommitting each statement.
  return runInTransaction(db, () => {
    const ledgerCols = new Set(db.prepare('PRAGMA table_info(ledgers)').all().map((c) => c.name));
    if (!ledgerCols.has('approval_enabled')) {
      db.exec('ALTER TABLE ledgers ADD COLUMN approval_enabled INTEGER NOT NULL DEFAULT 0;');
    }
    if (!ledgerCols.has('approval_threshold_cents')) {
      db.exec('ALTER TABLE ledgers ADD COLUMN approval_threshold_cents INTEGER NOT NULL DEFAULT 0;');
    }
    if (!ledgerCols.has('enable_inventory')) {
      db.exec('ALTER TABLE ledgers ADD COLUMN enable_inventory INTEGER NOT NULL DEFAULT 0;');
    }
    if (!ledgerCols.has('enable_payroll')) {
      db.exec('ALTER TABLE ledgers ADD COLUMN enable_payroll INTEGER NOT NULL DEFAULT 0;');
    }

    for (const tbl of ['journal_entries', 'purchase_orders', 'bill_payments', 'credit_memos']) {
      const cols = new Set(db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name));
      if (!cols.has('approval_status')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'posted';`);
      }
      if (!cols.has('approved_by_user_id')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN approved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;`);
      }
      if (!cols.has('approved_by_username')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN approved_by_username TEXT NOT NULL DEFAULT '';`);
      }
      if (!cols.has('approved_at')) {
        db.exec(`ALTER TABLE ${tbl} ADD COLUMN approved_at TEXT;`);
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS approval_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('journal_entry', 'purchase_order', 'bill_payment', 'credit_memo')),
        entity_id INTEGER,
        amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('draft', 'pending_approval', 'posted', 'rejected')),
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_by_username TEXT NOT NULL DEFAULT '',
        approved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        approved_by_username TEXT NOT NULL DEFAULT '',
        approved_at TEXT,
        rejection_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        CHECK (created_by_user_id IS NULL OR approved_by_user_id IS NULL OR created_by_user_id != approved_by_user_id)
      );

      CREATE TABLE IF NOT EXISTS inventory_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        sku TEXT NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL,
        costing_method TEXT NOT NULL DEFAULT 'weighted_average' CHECK (costing_method IN ('weighted_average', 'fifo')),
        inventory_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        cogs_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        shrinkage_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
        quantity_on_hand REAL NOT NULL DEFAULT 0,
        total_value_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_value_cents >= 0),
        unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
        fifo_layers_json TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL,
        UNIQUE (ledger_id, sku)
      );

      CREATE TABLE IF NOT EXISTS inventory_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'count_adjustment')),
        movement_date TEXT NOT NULL,
        quantity_delta REAL NOT NULL,
        unit_cost_cents INTEGER NOT NULL DEFAULT 0,
        total_cost_cents INTEGER NOT NULL DEFAULT 0,
        journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_by_username TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payroll_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        pay_period_start TEXT NOT NULL,
        pay_period_end TEXT NOT NULL,
        pay_date TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        total_gross_cents INTEGER NOT NULL CHECK (total_gross_cents > 0),
        total_employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_employer_tax_cents >= 0),
        total_tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_tax_withheld_cents >= 0),
        total_super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_super_benefit_cents >= 0),
        total_net_pay_cents INTEGER NOT NULL CHECK (total_net_pay_cents >= 0),
        cash_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        wages_expense_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
        payroll_tax_expense_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
        tax_payable_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
        super_payable_account_id INTEGER REFERENCES accounts(id) ON DELETE RESTRICT,
        journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_by_username TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
        currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1))
      );

      CREATE TABLE IF NOT EXISTS payroll_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
        employee_name TEXT NOT NULL,
        gross_cents INTEGER NOT NULL CHECK (gross_cents > 0),
        employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (employer_tax_cents >= 0),
        tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_withheld_cents >= 0),
        super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (super_benefit_cents >= 0),
        net_pay_cents INTEGER NOT NULL CHECK (net_pay_cents >= 0)
      );

      CREATE INDEX IF NOT EXISTS idx_approval_requests_ledger
        ON approval_requests(ledger_id, status, id);

      CREATE INDEX IF NOT EXISTS idx_inventory_items_ledger
        ON inventory_items(ledger_id, is_active, sku);

      CREATE INDEX IF NOT EXISTS idx_inventory_movements_item
        ON inventory_movements(item_id, movement_date, id);

      CREATE INDEX IF NOT EXISTS idx_payroll_runs_ledger
        ON payroll_runs(ledger_id, pay_date, id);
    `);
    const payrollRunCols = new Set(db.prepare('PRAGMA table_info(payroll_runs)').all().map((column) => column.name));
    if (!payrollRunCols.has('currency')) db.exec("ALTER TABLE payroll_runs ADD COLUMN currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'));");
    if (!payrollRunCols.has('currency_verified')) db.exec('ALTER TABLE payroll_runs ADD COLUMN currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1));');
    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_legacy_payroll_runs_currency_immutable_update
      BEFORE UPDATE OF currency, currency_verified ON payroll_runs
      BEGIN SELECT RAISE(ABORT, 'Payroll run currency is immutable; historical currency cannot be promoted or relabelled.'); END;`);
  });
}

export function ensureEnterpriseModuleSchemas(db) {
  // Keep the dependent Phase 7-10 DDL atomic and avoid per-statement autocommits.
  return runInTransaction(db, () => {
    ensurePhase7FixedAssetsAndSchedulesSchema(db);
    ensurePhase8ContactsAndAPSchema(db);
    ensurePhase9ReceivablesSchema(db);
    ensurePhase10EnterpriseModulesSchema(db);
  });
}

function hasLegacyJournalEntriesRebuild(db) {
  const tableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'journal_entries'")
    .get();
  if (!tableRow?.sql) return false;
  const colNames = new Set(db.prepare('PRAGMA table_info(journal_entries)').all().map((c) => c.name));
  const hasReversal =
    tableRow.sql.includes("'reversal'") &&
    tableRow.sql.includes("'closing'") &&
    colNames.has('reverses_entry_id') &&
    colNames.has('voided_by_entry_id') &&
    colNames.has('void_reason');
  const hasPhase5 =
    tableRow.sql.includes("'adjusting'") &&
    colNames.has('adjusting_category') &&
    colNames.has('auto_reverse') &&
    colNames.has('reverse_date') &&
    colNames.has('auto_reversed_by_entry_id');
  return !hasReversal || !hasPhase5;
}

export function ensureBooksCoreSchema(db, options = {}) {
  const {
    dbPath = ':memory:',
    attachmentsDir = db.attachmentsDir || DEFAULT_ATTACHMENTS_DIR,
    existingAccountsTable = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'accounts'").get()
    ),
    bookkeepingSystemIdentity = null,
  } = options;

  // Legacy pre-v6 tables that require table rebuilds toggle PRAGMA foreign_keys = OFF,
  // which SQLite only honors outside an active transaction. Run those legacy rebuilds
  // before entering the batched schema transaction so fresh and modern databases pay
  // only a single atomic commit while legacy upgrades preserve FK-safe rebuild semantics.
  if (existingAccountsTable && !db.isTransaction) {
    if (hasLegacyUsersTableRebuild(db)) {
      prepareLegacyUsersSchema(db);
    }
    if (hasLegacyJournalEntriesRebuild(db)) {
      ensureJournalEntryUserColumns(db);
      ensureJournalEntryReversalSchema(db);
      ensurePhase5JournalAndRecurringSchema(db);
    }
  }

  runInTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS books_system_currency_anchor (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        system_slug TEXT NOT NULL DEFAULT '',
        erp_guid TEXT NOT NULL DEFAULT '',
        path_generation_id TEXT NOT NULL DEFAULT '',
        functional_currency TEXT NULL CHECK (
          functional_currency IS NULL OR (
            length(functional_currency) = 3
            AND functional_currency = upper(functional_currency)
            AND functional_currency NOT GLOB '*[^A-Z]*'
          )
        ),
        provisioning_state TEXT NOT NULL CHECK (
          provisioning_state IN ('UNBOUND', 'PROVISIONING', 'ACTIVE', 'MANUAL_REPAIR')
        ),
        first_ledger_created INTEGER NOT NULL DEFAULT 0 CHECK (first_ledger_created IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const existingCurrencyAnchor = db.prepare(
      'SELECT id FROM books_system_currency_anchor WHERE id = 1'
    ).get();
    if (!existingCurrencyAnchor) {
      const now = utcNowIso();
      let anchor;
      if (bookkeepingSystemIdentity) {
        const systemSlug = String(bookkeepingSystemIdentity.systemSlug || '').trim();
        const erpGuid = String(bookkeepingSystemIdentity.erpGuid || '').trim().toLowerCase();
        const pathGenerationId = String(bookkeepingSystemIdentity.pathGenerationId || '').trim().toLowerCase();
        const functionalCurrency = String(bookkeepingSystemIdentity.functionalCurrency || '').trim().toUpperCase();
        if (!systemSlug || !/^[0-9a-f-]{36}$/.test(erpGuid) ||
            !/^[0-9a-f-]{36}$/.test(pathGenerationId) || !/^[A-Z]{3}$/.test(functionalCurrency)) {
          throw new Error('A complete Catalog system identity and functional currency are required to bind a new Books database.');
        }
        anchor = {
          systemSlug, erpGuid, pathGenerationId, functionalCurrency, provisioningState: 'PROVISIONING',
        };
      } else if (!existingAccountsTable) {
        anchor = {
          systemSlug: '', erpGuid: '', pathGenerationId: '',
          functionalCurrency: DEFAULT_CURRENCY, provisioningState: 'ACTIVE',
        };
      } else {
        // Existing Books files are not assigned a currency from a setting or
        // current default. They remain unbound until a governed system bind.
        anchor = {
          systemSlug: '', erpGuid: '', pathGenerationId: '',
          functionalCurrency: null, provisioningState: 'UNBOUND',
        };
      }
      db.prepare(`
        INSERT INTO books_system_currency_anchor (
          id, system_slug, erp_guid, path_generation_id, functional_currency,
          provisioning_state, first_ledger_created, created_at, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        anchor.systemSlug, anchor.erpGuid, anchor.pathGenerationId,
        anchor.functionalCurrency, anchor.provisioningState, now, now
      );
    }

    if (!existingAccountsTable) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ledgers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          currency TEXT NOT NULL DEFAULT 'AUD',
          fiscal_year_start_month INTEGER NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
          fiscal_year_start TEXT NOT NULL DEFAULT '',
          fiscal_year_end TEXT NOT NULL DEFAULT '',
          accounting_method TEXT NOT NULL DEFAULT 'accrual' CHECK (accounting_method IN ('accrual', 'cash')),
          description TEXT NOT NULL DEFAULT '',
          lock_through_date TEXT NOT NULL DEFAULT '',
          is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
          parent_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
          subtype TEXT NOT NULL DEFAULT '',
          is_contra INTEGER NOT NULL DEFAULT 0 CHECK (is_contra IN (0, 1)),
          normal_balance TEXT NOT NULL DEFAULT '' CHECK (normal_balance IN ('', 'debit', 'credit')),
          cash_flow_bucket TEXT NOT NULL DEFAULT '' CHECK (cash_flow_bucket IN ('', 'cash', 'operating', 'investing', 'financing', 'none')),
          is_non_cash INTEGER NOT NULL DEFAULT 0 CHECK (is_non_cash IN (0, 1)),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          is_control_account INTEGER NOT NULL DEFAULT 0 CHECK (is_control_account IN (0, 1)),
          owner_module_key TEXT DEFAULT NULL,
          owner_module_guid TEXT DEFAULT NULL,
          allow_manual_override INTEGER NOT NULL DEFAULT 1 CHECK (allow_manual_override IN (0, 1)),
          is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
          access_tier TEXT NOT NULL DEFAULT 'general' CHECK (access_tier IN ('general', 'payroll', 'banking', 'executive')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (ledger_id, code)
        );

        CREATE TABLE IF NOT EXISTS journal_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
          entry_date TEXT NOT NULL,
          description TEXT NOT NULL,
          entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard', 'adjusting', 'reversal', 'closing')),
          adjusting_category TEXT NOT NULL DEFAULT '',
          auto_reverse INTEGER NOT NULL DEFAULT 0 CHECK (auto_reverse IN (0, 1)),
          reverse_date TEXT NOT NULL DEFAULT '',
          auto_reversed_by_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
          merchant TEXT NOT NULL DEFAULT '',
          receipt_number TEXT NOT NULL DEFAULT '',
          reverses_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
          voided_by_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE SET NULL,
          void_reason TEXT NOT NULL DEFAULT '',
          source_channel TEXT NOT NULL DEFAULT 'MANUAL_UI',
          source_module_key TEXT DEFAULT NULL,
          source_module_guid TEXT DEFAULT NULL,
          override_category TEXT DEFAULT NULL,
          override_reason TEXT DEFAULT NULL,
          override_authorized_by TEXT DEFAULT NULL,
          override_authorized_at TEXT DEFAULT NULL,
          created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_by_username TEXT NOT NULL DEFAULT '',
          created_by_timezone TEXT NOT NULL DEFAULT 'UTC',
          created_by_tz_name TEXT NOT NULL DEFAULT '',
          created_at_local TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS journal_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
          account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
          debit_cents INTEGER NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
          credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
          memo TEXT NOT NULL DEFAULT '',
          department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
          is_reconciled INTEGER NOT NULL DEFAULT 0 CHECK (is_reconciled IN (0, 1)),
          reconciliation_id INTEGER REFERENCES bank_reconciliations(id) ON DELETE SET NULL,
          tx_currency TEXT DEFAULT NULL,
          tx_amount_cents INTEGER DEFAULT NULL,
          fx_rate REAL DEFAULT NULL,
          fx_rate_date TEXT DEFAULT NULL,
          fx_rate_source TEXT DEFAULT NULL,
          fx_rounding_cents INTEGER DEFAULT NULL,
          tax_code_id INTEGER REFERENCES tax_codes(id) ON DELETE SET NULL,
          merchant_name TEXT DEFAULT NULL,
          merchant_category TEXT DEFAULT NULL,
          receipt_ref TEXT DEFAULT NULL,
          is_tax_deductible INTEGER DEFAULT NULL CHECK (is_tax_deductible IN (0, 1)),
          gift_receipt_ref TEXT DEFAULT NULL,
          gift_notes TEXT DEFAULT NULL,
          tax_rate_bps INTEGER NOT NULL DEFAULT 0,
          tax_code_version_id INTEGER,
          tax_applies_to TEXT,
          tax_is_recoverable INTEGER,
          tax_report_category TEXT,
          net_amount_cents INTEGER NOT NULL DEFAULT 0,
          tax_amount_cents INTEGER NOT NULL DEFAULT 0,
          CHECK (
            (debit_cents > 0 AND credit_cents = 0) OR
            (credit_cents > 0 AND debit_cents = 0)
          )
        );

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
        CREATE INDEX IF NOT EXISTS idx_posting_rules_lookup
          ON posting_rules(ledger_id, is_active, event_type, module_key);

        CREATE INDEX IF NOT EXISTS idx_accounts_control
          ON accounts(ledger_id, is_control_account, owner_module_key);
        CREATE INDEX IF NOT EXISTS idx_journal_entries_source
          ON journal_entries(ledger_id, source_channel, source_module_key);
        CREATE INDEX IF NOT EXISTS idx_journal_entries_override
          ON journal_entries(ledger_id, override_category);

        CREATE TRIGGER IF NOT EXISTS trg_accounts_control_owner_insert
        BEFORE INSERT ON accounts
        WHEN NEW.is_control_account = 1 AND (NEW.owner_module_key IS NULL OR TRIM(NEW.owner_module_key) = '')
        BEGIN
          SELECT RAISE(ABORT, 'Control accounts must specify a non-empty owner_module_key.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_accounts_control_owner_update
        BEFORE UPDATE ON accounts
        WHEN NEW.is_control_account = 1 AND (NEW.owner_module_key IS NULL OR TRIM(NEW.owner_module_key) = '')
        BEGIN
          SELECT RAISE(ABORT, 'Control accounts must specify a non-empty owner_module_key.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_immutable_core
        BEFORE UPDATE ON journal_entries
        WHEN OLD.entry_date != NEW.entry_date
          OR OLD.description != NEW.description
          OR OLD.entry_type != NEW.entry_type
          OR OLD.ledger_id != NEW.ledger_id
        BEGIN
          SELECT RAISE(ABORT, 'Posted journal entry core fields (date, description, type, ledger) are immutable.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_journal_lines_immutable_core
        BEFORE UPDATE ON journal_lines
        WHEN OLD.entry_id != NEW.entry_id
          OR OLD.account_id != NEW.account_id
          OR OLD.debit_cents != NEW.debit_cents
          OR OLD.credit_cents != NEW.credit_cents
        BEGIN
          SELECT RAISE(ABORT, 'Posted journal lines (entry, account, debit, credit) are immutable.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_journal_lines_same_ledger
        BEFORE INSERT ON journal_lines
        WHEN NOT EXISTS (
          SELECT 1
          FROM journal_entries je
          JOIN accounts a ON a.id = NEW.account_id
          WHERE je.id = NEW.entry_id AND je.ledger_id = a.ledger_id
        )
        BEGIN
          SELECT RAISE(ABORT, 'JOURNAL_LINE_LEDGER_MISMATCH: journal line account must belong to the same ledger as its journal entry.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_delete
        BEFORE DELETE ON journal_entries
        BEGIN
          SELECT RAISE(ABORT, 'POSTED_JOURNAL_DELETE_FORBIDDEN: posted journal entries cannot be deleted; use a reversing journal.');
        END;
        CREATE TRIGGER IF NOT EXISTS trg_journal_lines_no_delete
        BEFORE DELETE ON journal_lines
        BEGIN
          SELECT RAISE(ABORT, 'POSTED_JOURNAL_DELETE_FORBIDDEN: posted journal lines cannot be deleted; use a reversing journal.');
        END;
      `);
      createIndexes(db);
    }

    ensureAuthTables(db, { ...options, dbPath });
    ensureAccountHierarchyColumn(db);
    ensureAccountTaxonomyColumns(db);
    ensureDepartmentsSchema(db);
    ensureReconciliationSchema(db);
    ensureBudgetsSchema(db);
    ensureLedgerMetadataColumns(db);
    ensureJournalEntryUserColumns(db);
    ensureJournalEntryReversalSchema(db);
    ensureFiscalCloseTable(db);
    ensureReceiptItemsTable(db);
    ensurePhase5JournalAndRecurringSchema(db);
    ensurePhase6FiscalPeriodsSchema(db);
    ensureEnterpriseModuleSchemas(db);
    ensureAttachmentsTable(db, attachmentsDir);
    db.exec(`
      CREATE TABLE IF NOT EXISTS tax_settings (
        ledger_id INTEGER PRIMARY KEY REFERENCES ledgers(id) ON DELETE CASCADE,
        is_tax_registered INTEGER NOT NULL DEFAULT 0 CHECK (is_tax_registered IN (0, 1)),
        jurisdiction TEXT NOT NULL DEFAULT 'AU',
        tax_label TEXT NOT NULL DEFAULT 'GST',
        reporting_basis TEXT NOT NULL DEFAULT 'accrual' CHECK (reporting_basis IN ('accrual', 'cash')),
        reporting_frequency TEXT NOT NULL DEFAULT 'quarterly' CHECK (reporting_frequency IN ('monthly', 'quarterly', 'annual')),
        tax_id_number TEXT NOT NULL DEFAULT '',
        default_price_mode TEXT NOT NULL DEFAULT 'inclusive' CHECK (default_price_mode IN ('inclusive', 'exclusive')),
        collected_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
        paid_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS tax_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        code TEXT NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL,
        rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (rate_bps >= 0 AND rate_bps <= 10000),
        applies_to TEXT NOT NULL DEFAULT 'both' CHECK (applies_to IN ('both', 'sales', 'purchases')),
        is_recoverable INTEGER NOT NULL DEFAULT 1 CHECK (is_recoverable IN (0, 1)),
        report_category TEXT NOT NULL DEFAULT 'standard',
        is_default_sales INTEGER NOT NULL DEFAULT 0 CHECK (is_default_sales IN (0, 1)),
        is_default_purchases INTEGER NOT NULL DEFAULT 0 CHECK (is_default_purchases IN (0, 1)),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, code)
      );
      CREATE INDEX IF NOT EXISTS idx_tax_codes_ledger ON tax_codes(ledger_id, is_active);

      CREATE TABLE IF NOT EXISTS tax_code_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        tax_code_id INTEGER NOT NULL REFERENCES tax_codes(id) ON DELETE CASCADE,
        effective_from TEXT NOT NULL,
        rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
        applies_to TEXT NOT NULL CHECK (applies_to IN ('both', 'sales', 'purchases')),
        is_recoverable INTEGER NOT NULL CHECK (is_recoverable IN (0, 1)),
        report_category TEXT NOT NULL,
        is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
        provenance TEXT NOT NULL DEFAULT 'configured',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (tax_code_id, effective_from, provenance)
      );
      CREATE INDEX IF NOT EXISTS idx_tax_code_versions_effective
        ON tax_code_versions(ledger_id, tax_code_id, effective_from DESC);
      CREATE TRIGGER IF NOT EXISTS tax_code_versions_no_update
        BEFORE UPDATE ON tax_code_versions BEGIN
          SELECT RAISE(ABORT, 'Tax-code versions are immutable; append a new effective-dated version.');
        END;
      CREATE TRIGGER IF NOT EXISTS tax_code_versions_no_delete
        BEFORE DELETE ON tax_code_versions
        WHEN EXISTS (SELECT 1 FROM ledgers WHERE id = OLD.ledger_id)
          AND EXISTS (SELECT 1 FROM tax_codes WHERE id = OLD.tax_code_id)
        BEGIN
          SELECT RAISE(ABORT, 'Tax-code versions are immutable and cannot be deleted.');
        END;
    `);
    const jlTaxCols = new Set(db.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
    if (!jlTaxCols.has('tax_code_id')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_code_id INTEGER REFERENCES tax_codes(id) ON DELETE SET NULL;');
    }
    if (!jlTaxCols.has('merchant_name')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN merchant_name TEXT DEFAULT NULL;');
    }
    if (!jlTaxCols.has('merchant_category')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN merchant_category TEXT DEFAULT NULL;');
    }
    if (!jlTaxCols.has('receipt_ref')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN receipt_ref TEXT DEFAULT NULL;');
    }
    if (!jlTaxCols.has('is_tax_deductible')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN is_tax_deductible INTEGER DEFAULT NULL CHECK (is_tax_deductible IN (0, 1));');
    }
    if (!jlTaxCols.has('gift_receipt_ref')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN gift_receipt_ref TEXT DEFAULT NULL;');
    }
    if (!jlTaxCols.has('gift_notes')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN gift_notes TEXT DEFAULT NULL;');
    }
    if (!jlTaxCols.has('tax_rate_bps')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_rate_bps INTEGER NOT NULL DEFAULT 0;');
    }
    if (!jlTaxCols.has('tax_code_version_id')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_code_version_id INTEGER;');
    }
    if (!jlTaxCols.has('tax_applies_to')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_applies_to TEXT;');
    }
    if (!jlTaxCols.has('tax_is_recoverable')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_is_recoverable INTEGER;');
    }
    if (!jlTaxCols.has('tax_report_category')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_report_category TEXT;');
    }
    if (!jlTaxCols.has('net_amount_cents')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN net_amount_cents INTEGER NOT NULL DEFAULT 0;');
    }
    if (!jlTaxCols.has('tax_amount_cents')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN tax_amount_cents INTEGER NOT NULL DEFAULT 0;');
    }
    if (!jlTaxCols.has('source_correlation_ref')) {
      db.exec('ALTER TABLE journal_lines ADD COLUMN source_correlation_ref TEXT DEFAULT NULL;');
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_journal_lines_tax_code ON journal_lines(tax_code_id);
      CREATE TABLE IF NOT EXISTS tutorial_progress (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tutorial_key TEXT NOT NULL DEFAULT 'mazo_resells_y1',
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        current_step_index INTEGER NOT NULL DEFAULT 0,
        completed_steps_json TEXT NOT NULL DEFAULT '[]',
        step_entries_json TEXT NOT NULL DEFAULT '{}',
        passed_quizzes_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (user_id, tutorial_key)
      );
      CREATE INDEX IF NOT EXISTS idx_tutorial_progress_user ON tutorial_progress(user_id, tutorial_key);
    `);

    const ledgerCount = db.prepare('SELECT COUNT(*) AS count FROM ledgers').get();
    if (Number(ledgerCount.count) === 0) {
      const anchor = db.prepare(
        'SELECT functional_currency AS functionalCurrency, provisioning_state AS provisioningState, first_ledger_created AS firstLedgerCreated FROM books_system_currency_anchor WHERE id = 1'
      ).get();
      if (!anchor?.functionalCurrency || !['ACTIVE', 'PROVISIONING'].includes(anchor.provisioningState) ||
        Number(anchor.firstLedgerCreated)) {
        throw new Error('Books database has no verified functional-currency authority; refusing to seed a ledger.');
      }
      const info = db.prepare(
        'INSERT INTO ledgers (name, currency) VALUES (?, ?)'
      ).run(DEFAULT_LEDGER_NAME, anchor.functionalCurrency);
      seedDefaultAccounts(db, Number(info.lastInsertRowid));
      db.prepare(
        'UPDATE books_system_currency_anchor SET first_ledger_created = 1, updated_at = ? WHERE id = 1'
      ).run(utcNowIso());
    }

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_books_ledger_currency_anchor_insert
      BEFORE INSERT ON ledgers
      WHEN NOT EXISTS (
        SELECT 1 FROM books_system_currency_anchor anchor
        WHERE anchor.id = 1
          AND anchor.provisioning_state IN ('PROVISIONING', 'ACTIVE')
          AND anchor.functional_currency = NEW.currency
      )
      BEGIN
        SELECT RAISE(ABORT, 'Ledger currency must match the Bookkeeping System functional currency anchor.');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_books_ledger_currency_anchor_update
      BEFORE UPDATE OF currency ON ledgers
      WHEN NEW.currency IS NOT OLD.currency
      BEGIN
        SELECT RAISE(ABORT, 'Persisted ledger functional currency is immutable.');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_books_currency_anchor_immutable
      BEFORE UPDATE OF functional_currency ON books_system_currency_anchor
      WHEN OLD.first_ledger_created = 1
        AND NEW.functional_currency IS NOT OLD.functional_currency
      BEGIN
        SELECT RAISE(ABORT, 'Bookkeeping System functional currency is locked after its first ledger.');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_books_currency_anchor_identity_immutable
      BEFORE UPDATE OF system_slug, erp_guid, path_generation_id ON books_system_currency_anchor
      WHEN OLD.system_slug <> ''
        AND (
          NEW.system_slug IS NOT OLD.system_slug
          OR NEW.erp_guid IS NOT OLD.erp_guid
          OR NEW.path_generation_id IS NOT OLD.path_generation_id
        )
      BEGIN
        SELECT RAISE(ABORT, 'Books database system identity is immutable once bound.');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_books_currency_anchor_first_ledger_monotonic
      BEFORE UPDATE OF first_ledger_created ON books_system_currency_anchor
      WHEN OLD.first_ledger_created = 1 AND NEW.first_ledger_created <> 1
      BEGIN
        SELECT RAISE(ABORT, 'Books first-ledger state cannot be reversed.');
      END;
    `);

    ensureFxSchema(db);
    ensureLoanAuditSchema(db);
    ensureNovatedLeaseSchema(db);
  });

}

export function resolveBooksSystemCurrency(db, { allowProvisioning = false } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('A Books database is required to resolve its functional currency.');
  }
  const anchor = db.prepare(`
    SELECT system_slug AS systemSlug, erp_guid AS erpGuid,
           path_generation_id AS pathGenerationId,
           functional_currency AS functionalCurrency,
           provisioning_state AS provisioningState,
           first_ledger_created AS firstLedgerCreated
    FROM books_system_currency_anchor
    WHERE id = 1
  `).get();
  const acceptedStates = allowProvisioning ? ['ACTIVE', 'PROVISIONING'] : ['ACTIVE'];
  if (!anchor?.functionalCurrency || !acceptedStates.includes(anchor.provisioningState)) {
    const error = new Error('The Bookkeeping System functional currency is unbound or not active.');
    error.code = 'BOOKS_SYSTEM_CURRENCY_UNAVAILABLE';
    throw error;
  }
  return Object.freeze({
    systemSlug: anchor.systemSlug || null,
    erpGuid: anchor.erpGuid || null,
    pathGenerationId: anchor.pathGenerationId || null,
    currency: anchor.functionalCurrency,
    provisioningState: anchor.provisioningState,
    firstLedgerCreated: Boolean(anchor.firstLedgerCreated),
  });
}

export function rebindBooksSystemCurrencyAnchor(db, {
  systemSlug: rawSystemSlug,
  erpGuid: rawErpGuid,
  pathGenerationId: rawPathGenerationId,
  functionalCurrency: rawCurrency,
} = {}) {
  const systemSlug = String(rawSystemSlug || '').trim().toLowerCase();
  const erpGuid = String(rawErpGuid || '').trim().toLowerCase();
  const pathGenerationId = String(rawPathGenerationId || '').trim().toLowerCase();
  const currency = String(rawCurrency || '').trim().toUpperCase();
  if (!systemSlug || !/^[0-9a-f-]{36}$/.test(erpGuid) ||
      !/^[0-9a-f-]{36}$/.test(pathGenerationId) || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error('A complete target Catalog identity and functional currency are required to rebind a cloned Books database.');
  }

  return runInTransaction(db, () => {
    const anchor = db.prepare(`
      SELECT system_slug AS systemSlug, erp_guid AS erpGuid,
             path_generation_id AS pathGenerationId,
             functional_currency AS functionalCurrency,
             provisioning_state AS provisioningState,
             first_ledger_created AS firstLedgerCreated
      FROM books_system_currency_anchor WHERE id = 1
    `).get();
    if (!anchor?.functionalCurrency || !['ACTIVE', 'PROVISIONING'].includes(anchor.provisioningState)) {
      throw new Error('A cloned Books database without an active, verified source currency anchor cannot be rebound.');
    }
    const ledgerCurrencies = db.prepare(
      'SELECT COUNT(*) AS count, COUNT(DISTINCT currency) AS distinctCurrencies, MIN(currency) AS currency FROM ledgers'
    ).get();
    if (Number(ledgerCurrencies.count) < 1 ||
        Number(ledgerCurrencies.distinctCurrencies) !== 1 ||
        ledgerCurrencies.currency !== anchor.functionalCurrency ||
        anchor.functionalCurrency !== currency) {
      throw new Error('Cloned Books ledger currencies do not agree with the verified source and target functional currency.');
    }

    // This helper is only for a new, unpublished clone/restore target. The
    // copied source identity is replaced without changing currency or ledger
    // history; the target's new Catalog generation becomes the local owner.
    db.exec('DROP TRIGGER IF EXISTS trg_books_currency_anchor_identity_immutable;');
    try {
      const update = db.prepare(`
        UPDATE books_system_currency_anchor
        SET system_slug = ?, erp_guid = ?, path_generation_id = ?,
            provisioning_state = 'PROVISIONING', updated_at = ?
        WHERE id = 1 AND functional_currency = ? AND first_ledger_created = 1
      `).run(systemSlug, erpGuid, pathGenerationId, utcNowIso(), currency);
      if (Number(update.changes) !== 1) {
        throw new Error('Cloned Books system identity could not be rebound to the target Catalog generation.');
      }
    } finally {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_books_currency_anchor_identity_immutable
        BEFORE UPDATE OF system_slug, erp_guid, path_generation_id ON books_system_currency_anchor
        WHEN OLD.system_slug <> ''
          AND (
            NEW.system_slug IS NOT OLD.system_slug
            OR NEW.erp_guid IS NOT OLD.erp_guid
            OR NEW.path_generation_id IS NOT OLD.path_generation_id
          )
        BEGIN
          SELECT RAISE(ABORT, 'Books database system identity is immutable once bound.');
        END;
      `);
    }
    return resolveBooksSystemCurrency(db, { allowProvisioning: true });
  });
}

export function createDatabase(dbPath = DEFAULT_DB_PATH, options = {}) {
  const timing = createSchemaTiming('createDatabase', {
    dbName: 'books',
    dbPathKind: dbPath === ':memory:' ? 'memory' : 'file',
  });
  let attachmentsDir;
  let autoTempAttachmentsDir = null;

  if (options.attachmentsDir) {
    attachmentsDir = path.resolve(options.attachmentsDir);
  } else if (dbPath === ':memory:') {
    autoTempAttachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-attachments-'));
    attachmentsDir = autoTempAttachmentsDir;
  } else {
    attachmentsDir = path.join(path.dirname(path.resolve(dbPath)), 'attachments');
  }

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  fs.mkdirSync(attachmentsDir, { recursive: true });

  const db = timing.measure('databaseOpenMs', () => new DatabaseSync(dbPath));
  db.attachmentsDir = attachmentsDir;
  if (autoTempAttachmentsDir) {
    const origClose = db.close.bind(db);
    db.close = () => {
      try {
        origClose();
      } finally {
        fs.rmSync(autoTempAttachmentsDir, { recursive: true, force: true });
      }
    };
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    // Multiple Books workers may open the same already-initialized database at
    // once. Reissuing journal_mode=WAL is itself a schema-level write and can
    // return SQLITE_BUSY even when the database is already in WAL mode.
    let journalMode = '';
    try {
      journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
    } catch {
      // A concurrent first-time journal-mode transition may briefly hold the
      // schema lock; the guarded transition below rechecks the final mode.
    }
    if (journalMode !== 'wal') {
      try {
        db.exec('PRAGMA journal_mode = WAL;');
      } catch (error) {
        let retryMode = '';
        try {
          retryMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
        } catch {
          // Preserve the original SQLite failure when the mode cannot be read.
        }
        if (retryMode !== 'wal') throw error;
      }
    }
  }

  const existingAccountsTable = timing.measure('accountsTableProbeMs', () => db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'accounts'")
    .get());

  // Capture the actual on-disk alpha database before any ensure-schema helper
  // can make additive changes. The shared runner must not overwrite this copy.
  const startingSchemaVersion = timing.measure('startingSchemaVersionReadMs', () => getSchemaVersion(db));
  if (existingAccountsTable && dbPath !== ':memory:' && startingSchemaVersion < 7) {
    db.exec('PRAGMA wal_checkpoint(FULL);');
    const preUpgradeBackup = `${dbPath}.pre-v7.bak`;
    if (!fs.existsSync(preUpgradeBackup)) {
      fs.copyFileSync(dbPath, preUpgradeBackup);
    }
  }

  if (existingAccountsTable) {
    const columns = db.prepare('PRAGMA table_info(accounts)').all();
    const hasLedgerId = columns.some((c) => c.name === 'ledger_id');
    if (!hasLedgerId) {
      db.close();
      const error = new Error(
        'This legacy single-ledger Books database is no longer upgraded automatically. Back it up, then recreate it using the current Entry version.'
      );
      error.code = 'BOOKS_LEGACY_SINGLE_LEDGER_UNSUPPORTED';
      throw error;
    }
  }

  try {
    timing.measure('coreSchemaAndAuthMs', () => {
      ensureBooksCoreSchema(db, { ...options, dbPath, attachmentsDir, existingAccountsTable: Boolean(existingAccountsTable) });
      ensureAccountAccessTierColumn(db);
    });

    timing.measure('versionedMigrationsMs', () => runMigrations(db, {
      dbName: 'books',
      dbPath,
      appVersion: APP_VERSION,
      minSupported: 0,
      migrations: [{
        version: 6,
        name: 'consolidate_current_books_schema',
        up: (d) => {
          // Existing alpha databases jump directly to the current schema. These
          // helpers are idempotent and retain existing rows and identifiers.
          applyControlAccountMigrationV2(d);
          applyPostingRulesMigrationV3(d);

          const columns = new Set(d.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
          const fxColumns = [
            ['tx_currency', 'TEXT DEFAULT NULL'],
            ['tx_amount_cents', 'INTEGER DEFAULT NULL'],
            ['fx_rate', 'REAL DEFAULT NULL'],
            ['fx_rate_date', 'TEXT DEFAULT NULL'],
            ['fx_rate_source', 'TEXT DEFAULT NULL'],
            ['fx_rounding_cents', 'INTEGER DEFAULT NULL'],
          ];
          for (const [column, definition] of fxColumns) {
            if (!columns.has(column)) {
              d.exec(`ALTER TABLE journal_lines ADD COLUMN ${column} ${definition};`);
            }
          }

          // A legacy tax-code row gets only a current-date baseline. Never invent
          // historic tax policy or overwrite a version already recorded.
          d.prepare(`
            INSERT INTO tax_code_versions (
              ledger_id, tax_code_id, effective_from, rate_bps, applies_to,
              is_recoverable, report_category, is_active, provenance
            )
            SELECT tc.ledger_id, tc.id, date('now'), tc.rate_bps, tc.applies_to,
                   tc.is_recoverable, tc.report_category, tc.is_active, 'legacy_baseline_unknown'
            FROM tax_codes tc
            WHERE NOT EXISTS (
              SELECT 1 FROM tax_code_versions v WHERE v.ledger_id = tc.ledger_id
                AND v.tax_code_id = tc.id
            )
          `).run();
        },
      },
      {
        version: 7,
          name: 'bookkeeping_system_currency_anchor_and_ledger_guards',
          up: (d) => {
            const anchor = d.prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books_system_currency_anchor'"
            ).get();
            const requiredTriggers = [
              'trg_books_ledger_currency_anchor_insert',
              'trg_books_ledger_currency_anchor_update',
              'trg_books_currency_anchor_immutable',
              'trg_books_currency_anchor_identity_immutable',
              'trg_books_currency_anchor_first_ledger_monotonic',
            ];
            if (!anchor || requiredTriggers.some((name) => !d.prepare(
              "SELECT 1 AS present FROM sqlite_master WHERE type = 'trigger' AND name = ?"
            ).get(name))) {
              throw new Error('Books system currency anchor schema is incomplete.');
            }
          },
        },
        {
          version: 8,
          name: 'canonical_control_account_role_assignments',
          up: (d) => {
            d.exec(`
              CREATE TABLE IF NOT EXISTS control_account_role_assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                assignment_ref TEXT NOT NULL UNIQUE,
                ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE RESTRICT,
                role_id TEXT NOT NULL,
                account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
                scope_key TEXT NOT NULL DEFAULT '',
                owner_module_key TEXT NOT NULL,
                owner_module_guid TEXT,
                effective_from TEXT NOT NULL,
                effective_to TEXT,
                status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'DEACTIVATED')),
                created_at TEXT NOT NULL,
                UNIQUE (ledger_id, role_id, scope_key, account_id, effective_from)
              );

              CREATE INDEX IF NOT EXISTS idx_role_assignments_lookup
                ON control_account_role_assignments(ledger_id, role_id, scope_key, status, effective_from);

              CREATE UNIQUE INDEX IF NOT EXISTS idx_role_assignments_active_account
                ON control_account_role_assignments(ledger_id, role_id, scope_key, account_id)
                WHERE status = 'ACTIVE';

              CREATE TRIGGER IF NOT EXISTS trg_role_assignments_same_ledger_insert
                BEFORE INSERT ON control_account_role_assignments
                BEGIN
                  SELECT CASE
                    WHEN (SELECT ledger_id FROM accounts WHERE id = NEW.account_id) IS NULL
                      OR (SELECT ledger_id FROM accounts WHERE id = NEW.account_id) != NEW.ledger_id
                    THEN RAISE(ABORT, 'Role assignment account must belong to the same ledger.')
                  END;
                END;

              CREATE TRIGGER IF NOT EXISTS trg_role_assignments_immutable_core
                BEFORE UPDATE OF assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, effective_from, created_at
                ON control_account_role_assignments
                BEGIN
                  SELECT RAISE(ABORT, 'Canonical control-account role assignment core fields are immutable.');
                END;

              CREATE TRIGGER IF NOT EXISTS trg_role_assignments_no_delete
                BEFORE DELETE ON control_account_role_assignments
                BEGIN
                  SELECT RAISE(ABORT, 'Canonical control-account role assignment history cannot be deleted.');
                END;
            `);
          },
        },
        {
          version: 9,
          name: 'books_governance_audit_outbox',
          up: (d) => {
            d.exec(`
              CREATE TABLE IF NOT EXISTS books_governance_audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_event_id TEXT NOT NULL UNIQUE,
                schema_version INTEGER NOT NULL CHECK (schema_version = 2),
                target_kind TEXT NOT NULL CHECK (target_kind IN ('ACCOUNT_CONTROL_CONFIGURATION', 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT')),
                event_type TEXT NOT NULL,
                ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE RESTRICT,
                account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
                payload_hash TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                occurred_at TEXT NOT NULL,
                created_at TEXT NOT NULL
              );

              CREATE TRIGGER IF NOT EXISTS trg_books_gov_audit_events_immutable
                BEFORE UPDATE ON books_governance_audit_events
                BEGIN
                  SELECT RAISE(ABORT, 'Books governance audit events are immutable.');
                END;

              CREATE TRIGGER IF NOT EXISTS trg_books_gov_audit_events_no_delete
                BEFORE DELETE ON books_governance_audit_events
                BEGIN
                  SELECT RAISE(ABORT, 'Books governance audit events cannot be deleted.');
                END;

              CREATE TABLE IF NOT EXISTS books_governance_audit_outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_event_id TEXT NOT NULL UNIQUE REFERENCES books_governance_audit_events(source_event_id) ON DELETE RESTRICT,
                idempotency_key TEXT NOT NULL UNIQUE,
                event_type TEXT NOT NULL,
                ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE RESTRICT,
                aggregate_id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'posted', 'dead_letter')),
                attempts INTEGER NOT NULL DEFAULT 0,
                next_retry_at TEXT,
                lease_token TEXT,
                lease_expires_at TEXT,
                request_id TEXT,
                response_json TEXT,
                erp_receipt_ref TEXT,
                erp_audit_log_id INTEGER,
                last_error TEXT NOT NULL DEFAULT '',
                replay_count INTEGER NOT NULL DEFAULT 0,
                posted_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
              );

              CREATE INDEX IF NOT EXISTS idx_books_gov_audit_outbox_status
                ON books_governance_audit_outbox(status, next_retry_at, id);

              CREATE INDEX IF NOT EXISTS idx_books_gov_audit_outbox_aggregate
                ON books_governance_audit_outbox(aggregate_id, id);

              CREATE TRIGGER IF NOT EXISTS trg_books_gov_audit_outbox_immutable_core
                BEFORE UPDATE OF source_event_id, idempotency_key, event_type, ledger_id, aggregate_id, payload_json, created_at
                ON books_governance_audit_outbox
                BEGIN
                  SELECT RAISE(ABORT, 'Books governance audit outbox core fields are immutable.');
                END;

              CREATE TRIGGER IF NOT EXISTS trg_books_gov_audit_outbox_no_delete
                BEFORE DELETE ON books_governance_audit_outbox
                BEGIN
                  SELECT RAISE(ABORT, 'Books governance audit outbox rows cannot be deleted.');
                END;
            `);
          },
        },
      {
        version: 10,
        name: 'accounting_command_log_schema',
        up: (d) => {
          d.exec(`
            CREATE TABLE IF NOT EXISTS accounting_command_log (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
              command_type TEXT NOT NULL,
              correlation_id TEXT NOT NULL DEFAULT '',
              source_system TEXT NOT NULL DEFAULT '',
              external_reference TEXT NOT NULL DEFAULT '',
              resource_type TEXT NOT NULL DEFAULT '',
              resource_id INTEGER,
              journal_entry_id INTEGER,
              actor_username TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'posted',
              created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
              request_hash TEXT,
              response_json TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_acc_cmd_ledger_source
              ON accounting_command_log(ledger_id, source_system, external_reference);
          `);

          // Upgrade tables created by older application versions in place.
          const columns = new Set(d.prepare('PRAGMA table_info(accounting_command_log)').all().map((column) => column.name));
          if (!columns.has('correlation_id')) {
            d.exec("ALTER TABLE accounting_command_log ADD COLUMN correlation_id TEXT NOT NULL DEFAULT '';");
          }
          if (!columns.has('request_hash')) {
            d.exec('ALTER TABLE accounting_command_log ADD COLUMN request_hash TEXT;');
          }
          if (!columns.has('response_json')) {
            d.exec('ALTER TABLE accounting_command_log ADD COLUMN response_json TEXT;');
          }
        },
      },
      ],
    }));
  } catch (error) {
    try {
      db.close();
    } catch {
      // Preserve the original startup error.
    }
    timing.emit({ outcome: 'error' });
    throw error;
  }
  timing.emit({ outcome: 'success' });
  return db;
}


/**
 * Safe, read-only SQLite transaction & connection diagnostics (#1011).
 * Never exposes file paths, SQL parameters, credentials, or tenant PII.
 */
export function getTransactionDiagnostics(db) {
  const fk = db.prepare('PRAGMA foreign_keys').get();
  const jm = db.prepare('PRAGMA journal_mode').get();
  const bt = db.prepare('PRAGMA busy_timeout').get();
  const uv = db.prepare('PRAGMA user_version').get();
  return {
    inTransaction: Boolean(db.isTransaction),
    foreignKeys: Boolean(fk?.foreign_keys),
    journalMode: String(jm?.journal_mode || 'unknown'),
    busyTimeoutMs: Number(bt?.timeout ?? bt?.busy_timeout ?? 0),
    userVersion: Number(uv?.user_version ?? 0),
  };
}
