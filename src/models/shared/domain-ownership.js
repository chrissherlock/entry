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
