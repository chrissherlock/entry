/**
 * Entry.Books Control Account Enforcement & Subledger Tie-Out Service
 * (`src/models/ledger/control-accounts.js`).
 *
 * Implements:
 * - Phase 1: Forward-only schema migration (`books.db` v2) & default control account seeding
 * - Phase 2: Channel-aware journal posting guards (`validateControlAccountLines`,
 *            `verifySubledgerAccountOwnership`, `authorizeControlOverride`,
 *            `assertReversalOrigin`) with deterministic error codes
 * - Phase 3: Dual-Duty governance helpers (`books:control_account_override` & Admin Duty checks)
 * - Phase 4: Subledger Tie-Out reconciliation (`computeControlAccountTieOut`)
 */

import { actorHasPermission } from '../auth/permissions.js';
import { createSchemaTiming } from '../shared/schema-timing.js';
import {
  CANONICAL_MODULE_REGISTRY,
  resolveCanonicalModuleId,
  getModuleDisplayName,
} from '../shared/module-registry.js';
import { resolveCanonicalTieOutRole } from './control-account-role-resolver.js';

export const CONTROL_ACCOUNT_ERROR_CODES = Object.freeze({
  MANUAL_POSTING_FORBIDDEN: 'CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN',
  OWNER_MISMATCH: 'CONTROL_ACCOUNT_OWNER_MISMATCH',
  OVERRIDE_FORBIDDEN: 'CONTROL_OVERRIDE_FORBIDDEN',
  OVERRIDE_REASON_REQUIRED: 'CONTROL_OVERRIDE_REASON_REQUIRED',
  REVERSAL_FORBIDDEN: 'CONTROL_ACCOUNT_REVERSAL_FORBIDDEN',
  ADMIN_DUTY_REQUIRED: 'ADMIN_DUTY_REQUIRED',
  NON_ZERO_BALANCE_CONFIRMATION_REQUIRED: 'CONTROL_ACCOUNT_CONFIRMATION_REQUIRED',
});

export const ALLOWED_SOURCE_CHANNELS = Object.freeze([
  'MANUAL_UI',
  'SUBLEDGER_API',
  'CROSS_MODULE_SETTLEMENT',
  'SYSTEM_CLOSE',
  'MIGRATION',
]);

export const ALLOWED_OVERRIDE_CATEGORIES = Object.freeze([
  'OPENING_BALANCE',
  'AUDITOR_ADJUSTMENT',
  'MIGRATION_RECONCILIATION',
]);

export const CANONICAL_OWNER_MODULES = Object.freeze(
  Object.fromEntries(
    Object.values(CANONICAL_MODULE_REGISTRY)
      .filter((m) => m.id !== 'entry.books')
      .map((m) => [m.id, Object.freeze({ key: m.id, moduleType: m.moduleType, label: m.displayName })])
  )
);

export function normalizeOwnerModuleKey(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== 'string') {
    if (strict) {
      return resolveCanonicalModuleId(raw, { allowWildcard: false, allowExternal: true, strict: true });
    }
    return null;
  }
  return resolveCanonicalModuleId(raw, {
    allowWildcard: false,
    allowExternal: true,
    strict,
  });
}

export function getOwnerModuleLabel(moduleKey) {
  const norm = normalizeOwnerModuleKey(moduleKey);
  if (!norm) return 'Owning Module';
  return getModuleDisplayName(norm);
}

export const MODULE_CONTROL_ACCOUNT_PATTERNS = Object.freeze({
  'entry.lease': [
    {
      role: 'ROU_ASSET',
      match: /right[-\s]?of[-\s]?use|\brou\b.*asset/i,
      types: ['asset'],
      defaultAccount: {
        code: '1650',
        name: 'Right-of-Use (ROU) Asset',
        type: 'asset',
        subtype: 'ppe',
        isContra: 0,
        normalBalance: 'debit',
        cashFlowBucket: 'investing',
        isNonCash: 0,
      },
    },
    {
      role: 'ACCUM_ROU_AMORTIZATION',
      match: /accum.*rou|rou.*amort/i,
      types: ['asset'],
      defaultAccount: {
        code: '1655',
        name: 'Accumulated ROU Amortization',
        type: 'asset',
        subtype: 'ppe',
        isContra: 1,
        normalBalance: 'credit',
        cashFlowBucket: 'operating',
        isNonCash: 1,
      },
    },
    {
      // Optional current/non-current presentation accounts. The default chart keeps
      // one generic Lease Liability account; split accounts are only flagged when
      // an organisation explicitly creates and names them.
      role: 'LEASE_LIABILITY_CURRENT',
      match: /^(?![\s\S]*non[-\s]?current)[\s\S]*\bcurrent[\s\S]*lease\s+liabilit|lease\s+liabilit(?![\s\S]*non[-\s]?current)[\s\S]*\bcurrent/i,
      types: ['liability'],
    },
    {
      role: 'LEASE_LIABILITY_NON_CURRENT',
      match: /lease\s+liabilit[\s\S]*non[-\s]?current|non[-\s]?current[\s\S]*lease\s+liabilit/i,
      types: ['liability'],
    },
    {
      role: 'LEASE_LIABILITY',
      match: /lease\s+liabilit/i,
      types: ['liability'],
      defaultAccount: {
        code: '2450',
        name: 'Lease Liability',
        type: 'liability',
        subtype: 'long_term_liability',
        isContra: 0,
        normalBalance: 'credit',
        cashFlowBucket: 'financing',
        isNonCash: 0,
      },
    },
    {
      role: 'NOVATED_PACKAGING_POOL',
      match: /novated\s+(packaging|pool|clearing)/i,
      types: ['asset'],
      defaultAccount: {
        code: '1260',
        name: 'Novated Packaging Pool',
        type: 'asset',
        subtype: 'current_asset',
        isContra: 0,
        normalBalance: 'debit',
        cashFlowBucket: 'operating',
        isNonCash: 0,
      },
    },
    {
      // Residual savings is an explicitly selected existing asset account.
      // Do not seed a default chart code: the account is organisation-specific.
      role: 'NOVATED_RESIDUAL_ASSET',
      match: /residual\s+(savings|asset)|novated\s+residual/i,
      types: ['asset'],
    },
  ],
  'entry.loan': [
    {
      role: 'LOAN_PRINCIPAL_CURRENT',
      match: /^(?!.*non[-\s]?current).*\bcurrent.*(loan|borrowing|mortgage)|^(?!.*non[-\s]?current).*(loan|borrowing|mortgage).*\bcurrent/i,
      types: ['liability'],
    },
    {
      role: 'LOAN_PRINCIPAL_NON_CURRENT',
      match: /(loan|borrowing|mortgage).*non[-\s]?current|non[-\s]?current.*(loan|borrowing|mortgage)/i,
      types: ['liability'],
    },
    {
      role: 'LOAN_PRINCIPAL',
      match: /loan\s+principal|mortgage\s+principal/i,
      types: ['liability', 'asset'],
    },
  ],
  'entry.treasury': [
    {
      role: 'TREASURY_CASH',
      match: /cash|bank|treasury|offset/i,
      types: ['asset'],
    },
  ],
  'entry.investments': [
    {
      role: 'INVESTMENT_PORTFOLIO_COST',
      match: /investment|portfolio|securities|equities/i,
      types: ['asset'],
    },
  ],
  'entry.stock': [
    {
      role: 'INVENTORY_ASSET',
      match: /\binventory\s+asset\b|^merchandise\s+inventory$/i,
      types: ['asset'],
    },
  ],
  'entry.pay': [
    {
      role: 'NET_PAY_LIABILITY',
      match: /net\s+pay\s+(clearing|liabilit|payable)|\bnet\s+pay\b/i,
      types: ['liability'],
    },
    {
      role: 'PAYG_WITHHOLDING_LIABILITY',
      match: /payg.*(withhold|payable|liabilit|clearing)/i,
      types: ['liability'],
    },
    {
      role: 'SUPERANNUATION_LIABILITY',
      match: /superannuation.*(clearing|payable|liabilit)|super\s+payable/i,
      types: ['liability'],
    },
    {
      role: 'PAYROLL_TAX_LIABILITY',
      match: /payroll\s+tax.*(payable|liabilit|clearing)/i,
      types: ['liability'],
    },
    {
      role: 'NOVATED_PRETAX_DEDUCTION_LIABILITY',
      match: /novated.*(pretax|pre.?tax).*(liabilit|payable|clearing)/i,
      types: ['liability'],
    },
    {
      role: 'PAYROLL_CLEARING',
      match: /payroll\s+clearing|payg.*clearing|superannuation\s+clearing|novated\s+deduction\s+clearing/i,
      types: ['liability'],
    },
  ],
  'entry.assets': [
    {
      role: 'FIXED_ASSETS_NBV',
      match: /fixed\s+asset|property.*plant.*equipment|\bppe\b/i,
      types: ['asset'],
    },
  ],
  'entry.books.ap': [
    {
      role: 'ACCOUNTS_PAYABLE',
      match: /accounts?\s+payable|trade\s+payables?|\bap\s+control\b/i,
      types: ['liability'],
    },
  ],
  'entry.projects': [
    {
      role: 'PROJECT_WIP',
      match: /project.*wip|work\s+in\s+progress|\bwip\b/i,
      types: ['asset'],
    },
    {
      role: 'PROJECT_CONTRACT_LIABILITY',
      match: /contract\s+liability|deferred\s+revenue|unearned/i,
      types: ['liability'],
    },
  ],
});

