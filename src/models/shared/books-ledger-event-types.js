/**
 * Complete ADR-0043 (#1208) deprecation alias map:
 * legacy `dot.lowercase` event names -> canonical `UPPER_SNAKE_CASE` replacements.
 */
export const LEDGER_EVENT_DEPRECATED_ALIASES = Object.freeze({
  'lease.accepted': 'LEASE_ACCEPTED',
  'lease.commenced': 'LEASE_COMMENCED',
  'lease.schedule_posted': 'LEASE_SCHEDULE_POSTED',
  'lease.modified': 'LEASE_MODIFIED',
  'lease.rate_adjusted': 'LEASE_RATE_ADJUSTED',
  'lease.casualty_settled': 'LEASE_CASUALTY_SETTLED',
  'lease.terminated_early': 'LEASE_TERMINATED_EARLY',
  'lease.expired': 'LEASE_EXPIRED',
  'lease.asset_disposed': 'LEASE_ASSET_DISPOSED',
  'investment.trade_buy': 'INVESTMENT_TRADE_BUY',
  'investment.trade_sell': 'INVESTMENT_TRADE_SELL',
  'investment.dividend_received': 'INVESTMENT_DIVIDEND_RECEIVED',
  'investment.realized_gain': 'INVESTMENT_REALIZED_GAIN',
  'operational.expense': 'BOOKS_OPERATIONAL_EXPENSE',
  'operational.revenue': 'BOOKS_OPERATIONAL_REVENUE',
  'operational.transfer': 'BOOKS_OPERATIONAL_TRANSFER',
});

export const LEDGER_EVENT_CANONICAL_TO_LEGACY_ALIAS = Object.freeze(
  Object.fromEntries(
    Object.entries(LEDGER_EVENT_DEPRECATED_ALIASES).map(([legacy, canonical]) => [canonical, legacy])
  )
);

/**
 * Resolve a deprecated `dot.lowercase` ledger event name to its canonical
 * `UPPER_SNAKE_CASE` replacement per ADR-0043 (#1208). Returns non-alias
 * inputs trimmed and unchanged.
 */
export function resolveCanonicalLedgerEventType(eventType) {
  const raw = String(eventType || '').trim();
  if (!raw) return raw;
  return LEDGER_EVENT_DEPRECATED_ALIASES[raw] || raw;
}

/**
 * Return the paired canonical or deprecated-alias event name for Posting Rule
 * dual-acceptance lookup, or null if the event has no alias pairing.
 */
export function getPairedLedgerEventType(eventType) {
  const raw = String(eventType || '').trim();
  if (!raw) return null;
  if (Object.hasOwn(LEDGER_EVENT_DEPRECATED_ALIASES, raw)) {
    return LEDGER_EVENT_DEPRECATED_ALIASES[raw];
  }
  if (Object.hasOwn(LEDGER_EVENT_CANONICAL_TO_LEGACY_ALIAS, raw)) {
    return LEDGER_EVENT_CANONICAL_TO_LEGACY_ALIAS[raw];
  }
  const upper = raw.toUpperCase();
  if (Object.hasOwn(LEDGER_EVENT_CANONICAL_TO_LEGACY_ALIAS, upper)) {
    return LEDGER_EVENT_CANONICAL_TO_LEGACY_ALIAS[upper];
  }
  const lower = raw.toLowerCase();
  if (Object.hasOwn(LEDGER_EVENT_DEPRECATED_ALIASES, lower)) {
    return LEDGER_EVENT_DEPRECATED_ALIASES[lower];
  }
  return null;
}

