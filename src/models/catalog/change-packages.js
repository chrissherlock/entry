/**
 * Canonical serialization, SHA-256/HMAC integrity signing and verification,
 * natural-key configuration snapshot extraction, dry-run diffing, and
 * transactional configuration promotion across bookkeeping systems.
 */

import crypto from 'node:crypto';
import { LedgerError } from '../ledger/ledger.js';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { postValidatedJournalEntry } from '../ledger/journal-posting.js';

export const CHANGE_PACKAGE_SCHEMA_VERSION = 1;

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

export function computePackageIntegrity(payload, signingSecret) {
  const canonical = canonicalStringify(payload);
  const sha256Checksum = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const signatureHmac = crypto
    .createHmac('sha256', String(signingSecret || ''))
    .update(sha256Checksum, 'utf8')
    .digest('hex');
  return { sha256Checksum, signatureHmac };
}

export function verifyPackageIntegrity({ payload, sha256Checksum, signatureHmac }, signingSecret) {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, reason: 'Change package payload is missing or invalid.' };
  }
  const expected = computePackageIntegrity(payload, signingSecret);
  if (expected.sha256Checksum !== sha256Checksum) {
    return { valid: false, reason: 'SHA-256 checksum mismatch — package payload was modified.' };
  }
  if (signatureHmac && signingSecret) {
    const a = Buffer.from(String(expected.signatureHmac), 'utf8');
    const b = Buffer.from(String(signatureHmac), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {
        valid: false,
        reason: 'HMAC signature verification failed — package was not signed by this catalog or was tampered with.',
      };
    }
  }
  return { valid: true };
}

function getPrimaryLedgerId(db) {
  const row = db.prepare('SELECT id FROM ledgers ORDER BY id ASC LIMIT 1').get();
  if (!row) {
    throw new LedgerError('Target database does not have a primary ledger.', 400);
  }
  return Number(row.id);
}

/**
 * Extracts portable accounting configuration from a source system DB using natural keys
 * (account codes, tax codes, role keys, department codes) so IDs never collide across environments.
 */