/**
 * Infers the control account reconciliation role (e.g. LEASE_LIABILITY, ROU_ASSET,
 * NOVATED_PACKAGING_POOL) for a given account row.
 */
export function inferControlAccountRole(account) {
  const owner = normalizeOwnerModuleKey(account?.ownerModuleKey || account?.owner_module_key);
  const patterns = MODULE_CONTROL_ACCOUNT_PATTERNS[owner] || [];
  const haystack = `${account?.code || ''} ${account?.name || ''}`;
  for (const p of patterns) {
    if ((!p.types || p.types.includes(account?.type)) && p.match.test(haystack)) {
      return p.role;
    }
  }
  return 'GENERAL_CONTROL';
}

/**
 * Phase 1 forward-only SQLite migration (`books.db` v2):
 * Adds control account governance columns to `accounts`, provenance & override
 * metadata columns to `journal_entries`, integrity triggers, indexes, and
 * safely backfills existing `entry.lease` control accounts without touching
 * historical posted journals.
 */
export function applyControlAccountMigrationV2(db) {
  const timing = createSchemaTiming('applyControlAccountMigrationV2', { dbName: 'books', version: 2 });
  const execTimed = (sql) => {
    const phase = /CREATE\s+TRIGGER/i.test(sql) ? 'triggerDdlMs'
      : /CREATE\s+INDEX/i.test(sql) ? 'indexDdlMs'
        : /ALTER\s+TABLE/i.test(sql) ? 'columnDdlMs' : 'otherDdlMs';
    return timing.measure(phase, () => db.exec(sql));
  };
  try {
  const accCols = new Set(timing.measure('accountsColumnInspectionMs', () => db.prepare('PRAGMA table_info(accounts)').all()).map((c) => c.name));
  if (!accCols.has('is_control_account')) {
    execTimed(
      'ALTER TABLE accounts ADD COLUMN is_control_account INTEGER NOT NULL DEFAULT 0 CHECK (is_control_account IN (0, 1));'
    );
  }
  if (!accCols.has('owner_module_key')) {
    execTimed('ALTER TABLE accounts ADD COLUMN owner_module_key TEXT DEFAULT NULL;');
  }
  if (!accCols.has('owner_module_guid')) {
    execTimed('ALTER TABLE accounts ADD COLUMN owner_module_guid TEXT DEFAULT NULL;');
  }
  if (!accCols.has('allow_manual_override')) {
    execTimed(
      'ALTER TABLE accounts ADD COLUMN allow_manual_override INTEGER NOT NULL DEFAULT 1 CHECK (allow_manual_override IN (0, 1));'
    );
  }

  // Enforce CHECK (is_control_account = 0 OR owner_module_key IS NOT NULL) at the DB layer
  execTimed(`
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

    -- Defense-in-depth SQLite immutability triggers on posted journal_entries & journal_lines (#122)
    CREATE TRIGGER IF NOT EXISTS trg_journal_entries_immutable_core
    BEFORE UPDATE ON journal_entries
    WHEN OLD.entry_date != NEW.entry_date
      OR OLD.description != NEW.description
      OR OLD.entry_type != NEW.entry_type
      OR OLD.ledger_id != NEW.ledger_id
    BEGIN
      SELECT RAISE(ABORT, 'Posted journal entry core fields (date, description, type, ledger) are immutable.');
    END;
  `);

  const hasJournalLines = Boolean(timing.measure('journalLinesTableInspectionMs', () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'journal_lines'").get()
  ));
  if (hasJournalLines) {
    execTimed(`
      CREATE TRIGGER IF NOT EXISTS trg_journal_lines_immutable_core
      BEFORE UPDATE ON journal_lines
      WHEN OLD.entry_id != NEW.entry_id
        OR OLD.account_id != NEW.account_id
        OR OLD.debit_cents != NEW.debit_cents
        OR OLD.credit_cents != NEW.credit_cents
      BEGIN
        SELECT RAISE(ABORT, 'Posted journal lines (entry, account, debit, credit) are immutable.');
      END;
    `);
  }

  const jeCols = new Set(timing.measure('journalEntriesColumnInspectionMs', () => db.prepare('PRAGMA table_info(journal_entries)').all()).map((c) => c.name));
  if (!jeCols.has('source_channel')) {
    execTimed("ALTER TABLE journal_entries ADD COLUMN source_channel TEXT NOT NULL DEFAULT 'MANUAL_UI';");
  }
  if (!jeCols.has('source_module_key')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN source_module_key TEXT DEFAULT NULL;');
  }
  if (!jeCols.has('source_module_guid')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN source_module_guid TEXT DEFAULT NULL;');
  }
  if (!jeCols.has('override_category')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN override_category TEXT DEFAULT NULL;');
  }
  if (!jeCols.has('override_reason')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN override_reason TEXT DEFAULT NULL;');
  }
  if (!jeCols.has('override_authorized_by')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN override_authorized_by TEXT DEFAULT NULL;');
  }
  if (!jeCols.has('override_authorized_at')) {
    execTimed('ALTER TABLE journal_entries ADD COLUMN override_authorized_at TEXT DEFAULT NULL;');
  }

  execTimed(`
    CREATE INDEX IF NOT EXISTS idx_accounts_control
      ON accounts(ledger_id, is_control_account, owner_module_key);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_source
      ON journal_entries(ledger_id, source_channel, source_module_key);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_override
      ON journal_entries(ledger_id, override_category);
  `);

  // Safe backfill: flag active entry.lease control accounts in existing books
  // without mutating any historical posted journal entries.
  const activeAccounts = timing.measure('backfillSelectMs', () => db
    .prepare('SELECT id, code, name, type, is_control_account FROM accounts WHERE is_active = 1')
    .all());
  const leasePatterns = MODULE_CONTROL_ACCOUNT_PATTERNS['entry.lease'];
  const flagStmt = db.prepare(
    `UPDATE accounts
     SET is_control_account = 1, owner_module_key = 'entry.lease'
     WHERE id = ? AND is_control_account = 0`
  );
  for (const acc of activeAccounts) {
    if (acc.is_control_account) continue;
    const text = `${acc.code || ''} ${acc.name || ''}`;
    const matched = leasePatterns.some((p) => p.types.includes(acc.type) && p.match.test(text));
    if (matched) {
      flagStmt.run(acc.id);
    }
  }
  } finally {
    timing.emit();
  }
}

/**
 * Flags matching accounts (and optionally creates missing canonical accounts
 * when `createMissing = true`) as control accounts for a newly attached module.
 */