/** Canonical exact wire-name vocabulary for registered Books ledger events. */
export const SUPPORTED_LEDGER_EVENT_TYPES = Object.freeze([
  'lease.accepted',
  'lease.commenced',
  'lease.schedule_posted',
  'lease.modified',
  'lease.rate_adjusted',
  'lease.casualty_settled',
  'lease.terminated_early',
  'lease.expired',
  'lease.asset_disposed',
  'LEASE_ACCEPTED',
  'LEASE_COMMENCED',
  'LEASE_SCHEDULE_POSTED',
  'LEASE_MODIFIED',
  'LEASE_RATE_ADJUSTED',
  'LEASE_CASUALTY_SETTLED',
  'LEASE_TERMINATED_EARLY',
  'LEASE_EXPIRED',
  'LEASE_ASSET_DISPOSED',
  'LEASE_RENT_BILLED',
  'LEASE_PERIOD_ACCRUAL',
  'LEASE_PAYMENT_SETTLED',
  'LEASE_MODIFIED_OR_REMEASURED',
  'LEASE_LIABILITY_RECLASSIFIED',
  'LEASE_CASUALTY_OR_TERMINATED',
  'LEASE_RESIDUAL_DISPOSED',
  'LEASE_CREDIT_ADJUSTMENT',
  'LEASE_NOVATED_OPENING_RECORDED',
  'LEASE_NOVATED_OPENING_REVERSED',
  'TREASURY_OPENING_RECORDED',
  'TREASURY_TRANSFER_SETTLED',
  'TREASURY_AR_RECEIPT_SETTLED',
  'TREASURY_AP_PAYMENT_SETTLED',
  'TREASURY_AP_PAYMENT_RETURNED',
  'TREASURY_PROVIDER_PAYMENT_POSTED',
  'TREASURY_BANK_FEE_POSTED',
  'TREASURY_INTEREST_EARNED',
  'TREASURY_DEPOSIT_PLACED',
  'TREASURY_DEPOSIT_MATURED',
  'LOAN_OPENING_RECORDED',
  'LOAN_INTEREST_ACCRUED',
  'LOAN_REPAYMENT_POSTED',
  'LOAN_INTEREST_ADJUSTED',
  'LOAN_LIABILITY_RECLASSIFIED',
  'LOAN_MODIFIED_OR_EXTINGUISHED',
  'PAYABLES_INVOICE_POSTED',
  'PAYABLES_PAYMENT_DISPATCHED',
  'AR_INVOICE_POSTED',
  'AR_CREDIT_MEMO_POSTED',
  'AR_DEBIT_MEMO_POSTED',
  'AR_LATE_FEE_POSTED',
  'AR_CASH_RECEIVED',
  'AR_CASH_APPLIED',
  'AR_CASH_APPLICATION_REVERSED',
  'AR_CASH_RECEIPT_REVERSED',
  'AR_BAD_DEBT_PROVISION',
  'AR_WRITE_OFF',
  'STOCK_CONSUMABLE_PURCHASED',
  'STOCK_CONSUMABLE_CONSUMED',
  'STOCK_CONSUMABLE_ADJUSTED',
  'STOCK_INVENTORY_PURCHASED',
  'STOCK_INVENTORY_SOLD',
  'STOCK_INVENTORY_COUNT_ADJUSTED',
  'STOCK_INVENTORY_MOVEMENT_REVERSED',
  'STOCK_INVENTORY_COST_REVALUED',
  'PROJECT_COST_ALLOCATED',
  'PROJECT_BILLABLE_WIP_ACCUMULATED',
  'PROJECT_BILLABLE_WIP_RELEASED',
  'PROJECT_POC_REVALUED',
  'PROJECT_WIP_RECOGNIZED',
  'PROJECT_ASSET_CAPITALIZED',
  'INVESTMENT_TRADE_SETTLED',
  'INVESTMENT_TRADE_BUY',
  'INVESTMENT_TRADE_SELL',
  'INVESTMENT_DIVIDEND_RECEIVED',
  'INVESTMENT_REALIZED_GAIN',
  'investment.trade_buy',
  'investment.trade_sell',
  'investment.dividend_received',
  'investment.realized_gain',
  'ASSET_CAPITALIZED',
  'ASSET_DEPRECIATION_POSTED',
  'ASSET_DISPOSED',
  'ASSET_IMPAIRED',
  'BOOKS_OPERATIONAL_EXPENSE',
  'BOOKS_OPERATIONAL_REVENUE',
  'BOOKS_OPERATIONAL_TRANSFER',
  'operational.expense',
  'operational.revenue',
  'operational.transfer',
]);
