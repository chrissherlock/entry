/**
 * Cross-Module Domain Ownership Matrix & Write-Authority Guard (ADR-0008, Issue #56).
 *
 * Ensures every operational fact and accounting workflow has exactly ONE
 * authoritative write owner. Other modules consume read models or emitted events
 * without creating competing copies or duplicate posting/reconciliation paths.
 */

import { resolveCanonicalModuleId } from './module-registry.js';

export class DomainOwnershipError extends Error {
  constructor(message, status = 403, code = 'DOMAIN_OWNERSHIP_VIOLATION', details = null) {
    super(message);
    this.name = 'DomainOwnershipError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const DOMAIN_OWNERSHIP_MATRIX = Object.freeze({
  receivables_customer_invoice_subledger: Object.freeze({
    domain: 'receivables_customer_invoice_subledger',
    authoritativeOwner: 'entry.receivables',
    authoritativeWrites: Object.freeze(['ar_customers', 'ar_invoices', 'ar_invoice_lines', 'ar_receipts', 'ar_disputes']),
    readConsumers: Object.freeze(['entry.books', 'entry.tax', 'entry.projects']),
    emittedEvents: Object.freeze(['receivables.invoice_issued', 'receivables.credit_memo_issued', 'receivables.cash_applied']),
    correctionAuthority: 'entry.receivables',
  }),
  bank_statements_and_feeds: Object.freeze({
    domain: 'bank_statements_and_feeds',
    authoritativeOwner: 'entry.treasury',
    authoritativeWrites: Object.freeze([
      'bank_accounts',
      'imported_bank_statements',
      'bank_transaction_identity',
      'feed_provenance',
      'cleared_value_dated_balances',
    ]),
    readConsumers: Object.freeze(['entry.books', 'entry.loan', 'entry.lease']),
    emittedEvents: Object.freeze(['treasury.statement_imported', 'treasury.transaction_cleared']),
    correctionAuthority: 'entry.treasury',
  }),
  gl_bank_reconciliation: Object.freeze({
    domain: 'gl_bank_reconciliation',
    authoritativeOwner: 'entry.books',
    authoritativeWrites: Object.freeze([
      'gl_reconciliation_matches',
      'reconciliation_snapshots',
      'bank_gl_clearing_journals',
    ]),
    readConsumers: Object.freeze(['entry.treasury']),
    emittedEvents: Object.freeze(['books.bank_reconciliation_finalized']),
    correctionAuthority: 'entry.books',
  }),
  fixed_asset_register_and_schedules: Object.freeze({
    domain: 'fixed_asset_register_and_schedules',
    authoritativeOwner: 'entry.assets',
    authoritativeWrites: Object.freeze([
      'asset_register',
      'depreciation_schedules',
      'disposal_schedules',
    ]),
    readConsumers: Object.freeze(['entry.books', 'entry.tax']),
    emittedEvents: Object.freeze(['asset.capitalized', 'asset.depreciation_scheduled', 'asset.disposed']),
    correctionAuthority: 'entry.assets',
  }),
  depreciation_journals_and_statutory_ledger: Object.freeze({
    domain: 'depreciation_journals_and_statutory_ledger',
    authoritativeOwner: 'entry.books',
    authoritativeWrites: Object.freeze([
      'depreciation_journal_entries',
      'accumulated_depreciation_control_gl',
      'statutory_period_locks',
    ]),
    readConsumers: Object.freeze(['entry.assets', 'entry.tax']),
    emittedEvents: Object.freeze(['books.depreciation_posted']),
    correctionAuthority: 'entry.books',
  }),
  loan_interest_audit: Object.freeze({
    domain: 'loan_interest_audit',
    authoritativeOwner: 'entry.loan',
    authoritativeWrites: Object.freeze([
      'loan_contracts',
      'daily_interest_audit_schedules',
      'offset_balance_calculations',
    ]),
    readConsumers: Object.freeze(['entry.books']),
    consumedReadModels: Object.freeze(['entry.treasury:bank_statements_and_feeds']),
    emittedEvents: Object.freeze(['loan.interest_accrued', 'loan.repayment_posted']),
    correctionAuthority: 'entry.loan',
  }),
  novated_deduction_schedules: Object.freeze({
    domain: 'novated_deduction_schedules',
    authoritativeOwner: 'entry.lease',
    authoritativeWrites: Object.freeze([
      'novated_deeds',
      'vehicle_lease_terms',
      'pre_post_tax_deduction_schedules',
      'packaging_pool_transactions',
    ]),
    readConsumers: Object.freeze(['entry.pay', 'entry.tax', 'entry.books']),
    emittedEvents: Object.freeze(['lease.novated_schedule_updated', 'lease.packaging_pool_posted']),
    correctionAuthority: 'entry.lease',
  }),
  payroll_deduction_execution: Object.freeze({
    domain: 'payroll_deduction_execution',
    authoritativeOwner: 'entry.pay',
    authoritativeWrites: Object.freeze([
      'pay_runs',
      'actual_novated_deductions_withheld',
      'payg_withholding',
      'superannuation_lines',
    ]),
    readConsumers: Object.freeze(['entry.lease', 'entry.tax', 'entry.books']),
    consumedReadModels: Object.freeze(['entry.lease:novated_deduction_schedules']),
    emittedEvents: Object.freeze(['payroll.pay_run_posted', 'payroll.novated_deduction_remitted']),
    correctionAuthority: 'entry.pay',
  }),
  fbt_and_statutory_tax_reporting: Object.freeze({
    domain: 'fbt_and_statutory_tax_reporting',
    authoritativeOwner: 'entry.tax',
    authoritativeWrites: Object.freeze([
      'fbt_ecm_assessments',
      'statutory_tax_returns',
      'tax_lodgement_snapshots',
    ]),
    readConsumers: Object.freeze(['entry.books', 'entry.lease', 'entry.pay']),
    consumedReadModels: Object.freeze([
      'entry.lease:novated_deduction_schedules',
      'entry.pay:payroll_deduction_execution',
      'entry.books:depreciation_journals_and_statutory_ledger',
    ]),
    emittedEvents: Object.freeze(['tax.fbt_assessed', 'tax.return_lodged']),
    correctionAuthority: 'entry.tax',
  }),
});