export function seedModuleControlAccounts(
  db,
  ledgerId,
  moduleKey,
  { moduleGuid = null, createMissing = false } = {}
) {
  const normKey = normalizeOwnerModuleKey(moduleKey);
  if (!normKey) return { flagged: 0, created: 0 };
  const patterns = MODULE_CONTROL_ACCOUNT_PATTERNS[normKey] || [];
  if (patterns.length === 0) return { flagged: 0, created: 0 };

  const existingAccounts = db
    .prepare('SELECT id, code, name, type, is_control_account FROM accounts WHERE ledger_id = ? AND is_active = 1')
    .all(Number(ledgerId));

  let flagged = 0;
  let created = 0;

  const updateStmt = db.prepare(`
    UPDATE accounts
    SET is_control_account = 1,
        owner_module_key = ?,
        owner_module_guid = COALESCE(owner_module_guid, ?)
    WHERE id = ?
  `);

  const insertStmt = db.prepare(`
    INSERT INTO accounts (
      ledger_id, code, name, type, subtype, is_contra, normal_balance,
      cash_flow_bucket, is_non_cash, is_active, is_system,
      is_control_account, owner_module_key, owner_module_guid, allow_manual_override
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?, 1)
  `);

  for (const p of patterns) {
    const matches = existingAccounts.filter(
      (a) => p.types.includes(a.type) && p.match.test(`${a.code || ''} ${a.name || ''}`)
    );
    if (matches.length > 0) {
      for (const acc of matches) {
        if (!acc.is_control_account) {
          updateStmt.run(normKey, moduleGuid || null, acc.id);
          flagged += 1;
        }
      }
    } else if (createMissing && p.defaultAccount) {
      const def = p.defaultAccount;
      const codeExists = db
        .prepare('SELECT id FROM accounts WHERE ledger_id = ? AND code = ?')
        .get(Number(ledgerId), def.code);
      if (!codeExists) {
        insertStmt.run(
          Number(ledgerId),
          def.code,
          def.name,
          def.type,
          def.subtype,
          def.isContra,
          def.normalBalance,
          def.cashFlowBucket,
          def.isNonCash,
          normKey,
          moduleGuid || null
        );
        created += 1;
      }
    }
  }

  return { flagged, created };
}

/**
 * Checks whether an actor holds `books:control_account_override` via:
 * - Explicit `books:control_account_override` permission on `actor.permissions`
 * - `erp.db` operational grant for `books` (`approver` or `owner`)
 * - Predefined role mapping (`admin`, `owner`, `controller`, `accountant`, `approver`)
 */
export function actorHasControlOverridePermission(actor, erpStore = null) {
  if (!actor) return false;
  if (actorHasPermission(actor, 'books:control_account_override')) {
    return true;
  }
  if (erpStore && actor.id) {
    try {
      const grants = erpStore.getUserGrants(actor.id);
      const booksRole = String(grants?.modules?.books?.operationalRole || '').toLowerCase();
      if (booksRole === 'approver' || booksRole === 'owner') {
        return true;
      }
    } catch {
      // Fallback to actor role check below
    }
  }
  const role = String(actor.role || '').toLowerCase();
  return role === 'approver' || role === 'owner' || role === 'admin';
}

/**
 * Checks whether the current actor/session is operating in Admin Duty
 * (`ERP Admin` or `Entry.Books Module Admin` or Admin Duty session).
 */
export function actorHasControlConfigAdminDuty(actor, erpStore = null) {
  if (!actor) return true; // Internal/system call
  const activeDuty = String(actor.activeDuty || '').toLowerCase();
  const isAdminSession = activeDuty === 'admin' || actor.isCatalogAdmin === true;
  if (isAdminSession) {
    return true;
  }
  if (erpStore && actor.id) {
    try {
      const grants = erpStore.getUserGrants(actor.id);
      if (grants?.isErpAdmin || grants?.modules?.books?.isModuleAdmin) {
        // If user has explicit activeDuty === 'operator', require Admin Duty session
        if (activeDuty === 'operator') return false;
        return true;
      }
    } catch {
      // Fall through
    }
  }
  // Legacy / single-duty test fallback when activeDuty is not set: only admin/it_admin/security_admin
  if (!activeDuty) {
    const role = String(actor.role || '').toLowerCase();
    return role === 'admin' || role === 'it_admin' || role === 'security_admin';
  }
  return false;
}

function makeControlError(ErrorClass, message, status, code, details = {}) {
  const err = new ErrorClass(message, status);
  err.code = code;
  err.details = details;
  return err;
}

/**
 * Verifies that a SUBLEDGER_API caller owns the target control account.
 */
export function verifySubledgerAccountOwnership(account, callerContext = {}, ErrorClass = Error) {
  const expectedModuleKey = normalizeOwnerModuleKey(
    account.ownerModuleKey ?? account.owner_module_key
  );
  const callerModuleKey = normalizeOwnerModuleKey(callerContext.moduleKey);
  const expectedGuid = account.ownerModuleGuid ?? account.owner_module_guid ?? null;
  const callerGuid = callerContext.moduleGuid || null;

  if (!callerModuleKey || callerModuleKey !== expectedModuleKey) {
    throw makeControlError(
      ErrorClass,
      `Control account "${account.code} ${account.name}" is owned by ${getOwnerModuleLabel(expectedModuleKey)} (${expectedModuleKey}). Caller "${callerModuleKey || 'unknown'}" is not authorized to post to it.`,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        accountName: account.name,
        ownerModuleKey: expectedModuleKey,
        callerModuleKey: callerModuleKey || null,
        nonRetryable: true,
      }
    );
  }

  if (expectedGuid && (!callerGuid || String(callerGuid) !== String(expectedGuid))) {
    throw makeControlError(
      ErrorClass,
      `Control account "${account.code} ${account.name}" is pinned to module instance ${expectedGuid}. Caller instance "${callerGuid || 'none'}" does not match.`,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        accountName: account.name,
        ownerModuleKey: expectedModuleKey,
        ownerModuleGuid: expectedGuid,
        callerModuleGuid: callerGuid,
        nonRetryable: true,
      }
    );
  }

  return true;
}

/**
 * Authorizes an explicit manual override on a control account during MANUAL_UI posting.
 */
export function authorizeControlOverride(account, journalDraft = {}, callerContext = {}, ErrorClass = Error) {
  const ownerModuleKey = normalizeOwnerModuleKey(
    account.ownerModuleKey ?? account.owner_module_key
  );
  const ownerLabel = getOwnerModuleLabel(ownerModuleKey);
  const override = journalDraft?.controlOverride || null;

  if (!override || override.enabled === false) {
    throw makeControlError(
      ErrorClass,
      `Account "${account.code} ${account.name}" is a Control Account managed by ${ownerLabel}. Post transactions through ${ownerLabel}, or invoke an authorized Control Account Override.`,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.MANUAL_POSTING_FORBIDDEN,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        accountName: account.name,
        ownerModuleKey,
        ownerModuleLabel: ownerLabel,
        allowManualOverride: Boolean(account.allowManualOverride ?? account.allow_manual_override ?? 1),
      }
    );
  }

  const allowOverride = Boolean(account.allowManualOverride ?? account.allow_manual_override ?? 1);
  if (!allowOverride) {
    throw makeControlError(
      ErrorClass,
      `Manual overrides are disabled on Control Account "${account.code} ${account.name}" (${ownerLabel}).`,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_FORBIDDEN,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        accountName: account.name,
        ownerModuleKey,
        allowManualOverride: false,
      }
    );
  }

  const actor = callerContext.actor || null;
  if (!actorHasControlOverridePermission(actor, callerContext.erpStore || null)) {
    throw makeControlError(
      ErrorClass,
      `Permission "books:control_account_override" (Approver or Owner operational role) is required to override Control Account "${account.code} ${account.name}".`,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_FORBIDDEN,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        accountName: account.name,
        ownerModuleKey,
        requiredPermission: 'books:control_account_override',
      }
    );
  }

  const category = String(override.category || override.overrideCategory || '')
    .trim()
    .toUpperCase();
  const reason = String(override.reason || override.overrideReason || '').trim();

  if (!ALLOWED_OVERRIDE_CATEGORIES.includes(category)) {
    throw makeControlError(
      ErrorClass,
      `Control Account Override requires a valid override category: ${ALLOWED_OVERRIDE_CATEGORIES.join(', ')}.`,
      400,
      CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_REASON_REQUIRED,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        allowedCategories: ALLOWED_OVERRIDE_CATEGORIES,
      }
    );
  }

  if (reason.length < 10) {
    throw makeControlError(
      ErrorClass,
      'Control Account Override requires a detailed reason of at least 10 characters.',
      400,
      CONTROL_ACCOUNT_ERROR_CODES.OVERRIDE_REASON_REQUIRED,
      {
        accountId: Number(account.id),
        accountCode: account.code,
        minReasonLength: 10,
      }
    );
  }

  return {
    overrideCategory: category,
    overrideReason: reason.slice(0, 500),
    overrideAuthorizedBy: String(actor?.id ?? actor?.username ?? 'system'),
    overrideAuthorizedAt: new Date().toISOString(),
  };
}