export function extractConfigSnapshot(db, { includeOpeningBalances = false } = {}) {
  const ledgerId = getPrimaryLedgerId(db);

  // 1. System regional settings
  const sysSettingsRow = db
    .prepare(
      `SELECT country, timezone, locale, date_format AS dateFormat,
              time_format AS timeFormat, default_currency AS defaultCurrency
       FROM system_settings WHERE id = 1`
    )
    .get();
  const systemSettings = sysSettingsRow
    ? {
        country: sysSettingsRow.country,
        timezone: sysSettingsRow.timezone,
        locale: sysSettingsRow.locale,
        dateFormat: sysSettingsRow.dateFormat,
        timeFormat: sysSettingsRow.timeFormat,
        defaultCurrency: sysSettingsRow.defaultCurrency,
      }
    : null;

  // 2. Chart of Accounts (ordered so parents resolve cleanly by parentCode)
  const rawAccounts = db
    .prepare(
      `SELECT id, code, name, type, parent_account_id AS parentAccountId,
              is_system AS isSystem, subtype, is_contra AS isContra,
              normal_balance AS normalBalance, cash_flow_bucket AS cashFlowBucket,
              is_non_cash AS isNonCash, is_active AS isActive
       FROM accounts
       WHERE ledger_id = ?
       ORDER BY code ASC`
    )
    .all(ledgerId);
  const idToCode = new Map(rawAccounts.map((a) => [Number(a.id), a.code]));

  const accounts = rawAccounts.map((a) => ({
    code: a.code,
    name: a.name,
    type: a.type,
    parentCode: a.parentAccountId ? idToCode.get(Number(a.parentAccountId)) || null : null,
    isSystem: Boolean(a.isSystem),
    subtype: a.subtype || '',
    isContra: Boolean(a.isContra),
    normalBalance: a.normalBalance || 'debit',
    cashFlowBucket: a.cashFlowBucket || 'operating',
    isNonCash: Boolean(a.isNonCash),
    isActive: a.isActive !== 0,
  }));

  // 3. Tax Settings & Tax Codes
  const rawTaxSettings = db
    .prepare(
      `SELECT is_tax_registered AS isTaxRegistered, jurisdiction, tax_label AS taxLabel,
              reporting_basis AS reportingBasis, reporting_frequency AS reportingFrequency,
              default_price_mode AS defaultPriceMode,
              collected_account_id AS collectedAccountId, paid_account_id AS paidAccountId
       FROM tax_settings WHERE ledger_id = ?`
    )
    .get(ledgerId);
  const taxSettings = rawTaxSettings
    ? {
        isTaxRegistered: Boolean(rawTaxSettings.isTaxRegistered),
        jurisdiction: rawTaxSettings.jurisdiction || '',
        taxLabel: rawTaxSettings.taxLabel || 'GST',
        reportingBasis: rawTaxSettings.reportingBasis || 'accrual',
        reportingFrequency: rawTaxSettings.reportingFrequency || 'quarterly',
        defaultPriceMode: rawTaxSettings.defaultPriceMode || 'exclusive',
        collectedAccountCode: rawTaxSettings.collectedAccountId
          ? idToCode.get(Number(rawTaxSettings.collectedAccountId)) || null
          : null,
        paidAccountCode: rawTaxSettings.paidAccountId
          ? idToCode.get(Number(rawTaxSettings.paidAccountId)) || null
          : null,
      }
    : null;

  const taxCodes = db
    .prepare(
      `SELECT code, name, rate_bps AS rateBps, applies_to AS appliesTo,
              is_recoverable AS isRecoverable, report_category AS reportCategory,
              is_default_sales AS isDefaultSales, is_default_purchases AS isDefaultPurchases,
              is_active AS isActive
       FROM tax_codes WHERE ledger_id = ? ORDER BY code ASC`
    )
    .all(ledgerId)
    .map((t) => ({
      code: t.code,
      name: t.name,
      rateBps: Number(t.rateBps || 0),
      appliesTo: t.appliesTo || 'both',
      isRecoverable: Boolean(t.isRecoverable),
      reportCategory: t.reportCategory || '',
      isDefaultSales: Boolean(t.isDefaultSales),
      isDefaultPurchases: Boolean(t.isDefaultPurchases),
      isActive: t.isActive !== 0,
    }));

  // 4. Roles & Permissions
  const roles = db
    .prepare(
      `SELECT key, name, description, is_system AS isSystem, permissions_json AS permissionsJson
       FROM roles ORDER BY key ASC`
    )
    .all()
    .map((r) => ({
      key: r.key,
      name: r.name,
      description: r.description || '',
      isSystem: Boolean(r.isSystem),
      permissions: (() => {
        try {
          return JSON.parse(r.permissionsJson || '[]').sort();
        } catch {
          return [];
        }
      })(),
    }));

  // 5. Departments
  const departments = db
    .prepare(
      `SELECT code, name, description, is_active AS isActive
       FROM departments WHERE ledger_id = ? ORDER BY code ASC`
    )
    .all(ledgerId)
    .map((d) => ({
      code: d.code,
      name: d.name,
      description: d.description || '',
      isActive: d.isActive !== 0,
    }));

  // 6. Recurring Templates (converting accountId inside lines_json to accountCode)
  const recurringTemplates = db
    .prepare(
      `SELECT code, name, description, entry_type AS entryType,
              adjusting_category AS adjustingCategory, template_kind AS templateKind,
              frequency, start_date AS startDate, next_run_date AS nextRunDate,
              end_date AS endDate, auto_reverse AS autoReverse,
              lines_json AS linesJson, formula_json AS formulaJson, is_active AS isActive
       FROM recurring_templates WHERE ledger_id = ? ORDER BY code ASC, name ASC`
    )
    .all(ledgerId)
    .map((rt) => {
      let lines = [];
      try {
        const parsed = JSON.parse(rt.linesJson || '[]');
        lines = parsed.map((l) => {
          const { accountId, ...line } = l;
          return {
            ...line,
            accountCode: accountId ? idToCode.get(Number(accountId)) || null : line.accountCode || null,
          };
        });
      } catch {
        lines = [];
      }
      return {
        code: rt.code || '',
        name: rt.name,
        description: rt.description || '',
        entryType: rt.entryType || 'standard',
        adjustingCategory: rt.adjustingCategory || '',
        templateKind: rt.templateKind || 'fixed',
        frequency: rt.frequency || 'monthly',
        startDate: rt.startDate || '',
        nextRunDate: rt.nextRunDate || '',
        endDate: rt.endDate || null,
        autoReverse: Boolean(rt.autoReverse),
        lines,
        formulaJson: rt.formulaJson || null,
        isActive: rt.isActive !== 0,
      };
    });

  // 7. Optional Opening Balances (only if explicitly requested for first go-live)
  let openingBalances = null;
  if (includeOpeningBalances) {
    const obEntry = db
      .prepare(
        `SELECT id, entry_date AS entryDate, description
         FROM journal_entries
         WHERE ledger_id = ? AND entry_type = 'opening' AND voided_by_entry_id IS NULL
         ORDER BY id DESC LIMIT 1`
      )
      .get(ledgerId);
    if (obEntry) {
      const obLines = db
        .prepare(
          `SELECT a.code AS accountCode, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents, jl.memo
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.entry_id = ?
           ORDER BY jl.id ASC`
        )
        .all(obEntry.id);
      openingBalances = {
        entryDate: obEntry.entryDate,
        description: obEntry.description,
        lines: obLines.map((l) => ({
          accountCode: l.accountCode,
          debitCents: Number(l.debitCents || 0),
          creditCents: Number(l.creditCents || 0),
          memo: l.memo || '',
        })),
      };
    }
  }

  return {
    schemaVersion: CHANGE_PACKAGE_SCHEMA_VERSION,
    systemSettings,
    accounts,
    taxSettings,
    taxCodes,
    roles,
    departments,
    recurringTemplates,
    openingBalances,
  };
}

