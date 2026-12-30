/**
 * Indirect tax configuration, jurisdiction presets, integer-cent tax
 * calculations, taxed transaction posting, tax return reports, and tax
 * settlement journal entries.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { defaultNormalBalanceForType } from '../ledger/db.js';
import { LedgerError, parseAmountToCents } from '../ledger/ledger.js';

export const TAX_JURISDICTION_PRESETS = {
  AU: {
    code: 'AU',
    name: 'Australia — GST (10%) & ATO BAS',
    taxLabel: 'GST',
    taxIdLabel: 'ABN',
    returnTitle: 'Australian Business Activity Statement (BAS)',
    defaultPriceMode: 'inclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'GST Collected' },
    paidAccount: { code: '2210', name: 'GST Paid (Clearing)' },
    codes: [
      {
        code: 'GST',
        name: 'GST (10%)',
        rateBps: 1000,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: true,
      },
      {
        code: 'GST_CAP',
        name: 'GST on Capital Purchases (10%)',
        rateBps: 1000,
        appliesTo: 'purchases',
        isRecoverable: true,
        reportCategory: 'capital_purchases',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'GST_FREE',
        name: 'GST-Free (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'INPUT_TAXED',
        name: 'Input-Taxed (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'exempt',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'BAS_EXCL',
        name: 'BAS Excluded (No GST)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'out_of_scope',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
    ],
  },
  NZ: {
    code: 'NZ',
    name: 'New Zealand — GST (15%) & IRD Return',
    taxLabel: 'GST',
    taxIdLabel: 'IRD / GST Number',
    returnTitle: 'New Zealand IRD GST Return',
    defaultPriceMode: 'inclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'GST Collected' },
    paidAccount: { code: '2210', name: 'GST Paid (Clearing)' },
    codes: [
      {
        code: 'GST15',
        name: 'NZ GST (15%)',
        rateBps: 1500,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: true,
      },
      {
        code: 'ZERO',
        name: 'Zero-Rated (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'EXEMPT',
        name: 'Exempt / No GST (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'exempt',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
    ],
  },
  GB: {
    code: 'GB',
    name: 'United Kingdom — VAT (20% / 5% / 0%) & HMRC Return',
    taxLabel: 'VAT',
    taxIdLabel: 'VAT Registration Number',
    returnTitle: 'UK HMRC VAT Return',
    defaultPriceMode: 'inclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'VAT Output (Collected)' },
    paidAccount: { code: '2210', name: 'VAT Input (Clearing)' },
    codes: [
      {
        code: 'VAT20',
        name: 'Standard Rate VAT (20%)',
        rateBps: 2000,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: true,
      },
      {
        code: 'VAT5',
        name: 'Reduced Rate VAT (5%)',
        rateBps: 500,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'VAT0',
        name: 'Zero-Rated VAT (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'EXEMPT',
        name: 'Exempt from VAT (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'exempt',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'NO_VAT',
        name: 'Outside Scope of VAT',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'out_of_scope',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
    ],
  },
  EU: {
    code: 'EU',
    name: 'European Union — VAT (Standard / Reduced / Zero)',
    taxLabel: 'VAT',
    taxIdLabel: 'EU VAT ID',
    returnTitle: 'EU VAT Return Summary',
    defaultPriceMode: 'inclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'VAT Output (Collected)' },
    paidAccount: { code: '2210', name: 'VAT Input (Clearing)' },
    codes: [
      {
        code: 'VAT_STD',
        name: 'Standard VAT (21%)',
        rateBps: 2100,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: true,
      },
      {
        code: 'VAT_RED',
        name: 'Reduced VAT (9%)',
        rateBps: 900,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'VAT_ZERO',
        name: 'Zero-Rated / Intra-EU (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'EXEMPT',
        name: 'VAT Exempt (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'exempt',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
    ],
  },
  CA: {
    code: 'CA',
    name: 'Canada — GST (5%) / HST (13%) & CRA Return',
    taxLabel: 'GST/HST',
    taxIdLabel: 'CRA Business Number (BN)',
    returnTitle: 'Canada CRA GST/HST Return',
    defaultPriceMode: 'exclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'GST/HST Collected' },
    paidAccount: { code: '2210', name: 'GST/HST ITC (Clearing)' },
    codes: [
      {
        code: 'GST5',
        name: 'Federal GST (5%)',
        rateBps: 500,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: true,
      },
      {
        code: 'HST13',
        name: 'Ontario HST (13%)',
        rateBps: 1300,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'standard',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'ZERO',
        name: 'Zero-Rated (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: true,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
      {
        code: 'EXEMPT',
        name: 'Exempt (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'exempt',
        isDefaultSales: false,
        isDefaultPurchases: false,
      },
    ],
  },
  US: {
    code: 'US',
    name: 'United States — Sales Tax (Non-Recoverable)',
    taxLabel: 'Sales Tax',
    taxIdLabel: 'Sales Tax Permit / EIN',
    returnTitle: 'US Sales Tax Liability Report',
    defaultPriceMode: 'exclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'Sales Tax Payable' },
    paidAccount: null,
    codes: [
      {
        code: 'SALES_TAX',
        name: 'State & Local Sales Tax (8.25%)',
        rateBps: 825,
        appliesTo: 'sales',
        isRecoverable: false,
        reportCategory: 'standard',
        isDefaultSales: true,
        isDefaultPurchases: false,
      },
      {
        code: 'TAX_EXEMPT',
        name: 'Tax-Exempt / Resale (0%)',
        rateBps: 0,
        appliesTo: 'both',
        isRecoverable: false,
        reportCategory: 'tax_free',
        isDefaultSales: false,
        isDefaultPurchases: true,
      },
    ],
  },
  CUSTOM: {
    code: 'CUSTOM',
    name: 'Custom Jurisdiction / Tax System',
    taxLabel: 'Tax',
    taxIdLabel: 'Tax Registration ID',
    returnTitle: 'Indirect Tax Summary Report',
    defaultPriceMode: 'exclusive',
    defaultFrequency: 'quarterly',
    collectedAccount: { code: '2200', name: 'Tax Collected' },
    paidAccount: { code: '2210', name: 'Tax Paid (Clearing)' },
    codes: [],
  },
};

/**
 * Exact integer-cent tax calculation (zero floating-point drift).
 * rateBps: basis points (1000 = 10.00%, 825 = 8.25%).
 */