/**
 * Core service-layer guard invoked during `createJournalEntry`.
 * Returns normalized provenance & override metadata to persist on `journal_entries`.
 */
export function validateControlAccountLines(
  db,
  journalDraft = {},
  callerContext = {},
  ErrorClass = Error
) {
  const channel = ALLOWED_SOURCE_CHANNELS.includes(callerContext.channel)
    ? callerContext.channel
    : 'MANUAL_UI';
  const moduleKey =
    (channel === 'SUBLEDGER_API' || channel === 'CROSS_MODULE_SETTLEMENT') ? normalizeOwnerModuleKey(callerContext.moduleKey) : null;
  const moduleGuid =
    (channel === 'SUBLEDGER_API' || channel === 'CROSS_MODULE_SETTLEMENT') && callerContext.moduleGuid
      ? String(callerContext.moduleGuid).trim()
      : null;

  const accountIds = [
    ...new Set(
      (journalDraft.lines || [])
        .map((l) => Number(l?.accountId))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];

  const provenance = {
    sourceChannel: channel,
    sourceModuleKey: moduleKey,
    sourceModuleGuid: moduleGuid,
    overrideCategory: null,
    overrideReason: null,
    overrideAuthorizedBy: null,
    overrideAuthorizedAt: null,
    touchedControlAccounts: [],
  };

  if (accountIds.length === 0) {
    return provenance;
  }

  const placeholders = accountIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, ledger_id AS ledgerId, code, name, type, is_active AS isActive, is_contra AS isContra,
              is_control_account AS isControlAccount,
              owner_module_key AS ownerModuleKey, owner_module_guid AS ownerModuleGuid,
              allow_manual_override AS allowManualOverride
       FROM accounts
       WHERE id IN (${placeholders})`
    )
    .all(...accountIds);

  const controlAccounts = rows.filter((r) => Boolean(r.isControlAccount));
  if (controlAccounts.length === 0) {
    return provenance;
  }

  provenance.touchedControlAccounts = controlAccounts.map((a) => ({
    id: Number(a.id),
    code: a.code,
    name: a.name,
    ownerModuleKey: a.ownerModuleKey,
    ownerModuleGuid: a.ownerModuleGuid || null,
  }));

  const settlementContract = callerContext.settlementContract || null;
  if (channel === 'CROSS_MODULE_SETTLEMENT') {
    const contract = settlementContract;
    const lines = Array.isArray(journalDraft.lines) ? journalDraft.lines : [];

  if (contract?.kind === 'PROJECT_CIP_ASSET_TRANSFER') {
    const lines = Array.isArray(journalDraft.lines) ? journalDraft.lines : [];
    const expectedAmountCents = Number(contract.amountCents);
    const expectedLedgerId = Number(contract.ledgerId);
    const debitLine = lines.find((line) => Number(line.accountId) === Number(contract.debitAccountId));
    const creditLine = lines.find((line) => Number(line.accountId) === Number(contract.creditAccountId));
    const debitAcc = rows.find((account) => Number(account.id) === Number(contract.debitAccountId));
    const creditAcc = rows.find((account) => Number(account.id) === Number(contract.creditAccountId));
    const debitOwnerValid = Boolean(debitAcc) && (
      !debitAcc.isControlAccount ||
      (
        debitAcc.type === 'asset' && Boolean(debitAcc.isActive) && !Boolean(debitAcc.isContra) &&
        normalizeOwnerModuleKey(debitAcc.ownerModuleKey) === 'entry.assets' &&
        /fixed\s+asset|property.*plant.*equipment|\bppe\b/i.test(`${debitAcc.code || ''} ${debitAcc.name || ''}`)
      )
    );
    const creditOwnerValid = Boolean(creditAcc) && (
      !creditAcc.isControlAccount ||
      (
        creditAcc.type === 'asset' && Boolean(creditAcc.isActive) && !Boolean(creditAcc.isContra) &&
        normalizeOwnerModuleKey(creditAcc.ownerModuleKey) === 'entry.projects' &&
        /project\s*(wip|cip)|work\s+in\s+progress|capital\s+work|cip/i.test(`${creditAcc.code || ''} ${creditAcc.name || ''}`)
      )
    );
    const valid = Boolean(
      channel === 'CROSS_MODULE_SETTLEMENT' &&
      moduleKey === 'entry.projects' &&
      Number.isSafeInteger(expectedAmountCents) && expectedAmountCents > 0 &&
      Number.isSafeInteger(expectedLedgerId) && expectedLedgerId > 0 &&
      Number.isSafeInteger(Number(contract.projectId)) && Number(contract.projectId) > 0 &&
      Number.isSafeInteger(Number(contract.assetId)) && Number(contract.assetId) > 0 &&
      accountIds.length === 2 && rows.length === 2 && lines.length === 2 &&
      debitAcc && creditAcc && debitLine && creditLine &&
      Number(debitAcc.ledgerId) === expectedLedgerId && Number(creditAcc.ledgerId) === expectedLedgerId &&
      debitAcc.id !== creditAcc.id && debitOwnerValid && creditOwnerValid &&
      Number(debitLine.debitCents || 0) === expectedAmountCents && Number(debitLine.creditCents || 0) === 0 &&
      Number(creditLine.debitCents || 0) === 0 && Number(creditLine.creditCents || 0) === expectedAmountCents
    );
    if (!valid) {
      throw makeControlError(
        ErrorClass,
        'Project CIP asset transfer must debit the Assets-owned fixed-asset account and credit the Projects-owned CIP account for the exact transfer amount.',
        403,
        CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH,
        { nonRetryable: true, channel, moduleKey, contractKind: contract.kind }
      );
    }
    provenance.sourceModuleKey = moduleKey;
    provenance.sourceModuleGuid = moduleGuid;
    return provenance;
  }


    if (contract?.kind === 'TREASURY_PROVIDER_PAYMENT_SETTLEMENT') {
      const bankAccountId = Number(contract.bankAccountId);
      const debitAccountId = Number(contract.debitAccountId);
      const expectedAmountCents = Number(contract.amountCents);
      const expectedLedgerId = Number(contract.ledgerId);
      const bank = rows.find((a) => Number(a.id) === bankAccountId);
      const debit = rows.find((a) => Number(a.id) === debitAccountId);
      const bankLine = lines.find((line) => Number(line.accountId) === bankAccountId);
      const debitLine = lines.find((line) => Number(line.accountId) === debitAccountId);
      const bankRole = bank ? resolveCanonicalTieOutRole(db, bank.ledgerId, bank.id) : null;
      const debitRole = debit ? resolveCanonicalTieOutRole(db, debit.ledgerId, debit.id) : null;
      const debitIsControl = Boolean(debit?.isControlAccount);
      const debitOwnerValid = !debitIsControl || Boolean(
        debit && debit.type === 'liability' && Boolean(debit.isActive) && !Boolean(debit.isContra) &&
        normalizeOwnerModuleKey(debit.ownerModuleKey) === 'entry.pay' &&
        (debitRole === 'PAYROLL_CLEARING' ||
          /novated.*(pre.?tax|post.?tax|deduction).*clearing|payroll\s+clearing/i.test(`${debit.code || ''} ${debit.name || ''}`)) &&
        (!debit.ownerModuleGuid || !contract.payrollModuleGuid ||
          String(debit.ownerModuleGuid) === String(contract.payrollModuleGuid))
      );
      const valid =
        moduleKey === 'entry.treasury' &&
        Boolean(moduleGuid) &&
        Number.isSafeInteger(expectedLedgerId) && expectedLedgerId > 0 &&
        Number.isSafeInteger(expectedAmountCents) && expectedAmountCents > 0 &&
        accountIds.length === 2 &&
        rows.length === 2 &&
        lines.length === 2 &&
        bankAccountId !== debitAccountId &&
        bank && debit && bankLine && debitLine &&
        Number(bank.ledgerId) === expectedLedgerId &&
        Number(debit.ledgerId) === expectedLedgerId &&
        bank.type === 'asset' && Boolean(bank.isActive) && !Boolean(bank.isContra) &&
        normalizeOwnerModuleKey(bank.ownerModuleKey) === 'entry.treasury' &&
        /cash|bank|treasury|offset/i.test(`${bank.code || ''} ${bank.name || ''}`) &&
        (!bank.ownerModuleGuid || String(bank.ownerModuleGuid) === String(moduleGuid)) &&
        (!bankRole || bankRole === 'TREASURY_CASH') &&
        ['asset', 'expense', 'liability'].includes(debit.type) &&
        Boolean(debit.isActive) && !Boolean(debit.isContra) &&
        debitOwnerValid &&
        Number(debitLine.debitCents || 0) === expectedAmountCents &&
        Number(debitLine.creditCents || 0) === 0 &&
        Number(bankLine.debitCents || 0) === 0 &&
        Number(bankLine.creditCents || 0) === expectedAmountCents;
      if (!valid) {
        throw makeControlError(
          ErrorClass,
          'Cross-module provider payment is restricted to a configured approved debit account and the mapped Treasury-owned bank control account.',
          403,
          'CROSS_MODULE_SETTLEMENT_FORBIDDEN',
          {
            nonRetryable: true,
            channel,
            moduleKey,
            contractKind: contract.kind,
            bankAccountId: bankAccountId || null,
            debitAccountId: debitAccountId || null,
          }
        );
      }
      provenance.sourceModuleKey = moduleKey;
      provenance.sourceModuleGuid = moduleGuid;
      return provenance;
    }

    if (contract?.kind === 'TREASURY_AP_PAYMENT_SETTLEMENT' || contract?.kind === 'TREASURY_AP_PAYMENT_RETURN') {
      const isReturn = contract.kind === 'TREASURY_AP_PAYMENT_RETURN';
      const apAccountId = Number(contract.apControlAccountId);
      const bankAccountId = Number(contract.bankAccountId);
      const expectedAmountCents = Number(contract.amountCents);
      const expectedLedgerId = Number(contract.ledgerId);
      const expectedApModuleGuid = String(contract.apModuleGuid || '').trim();
      const apAcc = controlAccounts.find((a) => Number(a.id) === apAccountId);
      const bankAcc = controlAccounts.find((a) => Number(a.id) === bankAccountId);
      const apLine = lines.find((line) => Number(line.accountId) === apAccountId);
      const bankLine = lines.find((line) => Number(line.accountId) === bankAccountId);
      const apRole = apAcc ? resolveCanonicalTieOutRole(db, apAcc.ledgerId, apAcc.id) : null;
      const bankRole = bankAcc ? resolveCanonicalTieOutRole(db, bankAcc.ledgerId, bankAcc.id) : null;
      const directionValid = isReturn
        ? (
          Number(bankLine?.debitCents || 0) > 0 &&
          Number(bankLine?.creditCents || 0) === 0 &&
          Number(apLine?.debitCents || 0) === 0 &&
          Number(apLine?.creditCents || 0) > 0 &&
          Number(bankLine?.debitCents) === Number(apLine?.creditCents) &&
          Number(bankLine?.debitCents) === expectedAmountCents
        )
        : (
          Number(apLine?.debitCents || 0) > 0 &&
          Number(apLine?.creditCents || 0) === 0 &&
          Number(bankLine?.debitCents || 0) === 0 &&
          Number(bankLine?.creditCents || 0) > 0 &&
          Number(apLine?.debitCents) === Number(bankLine?.creditCents) &&
          Number(apLine?.debitCents) === expectedAmountCents
        );
      const apValid = Boolean(
        moduleKey === 'entry.treasury' &&
        Boolean(moduleGuid) &&
        Boolean(expectedApModuleGuid) &&
        Number.isSafeInteger(expectedLedgerId) && expectedLedgerId > 0 &&
        Number.isSafeInteger(expectedAmountCents) && expectedAmountCents > 0 &&
        apAccountId !== bankAccountId &&
        accountIds.length === 2 &&
        rows.length === 2 &&
        controlAccounts.length === 2 &&
        lines.length === 2 &&
        apAcc && bankAcc && apLine && bankLine &&
        Number(apAcc.ledgerId) === expectedLedgerId &&
        Number(bankAcc.ledgerId) === expectedLedgerId &&
        apAcc.type === 'liability' && Boolean(apAcc.isActive) && !Boolean(apAcc.isContra) &&
        apAcc.ownerModuleKey === 'entry.books.ap' &&
        Boolean(apAcc.ownerModuleGuid) && String(apAcc.ownerModuleGuid) === expectedApModuleGuid &&
        apRole === 'ACCOUNTS_PAYABLE' &&
        bankAcc.type === 'asset' && Boolean(bankAcc.isActive) && !Boolean(bankAcc.isContra) &&
        bankAcc.ownerModuleKey === 'entry.treasury' &&
        Boolean(bankAcc.ownerModuleGuid) && String(bankAcc.ownerModuleGuid) === String(moduleGuid) &&
        bankRole === 'TREASURY_CASH' &&
        directionValid
      );
      if (!apValid) {
        throw makeControlError(
          ErrorClass,
          isReturn
            ? 'Cross-module supplier payment return is restricted to a validated Treasury bank debit and its original AP control credit with canonical roles and module GUIDs.'
            : 'Cross-module supplier payment settlement is restricted to a validated AP control debit and Treasury bank credit with canonical roles and module GUIDs.',
          403,
          'CROSS_MODULE_SETTLEMENT_FORBIDDEN',
          {
            nonRetryable: true,
            channel,
            moduleKey,
            contractKind: contract.kind,
            apControlAccountId: apAccountId || null,
            bankAccountId: bankAccountId || null,
          }
        );
      }
      provenance.sourceModuleKey = moduleKey;
      provenance.sourceModuleGuid = moduleGuid;
      return provenance;
    }

    const bank = controlAccounts.find((a) => Number(a.id) === Number(contract?.bankAccountId));
    const clearing = controlAccounts.find((a) => Number(a.id) === Number(contract?.arCashClearingAccountId));
    const bankLine = lines.find((line) => Number(line.accountId) === Number(contract?.bankAccountId));
    const clearingLine = lines.find((line) => Number(line.accountId) === Number(contract?.arCashClearingAccountId));
    const valid =
      contract?.kind === 'AR_RECEIPT_BANK_SETTLEMENT' &&
      moduleKey === 'entry.treasury' &&
      Boolean(moduleGuid) &&
      accountIds.length === 2 &&
      rows.length === 2 &&
      controlAccounts.length === 2 &&
      lines.length === 2 &&
      bank && clearing && bankLine && clearingLine &&
      bank.type === 'asset' && Boolean(bank.isActive) && !Boolean(bank.isContra) &&
      bank.ownerModuleKey === 'entry.treasury' &&
      /cash|bank|treasury|offset/i.test(bank.code + ' ' + bank.name) &&
      clearing.type === 'asset' && Boolean(clearing.isActive) && !Boolean(clearing.isContra) &&
      clearing.ownerModuleKey === 'entry.books.ar' &&
      /ar cash clearing|unapplied cash clearing|undeposited funds/i.test(clearing.code + ' ' + clearing.name) &&
      (!bank.ownerModuleGuid || String(bank.ownerModuleGuid) === String(moduleGuid)) &&
      (!clearing.ownerModuleGuid || String(clearing.ownerModuleGuid) === String(contract.arModuleGuid || '')) &&
      Number(bankLine.debitCents || 0) > 0 &&
      Number(bankLine.creditCents || 0) === 0 &&
      Number(clearingLine.debitCents || 0) === 0 &&
      Number(clearingLine.creditCents || 0) > 0 &&
      Number(bankLine.debitCents) === Number(clearingLine.creditCents);
    if (!valid) {
      throw makeControlError(
        ErrorClass,
        'Cross-module settlement is restricted to a validated Treasury bank debit and its source AR Cash Clearing credit.',
        403,
        'CROSS_MODULE_SETTLEMENT_FORBIDDEN',
        { nonRetryable: true, channel, moduleKey, bankAccountId: contract?.bankAccountId || null, arCashClearingAccountId: contract?.arCashClearingAccountId || null }
      );
    }
    provenance.sourceModuleKey = moduleKey;
    provenance.sourceModuleGuid = moduleGuid;
    return provenance;
  }

  // SYSTEM_CLOSE and MIGRATION are internal authoritative system channels
  if (channel === 'SYSTEM_CLOSE' || channel === 'MIGRATION') {
    return provenance;
  }

  if (channel === 'SUBLEDGER_API') {
    for (const acc of controlAccounts) {
      verifySubledgerAccountOwnership(acc, { ...callerContext, moduleKey, moduleGuid }, ErrorClass);
    }
    return provenance;
  }

  // MANUAL_UI
  let overrideMeta = null;
  for (const acc of controlAccounts) {
    overrideMeta = authorizeControlOverride(acc, journalDraft, callerContext, ErrorClass);
  }
  if (overrideMeta) {
    provenance.overrideCategory = overrideMeta.overrideCategory;
    provenance.overrideReason = overrideMeta.overrideReason;
    provenance.overrideAuthorizedBy = overrideMeta.overrideAuthorizedBy;
    provenance.overrideAuthorizedAt = overrideMeta.overrideAuthorizedAt;
  }

  return provenance;
}

/**
 * Blocks manual one-click reversals inside Entry.Books when the original journal
 * originated from SUBLEDGER_API and touches any control account, unless an
 * authorized explicit override is invoked.
 */
export function assertReversalOrigin(
  db,
  originalJournal,
  originalLines = [],
  callerContext = {},
  overrideInput = null,
  ErrorClass = Error
) {
  const sourceChannel = String(originalJournal?.sourceChannel || originalJournal?.source_channel || 'MANUAL_UI');
  const accountIds = [
    ...new Set(
      originalLines
        .map((l) => Number(l?.accountId ?? l?.account_id))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
  if (accountIds.length === 0) return null;

  const placeholders = accountIds.map(() => '?').join(', ');
  const controlAccounts = db
    .prepare(
      `SELECT id, code, name, is_control_account AS isControlAccount,
              owner_module_key AS ownerModuleKey, owner_module_guid AS ownerModuleGuid,
              allow_manual_override AS allowManualOverride
       FROM accounts
       WHERE id IN (${placeholders}) AND is_control_account = 1`
    )
    .all(...accountIds);

  if (controlAccounts.length === 0) {
    return null;
  }

  // Enforce ownership matching on SUBLEDGER_API reversals (#91)
  if (callerContext.channel === 'SUBLEDGER_API') {
    const moduleKey = normalizeOwnerModuleKey(callerContext.moduleKey);
    const moduleGuid = callerContext.moduleGuid ? String(callerContext.moduleGuid).trim() : null;
    for (const acc of controlAccounts) {
      verifySubledgerAccountOwnership(acc, { ...callerContext, moduleKey, moduleGuid }, ErrorClass);
    }
    return null;
  }

  // Manual reversal touching a control account (whether SUBLEDGER_API or prior MANUAL_UI override) requires explicit override (#91)
  if (!overrideInput || overrideInput.enabled === false) {
    const first = controlAccounts[0];
    const ownerKey = normalizeOwnerModuleKey(first.ownerModuleKey);
    const ownerLabel = getOwnerModuleLabel(ownerKey);
    const msg =
      sourceChannel === 'SUBLEDGER_API'
        ? `Journal entry #${originalJournal.id} was posted by ${ownerLabel} to Control Account "${first.code} ${first.name}" and cannot be manually reversed in Entry.Books. Emit a reversal or compensating adjustment from ${ownerLabel} instead.`
        : `Journal entry #${originalJournal.id} touches Control Account "${first.code} ${first.name}" and requires an authorized Control Account Override to reverse manually.`;
    throw makeControlError(
      ErrorClass,
      msg,
      403,
      CONTROL_ACCOUNT_ERROR_CODES.REVERSAL_FORBIDDEN,
      {
        journalEntryId: Number(originalJournal.id),
        sourceChannel,
        sourceModuleKey: originalJournal.sourceModuleKey || originalJournal.source_module_key || ownerKey,
        accountCode: first.code,
        accountName: first.name,
        ownerModuleKey: ownerKey,
        ownerModuleLabel: ownerLabel,
      }
    );
  }

  // If explicit override is supplied, validate it with full override rules
  let overrideMeta = null;
  for (const acc of controlAccounts) {
    overrideMeta = authorizeControlOverride(
      acc,
      { controlOverride: overrideInput },
      callerContext,
      ErrorClass
    );
  }
  return overrideMeta;
}