/**
 * Computes a Dry-Run Diff Preview between a Change Package payload and a target system DB.
 */
export function diffConfigPackage(payload, targetDb) {
  const targetSnap = extractConfigSnapshot(targetDb, { includeOpeningBalances: false });
  const targetLedgerId = getPrimaryLedgerId(targetDb);
  const warnings = [];

  const diffObjectFields = (srcObj, tgtObj, fields) => {
    if (!srcObj || !tgtObj) return [];
    const changes = [];
    for (const [key, label] of fields) {
      const fromVal = tgtObj[key] ?? '';
      const toVal = srcObj[key] ?? '';
      if (canonicalStringify(fromVal) !== canonicalStringify(toVal)) {
        changes.push({ field: label, from: fromVal, to: toVal });
      }
    }
    return changes;
  };

  const diffByKey = (srcList = [], tgtList = [], keyFn, fieldList, labelFn) => {
    const tgtMap = new Map(tgtList.map((item) => [keyFn(item), item]));
    const srcMap = new Map(srcList.map((item) => [keyFn(item), item]));
    const added = [];
    const modified = [];
    const modifiedDetails = [];
    const archived = [];

    for (const srcItem of srcList) {
      const k = keyFn(srcItem);
      const tgtItem = tgtMap.get(k);
      if (!tgtItem) {
        added.push(labelFn(srcItem));
      } else {
        const changes = diffObjectFields(srcItem, tgtItem, fieldList);
        if (changes.length > 0) {
          modified.push(labelFn(srcItem));
          modifiedDetails.push({ item: labelFn(srcItem), changes });
        }
      }
    }
    for (const tgtItem of tgtList) {
      const k = keyFn(tgtItem);
      if (!srcMap.has(k) && tgtItem.isActive !== false && !tgtItem.isSystem) {
        archived.push(labelFn(tgtItem));
      }
    }
    return { added, modified, modifiedDetails, archived };
  };

  // System settings diff
  const sysSettingsChanges = diffObjectFields(payload.systemSettings, targetSnap.systemSettings, [
    ['country', 'Country'],
    ['timezone', 'Timezone'],
    ['locale', 'Locale'],
    ['dateFormat', 'Date Format'],
    ['timeFormat', 'Time Format'],
    ['defaultCurrency', 'Default Currency'],
  ]);
  const sysSettingsChanged = sysSettingsChanges.length > 0;

  // Accounts diff
  const accountsDiff = diffByKey(
    payload.accounts || [],
    targetSnap.accounts || [],
    (a) => a.code,
    [
      ['name', 'Name'],
      ['type', 'Type'],
      ['parentCode', 'Parent Account'],
      ['subtype', 'Subtype'],
      ['isContra', 'Contra Account'],
      ['isActive', 'Active'],
    ],
    (a) => `${a.code} ${a.name}`
  );

  // Tax settings diff
  const taxSettingsChanges = diffObjectFields(payload.taxSettings, targetSnap.taxSettings, [
    ['isTaxRegistered', 'Tax Registered'],
    ['jurisdiction', 'Jurisdiction'],
    ['taxLabel', 'Tax Label'],
    ['reportingBasis', 'Reporting Basis'],
    ['reportingFrequency', 'Reporting Frequency'],
    ['defaultPriceMode', 'Price Mode'],
    ['collectedAccountCode', 'Tax Collected Account'],
    ['paidAccountCode', 'Tax Paid Account'],
  ]);
  const taxSettingsChanged = taxSettingsChanges.length > 0;

  // Tax codes diff
  const taxCodesDiff = diffByKey(
    payload.taxCodes || [],
    targetSnap.taxCodes || [],
    (t) => t.code,
    [
      ['name', 'Name'],
      ['rateBps', 'Rate (bps)'],
      ['appliesTo', 'Applies To'],
      ['isRecoverable', 'Recoverable'],
      ['isActive', 'Active'],
    ],
    (t) => `${t.code} (${(Number(t.rateBps || 0) / 100).toFixed(2)}%)`
  );

  // Roles diff (custom roles only or changed permissions)
  const rolesDiff = diffByKey(
    payload.roles || [],
    targetSnap.roles || [],
    (r) => r.key,
    [
      ['name', 'Name'],
      ['description', 'Description'],
      ['permissions', 'Permissions'],
    ],
    (r) => `${r.key} (${r.name})`
  );

  // Departments diff
  const departmentsDiff = diffByKey(
    payload.departments || [],
    targetSnap.departments || [],
    (d) => d.code,
    [
      ['name', 'Name'],
      ['description', 'Description'],
      ['isActive', 'Active'],
    ],
    (d) => `${d.code} ${d.name}`
  );

  // Recurring templates diff
  const recurringDiff = diffByKey(
    payload.recurringTemplates || [],
    targetSnap.recurringTemplates || [],
    (r) => r.code || r.name,
    [
      ['name', 'Name'],
      ['frequency', 'Frequency'],
      ['isActive', 'Active'],
      ['lines', 'Journal Lines'],
    ],
    (r) => r.name
  );

  // Opening balances check
  let openingBalancesStatus = 'not_included';
  if (payload.openingBalances && Array.isArray(payload.openingBalances.lines) && payload.openingBalances.lines.length) {
    const nonOpeningCount = Number(
      targetDb
        .prepare(
          `SELECT COUNT(*) AS count FROM journal_entries
           WHERE ledger_id = ? AND entry_type != 'opening' AND voided_by_entry_id IS NULL`
        )
        .get(targetLedgerId).count
    );
    if (nonOpeningCount > 0) {
      openingBalancesStatus = 'blocked_has_transactions';
      warnings.push(
        `Opening Balances in this package will be skipped because the target system already has ${nonOpeningCount} posted transaction(s).`
      );
    } else {
      openingBalancesStatus = 'will_apply';
    }
  }

  if (accountsDiff.archived.length > 0) {
    warnings.push(
      `${accountsDiff.archived.length} target account(s) not present in this package will be archived (never deleted) to preserve ledger history.`
    );
  }

  const totalAdded =
    accountsDiff.added.length +
    taxCodesDiff.added.length +
    rolesDiff.added.length +
    departmentsDiff.added.length +
    recurringDiff.added.length +
    (openingBalancesStatus === 'will_apply' ? 1 : 0);

  const totalModified =
    (sysSettingsChanged ? 1 : 0) +
    (taxSettingsChanged ? 1 : 0) +
    accountsDiff.modified.length +
    taxCodesDiff.modified.length +
    rolesDiff.modified.length +
    departmentsDiff.modified.length +
    recurringDiff.modified.length;

  const totalArchived =
    accountsDiff.archived.length +
    taxCodesDiff.archived.length +
    departmentsDiff.archived.length;

  return {
    summary: {
      added: totalAdded,
      modified: totalModified,
      archived: totalArchived,
      warnings: warnings.length,
    },
    warnings,
    sections: {
      systemSettings: { changed: sysSettingsChanged, changes: sysSettingsChanges },
      accounts: accountsDiff,
      taxSettings: { changed: taxSettingsChanged, changes: taxSettingsChanges },
      taxCodes: taxCodesDiff,
      roles: rolesDiff,
      departments: departmentsDiff,
      recurringTemplates: recurringDiff,
      openingBalances: {
        status: openingBalancesStatus,
        entryDate: payload.openingBalances?.entryDate || null,
        lineCount: Array.isArray(payload.openingBalances?.lines) ? payload.openingBalances.lines.length : 0,
      },
    },
  };
}

