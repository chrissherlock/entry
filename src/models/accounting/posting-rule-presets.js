/**
 * Recommended Default Posting Rules Preset Engine (`src/models/accounting/posting-rule-presets.js`).
 *
 * Non-destructively seeds sensible Event Intent -> Journal Posting Rules for
 * enabled Entry.ERP modules:
 * - Matches existing Chart of Accounts entries by code first; creates missing
 *   standard module accounts cleanly without ever altering existing accounts.
 * - Uses `INSERT OR IGNORE` on `posting_rules` so customized Admin rules are
 *   never overwritten.
 * - Adapts GST treatment (`NONE` vs AU 10% `TAX_INCLUSIVE` 1000 bps) based on
 *   the system's `gstRegistered` entity context (`ADR-0009`).
 */

import { utcNowIso, inferDefaultAccountTaxonomy } from '../ledger/db.js';
import { normalizeRuleModuleKey, normalizeRuleEventType, normalizeRoleScope, normalizeTaxTreatment } from './posting-rules.js';

export const STANDARD_MODULE_ACCOUNTS = Object.freeze({
  '1000': { code: '1000', name: 'Cash at Bank', type: 'asset', subtype: 'cash_bank' },
  '1190': { code: '1190', name: 'Receipts Clearing', type: 'asset', subtype: 'current_asset' },
  '1200': { code: '1200', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset', isControl: true, ownerModuleKey: 'entry.receivables' },
  '1300': { code: '1300', name: 'Other Receivables', type: 'asset', subtype: 'current_asset', isControl: true, ownerModuleKey: 'entry.receivables' },
  '1210': { code: '1210', name: 'Unapplied Customer Cash', type: 'liability', subtype: 'current_liability', isControl: true, ownerModuleKey: 'entry.receivables' },
  '1220': { code: '1220', name: 'Allowance for Doubtful Accounts', type: 'asset', subtype: 'current_asset', isContra: true, isControl: true, ownerModuleKey: 'entry.receivables' },
  '4050': { code: '4050', name: 'Sales Returns & Allowances', type: 'income', subtype: 'operating_revenue', isContra: true },
  '4060': { code: '4060', name: 'Sales Discounts', type: 'income', subtype: 'contra_revenue', isContra: true },
  '5300': { code: '5300', name: 'Bad Debt Expense', type: 'expense', subtype: 'operating_expense' },
  '1260': { code: '1260', name: 'Novated Packaging Pool', type: 'asset', subtype: 'current_asset', isControl: true, ownerModuleKey: 'entry.lease' },
  '1300': { code: '1300', name: 'Inventory Asset', type: 'asset', subtype: 'current_asset', isControl: true, ownerModuleKey: 'entry.stock' },
  '1450': { code: '1450', name: 'Investment Holdings', type: 'asset', subtype: 'long_term_investment' },
  '1500': { code: '1500', name: 'Property, Plant & Equipment', type: 'asset', subtype: 'ppe' },
  '1550': { code: '1550', name: 'Accumulated Depreciation', type: 'asset', subtype: 'ppe', isContra: true },
  '1650': { code: '1650', name: 'Right-of-Use Asset', type: 'asset', subtype: 'ppe', isControl: true, ownerModuleKey: 'entry.lease' },
  '2000': { code: '2000', name: 'Accounts Payable', type: 'liability', subtype: 'current_liability' },
  '2100': { code: '2100', name: 'GST Collected', type: 'liability', subtype: 'current_liability' },
  '2110': { code: '2110', name: 'GST Paid (Input Tax Credits)', type: 'liability', subtype: 'current_liability', isContra: true },
  '2200': { code: '2200', name: 'Payroll & PAYG Clearing', type: 'liability', subtype: 'current_liability' },
  '2250': { code: '2250', name: 'Superannuation Payable', type: 'liability', subtype: 'current_liability' },
  '2400': { code: '2400', name: 'Loan Principal Payable', type: 'liability', subtype: 'long_term_liability' },
  '2450': { code: '2450', name: 'Lease Liability', type: 'liability', subtype: 'long_term_liability', isControl: true, ownerModuleKey: 'entry.lease' },
  '4000': { code: '4000', name: 'Operating Revenue', type: 'income', subtype: 'operating_revenue' },
  '4200': { code: '4200', name: 'Dividend & Distribution Income', type: 'income', subtype: 'other_income' },
  '4250': { code: '4250', name: 'Realized Capital Gains', type: 'income', subtype: 'other_income' },
  '5000': { code: '5000', name: 'Cost of Goods Sold', type: 'expense', subtype: 'cogs' },
  '5100': { code: '5100', name: 'Operating Expenses', type: 'expense', subtype: 'operating_expense' },
  '5200': { code: '5200', name: 'Wages & Salaries Expense', type: 'expense', subtype: 'operating_expense' },
  '5250': { code: '5250', name: 'Superannuation Expense', type: 'expense', subtype: 'operating_expense' },
  '5400': { code: '5400', name: 'Depreciation & Amortization Expense', type: 'expense', subtype: 'operating_expense' },
  '5500': { code: '5500', name: 'Bank & Finance Fees', type: 'expense', subtype: 'operating_expense' },
  '5600': { code: '5600', name: 'Interest Expense', type: 'expense', subtype: 'other_expense' },
  '5700': { code: '5700', name: 'Project Direct Costs', type: 'expense', subtype: 'operating_expense' },
});

/**
 * Recommended Posting Rule presets keyed by canonical module type (`leases`, `loans`, etc.).
 */
export const MODULE_POSTING_RULE_PRESETS = Object.freeze({
  leases: [
    {
      moduleKey: 'entry.lease',
      eventType: 'lease.commenced',
      roleScope: 'LESSEE',
      taxTreatment: 'NONE',
      debitCode: '1650',
      creditCode: '2450',
      descriptionTemplate: 'Lease commencement — {{externalRef}}',
    },
    {
      moduleKey: 'entry.lease',
      eventType: 'lease.payment_due',
      roleScope: 'LESSEE',
      taxTreatment: 'NONE',
      debitCode: '2450',
      creditCode: '1000',
      descriptionTemplate: 'Lease payment — {{externalRef}}',
      gstVariant: { taxTreatment: 'TAX_INCLUSIVE', taxCode: '2110', taxRateBps: 1000 },
    },
    {
      moduleKey: 'entry.lease',
      eventType: 'lease.interest_accrued',
      roleScope: 'LESSEE',
      taxTreatment: 'NONE',
      debitCode: '5600',
      creditCode: '2450',
      descriptionTemplate: 'Lease interest accrual — {{externalRef}}',
    },
    {
      moduleKey: 'entry.lease',
      eventType: 'lease.rou_amortized',
      roleScope: 'LESSEE',
      taxTreatment: 'NONE',
      debitCode: '5400',
      creditCode: '1650',
      descriptionTemplate: 'ROU asset amortization — {{externalRef}}',
    },
    {
      moduleKey: 'entry.lease',
      eventType: 'novated.deduction',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1260',
      creditCode: '2200',
      descriptionTemplate: 'Novated lease packaging deduction — {{externalRef}}',
    },
  ],
  loans: [
    {
      moduleKey: 'entry.loan',
      eventType: 'loan.interest_accrued',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5600',
      creditCode: '2400',
      descriptionTemplate: 'Loan interest accrual — {{externalRef}}',
    },
    {
      moduleKey: 'entry.loan',
      eventType: 'loan.repayment',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '2400',
      creditCode: '1000',
      descriptionTemplate: 'Loan principal & interest repayment — {{externalRef}}',
    },
  ],
  stock: [
    {
      moduleKey: 'entry.stock',
      eventType: 'stock.received',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1300',
      creditCode: '2000',
      descriptionTemplate: 'Inventory receipt — {{externalRef}}',
      gstVariant: { taxTreatment: 'TAX_INCLUSIVE', taxCode: '2110', taxRateBps: 1000 },
    },
    {
      moduleKey: 'entry.stock',
      eventType: 'stock.dispatched',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5000',
      creditCode: '1300',
      descriptionTemplate: 'Inventory COGS dispatch — {{externalRef}}',
    },
    {
      moduleKey: 'entry.stock',
      eventType: 'stock.shrinkage',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5000',
      creditCode: '1300',
      descriptionTemplate: 'Inventory count shrinkage adjustment — {{externalRef}}',
    },
  ],
  payroll: [
    {
      moduleKey: 'entry.pay',
      eventType: 'payroll.run_posted',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5200',
      creditCode: '2200',
      descriptionTemplate: 'Payroll wages run — {{externalRef}}',
    },
    {
      moduleKey: 'entry.pay',
      eventType: 'payroll.super_accrued',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5250',
      creditCode: '2250',
      descriptionTemplate: 'Employer superannuation accrual — {{externalRef}}',
    },
    {
      moduleKey: 'entry.pay',
      eventType: 'payroll.net_disbursed',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '2200',
      creditCode: '1000',
      descriptionTemplate: 'Net payroll bank disbursement — {{externalRef}}',
    },
  ],
  treasury: [
    {
      moduleKey: 'entry.treasury',
      eventType: 'treasury.bank_receipt',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1000',
      creditCode: '4000',
      descriptionTemplate: 'Bank receipt — {{externalRef}}',
    },
    {
      moduleKey: 'entry.treasury',
      eventType: 'treasury.bank_disbursement',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5100',
      creditCode: '1000',
      descriptionTemplate: 'Bank disbursement — {{externalRef}}',
    },
    {
      moduleKey: 'entry.treasury',
      eventType: 'treasury.bank_fee',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5500',
      creditCode: '1000',
      descriptionTemplate: 'Bank fee — {{externalRef}}',
    },
  ],
  payables: [
    {
      moduleKey: 'entry.payables',
      eventType: 'payables.bill_posted',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5100',
      creditCode: '2000',
      descriptionTemplate: 'Vendor bill — {{externalRef}}',
      gstVariant: { taxTreatment: 'TAX_INCLUSIVE', taxCode: '2110', taxRateBps: 1000 },
    },
    {
      moduleKey: 'entry.payables',
      eventType: 'payables.bill_paid',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '2000',
      creditCode: '1000',
      descriptionTemplate: 'Vendor bill payment — {{externalRef}}',
    },
  ],
  tax: [
    {
      moduleKey: 'entry.tax',
      eventType: 'tax.bas_settlement',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '2100',
      creditCode: '1000',
      descriptionTemplate: 'ATO BAS / GST settlement — {{externalRef}}',
    },
  ],
  assets: [
    {
      moduleKey: 'entry.assets',
      eventType: 'asset.acquired',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1500',
      creditCode: '1000',
      descriptionTemplate: 'Fixed asset acquisition — {{externalRef}}',
      gstVariant: { taxTreatment: 'TAX_INCLUSIVE', taxCode: '2110', taxRateBps: 1000 },
    },
    {
      moduleKey: 'entry.assets',
      eventType: 'asset.depreciation_run',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5400',
      creditCode: '1550',
      descriptionTemplate: 'Fixed asset depreciation — {{externalRef}}',
    },
  ],
  projects: [
    {
      moduleKey: 'entry.projects',
      eventType: 'project.cost_allocated',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '5700',
      creditCode: '2000',
      descriptionTemplate: 'Project direct cost — {{externalRef}}',
    },
    {
      moduleKey: 'entry.projects',
      eventType: 'project.revenue_recognized',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1200',
      creditCode: '4000',
      descriptionTemplate: 'Project revenue milestone — {{externalRef}}',
      gstVariant: { taxTreatment: 'TAX_INCLUSIVE', taxCode: '2100', taxRateBps: 1000 },
    },
  ],
  investments: [
    {
      moduleKey: 'entry.investments',
      eventType: 'investment.trade_buy',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1450',
      creditCode: '1000',
      descriptionTemplate: 'Investment purchase — {{externalRef}}',
    },
    {
      moduleKey: 'entry.investments',
      eventType: 'investment.trade_sell',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1000',
      creditCode: '1450',
      descriptionTemplate: 'Investment disposal proceeds — {{externalRef}}',
    },
    {
      moduleKey: 'entry.investments',
      eventType: 'investment.dividend_received',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1000',
      creditCode: '4200',
      descriptionTemplate: 'Dividend / distribution received — {{externalRef}}',
    },
    {
      moduleKey: 'entry.investments',
      eventType: 'investment.realized_gain',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitCode: '1450',
      creditCode: '4250',
      descriptionTemplate: 'Realized capital gain — {{externalRef}}',
    },
  ],
});

function normalizeModuleList(modules) {
  if (!Array.isArray(modules) || modules.length === 0) {
    return Object.keys(MODULE_POSTING_RULE_PRESETS);
  }
  const out = [];
  for (const raw of modules) {
    const k = String(raw || '').trim().toLowerCase().replace(/^entry\./, '').replace(/^erp\./, '');
    const norm = k === 'lease' || k === 'leasing' ? 'leases' : k === 'loan' ? 'loans' : k === 'pay' ? 'payroll' : k;
    if (MODULE_POSTING_RULE_PRESETS[norm] && !out.includes(norm)) {
      out.push(norm);
    }
  }
  return out;
}

function ensureAccountByCode(db, ledgerId, code, accountsCreated, { createMissingAccounts = true } = {}) {
  const existing = db
    .prepare('SELECT id, code, name FROM accounts WHERE ledger_id = ? AND code = ?')
    .get(ledgerId, code);
  if (existing) return existing.id;
  if (!createMissingAccounts) return null;

  const spec = STANDARD_MODULE_ACCOUNTS[code];
  if (!spec) return null;

  const tax = inferDefaultAccountTaxonomy({
    type: spec.type,
    name: spec.name,
    code: spec.code,
    subtype: spec.subtype,
    isContra: Boolean(spec.isContra),
  });

  // Check if control-account columns exist on this books.db
  const cols = new Set(db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name));
  const hasControlCols = cols.has('is_control_account') && cols.has('owner_module_key');

  let res;
  if (hasControlCols && spec.isControl && spec.ownerModuleKey) {
    res = db
      .prepare(
        `INSERT INTO accounts (
          ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash,
          is_active, is_system, is_control_account, owner_module_key, allow_manual_override
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, 1)`
      )
      .run(
        ledgerId,
        spec.code,
        spec.name,
        spec.type,
        tax.subtype,
        tax.isContra ? 1 : 0,
        tax.normalBalance,
        tax.cashFlowBucket,
        tax.isNonCash ? 1 : 0,
        spec.ownerModuleKey
      );
  } else {
    res = db
      .prepare(
        `INSERT INTO accounts (
          ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
      )
      .run(
        ledgerId,
        spec.code,
        spec.name,
        spec.type,
        tax.subtype,
        tax.isContra ? 1 : 0,
        tax.normalBalance,
        tax.cashFlowBucket,
        tax.isNonCash ? 1 : 0
      );
  }

  const id = Number(res.lastInsertRowid);
  accountsCreated.push({ id, code: spec.code, name: spec.name, type: spec.type });
  return id;
}

/**
 * Non-destructively seeds recommended default Posting Rules for the given modules.
 * Safe to run repeatedly (idempotent via INSERT OR IGNORE).
 */
export function seedDefaultPostingRulesForModules(
  db,
  { ledgerId = 1, modules = null, gstRegistered = false, createMissingAccounts = true, actor = 'system' } = {}
) {
  if (!db) {
    return { modulesProcessed: [], accountsCreated: [], rulesCreated: 0, rulesSkippedExisting: 0 };
  }

  // Ensure posting_rules table exists before seeding
  const hasTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'posting_rules'")
    .get();
  if (!hasTable) {
    return { modulesProcessed: [], accountsCreated: [], rulesCreated: 0, rulesSkippedExisting: 0 };
  }

  const targetModules = normalizeModuleList(modules);
  const accountsCreated = [];
  let rulesCreated = 0;
  let rulesSkippedExisting = 0;
  const now = utcNowIso();
  const actorName = typeof actor === 'object' ? String(actor?.username || 'system') : String(actor || 'system');

  const insertRule = db.prepare(`
    INSERT OR IGNORE INTO posting_rules (
      ledger_id, module_key, event_type, role_scope, tax_treatment,
      debit_account_id, credit_account_id, tax_account_id, tax_rate_bps,
      description_template, is_active, priority, created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 100, ?, ?, ?, ?)
  `);

  for (const mod of targetModules) {
    const presets = MODULE_POSTING_RULE_PRESETS[mod] || [];
    for (const p of presets) {
      const debitId = ensureAccountByCode(db, ledgerId, p.debitCode, accountsCreated, { createMissingAccounts });
      const creditId = ensureAccountByCode(db, ledgerId, p.creditCode, accountsCreated, { createMissingAccounts });
      if (!debitId || !creditId) continue;

      const variants = [
        {
          taxTreatment: normalizeTaxTreatment(p.taxTreatment || 'NONE'),
          taxAccountId: null,
          taxRateBps: 0,
        },
      ];

      if (gstRegistered && p.gstVariant) {
        const taxAccId = ensureAccountByCode(db, ledgerId, p.gstVariant.taxCode, accountsCreated, { createMissingAccounts });
        if (taxAccId) {
          variants.push({
            taxTreatment: normalizeTaxTreatment(p.gstVariant.taxTreatment),
            taxAccountId: taxAccId,
            taxRateBps: Number(p.gstVariant.taxRateBps || 1000),
          });
        }
      }

      for (const v of variants) {
        const res = insertRule.run(
          ledgerId,
          normalizeRuleModuleKey(p.moduleKey),
          normalizeRuleEventType(p.eventType),
          normalizeRoleScope(p.roleScope || '*'),
          v.taxTreatment,
          debitId,
          creditId,
          v.taxAccountId,
          v.taxRateBps,
          p.descriptionTemplate || '',
          actorName,
          actorName,
          now,
          now
        );
        if (Number(res.changes || 0) > 0) {
          rulesCreated += 1;
        } else {
          rulesSkippedExisting += 1;
        }
      }
    }
  }

  return {
    modulesProcessed: targetModules,
    accountsCreated,
    rulesCreated,
    rulesSkippedExisting,
  };
}