/**
 * Full 11-Domain ERP Operational & Accounting Ownership Matrix (Issue #68, ADR-0008).
 * Distinguishes Books-native capabilities from extracted/planned operational modules
 * and specifies all 7 governance dimensions per domain.
 */
export const ERP_MODULE_OWNERSHIP_MATRIX = Object.freeze({
  payables_procurement: Object.freeze({
    domain: 'payables_procurement',
    displayName: 'Payables & Procurement',
    deploymentModel: 'books_native',
    operationalOwner: 'entry.books.ap',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Accounts Payable (2000) control account reconciled to open supplier bills',
    commandsAndEvents: Object.freeze(['bill.record', 'bill.pay']),
    reconciliation: Object.freeze({
      owner: 'entry.books',
      cadence: 'monthly_close',
      exceptionHandling: 'Aged Payables vs GL AP Control variance investigation & supplier debit-note adjustment',
    }),
    correctionAndRetention: 'Immutable posted bills; corrections via supplier credit notes or reversing journals; 7-year statutory retention',
    governanceAndBoundaries: 'Requires ap.approve / journal.create; 4-Eyes approval above threshold; external procurement systems submit via POST /api/v1/accounting/commands',
  }),
  receivables_collections: Object.freeze({
    domain: 'receivables_collections',
    displayName: 'Receivables & Collections',
    deploymentModel: 'extracted_module',
    operationalOwner: 'entry.receivables',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Accounts Receivable (1200) control account reconciled to the isolated Entry.Receivables customer/invoice subledger',
    commandsAndEvents: Object.freeze(['receivables.invoice_issued', 'receivables.credit_memo_issued', 'receivables.cash_applied']),
    reconciliation: Object.freeze({
      owner: 'entry.books',
      cadence: 'daily_and_monthly_close',
      exceptionHandling: 'Aged Receivables vs GL AR Control tie-out; unallocated receipts remain in a separately identified liability clearing balance',
    }),
    correctionAndRetention: 'Issued invoices are immutable; corrections use linked credit memos and compensating Books events; 7-year statutory retention',
    governanceAndBoundaries: 'Isolated apps/receivables/<slug>.db; Entry.Receivables owns customer/invoice operations and emits versioned idempotent events; Entry.Books alone creates journals and enforces period locks/control-account ownership',
  }),
  inventory_stock: Object.freeze({
    domain: 'inventory_stock',
    displayName: 'Inventory / Stock',
    deploymentModel: 'extracted_module',
    operationalOwner: 'entry.stock',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Inventory Asset control account owned by entry.stock (FIFO / Weighted-Average cost lots)',
    commandsAndEvents: Object.freeze(['inventory.event', 'stock.purchased', 'stock.dispatched', 'stock.counted']),
    reconciliation: Object.freeze({
      owner: 'entry.stock',
      cadence: 'monthly_close',
      exceptionHandling: 'Physical count shrinkage / cost-layer variance posted via audited inventory adjustment event',
    }),
    correctionAndRetention: 'Immutable stock movements; adjustments via compensating movement events; cost-lot history retained permanently',
    governanceAndBoundaries: 'Isolated data/apps/stock/<slug>.db; requires stock module grant + journal.create at Books boundary',
  }),
  fixed_assets: Object.freeze({
    domain: 'fixed_assets',
    displayName: 'Fixed Assets',
    deploymentModel: 'books_native_to_planned_module',
    operationalOwner: 'entry.assets',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Fixed Asset Cost & Accumulated Depreciation control accounts tied to asset register schedules',
    commandsAndEvents: Object.freeze(['asset.capitalized', 'asset.depreciation_scheduled', 'asset.disposed']),
    reconciliation: Object.freeze({
      owner: 'entry.assets',
      cadence: 'monthly_close',
      exceptionHandling: 'Asset register NBV vs GL Cost/Accumulated Depreciation tie-out prior to period close',
    }),
    correctionAndRetention: 'Depreciation runs are immutable; revisions post prospective catch-up or reversal events; asset lifecycle retained 7+ years post-disposal',
    governanceAndBoundaries: 'Books hosts native fixed-asset schedules today; extracted entry.assets owns schedules while Books retains depreciation posting authority',
  }),
  payroll: Object.freeze({
    domain: 'payroll',
    displayName: 'Payroll',
    deploymentModel: 'extracted_module',
    operationalOwner: 'entry.pay',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Payroll Clearing, PAYG Withholding, Superannuation Payable & Novated Deduction Clearing control accounts',
    commandsAndEvents: Object.freeze(['payroll.pay_run_posted', 'payroll.novated_deduction_remitted']),
    reconciliation: Object.freeze({
      owner: 'entry.pay',
      cadence: 'per_pay_run_and_monthly',
      exceptionHandling: 'Clearing accounts must zero out upon bank disbursement and ATO/super remittance',
    }),
    correctionAndRetention: 'Finalized pay runs are immutable; corrections via adjustment/out-of-cycle pay runs; 7-year statutory payroll retention',
    governanceAndBoundaries: 'Isolated data/apps/payroll/<slug>.db; requires payroll.manage + Entry.Pay module grant; consumes entry.lease novated schedules read-only',
  }),
  tax: Object.freeze({
    domain: 'tax',
    displayName: 'Tax (GST / BAS / FBT)',
    deploymentModel: 'books_native_to_planned_module',
    operationalOwner: 'entry.tax',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'GST Collected, GST Paid (contra-liability), PAYG & FBT Provision control accounts',
    commandsAndEvents: Object.freeze(['tax.fbt_assessed', 'tax.return_lodged']),
    reconciliation: Object.freeze({
      owner: 'entry.books',
      cadence: 'quarterly_bas_and_annual_fbt',
      exceptionHandling: 'Locked BAS lodgement snapshots surface prior-period backdated deltas as adjustment items',
    }),
    correctionAndRetention: 'Lodged BAS/FBT snapshots are immutable; amendments recorded as versioned revision snapshots; 7-year ATO retention',
    governanceAndBoundaries: 'Books owns transactional GST/BAS calculation and ledger posting; planned entry.tax owns FBT/ECM and statutory return packaging',
  }),
  treasury: Object.freeze({
    domain: 'treasury',
    displayName: 'Treasury & Bank Feeds',
    deploymentModel: 'books_native_to_planned_module',
    operationalOwner: 'entry.treasury',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Cash at Bank GL accounts reconciled against authoritative imported bank statement lines',
    commandsAndEvents: Object.freeze(['treasury.statement_imported', 'treasury.transaction_cleared', 'books.bank_reconciliation_finalized']),
    reconciliation: Object.freeze({
      owner: 'entry.books',
      cadence: 'daily_or_monthly_statement',
      exceptionHandling: 'Unmatched bank lines stay UNRECONCILED until cleared or mapped; closing statement invariant enforced',
    }),
    correctionAndRetention: 'Raw imported statement lines are immutable; statement reversals/chargebacks arrive as new lines; snapshots immutable',
    governanceAndBoundaries: 'entry.treasury owns feed ingestion and statement identity; entry.books owns GL reconciliation and cash journals',
  }),
  loans: Object.freeze({
    domain: 'loans',
    displayName: 'Loans & Offset Audit',
    deploymentModel: 'extracted_module',
    operationalOwner: 'entry.loan',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Loan Principal Payable / Receivable control accounts tied to facility amortization schedules',
    commandsAndEvents: Object.freeze(['loan.interest_accrued', 'loan.repayment_posted']),
    reconciliation: Object.freeze({
      owner: 'entry.loan',
      cadence: 'monthly_statement',
      exceptionHandling: 'Shadow daily-interest audit flags lender interest variance against bank statement charges',
    }),
    correctionAndRetention: 'Rate changes and offset adjustments are effective-dated; historical audit schedules preserved immutably',
    governanceAndBoundaries: 'Isolated data/apps/loans/<slug>.db; requires loan_audit.manage + Entry.Loan module grant; reads bank balances read-only',
  }),
  leasing: Object.freeze({
    domain: 'leasing',
    displayName: 'Leasing (Commercial, Equipment & Novated)',
    deploymentModel: 'extracted_module',
    operationalOwner: 'entry.lease',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Lease Liability, Right-of-Use Asset & Novated Packaging Pool control accounts (ADR-0006, control-reconciliation 1.1)',
    commandsAndEvents: Object.freeze([
      'LEASE_COMMENCED',
      'LEASE_RENT_BILLED',
      'LEASE_PERIOD_ACCRUAL',
      'LEASE_PAYMENT_SETTLED',
      'LEASE_MODIFIED_OR_REMEASURED',
      'LEASE_CASUALTY_OR_TERMINATED',
      'LEASE_NOVATED_DEDUCTION_POSTED',
    ]),
    reconciliation: Object.freeze({
      owner: 'entry.lease',
      cadence: 'monthly_close',
      exceptionHandling: 'Automated GL-to-subledger tie-out via GET /api/v1/reports/control-account-tie-out; dead-letter DLQ on owner mismatch',
    }),
    correctionAndRetention: 'Subledger-originated control-account entries cannot be manually voided in Books; corrections emit compensating events from entry.lease',
    governanceAndBoundaries: 'Canonical module apps/leasing (/leasing, data/apps/leasing/<slug>.db, ADR-0011); Books enforces control-account ownership & Admin Duty locks',
  }),
  projects: Object.freeze({
    domain: 'projects',
    displayName: 'Projects & Job Costing',
    deploymentModel: 'planned_module',
    operationalOwner: 'entry.projects',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Work-in-Progress (WIP) & Deferred Revenue control accounts tied to project cost/billing ledgers',
    commandsAndEvents: Object.freeze(['project.cost_allocated', 'project.wip_recognized', 'project.milestone_billed']),
    reconciliation: Object.freeze({
      owner: 'entry.projects',
      cadence: 'monthly_close',
      exceptionHandling: 'Project WIP subledger vs GL WIP control account variance cleared via documented WIP adjustment event',
    }),
    correctionAndRetention: 'Time/cost allocations corrected via reversing allocation events; closed project history retained for contract audit period',
    governanceAndBoundaries: 'Planned Tier 3 module; uses shared Books tracking dimensions for P&L slicing and submits postings via outbox events',
  }),
  investments: Object.freeze({
    domain: 'investments',
    displayName: 'Investment Management & Tax Lots',
    deploymentModel: 'planned_module',
    operationalOwner: 'entry.investments',
    accountingOwner: 'entry.books',
    controlAccountRelation: 'Investment Portfolio Cost, Realized Gain/Loss & Brokerage Cash Clearing control accounts',
    commandsAndEvents: Object.freeze(['investment.trade_settled', 'investment.dividend_received', 'investment.corporate_action_applied']),
    reconciliation: Object.freeze({
      owner: 'entry.investments',
      cadence: 'monthly_and_year_end_cgt',
      exceptionHandling: 'Subledger tax-lot cost basis & cash settlement reconciled to Books control accounts; rounding residuals booked explicitly',
    }),
    correctionAndRetention: 'Immutable trade/lot ledger; corporate actions and parcel disposals preserve full CGT audit trail (7+ years post-disposal)',
    governanceAndBoundaries: 'Planned Tier 3 module with high-precision operational subledger (8dp units, 6dp prices) posting exact integer-cent journals to Books',
  }),
});