const CANONICAL_ROLE_CATALOG_OWNERS = new Set([
  'entry.lease',
  'entry.books.ar',
  'entry.books.ap',
  'entry.treasury',
  'entry.pay',
]);

/**
 * Deterministic control-account ownership integrity diagnostic (#1119 AC-05.1).
 * Detects orphaned, drifted, or inactive control-account mappings while
 * classifying manual non-control accounts separately.
 */
export function diagnoseControlAccountOwnershipIntegrity(db, ledgerId) {
  const numericLedgerId = Number(ledgerId);
  const accounts = db
    .prepare(
      `SELECT id, code, name, type, is_active AS isActive, is_control_account AS isControlAccount,
              owner_module_key AS ownerModuleKey, owner_module_guid AS ownerModuleGuid
       FROM accounts
       WHERE ledger_id = ?`
    )
    .all(numericLedgerId);

  const accountById = new Map(accounts.map((a) => [Number(a.id), a]));
  const activeControlAccounts = accounts.filter((a) => Number(a.isActive) === 1 && Number(a.isControlAccount) === 1);
  const manualAccountCount = accounts.filter((a) => Number(a.isActive) === 1 && Number(a.isControlAccount) === 0).length;

  let roleAssignments = [];
  try {
    roleAssignments = db
      .prepare(
        `SELECT id, account_id AS accountId, role_id AS roleId,
                owner_module_key AS ownerModuleKey, owner_module_guid AS ownerModuleGuid,
                status
         FROM control_account_role_assignments
         WHERE ledger_id = ? AND status = 'ACTIVE'`
      )
      .all(numericLedgerId);
  } catch {
    roleAssignments = [];
  }

  const findings = [];
  const assignedAccountIds = new Set();
  const driftedAccountIds = new Set();

  for (const row of roleAssignments) {
    const accountId = Number(row.accountId);
    assignedAccountIds.add(accountId);
    const acc = accountById.get(accountId);
    if (!acc || Number(acc.isActive) !== 1 || Number(acc.isControlAccount) !== 1) {
      driftedAccountIds.add(accountId);
      findings.push({
        severity: 'error',
        code: 'INACTIVE_OR_NON_CONTROL_ASSIGNED_ACCOUNT',
        accountId,
        roleId: row.roleId,
        message: `Active role assignment "${row.roleId}" points to missing, inactive, or non-control account #${accountId}.`,
      });
      continue;
    }
    const accOwner = normalizeOwnerModuleKey(acc.ownerModuleKey);
    const assignOwner = normalizeOwnerModuleKey(row.ownerModuleKey);
    if (accOwner !== assignOwner) {
      driftedAccountIds.add(accountId);
      findings.push({
        severity: 'error',
        code: 'OWNER_MODULE_DRIFT',
        accountId,
        accountCode: acc.code,
        roleId: row.roleId,
        message: `Control account ${acc.code} owner_module_key "${acc.ownerModuleKey || 'EMPTY'}" disagrees with active role assignment owner "${row.ownerModuleKey || 'EMPTY'}".`,
      });
    }
    const accGuid = acc.ownerModuleGuid ? String(acc.ownerModuleGuid).trim().toLowerCase() : null;
    const assignGuid = row.ownerModuleGuid ? String(row.ownerModuleGuid).trim().toLowerCase() : null;
    if (accGuid && assignGuid && accGuid !== assignGuid) {
      driftedAccountIds.add(accountId);
      findings.push({
        severity: 'error',
        code: 'OWNER_GUID_DRIFT',
        accountId,
        accountCode: acc.code,
        roleId: row.roleId,
        message: `Control account ${acc.code} owner_module_guid disagrees with active role assignment owner_module_guid.`,
      });
    }
  }

  for (const acc of activeControlAccounts) {
    const ownerKey = normalizeOwnerModuleKey(acc.ownerModuleKey);
    if (!ownerKey || !CANONICAL_OWNER_MODULES[ownerKey]) {
      driftedAccountIds.add(Number(acc.id));
      findings.push({
        severity: 'error',
        code: 'MISSING_OWNER_MODULE',
        accountId: Number(acc.id),
        accountCode: acc.code,
        message: `Active control account ${acc.code} has missing or unregistered owner_module_key "${acc.ownerModuleKey || 'EMPTY'}".`,
      });
    } else if (CANONICAL_ROLE_CATALOG_OWNERS.has(ownerKey) && !assignedAccountIds.has(Number(acc.id))) {
      findings.push({
        severity: 'warning',
        code: 'MISSING_CANONICAL_ROLE_ASSIGNMENT',
        accountId: Number(acc.id),
        accountCode: acc.code,
        ownerModuleKey: ownerKey,
        message: `Active control account ${acc.code} (${ownerKey}) has no active canonical role assignment row.`,
      });
    }
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  return {
    ledgerId: numericLedgerId,
    healthy: errorCount === 0,
    errorCount,
    warningCount,
    manualAccountCount,
    driftedAccountIds: [...driftedAccountIds],
    findings,
  };
}

/**
 * Phase 4: Computes the Control Account Tie-Out report comparing Entry.Books GL
 * balances as of `asOfDate` against each owning Tier 3 subledger's reported
 * control balances.
 */
export async function computeControlAccountTieOut(
  db,
  {
    ledgerId,
    asOfDate = new Date().toISOString().slice(0, 10),
    requestedEntityId = null,
    fetchSubledgerBalances = null,
  } = {}
) {
  const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const cutoffIso = `${cleanDate}T23:59:59.999Z`;
  const integrity = diagnoseControlAccountOwnershipIntegrity(db, ledgerId);
  const driftedAccountSet = new Set(integrity.driftedAccountIds);

  const controlRows = db
    .prepare(
      `SELECT
         a.id,
         a.code,
         a.name,
         a.type,
         a.normal_balance AS normalBalance,
         a.is_contra AS isContra,
         a.owner_module_key AS ownerModuleKey,
         a.owner_module_guid AS ownerModuleGuid,
         a.allow_manual_override AS allowManualOverride,
         COALESCE(SUM(CASE WHEN je.entry_date <= ? THEN jl.debit_cents ELSE 0 END), 0) AS debitCents,
         COALESCE(SUM(CASE WHEN je.entry_date <= ? THEN jl.credit_cents ELSE 0 END), 0) AS creditCents
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je ON je.id = jl.entry_id AND je.ledger_id = a.ledger_id
       WHERE a.ledger_id = ? AND a.is_control_account = 1 AND a.is_active = 1
       GROUP BY a.id
       ORDER BY a.code ASC`
    )
    .all(cutoffIso, cutoffIso, Number(ledgerId));

  // Fetch manual override journals affecting control accounts up to asOfDate
  const overrideJournals = db
    .prepare(
      `SELECT DISTINCT
         je.id,
         je.entry_date AS entryDate,
         je.description,
         je.override_category AS overrideCategory,
         je.override_reason AS overrideReason,
         je.override_authorized_by AS overrideAuthorizedBy,
         je.override_authorized_at AS overrideAuthorizedAt,
         jl.account_id AS accountId,
         jl.debit_cents AS debitCents,
         jl.credit_cents AS creditCents
       FROM journal_entries je
       JOIN journal_lines jl ON jl.entry_id = je.id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.ledger_id = ?
         AND a.is_control_account = 1
         AND je.override_category IS NOT NULL
         AND je.entry_date <= ?
       ORDER BY je.entry_date DESC, je.id DESC`
    )
    .all(Number(ledgerId), cutoffIso);

  const overridesByAccountId = new Map();
  for (const ov of overrideJournals) {
    const aid = Number(ov.accountId);
    if (!overridesByAccountId.has(aid)) overridesByAccountId.set(aid, []);
    overridesByAccountId.get(aid).push({
      journalEntryId: Number(ov.id),
      entryDate: ov.entryDate,
      description: ov.description,
      overrideCategory: ov.overrideCategory,
      overrideReason: ov.overrideReason,
      overrideAuthorizedBy: ov.overrideAuthorizedBy,
      overrideAuthorizedAt: ov.overrideAuthorizedAt,
      debitCents: Number(ov.debitCents || 0),
      creditCents: Number(ov.creditCents || 0),
    });
  }

  // Group owning module keys to query each subledger once
  const uniqueModules = [
    ...new Set(controlRows.map((r) => normalizeOwnerModuleKey(r.ownerModuleKey)).filter(Boolean)),
  ];

  const subledgerDataByModule = new Map();
  for (const modKey of uniqueModules) {
    if (typeof fetchSubledgerBalances === 'function') {
      try {
        const res = await fetchSubledgerBalances(modKey, cleanDate);
        subledgerDataByModule.set(modKey, res || null);
      } catch (err) {
        subledgerDataByModule.set(modKey, { error: String(err?.message || err), balances: [] });
      }
    }
  }

  const items = controlRows.map((row) => {
    const ownerKey = normalizeOwnerModuleKey(row.ownerModuleKey);
    const debitNormal = row.normalBalance === 'debit';
    const glBalanceCents = debitNormal
      ? Number(row.debitCents || 0) - Number(row.creditCents || 0)
      : Number(row.creditCents || 0) - Number(row.debitCents || 0);

    const role = resolveCanonicalTieOutRole(db, ledgerId, row.id) || inferControlAccountRole(row);
    const subData = subledgerDataByModule.get(ownerKey);

    let status = 'UNLINKED';
    let subledgerError = subData?.error || null;
    let matchedSub = null;

    if (!ownerKey || !CANONICAL_OWNER_MODULES[ownerKey] || driftedAccountSet.has(Number(row.id))) {
      status = 'INVALID_OWNERSHIP';
      subledgerError =
        subledgerError ||
        'Control account ownership metadata is missing, unregistered, or drifted from its active role assignment.';
    } else if (subData?.unsupported) {
      status = 'UNSUPPORTED_MODULE';
      subledgerError = subData.reason || 'Module does not expose a supported Books control-balance endpoint.';
    } else if (subData?.error) {
      status = 'SUBLEDGER_UNAVAILABLE';
    } else if (subData) {
      const returnedModuleKey = subData.moduleKey ? normalizeOwnerModuleKey(subData.moduleKey) : null;
      const returnedAsOfDate = subData.asOfDate ? String(subData.asOfDate).slice(0, 10) : null;
      const returnedLedgerId =
        subData.ledgerId !== undefined && subData.ledgerId !== null ? Number(subData.ledgerId) : null;
      const expectedGuid = row.ownerModuleGuid ? String(row.ownerModuleGuid).trim().toLowerCase() : null;
      const returnedGuid = subData.moduleGuid ? String(subData.moduleGuid).trim().toLowerCase() : null;
      const expectedEntityId = requestedEntityId ? String(requestedEntityId).trim() : null;
      const returnedEntityId = subData.entityId !== undefined && subData.entityId !== null
        ? String(subData.entityId).trim()
        : (subData.bookId !== undefined && subData.bookId !== null ? String(subData.bookId).trim() : null);

      if (returnedModuleKey && returnedModuleKey !== ownerKey) {
        status = 'SCOPE_MISMATCH';
        subledgerError = `Subledger response moduleKey "${subData.moduleKey}" does not match control account owner "${ownerKey}".`;
      } else if (returnedLedgerId !== null && returnedLedgerId !== Number(ledgerId)) {
        status = 'SCOPE_MISMATCH';
        subledgerError = `Subledger response ledgerId ${returnedLedgerId} does not match requested ledger ${Number(ledgerId)}.`;
      } else if (expectedEntityId && (!returnedEntityId || returnedEntityId.toLowerCase() !== expectedEntityId.toLowerCase())) {
        status = 'SCOPE_MISMATCH';
        subledgerError = `Subledger response entityId/bookId "${returnedEntityId || ''}" does not match requested scope "${expectedEntityId}".`;
      } else if (expectedGuid && returnedGuid && expectedGuid !== returnedGuid) {
        status = 'SCOPE_MISMATCH';
        subledgerError = `Subledger response moduleGuid "${returnedGuid}" does not match control account ownerModuleGuid "${expectedGuid}".`;
      } else if (returnedAsOfDate && returnedAsOfDate !== cleanDate) {
        status = 'STALE_DATA';
        subledgerError = `Subledger response asOfDate "${returnedAsOfDate}" does not match requested asOfDate "${cleanDate}".`;
      } else if (Array.isArray(subData.balances)) {
        matchedSub = subData.balances.find((b) => b.controlAccountRole === role) || null;
      }
    }

    let subledgerBalanceCents = null;
    if (matchedSub) {
      if (matchedSub.subledgerBalanceCents !== undefined && matchedSub.subledgerBalanceCents !== null) {
        const parsed = Number(matchedSub.subledgerBalanceCents);
        if (Number.isSafeInteger(parsed)) subledgerBalanceCents = parsed;
      } else if (matchedSub.subledgerBalance !== undefined && matchedSub.subledgerBalance !== null) {
        const parsed = Math.round(Number(matchedSub.subledgerBalance) * 100);
        if (Number.isSafeInteger(parsed)) subledgerBalanceCents = parsed;
      }
    }

    const pendingOutboxCount = matchedSub ? Number(matchedSub.pendingOutboxCount || 0) : 0;
    const pendingOutboxNetCents = matchedSub
      ? matchedSub.pendingOutboxNetCents !== undefined
        ? Number(matchedSub.pendingOutboxNetCents)
        : Math.round(Number(matchedSub.pendingOutboxNetAmount || 0) * 100)
      : 0;

    const varianceCents =
      subledgerBalanceCents !== null ? glBalanceCents - subledgerBalanceCents : null;
    // GL + pendingOutboxNetCents = Subledger => (GL - Subledger) + pendingOutboxNetCents = 0 (#78)
    const unexplainedVarianceCents =
      varianceCents !== null ? varianceCents + pendingOutboxNetCents : null;

    if (status === 'UNLINKED' && subledgerBalanceCents !== null) {
      if (varianceCents === 0) {
        status = 'IN_BALANCE';
      } else if (unexplainedVarianceCents === 0 && pendingOutboxCount > 0) {
        status = 'TIMING_DIFFERENCE';
      } else {
        status = 'OUT_OF_BALANCE';
      }
    }

    const overrides = overridesByAccountId.get(Number(row.id)) || [];

    return {
      accountId: Number(row.id),
      accountCode: row.code,
      accountName: row.name,
      accountType: row.type,
      controlAccountRole: role,
      ownerModuleKey: ownerKey,
      ownerModuleLabel: getOwnerModuleLabel(ownerKey),
      ownerModuleGuid: row.ownerModuleGuid || null,
      subledgerModuleKey: subData?.moduleKey || null,
      subledgerModuleGuid: subData?.moduleGuid || null,
      allowManualOverride: Boolean(row.allowManualOverride),
      glBalanceCents,
      glBalance: Number((glBalanceCents / 100).toFixed(2)),
      subledgerBalanceCents,
      subledgerBalance:
        subledgerBalanceCents !== null ? Number((subledgerBalanceCents / 100).toFixed(2)) : null,
      pendingOutboxCount,
      pendingOutboxNetCents,
      pendingOutboxNetAmount: Number((pendingOutboxNetCents / 100).toFixed(2)),
      varianceCents,
      variance: varianceCents !== null ? Number((varianceCents / 100).toFixed(2)) : null,
      unexplainedVarianceCents,
      unexplainedVariance:
        unexplainedVarianceCents !== null
          ? Number((unexplainedVarianceCents / 100).toFixed(2))
          : null,
      status,
      subledgerError,
      overrideCount: overrides.length,
      overrides,
    };
  });

  const outOfBalanceCount = items.filter((i) => i.status === 'OUT_OF_BALANCE').length;
  const inBalanceCount = items.filter((i) => i.status === 'IN_BALANCE').length;
  const timingDifferenceCount = items.filter((i) => i.status === 'TIMING_DIFFERENCE').length;
  const unlinkedCount = items.filter((i) => i.status === 'UNLINKED').length;
  const unavailableCount = items.filter((i) => i.status === 'SUBLEDGER_UNAVAILABLE').length;
  const scopeMismatchCount = items.filter((i) => i.status === 'SCOPE_MISMATCH').length;
  const staleDataCount = items.filter((i) => i.status === 'STALE_DATA').length;
  const unsupportedCount = items.filter((i) => i.status === 'UNSUPPORTED_MODULE').length;
  const invalidOwnershipCount = items.filter((i) => i.status === 'INVALID_OWNERSHIP').length;

  let overallStatus = 'IN_BALANCE';
  if (outOfBalanceCount > 0) overallStatus = 'OUT_OF_BALANCE';
  else if (invalidOwnershipCount > 0 || !integrity.healthy) overallStatus = 'INVALID_OWNERSHIP';
  else if (scopeMismatchCount > 0) overallStatus = 'SCOPE_MISMATCH';
  else if (unavailableCount > 0) overallStatus = 'SUBLEDGER_UNAVAILABLE';
  else if (staleDataCount > 0) overallStatus = 'STALE_DATA';
  else if (unlinkedCount > 0 || unsupportedCount > 0) overallStatus = 'UNLINKED';
  else if (timingDifferenceCount > 0) overallStatus = 'TIMING_DIFFERENCE';

  return {
    asOfDate: cleanDate,
    ledgerId: Number(ledgerId),
    summary: {
      totalControlAccounts: items.length,
      inBalanceCount,
      timingDifferenceCount,
      outOfBalanceCount,
      unlinkedCount,
      unavailableCount,
      scopeMismatchCount,
      staleDataCount,
      unsupportedCount,
      invalidOwnershipCount,
      manualAccountCount: integrity.manualAccountCount,
      totalOverrideJournals: overrideJournals.length,
      overallStatus,
    },
    integrity,
    items,
  };
}