/**
 * Atomically applies a Change Package payload to a target system database.
 * NEVER overwrites posted transactions; archives removed non-system accounts instead of deleting.
 */
export function applyConfigPackage(
  payload,
  targetDb,
  { actorUsername = 'admin', packageVersion = '', migrationMeta = null } = {}
) {
  const diff = diffConfigPackage(payload, targetDb);
  const ledgerId = getPrimaryLedgerId(targetDb);
  const nowIso = utcNowIso();

  targetDb.exec('BEGIN IMMEDIATE');
  try {
    // 1. System regional settings
    if (payload.systemSettings) {
      const s = payload.systemSettings;
      targetDb
        .prepare(
          `UPDATE system_settings
           SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?,
               default_currency = ?, updated_at = ?
           WHERE id = 1`
        )
        .run(s.country, s.timezone, s.locale, s.dateFormat, s.timeFormat, s.defaultCurrency, nowIso);
    }

    // 2. Chart of Accounts (Pass 1: insert/update rows; Pass 2: link parent_account_id; Pass 3: archive missing)
    const srcAccounts = Array.isArray(payload.accounts) ? payload.accounts : [];
    const existingAccounts = targetDb
      .prepare('SELECT id, code, is_system AS isSystem FROM accounts WHERE ledger_id = ?')
      .all(ledgerId);
    const existingByCode = new Map(existingAccounts.map((a) => [a.code, a]));
    const srcAccountCodes = new Set(srcAccounts.map((a) => a.code));

    const insertAccount = targetDb.prepare(
      `INSERT INTO accounts (ledger_id, code, name, type, parent_account_id, is_system, created_at,
                             subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateAccount = targetDb.prepare(
      `UPDATE accounts
       SET name = ?, type = ?, subtype = ?, is_contra = ?, normal_balance = ?,
           cash_flow_bucket = ?, is_non_cash = ?, is_active = ?
       WHERE id = ?`
    );

    for (const acc of srcAccounts) {
      const ex = existingByCode.get(acc.code);
      if (ex) {
        updateAccount.run(
          acc.name,
          acc.type,
          acc.subtype || '',
          acc.isContra ? 1 : 0,
          acc.normalBalance || 'debit',
          acc.cashFlowBucket || 'operating',
          acc.isNonCash ? 1 : 0,
          acc.isActive === false ? 0 : 1,
          ex.id
        );
      } else {
        insertAccount.run(
          ledgerId,
          acc.code,
          acc.name,
          acc.type,
          acc.isSystem ? 1 : 0,
          nowIso,
          acc.subtype || '',
          acc.isContra ? 1 : 0,
          acc.normalBalance || 'debit',
          acc.cashFlowBucket || 'operating',
          acc.isNonCash ? 1 : 0,
          acc.isActive === false ? 0 : 1
        );
      }
    }

    // Reload code -> id map for parent linking & tax/template lookups
    const codeToId = new Map(
      targetDb
        .prepare('SELECT id, code FROM accounts WHERE ledger_id = ?')
        .all(ledgerId)
        .map((r) => [r.code, Number(r.id)])
    );

    const updateParent = targetDb.prepare('UPDATE accounts SET parent_account_id = ? WHERE id = ?');
    for (const acc of srcAccounts) {
      const id = codeToId.get(acc.code);
      const parentId = acc.parentCode ? codeToId.get(acc.parentCode) || null : null;
      if (id) updateParent.run(parentId, id);
    }

    // Archive non-system accounts absent from package (never hard-delete to preserve history)
    const archiveAccount = targetDb.prepare('UPDATE accounts SET is_active = 0 WHERE id = ?');
    for (const ex of existingAccounts) {
      if (!srcAccountCodes.has(ex.code) && !ex.isSystem) {
        archiveAccount.run(ex.id);
      }
    }

    // 3. Tax Settings & Tax Codes
    if (payload.taxSettings) {
      const ts = payload.taxSettings;
      const collectedId = ts.collectedAccountCode ? codeToId.get(ts.collectedAccountCode) || null : null;
      const paidId = ts.paidAccountCode ? codeToId.get(ts.paidAccountCode) || null : null;
      const hasRow = targetDb.prepare('SELECT 1 FROM tax_settings WHERE ledger_id = ?').get(ledgerId);
      if (hasRow) {
        targetDb
          .prepare(
            `UPDATE tax_settings
             SET is_tax_registered = ?, jurisdiction = ?, tax_label = ?, reporting_basis = ?,
                 reporting_frequency = ?, default_price_mode = ?,
                 collected_account_id = ?, paid_account_id = ?, updated_at = ?
             WHERE ledger_id = ?`
          )
          .run(
            ts.isTaxRegistered ? 1 : 0,
            ts.jurisdiction || '',
            ts.taxLabel || 'GST',
            ts.reportingBasis || 'accrual',
            ts.reportingFrequency || 'quarterly',
            ts.defaultPriceMode || 'exclusive',
            collectedId,
            paidId,
            nowIso,
            ledgerId
          );
      } else {
        targetDb
          .prepare(
            `INSERT INTO tax_settings (ledger_id, is_tax_registered, jurisdiction, tax_label, reporting_basis,
                                       reporting_frequency, tax_id_number, default_price_mode,
                                       collected_account_id, paid_account_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
          )
          .run(
            ledgerId,
            ts.isTaxRegistered ? 1 : 0,
            ts.jurisdiction || '',
            ts.taxLabel || 'GST',
            ts.reportingBasis || 'accrual',
            ts.reportingFrequency || 'quarterly',
            ts.defaultPriceMode || 'exclusive',
            collectedId,
            paidId,
            nowIso
          );
      }
    }

    const srcTaxCodes = Array.isArray(payload.taxCodes) ? payload.taxCodes : [];
    const existingTaxCodes = new Map(
      targetDb
        .prepare('SELECT id, code FROM tax_codes WHERE ledger_id = ?')
        .all(ledgerId)
        .map((r) => [r.code, Number(r.id)])
    );
    const insertTaxCode = targetDb.prepare(
      `INSERT INTO tax_codes (ledger_id, code, name, rate_bps, applies_to, is_recoverable,
                              report_category, is_default_sales, is_default_purchases, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateTaxCode = targetDb.prepare(
      `UPDATE tax_codes
       SET name = ?, rate_bps = ?, applies_to = ?, is_recoverable = ?, report_category = ?,
           is_default_sales = ?, is_default_purchases = ?, is_active = ?
       WHERE id = ?`
    );
    for (const tc of srcTaxCodes) {
      const exId = existingTaxCodes.get(tc.code);
      if (exId) {
        updateTaxCode.run(
          tc.name,
          Number(tc.rateBps || 0),
          tc.appliesTo || 'both',
          tc.isRecoverable ? 1 : 0,
          tc.reportCategory || '',
          tc.isDefaultSales ? 1 : 0,
          tc.isDefaultPurchases ? 1 : 0,
          tc.isActive === false ? 0 : 1,
          exId
        );
      } else {
        insertTaxCode.run(
          ledgerId,
          tc.code,
          tc.name,
          Number(tc.rateBps || 0),
          tc.appliesTo || 'both',
          tc.isRecoverable ? 1 : 0,
          tc.reportCategory || '',
          tc.isDefaultSales ? 1 : 0,
          tc.isDefaultPurchases ? 1 : 0,
          tc.isActive === false ? 0 : 1,
          nowIso
        );
      }
    }

    // 4. Roles & Permissions
    const srcRoles = Array.isArray(payload.roles) ? payload.roles : [];
    const existingRoles = new Set(targetDb.prepare('SELECT key FROM roles').all().map((r) => r.key));
    const insertRole = targetDb.prepare(
      `INSERT INTO roles (key, name, description, is_system, permissions_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const updateRole = targetDb.prepare(
      `UPDATE roles SET name = ?, description = ?, permissions_json = ?, updated_at = ? WHERE key = ?`
    );
    for (const r of srcRoles) {
      const permsJson = JSON.stringify(Array.isArray(r.permissions) ? r.permissions : []);
      if (existingRoles.has(r.key)) {
        updateRole.run(r.name, r.description || '', permsJson, nowIso, r.key);
      } else {
        insertRole.run(r.key, r.name, r.description || '', r.isSystem ? 1 : 0, permsJson, nowIso, nowIso);
      }
    }

    // 5. Departments
    const srcDepts = Array.isArray(payload.departments) ? payload.departments : [];
    const existingDepts = new Map(
      targetDb
        .prepare('SELECT id, code FROM departments WHERE ledger_id = ?')
        .all(ledgerId)
        .map((d) => [d.code, Number(d.id)])
    );
    const insertDept = targetDb.prepare(
      `INSERT INTO departments (ledger_id, code, name, description, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const updateDept = targetDb.prepare(
      `UPDATE departments SET name = ?, description = ?, is_active = ? WHERE id = ?`
    );
    for (const d of srcDepts) {
      const exId = existingDepts.get(d.code);
      if (exId) {
        updateDept.run(d.name, d.description || '', d.isActive === false ? 0 : 1, exId);
      } else {
        insertDept.run(ledgerId, d.code, d.name, d.description || '', d.isActive === false ? 0 : 1, nowIso);
      }
    }

    // 6. Recurring Templates
    const srcTemplates = Array.isArray(payload.recurringTemplates) ? payload.recurringTemplates : [];
    const existingTemplates = new Map(
      targetDb
        .prepare('SELECT id, code, name FROM recurring_templates WHERE ledger_id = ?')
        .all(ledgerId)
        .map((t) => [t.code || t.name, Number(t.id)])
    );
    const insertTpl = targetDb.prepare(
      `INSERT INTO recurring_templates (ledger_id, code, name, description, entry_type, adjusting_category,
                                        template_kind, frequency, start_date, next_run_date, end_date,
                                        auto_reverse, lines_json, formula_json, is_active, created_by_username, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateTpl = targetDb.prepare(
      `UPDATE recurring_templates
       SET name = ?, description = ?, entry_type = ?, adjusting_category = ?, template_kind = ?,
           frequency = ?, auto_reverse = ?, lines_json = ?, formula_json = ?, is_active = ?
       WHERE id = ?`
    );
    for (const rt of srcTemplates) {
      const resolvedLines = (rt.lines || []).map((l) => ({
        ...l,
        accountId: l.accountCode ? codeToId.get(l.accountCode) || null : null,
      }));
      const linesJson = JSON.stringify(resolvedLines);
      const exId = existingTemplates.get(rt.code || rt.name);
      if (exId) {
        updateTpl.run(
          rt.name,
          rt.description || '',
          rt.entryType || 'standard',
          rt.adjustingCategory || '',
          rt.templateKind || 'fixed',
          rt.frequency || 'monthly',
          rt.autoReverse ? 1 : 0,
          linesJson,
          rt.formulaJson || null,
          rt.isActive === false ? 0 : 1,
          exId
        );
      } else {
        insertTpl.run(
          ledgerId,
          rt.code || '',
          rt.name,
          rt.description || '',
          rt.entryType || 'standard',
          rt.adjustingCategory || '',
          rt.templateKind || 'fixed',
          rt.frequency || 'monthly',
          rt.startDate || nowIso.slice(0, 10),
          rt.nextRunDate || rt.startDate || nowIso.slice(0, 10),
          rt.endDate || null,
          rt.autoReverse ? 1 : 0,
          linesJson,
          rt.formulaJson || null,
          rt.isActive === false ? 0 : 1,
          actorUsername,
          nowIso
        );
      }
    }

    // 7. Optional Opening Balances (STRICT first go-live guard)
    if (
      diff.sections.openingBalances.status === 'will_apply' &&
      payload.openingBalances?.lines?.length
    ) {
      // Remove any prior opening entry before inserting the promoted opening entry
      const priorOb = targetDb
        .prepare("SELECT id FROM journal_entries WHERE ledger_id = ? AND entry_type = 'opening'")
        .all(ledgerId);
      for (const row of priorOb) {
        targetDb.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(row.id);
        targetDb.prepare('DELETE FROM journal_entries WHERE id = ?').run(row.id);
      }
      const resolvedOpeningLines = payload.openingBalances.lines.map((l) => {
        const accId = codeToId.get(l.accountCode);
        if (!accId) {
          throw new LedgerError(`Opening balance references unknown account code "${l.accountCode}".`, 400);
        }
        return {
          accountId: accId,
          debitCents: Number(l.debitCents || 0),
          creditCents: Number(l.creditCents || 0),
          memo: l.memo || '',
        };
      });
      postValidatedJournalEntry(targetDb, {
        header: {
          ledgerId,
          entryDate: payload.openingBalances.entryDate || nowIso.slice(0, 10),
          description: payload.openingBalances.description || 'Opening Balances (Promoted)',
          entryType: 'opening',
          createdByUsername: actorUsername,
          createdAt: nowIso,
        },
        lines: resolvedOpeningLines,
        allowClosedPeriod: true,
        systemOriginReason: 'change-packages release promotion opening balances',
        ErrorClass: LedgerError,
      });
    }

    // 8. Consolidated, auditor-grade migration audit record inside target system DB
    const meta = migrationMeta || {};
    const isPromotion = Boolean(meta.packageId || meta.stageTransition);
    const auditAction = isPromotion ? 'migration.promote' : 'config.package_apply';
    const auditTargetType = isPromotion ? 'migration' : 'system';
    const auditTargetId = String(meta.version || packageVersion || ledgerId);
    const stagePrefix = meta.stageTransition ? `${meta.stageTransition} · ` : '';
    const titlePart = meta.title ? `: ${meta.title}` : '';
    const auditTargetLabel = isPromotion
      ? `${stagePrefix}${meta.version || packageVersion || 'Package'}${titlePart}`
      : `Applied Configuration Snapshot ${packageVersion || ''}`.trim();

    const consolidatedDetails = {
      provenance: {
        contractVersion: 1,
        initiatingActorId: String(meta.catalogActorId ?? actorUsername ?? 'catalog_admin'),
        initiatingActorType: 'catalog_admin',
        initiatingActorLabel: String(actorUsername || 'catalog_admin'),
        technicalProducer: 'entry.catalog',
        postingAuthority: 'entry.books.migration_apply',
        catalogAuditEventId: meta.catalogAuditEventId ?? null,
        catalogRequestId: String(meta.catalogRequestId || ''),
        promotionCorrelationId: String(meta.promotionCorrelationId || meta.catalogRequestId || crypto.randomUUID()),
        initiatedAt: String(meta.initiatedAt || nowIso),
      },
      migration: {
        packageId: meta.packageId ?? null,
        version: meta.version || packageVersion || '',
        title: meta.title || '',
        notes: meta.notes || '',
        pipelineName: meta.pipelineName || '',
        sourceSystem: meta.sourceSystem || '',
        sourceEnvironment: meta.sourceEnvironment || '',
        targetSystem: meta.targetSystem || '',
        targetEnvironment: meta.targetEnvironment || '',
        stageTransition: meta.stageTransition || '',
        sha256Checksum: meta.sha256Checksum || '',
        testVerifiedBy: meta.testVerifiedBy || null,
        testVerifiedAt: meta.testVerifiedAt || null,
        backupFilename: meta.backupFilename || '',
        promotionCorrelationId: String(meta.promotionCorrelationId || meta.catalogRequestId || ''),
      },
      summary: diff.summary,
      warnings: diff.warnings,
      changes: diff.sections,
    };

    targetDb
      .prepare(
        `INSERT INTO audit_logs (actor_user_id, actor_username, actor_duty, actor_role, action, target_type, target_id, target_label, details_json, created_at)
         VALUES (NULL, ?, 'admin', 'catalog_admin', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        actorUsername,
        auditAction,
        auditTargetType,
        auditTargetId,
        auditTargetLabel,
        JSON.stringify(consolidatedDetails),
        nowIso
      );

    targetDb.exec('COMMIT');
  } catch (err) {
    try {
      targetDb.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  return diff;
}