export function getDomainOwnership(domainKey) {
  return DOMAIN_OWNERSHIP_MATRIX[String(domainKey || '').trim()] || null;
}

export function assertDomainWriteAuthority(domainKey, actorModuleRaw) {
  const entry = getDomainOwnership(domainKey);
  if (!entry) {
    throw new DomainOwnershipError(
      `Unknown domain "${domainKey}".`,
      400,
      'UNKNOWN_OWNERSHIP_DOMAIN',
      { domain: domainKey }
    );
  }
  const actorModule = resolveCanonicalModuleId(actorModuleRaw, {
    allowWildcard: false,
    allowExternal: true,
    strict: true,
  });
  if (actorModule !== entry.authoritativeOwner) {
    throw new DomainOwnershipError(
      `Module "${actorModule}" cannot write to domain "${entry.domain}" (authoritative owner: "${entry.authoritativeOwner}"). Consume read models or emit domain events instead.`,
      403,
      'DOMAIN_OWNERSHIP_VIOLATION',
      {
        domain: entry.domain,
        actorModule,
        authoritativeOwner: entry.authoritativeOwner,
      }
    );
  }
  return entry;
}

export function canModuleReadDomain(domainKey, consumerModuleRaw) {
  const entry = getDomainOwnership(domainKey);
  if (!entry) return false;
  const consumer = resolveCanonicalModuleId(consumerModuleRaw, {
    allowWildcard: false,
    allowExternal: true,
    strict: false,
  });
  if (!consumer) return false;
  return consumer === entry.authoritativeOwner || entry.readConsumers.includes(consumer);
}