export function calculateTaxBreakdown({ amountCents, rateBps = 0, priceMode = 'inclusive' }) {
  const amt = Math.round(Number(amountCents || 0));
  const bps = Math.max(0, Math.round(Number(rateBps || 0)));
  if (amt <= 0 || bps === 0) {
    return { netCents: amt, taxCents: 0, grossCents: amt, rateBps: bps, priceMode };
  }
  if (priceMode === 'exclusive') {
    const taxCents = Math.round((amt * bps) / 10000);
    return {
      netCents: amt,
      taxCents,
      grossCents: amt + taxCents,
      rateBps: bps,
      priceMode: 'exclusive',
    };
  }
  // Tax-inclusive
  const taxCents = Math.round((amt * bps) / (10000 + bps));
  return {
    netCents: amt - taxCents,
    taxCents,
    grossCents: amt,
    rateBps: bps,
    priceMode: 'inclusive',
  };
}

export function createTaxEngine(db, ledger, { now = utcNowIso } = {}) {
  if (typeof now !== 'function') {
    throw new TypeError('Tax engine clock must be a function returning an ISO timestamp.');
  }
  function insertTaxCodeVersion(taxCodeId, ledgerId, policy, effectiveFrom, provenance = 'configured') {
    const date = String(effectiveFrom || now().slice(0, 10)).trim();
    const parsedDate = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      throw new LedgerError('effectiveFrom must be a valid YYYY-MM-DD date.', 400, 'INVALID_TAX_EFFECTIVE_DATE');
    }
    const latest = db.prepare(
      'SELECT effective_from AS effectiveFrom, provenance FROM tax_code_versions WHERE tax_code_id = ? ORDER BY effective_from DESC, id DESC LIMIT 1'
    ).get(Number(taxCodeId));
    // A jurisdiction preset is the first authoritative policy after the
    // migration's explicitly unknown legacy baseline. It must become usable
    // immediately, even when both rows share the migration calendar date.
    // The version ID is the deterministic same-day tie-breaker everywhere.
    const replacesUnknownBaseline = latest &&
      date === String(latest.effectiveFrom) &&
      latest.provenance === 'legacy_baseline_unknown' &&
      provenance === 'jurisdiction_preset';
    if (latest && (date < String(latest.effectiveFrom) ||
        (date === String(latest.effectiveFrom) && !replacesUnknownBaseline))) {
      throw new LedgerError('A tax-code version must have an effective date later than the latest recorded version.', 409, 'TAX_CODE_VERSION_DATE_CONFLICT', { latestEffectiveFrom: latest.effectiveFrom, requestedEffectiveFrom: date });
    }
    db.prepare(`
      INSERT INTO tax_code_versions (
        ledger_id, tax_code_id, effective_from, rate_bps, applies_to,
        is_recoverable, report_category, is_active, provenance
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(Number(ledgerId), Number(taxCodeId), date, Number(policy.rateBps),
      String(policy.appliesTo || 'both'), policy.isRecoverable ? 1 : 0,
      String(policy.reportCategory || 'standard'), policy.isActive ? 1 : 0, provenance);
  }

  function nextTaxCodeEffectiveDate(taxCodeId) {
    const today = now().slice(0, 10);
    const latest = db.prepare(
      'SELECT effective_from AS effectiveFrom, provenance FROM tax_code_versions WHERE tax_code_id = ? ORDER BY effective_from DESC, id DESC LIMIT 1'
    ).get(Number(taxCodeId));
    if (!latest || String(latest.effectiveFrom) < today ||
        (String(latest.effectiveFrom) === today && latest.provenance === 'legacy_baseline_unknown')) return today;
    const next = new Date(`${latest.effectiveFrom}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
  }

  function getTaxCodeVersion(ledgerId, code, effectiveDate) {
    const active = ledger.resolveLedger(ledgerId);
    const date = String(effectiveDate || now().slice(0, 10)).trim();
    const parsedDate = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      throw new LedgerError('effectiveDate must be a valid YYYY-MM-DD date.', 400, 'INVALID_TAX_EFFECTIVE_DATE');
    }
    const row = db.prepare(`
      SELECT tc.id AS taxCodeId, tc.code, tc.name, v.id AS versionId,
             v.effective_from AS effectiveFrom, v.rate_bps AS rateBps,
             v.applies_to AS appliesTo, v.is_recoverable AS isRecoverable,
             v.report_category AS reportCategory, v.is_active AS isActive,
             v.provenance
      FROM tax_codes tc
      JOIN tax_code_versions v ON v.tax_code_id = tc.id AND v.ledger_id = tc.ledger_id
      WHERE tc.ledger_id = ? AND tc.code = ? COLLATE NOCASE AND v.effective_from <= ?
      ORDER BY v.effective_from DESC, v.id DESC LIMIT 1
    `).get(active.id, String(code || '').trim(), date);
    if (!row) return null;
    return {
      taxCodeId: Number(row.taxCodeId), versionId: Number(row.versionId),
      code: row.code, name: row.name, effectiveFrom: row.effectiveFrom,
      rateBps: Number(row.rateBps), appliesTo: row.appliesTo,
      isRecoverable: Boolean(row.isRecoverable), reportCategory: row.reportCategory,
      isActive: Boolean(row.isActive), provenance: row.provenance,
    };
  }
  function mapSettingsRow(row, ledgerId) {
    const jur = row?.jurisdiction && TAX_JURISDICTION_PRESETS[row.jurisdiction]
      ? row.jurisdiction
      : 'AU';
    const preset = TAX_JURISDICTION_PRESETS[jur];
    return {
      ledgerId: Number(ledgerId),
      isTaxRegistered: Boolean(row?.isTaxRegistered),
      jurisdiction: jur,
      jurisdictionName: preset.name,
      taxLabel: row?.taxLabel || preset.taxLabel,
      taxIdLabel: preset.taxIdLabel,
      returnTitle: preset.returnTitle,
      reportingBasis: row?.reportingBasis || 'accrual',
      reportingFrequency: row?.reportingFrequency || preset.defaultFrequency,
      taxIdNumber: row?.taxIdNumber || '',
      defaultPriceMode: row?.defaultPriceMode || preset.defaultPriceMode,
      collectedAccountId: row?.collectedAccountId ? Number(row.collectedAccountId) : null,
      paidAccountId: row?.paidAccountId ? Number(row.paidAccountId) : null,
      updatedAt: row?.updatedAt || now(),
    };
  }

  function mapTaxCodeRow(row) {
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      code: row.code,
      name: row.name,
      rateBps: Number(row.rateBps || 0),
      ratePercent: Number(row.rateBps || 0) / 100,
      appliesTo: row.appliesTo || 'both',
      isRecoverable: Boolean(row.isRecoverable),
      reportCategory: row.reportCategory || 'standard',
      versionId: row.versionId === null || row.versionId === undefined ? null : Number(row.versionId),
      effectiveFrom: row.effectiveFrom || null,
      provenance: row.provenance || null,
      isDefaultSales: Boolean(row.isDefaultSales),
      isDefaultPurchases: Boolean(row.isDefaultPurchases),
      isActive: Boolean(row.isActive),
    };
  }

  function getSettings(ledgerId) {
    const active = ledger.resolveLedger(ledgerId);
    const row = db
      .prepare(
        `SELECT ledger_id AS ledgerId, is_tax_registered AS isTaxRegistered, jurisdiction,
                tax_label AS taxLabel, reporting_basis AS reportingBasis,
                reporting_frequency AS reportingFrequency, tax_id_number AS taxIdNumber,
                default_price_mode AS defaultPriceMode, collected_account_id AS collectedAccountId,
                paid_account_id AS paidAccountId, updated_at AS updatedAt
         FROM tax_settings WHERE ledger_id = ?`
      )
      .get(active.id);
    return mapSettingsRow(row, active.id);
  }

  function listTaxCodes(ledgerId, { includeInactive = false, effectiveDate = null } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const date = String(effectiveDate || now().slice(0, 10)).trim();
    const parsedDate = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      throw new LedgerError('effectiveDate must be a valid YYYY-MM-DD date.', 400, 'INVALID_TAX_EFFECTIVE_DATE');
    }
    const rows = db
      .prepare(
        `SELECT tc.id, tc.ledger_id AS ledgerId, tc.code, tc.name,
                v.rate_bps AS rateBps,
                v.applies_to AS appliesTo,
                v.is_recoverable AS isRecoverable,
                v.report_category AS reportCategory,
                v.id AS versionId, v.effective_from AS effectiveFrom, v.provenance,
                tc.is_default_sales AS isDefaultSales, tc.is_default_purchases AS isDefaultPurchases,
                v.is_active AS isActive
         FROM tax_codes tc
         LEFT JOIN tax_code_versions v ON v.id = (
           SELECT version.id FROM tax_code_versions version
           WHERE version.tax_code_id = tc.id AND version.ledger_id = tc.ledger_id
             AND version.effective_from <= ?
           ORDER BY version.effective_from DESC, version.id DESC LIMIT 1
         )
         WHERE tc.ledger_id = ?
         ORDER BY isActive DESC, rateBps DESC, tc.code ASC`
      )
      .all(date, active.id)
      .map(mapTaxCodeRow);
    return includeInactive ? rows : rows.filter((c) => c.isActive);
  }

  function listTaxCodeVersions(ledgerId, taxCodeId) {
    const active = ledger.resolveLedger(ledgerId);
    const taxCode = db.prepare(
      'SELECT id, code FROM tax_codes WHERE id = ? AND ledger_id = ?'
    ).get(Number(taxCodeId), active.id);
    if (!taxCode) throw new LedgerError('Tax code not found.', 404, 'TAX_CODE_NOT_FOUND');
    return db.prepare(`
      SELECT id AS versionId, effective_from AS effectiveFrom, rate_bps AS rateBps,
             applies_to AS appliesTo, is_recoverable AS isRecoverable,
             report_category AS reportCategory, is_active AS isActive,
             provenance, created_at AS createdAt
      FROM tax_code_versions
      WHERE ledger_id = ? AND tax_code_id = ?
      ORDER BY effective_from DESC, id DESC
    `).all(active.id, Number(taxCode.id)).map((row) => ({
      versionId: Number(row.versionId),
      effectiveFrom: row.effectiveFrom,
      rateBps: Number(row.rateBps),
      appliesTo: row.appliesTo,
      isRecoverable: Boolean(row.isRecoverable),
      reportCategory: row.reportCategory,
      isActive: Boolean(row.isActive),
      provenance: row.provenance,
      createdAt: row.createdAt,
    }));
  }

  function listJurisdictionPresets() {
    return Object.values(TAX_JURISDICTION_PRESETS).map((p) => ({
      code: p.code,
      name: p.name,
      taxLabel: p.taxLabel,
      taxIdLabel: p.taxIdLabel,
      returnTitle: p.returnTitle,
      defaultPriceMode: p.defaultPriceMode,
      defaultFrequency: p.defaultFrequency,
      hasRecoverableInputTax: Boolean(p.paidAccount),
      codes: p.codes,
    }));
  }

  function getTaxConfig(ledgerId, effectiveDate = null) {
    const active = ledger.resolveLedger(ledgerId);
    return {
      settings: getSettings(active.id),
      codes: listTaxCodes(active.id, { includeInactive: true, effectiveDate }),
      presets: listJurisdictionPresets(),
    };
  }

  function ensureTaxAccount(ledgerId, spec, isContra) {
    if (!spec) return null;
    const accounts = db
      .prepare('SELECT id, code, name, type, is_contra AS isContra FROM accounts WHERE ledger_id = ?')
      .all(ledgerId);

    // Reuse existing account by exact code or matching name
    const byCode = accounts.find((a) => a.code === spec.code);
    if (byCode && byCode.type === 'liability') {
      return Number(byCode.id);
    }
    const byName = accounts.find(
      (a) => a.name.toLowerCase() === spec.name.toLowerCase() && a.type === 'liability'
    );
    if (byName) return Number(byName.id);

    // Find next free 22xx code if spec.code is taken by a different account type
    let candidateCode = spec.code;
    const usedCodes = new Set(accounts.map((a) => a.code));
    let num = Number(spec.code) || 2200;
    while (usedCodes.has(candidateCode)) {
      num += 1;
      candidateCode = String(num);
    }

    const normalBalance = defaultNormalBalanceForType('liability', isContra);
    const info = db
      .prepare(
        `INSERT INTO accounts (
          ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system
        ) VALUES (?, ?, ?, 'liability', 'current_liability', ?, ?, 'operating', 0, 1, 0)`
      )
      .run(ledgerId, candidateCode, spec.name, isContra ? 1 : 0, normalBalance);
    return Number(info.lastInsertRowid);
  }

  function applyJurisdictionPreset(
    ledgerId,
    {
      jurisdiction = 'AU',
      taxIdNumber = '',
      reportingBasis = 'accrual',
      reportingFrequency,
      defaultPriceMode,
      enable = true,
    } = {}
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const jurKey = String(jurisdiction || 'AU').toUpperCase();
    const preset = TAX_JURISDICTION_PRESETS[jurKey];
    if (!preset) {
      throw new LedgerError(`Unsupported tax jurisdiction "${jurisdiction}".`, 400);
    }

    const basis = reportingBasis === 'cash' ? 'cash' : 'accrual';
    const freq = ['monthly', 'quarterly', 'annual'].includes(reportingFrequency)
      ? reportingFrequency
      : preset.defaultFrequency;
    const priceMode = ['inclusive', 'exclusive'].includes(defaultPriceMode)
      ? defaultPriceMode
      : preset.defaultPriceMode;

    runInTransaction(db, () => {
      const collectedId = ensureTaxAccount(active.id, preset.collectedAccount, false);
      const paidId = preset.paidAccount ? ensureTaxAccount(active.id, preset.paidAccount, true) : null;

      db.prepare(
        `INSERT INTO tax_settings (
          ledger_id, is_tax_registered, jurisdiction, tax_label, reporting_basis,
          reporting_frequency, tax_id_number, default_price_mode,
          collected_account_id, paid_account_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(ledger_id) DO UPDATE SET
          is_tax_registered = excluded.is_tax_registered,
          jurisdiction = excluded.jurisdiction,
          tax_label = excluded.tax_label,
          reporting_basis = excluded.reporting_basis,
          reporting_frequency = excluded.reporting_frequency,
          tax_id_number = excluded.tax_id_number,
          default_price_mode = excluded.default_price_mode,
          collected_account_id = excluded.collected_account_id,
          paid_account_id = excluded.paid_account_id,
          updated_at = excluded.updated_at`
      ).run(
        active.id,
        enable ? 1 : 0,
        preset.code,
        preset.taxLabel,
        basis,
        freq,
        String(taxIdNumber || '').trim().slice(0, 60),
        priceMode,
        collectedId,
        paidId,
        now()
      );

      // Deactivate old preset codes that aren't in the new preset, then upsert new preset codes
      if (preset.codes.length > 0) {
        const newCodeSet = new Set(preset.codes.map((c) => c.code.toUpperCase()));
        const existingCodes = db
          .prepare('SELECT id, code FROM tax_codes WHERE ledger_id = ?')
          .all(active.id);
        for (const row of existingCodes) {
          if (!newCodeSet.has(row.code.toUpperCase())) {
            db.prepare(
              'UPDATE tax_codes SET is_default_sales = 0, is_default_purchases = 0 WHERE id = ?'
            ).run(row.id);
          }
        }
        const upsertCode = db.prepare(
          `INSERT INTO tax_codes (
            ledger_id, code, name, rate_bps, applies_to, is_recoverable,
            report_category, is_default_sales, is_default_purchases, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(ledger_id, code) DO UPDATE SET
            name = excluded.name,
            rate_bps = excluded.rate_bps,
            applies_to = excluded.applies_to,
            is_recoverable = excluded.is_recoverable,
            report_category = excluded.report_category,
            is_default_sales = excluded.is_default_sales,
            is_default_purchases = excluded.is_default_purchases,
            is_active = 1`
        );
        const nowTimestamp = now();
        for (const c of preset.codes) {
          upsertCode.run(
            active.id,
            c.code,
            c.name,
            c.rateBps,
            c.appliesTo,
            c.isRecoverable ? 1 : 0,
            c.reportCategory,
            c.isDefaultSales ? 1 : 0,
            c.isDefaultPurchases ? 1 : 0,
            nowTimestamp
          );
          const taxCodeRow = db.prepare('SELECT id FROM tax_codes WHERE ledger_id = ? AND code = ? COLLATE NOCASE').get(active.id, c.code);
          const latestVersion = db.prepare('SELECT rate_bps AS rateBps, applies_to AS appliesTo, is_recoverable AS isRecoverable, report_category AS reportCategory, is_active AS isActive, provenance FROM tax_code_versions WHERE tax_code_id = ? ORDER BY effective_from DESC, id DESC LIMIT 1').get(Number(taxCodeRow.id));
          if (!latestVersion || latestVersion.provenance === 'legacy_baseline_unknown' ||
              Number(latestVersion.rateBps) !== Number(c.rateBps) ||
              latestVersion.appliesTo !== c.appliesTo ||
              Number(latestVersion.isRecoverable) !== (c.isRecoverable ? 1 : 0) ||
              latestVersion.reportCategory !== c.reportCategory ||
              Number(latestVersion.isActive) !== 1) {
            insertTaxCodeVersion(taxCodeRow.id, active.id, { rateBps: c.rateBps, appliesTo: c.appliesTo, isRecoverable: c.isRecoverable, reportCategory: c.reportCategory, isActive: true }, nextTaxCodeEffectiveDate(taxCodeRow.id), 'jurisdiction_preset');
          }
        }
      }
    });

    return getTaxConfig(active.id);
  }

  function updateTaxSettings(ledgerId, updates = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const cur = getSettings(active.id);

    const next = {
      isTaxRegistered:
        updates.isTaxRegistered !== undefined ? Boolean(updates.isTaxRegistered) : cur.isTaxRegistered,
      jurisdiction:
        updates.jurisdiction && TAX_JURISDICTION_PRESETS[String(updates.jurisdiction).toUpperCase()]
          ? String(updates.jurisdiction).toUpperCase()
          : cur.jurisdiction,
      taxLabel:
        updates.taxLabel !== undefined && String(updates.taxLabel).trim()
          ? String(updates.taxLabel).trim().slice(0, 30)
          : cur.taxLabel,
      reportingBasis:
        updates.reportingBasis === 'cash' || updates.reportingBasis === 'accrual'
          ? updates.reportingBasis
          : cur.reportingBasis,
      reportingFrequency: ['monthly', 'quarterly', 'annual'].includes(updates.reportingFrequency)
        ? updates.reportingFrequency
        : cur.reportingFrequency,
      taxIdNumber:
        updates.taxIdNumber !== undefined
          ? String(updates.taxIdNumber).trim().slice(0, 60)
          : cur.taxIdNumber,
      defaultPriceMode: ['inclusive', 'exclusive'].includes(updates.defaultPriceMode)
        ? updates.defaultPriceMode
        : cur.defaultPriceMode,
      collectedAccountId:
        updates.collectedAccountId !== undefined
          ? updates.collectedAccountId
            ? Number(updates.collectedAccountId)
            : null
          : cur.collectedAccountId,
      paidAccountId:
        updates.paidAccountId !== undefined
          ? updates.paidAccountId
            ? Number(updates.paidAccountId)
            : null
          : cur.paidAccountId,
    };

    db.prepare(
      `INSERT INTO tax_settings (
        ledger_id, is_tax_registered, jurisdiction, tax_label, reporting_basis,
        reporting_frequency, tax_id_number, default_price_mode,
        collected_account_id, paid_account_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ledger_id) DO UPDATE SET
        is_tax_registered = excluded.is_tax_registered,
        jurisdiction = excluded.jurisdiction,
        tax_label = excluded.tax_label,
        reporting_basis = excluded.reporting_basis,
        reporting_frequency = excluded.reporting_frequency,
        tax_id_number = excluded.tax_id_number,
        default_price_mode = excluded.default_price_mode,
        collected_account_id = excluded.collected_account_id,
        paid_account_id = excluded.paid_account_id,
        updated_at = excluded.updated_at`
    ).run(
      active.id,
      next.isTaxRegistered ? 1 : 0,
      next.jurisdiction,
      next.taxLabel,
      next.reportingBasis,
      next.reportingFrequency,
      next.taxIdNumber,
      next.defaultPriceMode,
      next.collectedAccountId,
      next.paidAccountId,
      now()
    );

    return getTaxConfig(active.id);
  }

  function createTaxCode(
    ledgerId,
    {
      code,
      name,
      ratePercent = 0,
      appliesTo = 'both',
      isRecoverable = true,
      reportCategory = 'standard',
      isDefaultSales = false,
      isDefaultPurchases = false,
    } = {}
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const cleanCode = String(code || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');
    if (cleanCode.length < 1 || cleanCode.length > 24) {
      throw new LedgerError('Tax code must be 1–24 alphanumeric characters (e.g. GST, VAT20).', 400);
    }
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) {
      throw new LedgerError('Tax code name is required.', 400);
    }
    const numRate = Number(ratePercent);
    if (!Number.isFinite(numRate) || numRate < 0 || numRate > 100) {
      throw new LedgerError('Tax rate must be between 0% and 100%.', 400);
    }
    const rateBps = Math.round(numRate * 100);
    const cleanApplies = ['both', 'sales', 'purchases'].includes(appliesTo) ? appliesTo : 'both';

    try {
      const nowTimestamp = now();
      runInTransaction(db, () => {
        const inserted = db.prepare(
          `INSERT INTO tax_codes (
            ledger_id, code, name, rate_bps, applies_to, is_recoverable,
            report_category, is_default_sales, is_default_purchases, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        ).run(
          active.id, cleanCode, cleanName, rateBps, cleanApplies,
          isRecoverable ? 1 : 0, String(reportCategory || 'standard'),
          isDefaultSales ? 1 : 0, isDefaultPurchases ? 1 : 0, nowTimestamp
        );
        insertTaxCodeVersion(Number(inserted.lastInsertRowid), active.id, {
          rateBps, appliesTo: cleanApplies, isRecoverable,
          reportCategory: String(reportCategory || 'standard'), isActive: true,
        }, nowTimestamp.slice(0, 10));
      });
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Tax code "${cleanCode}" already exists.`, 409);
      }
      throw err;
    }

    return getTaxConfig(active.id);
  }

  function updateTaxCode(ledgerId, taxCodeId, updates = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const existing = db
      .prepare('SELECT * FROM tax_codes WHERE id = ? AND ledger_id = ?')
      .get(Number(taxCodeId), active.id);
    if (!existing) {
      throw new LedgerError('Tax code not found.', 404);
    }
    const nextName =
      updates.name !== undefined && String(updates.name).trim()
        ? String(updates.name).trim().slice(0, 80)
        : existing.name;
    const nextRateBps =
      updates.ratePercent !== undefined
        ? Math.round(Number(updates.ratePercent) * 100)
        : Number(existing.rate_bps);
    if (!Number.isFinite(nextRateBps) || nextRateBps < 0 || nextRateBps > 10000) {
      throw new LedgerError('Tax rate must be between 0% and 100%.', 400);
    }
    const nextActive = updates.isActive !== undefined ? (updates.isActive ? 1 : 0) : existing.is_active;
    const nextRec =
      updates.isRecoverable !== undefined ? (updates.isRecoverable ? 1 : 0) : existing.is_recoverable;

    const nextApplies = updates.appliesTo !== undefined && ['both', 'sales', 'purchases'].includes(updates.appliesTo) ? updates.appliesTo : existing.applies_to;
    const nextCategory = updates.reportCategory !== undefined ? String(updates.reportCategory || 'standard') : existing.report_category;
    const policyChanged = nextRateBps !== Number(existing.rate_bps) ||
      nextApplies !== existing.applies_to || nextRec !== Number(existing.is_recoverable) ||
      nextCategory !== existing.report_category || nextActive !== Number(existing.is_active);
    runInTransaction(db, () => {
      if (policyChanged) {
        insertTaxCodeVersion(existing.id, active.id, {
          rateBps: nextRateBps, appliesTo: nextApplies,
          isRecoverable: Boolean(nextRec), reportCategory: nextCategory,
          isActive: Boolean(nextActive),
        }, updates.effectiveFrom || nextTaxCodeEffectiveDate(existing.id));
      }
      db.prepare(
        'UPDATE tax_codes SET name = ?, rate_bps = ?, applies_to = ?, report_category = ?, is_recoverable = ?, is_active = ? WHERE id = ?'
      ).run(nextName, nextRateBps, nextApplies, nextCategory, nextRec, nextActive, existing.id);
    });

    return getTaxConfig(active.id);
  }

  /**
   * Posts a Quick Expense or Quick Income entry with automatic tax splitting.
   */
  function createTaxedTransaction(
    ledgerId,
    {
      kind,
      mode: modeAlias,
      entryDate,
      description,
      amount,
      amountCents,
      primaryAccountId,
      categoryAccountId,
      counterpartyAccountId,
      settlementAccountId,
      taxCodeId,
      priceMode,
      departmentId = null,
      merchant = '',
      receiptNumber = '',
    } = {},
    actor = null
  ) {
    const txKind = kind || modeAlias || 'expense';
    const resolvedPrimaryId = primaryAccountId ?? categoryAccountId;
    const resolvedCounterpartyId = counterpartyAccountId ?? settlementAccountId;
    const active = ledger.resolveLedger(ledgerId);
    const settings = getSettings(active.id);
    const rawCents =
      amountCents !== undefined ? Number(amountCents) : parseAmountToCents(amount);
    if (!Number.isInteger(rawCents) || rawCents <= 0) {
      throw new LedgerError('Amount must be greater than zero.', 400);
    }

    const codeRow = taxCodeId
      ? db
          .prepare('SELECT * FROM tax_codes WHERE id = ? AND ledger_id = ?')
          .get(Number(taxCodeId), active.id)
      : null;
    if (taxCodeId && !codeRow) {
      throw new LedgerError('Selected tax code not found.', 404);
    }

    const mode =
      priceMode === 'inclusive' || priceMode === 'exclusive'
        ? priceMode
        : settings.defaultPriceMode;
    const effectiveTaxVersion = codeRow
      ? getTaxCodeVersion(active.id, codeRow.code, entryDate || now().slice(0, 10))
      : null;
    if (codeRow && (!effectiveTaxVersion || !effectiveTaxVersion.isActive)) {
      throw new LedgerError('Selected tax code is not active on the transaction date.', 409, 'TAX_CODE_NOT_VALID_ON_DATE');
    }
    const rateBps = effectiveTaxVersion ? effectiveTaxVersion.rateBps : 0;
    const isRecoverable = effectiveTaxVersion ? effectiveTaxVersion.isRecoverable : false;
    const calc = calculateTaxBreakdown({ amountCents: rawCents, rateBps, priceMode: mode });

    const lines = [];
    if (txKind === 'income') {
      // Dr Cash/Bank/AR (gross), Cr Income (net), Cr Tax Collected (tax)
      lines.push({
        accountId: Number(resolvedCounterpartyId),
        debitCents: calc.grossCents,
        creditCents: 0,
        memo: '',
      });
      lines.push({
        accountId: Number(resolvedPrimaryId),
        debitCents: 0,
        creditCents: calc.netCents,
        departmentId,
        memo: codeRow ? `${codeRow.code} (${(rateBps / 100).toFixed(2)}%)` : '',
      });
      if (calc.taxCents > 0) {
        if (!settings.collectedAccountId) {
          throw new LedgerError(
            `Configure a ${settings.taxLabel} Collected account in Operations → Tax & GST first.`,
            400
          );
        }
        lines.push({
          accountId: settings.collectedAccountId,
          debitCents: 0,
          creditCents: calc.taxCents,
          memo: `${settings.taxLabel} on sale (${codeRow.code})`,
        });
      }
    } else {
      // Expense / Purchase
      if (calc.taxCents > 0 && isRecoverable && settings.paidAccountId) {
        lines.push({
          accountId: Number(resolvedPrimaryId),
          debitCents: calc.netCents,
          creditCents: 0,
          departmentId,
          memo: `${codeRow.code} (${(rateBps / 100).toFixed(2)}%)`,
        });
        lines.push({
          accountId: settings.paidAccountId,
          debitCents: calc.taxCents,
          creditCents: 0,
          memo: `${settings.taxLabel} credit (${codeRow.code})`,
        });
      } else {
        // Non-recoverable tax (e.g. US Sales Tax on purchases or Input-Taxed): stays in Expense/Asset
        lines.push({
          accountId: Number(resolvedPrimaryId),
          debitCents: calc.grossCents,
          creditCents: 0,
          departmentId,
          memo: codeRow ? `${codeRow.code} (non-recoverable)` : '',
        });
      }
      lines.push({
        accountId: Number(resolvedCounterpartyId),
        debitCents: 0,
        creditCents: calc.grossCents,
        memo: '',
      });
    }

    const entry = ledger.createJournalEntry(
      {
        entryDate,
        description,
        merchant,
        receiptNumber,
        lines,
      },
      active.id,
      actor
    );

    // Stamp tax traceability metadata on the primary & tax journal_lines
    if (codeRow && entry?.id) {
      const taxAccId = txKind === 'income' ? settings.collectedAccountId : settings.paidAccountId;
      const insertedLines = db
        .prepare('SELECT id, account_id AS accountId FROM journal_lines WHERE entry_id = ?')
        .all(entry.id);
      const stamp = db.prepare(
        'UPDATE journal_lines SET tax_code_id = ?, tax_code_version_id = ?, tax_rate_bps = ?, tax_applies_to = ?, tax_is_recoverable = ?, tax_report_category = ?, net_amount_cents = ?, tax_amount_cents = ? WHERE id = ?'
      );
      for (const l of insertedLines) {
        if (Number(l.accountId) === Number(resolvedPrimaryId)) {
          stamp.run(codeRow.id, effectiveTaxVersion.versionId, rateBps, effectiveTaxVersion.appliesTo, effectiveTaxVersion.isRecoverable ? 1 : 0, effectiveTaxVersion.reportCategory, calc.netCents, calc.taxCents, l.id);
        } else if (taxAccId && Number(l.accountId) === Number(taxAccId)) {
          stamp.run(codeRow.id, effectiveTaxVersion.versionId, rateBps, effectiveTaxVersion.appliesTo, effectiveTaxVersion.isRecoverable ? 1 : 0, effectiveTaxVersion.reportCategory, calc.netCents, calc.taxCents, l.id);
        }
      }
    }

    return { entry, breakdown: calc, taxCode: codeRow ? { ...mapTaxCodeRow(codeRow), ...effectiveTaxVersion, id: Number(codeRow.id), rateBps, ratePercent: rateBps / 100 } : null };
  }

  function generateTaxReturnReport(ledgerId, { startDate = '', endDate = '' } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const settings = getSettings(active.id);
    const codes = listTaxCodes(active.id, { includeInactive: true });
    const codeById = new Map(codes.map((c) => [c.id, c]));

    const from = startDate || active.fiscalYearStart.slice(0, 10);
    const to = endDate || active.fiscalYearEnd.slice(0, 10);
    const lines = db
      .prepare(
        `SELECT
          jl.id,
          jl.account_id AS accountId,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents,
          jl.tax_code_id AS taxCodeId,
          jl.tax_code_version_id AS taxCodeVersionId,
          jl.tax_rate_bps AS taxRateBps,
          jl.tax_applies_to AS taxAppliesTo,
          jl.tax_is_recoverable AS taxIsRecoverable,
          jl.tax_report_category AS taxReportCategory,
          jl.net_amount_cents AS netAmountCents,
          jl.tax_amount_cents AS taxAmountCents,
          a.code AS accountCode,
          a.name AS accountName,
          a.type AS accountType,
          a.subtype AS accountSubtype,
          je.id AS entryId,
          je.entry_date AS entryDate,
          je.description AS entryDescription
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        JOIN accounts a ON a.id = jl.account_id
        WHERE je.ledger_id = ?
          AND je.entry_type != 'closing'
          AND substr(je.entry_date, 1, 10) >= ?
          AND substr(je.entry_date, 1, 10) <= ?
        ORDER BY je.entry_date ASC, je.id ASC`
      )
      .all(active.id, from.slice(0, 10), to.slice(0, 10));

    // 1. Direct GL totals on Collected & Paid tax accounts (captures BOTH auto-taxed and manual journal entries!)
    let taxCollectedCents = 0;
    let taxPaidCents = 0;
    let totalGrossSalesCents = 0;
    let totalCapitalPurchasesCents = 0;
    let totalNonCapitalPurchasesCents = 0;
    let wagesGrossCents = 0;
    let paygWithheldCents = 0;

    const byCodeMap = new Map();
    const ensureBucket = (codeObj) => {
      const key = codeObj ? `${codeObj.code}:${codeObj.versionId || codeObj.rateBps}` : 'MANUAL';
      if (!byCodeMap.has(key)) {
        byCodeMap.set(key, {
          code: codeObj ? codeObj.code : 'MANUAL',
          name: codeObj ? codeObj.name : `Manual ${settings.taxLabel} Entries`,
          ratePercent: codeObj ? codeObj.ratePercent : null,
          versionId: codeObj?.versionId || null,
          reportCategory: codeObj?.reportCategory || null,
          netSalesCents: 0,
          taxCollectedCents: 0,
          netPurchasesCents: 0,
          taxPaidCents: 0,
        });
      }
      return byCodeMap.get(key);
    };

    for (const l of lines) {
      const baseCode = l.taxCodeId ? codeById.get(Number(l.taxCodeId)) : null;
      const codeForLine = baseCode ? {
        ...baseCode,
        versionId: l.taxCodeVersionId === null || l.taxCodeVersionId === undefined ? baseCode.versionId : Number(l.taxCodeVersionId),
        rateBps: l.taxRateBps === null || l.taxRateBps === undefined ? baseCode.rateBps : Number(l.taxRateBps),
        ratePercent: (l.taxRateBps === null || l.taxRateBps === undefined ? baseCode.rateBps : Number(l.taxRateBps)) / 100,
        appliesTo: l.taxAppliesTo || baseCode.appliesTo,
        isRecoverable: l.taxIsRecoverable === null || l.taxIsRecoverable === undefined ? baseCode.isRecoverable : Boolean(l.taxIsRecoverable),
        reportCategory: l.taxReportCategory || baseCode.reportCategory,
      } : null;
      const accId = Number(l.accountId);
      const dr = Number(l.debitCents || 0);
      const cr = Number(l.creditCents || 0);
      const lowerName = String(l.accountName || '').toLowerCase();

      // Exclude BAS/Tax settlement entries from period activity (identified by both collected & paid cleared together or settlement memo)
      const isSettlement = /\b(?:bas|gst|vat|tax)\s+(?:settlement|refund|payment|remittance)\b/i.test(
        l.entryDescription || ''
      );

      if (settings.collectedAccountId && accId === settings.collectedAccountId && !isSettlement) {
        const netCollected = cr - dr;
        taxCollectedCents += netCollected;
        const bucket = ensureBucket(codeForLine);
        bucket.taxCollectedCents += netCollected;
        continue;
      }

      if (settings.paidAccountId && accId === settings.paidAccountId && !isSettlement) {
        const netPaid = dr - cr;
        taxPaidCents += netPaid;
        const bucket = ensureBucket(codeForLine);
        bucket.taxPaidCents += netPaid;
        continue;
      }

      // Track Sales & Purchases base amounts
      if (l.accountType === 'income') {
        const netSale = cr - dr;
        const taxOnLine = Number(l.taxAmountCents || 0);
        totalGrossSalesCents += netSale + (netSale >= 0 ? taxOnLine : -taxOnLine);
        if (l.taxCodeId) {
          const bucket = ensureBucket(codeForLine);
          bucket.netSalesCents += netSale;
        }
      } else if (l.accountType === 'expense' || l.accountSubtype === 'ppe' || l.accountSubtype === 'intangible') {
        if (l.accountType === 'expense' && /\b(?:wages|salaries|payroll)\b/.test(lowerName)) {
          wagesGrossCents += dr - cr;
        } else if (l.taxCodeId) {
          const codeObj = codeForLine;
          const netPurch = dr - cr;
          const grossPurch = netPurch + Number(l.taxAmountCents || 0);
          const bucket = ensureBucket(codeObj);
          bucket.netPurchasesCents += netPurch;
          if (
            codeObj?.reportCategory === 'capital_purchases' ||
            l.accountSubtype === 'ppe' ||
            l.accountSubtype === 'intangible'
          ) {
            totalCapitalPurchasesCents += grossPurch;
          } else if (codeObj?.reportCategory !== 'out_of_scope') {
            totalNonCapitalPurchasesCents += grossPurch;
          }
        }
      } else if (l.accountType === 'liability' && /\bpayg\b/.test(lowerName)) {
        // PAYG Withheld credits during period
        if (cr > 0) paygWithheldCents += cr;
      }
    }

    const netTaxPayableCents = taxCollectedCents - taxPaidCents;

    // Jurisdiction-specific return boxes
    let boxes = [];
    if (settings.jurisdiction === 'AU') {
      const totalBasPayableCents = netTaxPayableCents + paygWithheldCents;
      boxes = [
        { box: 'G1', label: 'Total sales (including any GST)', amountCents: totalGrossSalesCents },
        { box: 'G10', label: 'Capital purchases (including any GST)', amountCents: totalCapitalPurchasesCents },
        { box: 'G11', label: 'Non-capital purchases (including any GST)', amountCents: totalNonCapitalPurchasesCents },
        { box: '1A', label: 'GST on sales (Collected)', amountCents: taxCollectedCents, highlight: true },
        { box: '1B', label: 'GST on purchases (Paid / Credits)', amountCents: taxPaidCents, highlight: true },
        { box: 'W1', label: 'Total salary, wages and other payments', amountCents: wagesGrossCents },
        { box: 'W2', label: 'Amount withheld from payments (PAYG)', amountCents: paygWithheldCents },
        {
          box: 'NET',
          label: totalBasPayableCents >= 0 ? 'Net BAS Payable to ATO' : 'Net BAS Refund from ATO',
          amountCents: totalBasPayableCents,
          isTotal: true,
        },
      ];
    } else if (settings.jurisdiction === 'GB') {
      boxes = [
        { box: 'Box 1', label: 'VAT due on sales and other outputs', amountCents: taxCollectedCents, highlight: true },
        { box: 'Box 4', label: 'VAT reclaimed on purchases and other inputs', amountCents: taxPaidCents, highlight: true },
        {
          box: 'Box 5',
          label: netTaxPayableCents >= 0 ? 'Net VAT to pay HMRC' : 'Net VAT to reclaim from HMRC',
          amountCents: netTaxPayableCents,
          isTotal: true,
        },
        { box: 'Box 6', label: 'Total value of sales (ex-VAT)', amountCents: totalGrossSalesCents - taxCollectedCents },
        { box: 'Box 7', label: 'Total value of purchases (ex-VAT)', amountCents: totalCapitalPurchasesCents + totalNonCapitalPurchasesCents - taxPaidCents },
      ];
    } else {
      boxes = [
        { box: 'Sales', label: `Total Sales (${settings.taxLabel} base)`, amountCents: totalGrossSalesCents },
        { box: 'Collected', label: `${settings.taxLabel} Collected on Sales`, amountCents: taxCollectedCents, highlight: true },
        ...(settings.paidAccountId
          ? [{ box: 'Paid', label: `${settings.taxLabel} Paid on Purchases (Credits)`, amountCents: taxPaidCents, highlight: true }]
          : []),
        {
          box: 'NET',
          label:
            netTaxPayableCents >= 0
              ? `Net ${settings.taxLabel} Payable`
              : `Net ${settings.taxLabel} Refundable`,
          amountCents: netTaxPayableCents,
          isTotal: true,
        },
      ];
    }

    const preset = TAX_JURISDICTION_PRESETS[settings.jurisdiction] || TAX_JURISDICTION_PRESETS.CUSTOM;
    return {
      settings,
      reportTitle: preset.returnTitle || `${settings.taxLabel} Return`,
      authority: preset.name || settings.jurisdiction,
      period: { startDate: from, endDate: to },
      summary: {
        taxCollectedCents,
        taxPaidCents,
        netTaxPayableCents,
        wagesGrossCents,
        paygWithheldCents,
      },
      boxes,
      byCode: [...byCodeMap.values()],
    };
  }

  function postTaxSettlement(
    ledgerId,
    { startDate, endDate, settlementDate, bankAccountId, description = '' } = {},
    actor = null
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const report = generateTaxReturnReport(active.id, { startDate, endDate });
    const { settings, summary } = report;
    const collected = summary.taxCollectedCents;
    const paid = summary.taxPaidCents;
    const net = collected - paid;

    if (collected === 0 && paid === 0) {
      throw new LedgerError(`No ${settings.taxLabel} balances to settle in this period.`, 400);
    }
    if (!bankAccountId) {
      throw new LedgerError('Select a bank/cash account for the tax settlement.', 400);
    }

    const lines = [];
    if (collected > 0 && settings.collectedAccountId) {
      lines.push({
        accountId: settings.collectedAccountId,
        debitCents: collected,
        creditCents: 0,
        memo: `Clear ${settings.taxLabel} Collected`,
      });
    } else if (collected < 0 && settings.collectedAccountId) {
      lines.push({
        accountId: settings.collectedAccountId,
        debitCents: 0,
        creditCents: Math.abs(collected),
        memo: `Clear ${settings.taxLabel} Collected`,
      });
    }

    if (paid > 0 && settings.paidAccountId) {
      lines.push({
        accountId: settings.paidAccountId,
        debitCents: 0,
        creditCents: paid,
        memo: `Clear ${settings.taxLabel} Paid`,
      });
    } else if (paid < 0 && settings.paidAccountId) {
      lines.push({
        accountId: settings.paidAccountId,
        debitCents: Math.abs(paid),
        creditCents: 0,
        memo: `Clear ${settings.taxLabel} Paid`,
      });
    }

    if (net > 0) {
      // Paying tax authority
      lines.push({
        accountId: Number(bankAccountId),
        debitCents: 0,
        creditCents: net,
        memo: `${settings.taxLabel} payment`,
      });
    } else if (net < 0) {
      // Receiving refund from tax authority
      lines.push({
        accountId: Number(bankAccountId),
        debitCents: Math.abs(net),
        creditCents: 0,
        memo: `${settings.taxLabel} refund received`,
      });
    }

    const entry = ledger.createJournalEntry(
      {
        entryDate: settlementDate || endDate || now().slice(0, 10),
        description:
          description.trim() ||
          `${settings.taxLabel} Settlement (${report.period.startDate} to ${report.period.endDate})`,
        lines,
      },
      active.id,
      actor
    );

    return { entry, report };
  }

  return {
    getTaxConfig,
    getSettings,
    listTaxCodes,
    listTaxCodeVersions,
    getTaxCodeVersion,
    listJurisdictionPresets,
    applyJurisdictionPreset,
    updateTaxSettings,
    createTaxCode,
    updateTaxCode,
    createTaxedTransaction,
    generateTaxReturnReport,
    postTaxSettlement,
  };
}
