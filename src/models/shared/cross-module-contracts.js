/**
 * Canonical Cross-Module Contract Registry and Versioned Event Envelope
 * Validator (`#129`).
 *
 * Declares whether every registered ERP module produces commands, trusted
 * ledger events, consumes ledger events, or is non-producing, and validates
 * versioned event envelopes and deterministic idempotency keys.
 */

import { MODULE_ROLE_CATALOG } from '../erp/sod-conflict-matrix.js';
export {
  LIVE_LEDGER_EVENT_ENVELOPE_SCHEMA,
  validateAccountingCommandPayload,
  validateLiveLedgerEventContract,
} from './contract-schema-validator.js';

export const CROSS_MODULE_CONTRACT_VERSION = '1.0.0';
export const SUPPORTED_ENVELOPE_VERSIONS = Object.freeze(['1', '1.0', '2']);
export const MODULE_CONTRACT_ROLES = Object.freeze(['consumer', 'trusted_events', 'commands', 'hybrid', 'none']);

export const CROSS_MODULE_CONTRACT_REGISTRY = Object.freeze({
  books: Object.freeze({
    moduleKey: 'books',
    role: 'consumer',
    entryPoint: 'POST /api/v1/ledger-events + src/models/accounting/commands.js',
    outboxTable: 'books_governance_audit_outbox',
    dispatcher: 'src/models/accounting/governance-audit-outbox.js',
    idempotencyScope: 'ledger_id + source_system + idempotency_key',
    reconciliationContract: 'Authoritative double-entry GL and control-account tie-out receiver',
    openFollowUps: Object.freeze([]),
  }),
  receivables: Object.freeze({
    moduleKey: 'receivables',
    role: 'trusted_events',
    entryPoint: 'apps/receivables/service.js -> packages/shared-outbox',
    outboxTable: 'ar_events_outbox',
    dispatcher: 'dispatchReceivablesOutbox',
    idempotencyScope: 'ledger_id + business_operation + deterministic_key',
    reconciliationContract: 'Ledger-scoped AR subledger control balance and outbox recovery projection',
    openFollowUps: Object.freeze(['#183']),
  }),
  payables: Object.freeze({
    moduleKey: 'payables',
    role: 'trusted_events',
    entryPoint: 'apps/payables/service.js -> packages/shared-outbox',
    outboxTable: 'payables_events_outbox',
    dispatcher: 'dispatchPayablesOutbox',
    idempotencyScope: 'ledger_id + invoice_or_batch_operation + idempotency_key',
    reconciliationContract: 'Payables outbox acknowledgement projection and AP control reconciliation',
    openFollowUps: Object.freeze(['#229']),
  }),
  leases: Object.freeze({
    moduleKey: 'leases',
    role: 'trusted_events',
    entryPoint: 'apps/leasing/outbox-dispatcher.js -> packages/shared-outbox',
    outboxTable: 'outbox_events',
    dispatcher: 'dispatchLeaseOutbox',
    idempotencyScope: 'entity_id + ledger_id + contract_event + idempotency_key',
    reconciliationContract: 'Lease liability/ROU schedule reconciliation against Books control accounts',
    openFollowUps: Object.freeze(['#230']),
  }),
  loans: Object.freeze({
    moduleKey: 'loans',
    role: 'trusted_events',
    entryPoint: 'apps/loans/outbox-dispatcher.js -> packages/shared-outbox',
    outboxTable: 'loan_events_outbox',
    dispatcher: 'dispatchLoanOutbox',
    idempotencyScope: 'entity_id + ledger_id + tranche_event + idempotency_key',
    reconciliationContract: 'Loan principal carrying-balance reconciliation against Books control accounts',
    openFollowUps: Object.freeze(['#248', '#231']),
  }),
  stock: Object.freeze({
    moduleKey: 'stock',
    role: 'hybrid',
    entryPoint: 'apps/stock/inventory-service.js (direct Books command; outbox migration on #1110/PR #1199) + apps/stock/consumables.js (consumables outbox)',
    outboxTable: 'stock_outbox',
    dispatcher: 'dispatchStockOutbox',
    idempotencyScope: 'ledger_id + stock_movement_id + idempotency_key',
    reconciliationContract: 'Inventory valuation tie-out to Books Inventory/COGS control accounts',
    openFollowUps: Object.freeze(['#141']),
  }),
  payroll: Object.freeze({
    moduleKey: 'payroll',
    role: 'hybrid',
    entryPoint: 'apps/payroll/run-lifecycle-service.js (durable Books posting command + Leasing acknowledgement outbox)',
    outboxTable: 'payroll_acknowledgement_outbox',
    dispatcher: 'dispatchPayrollAcknowledgementOutbox',
    idempotencyScope: 'ledger_id + payroll_run_id + calculation_batch_hash',
    reconciliationContract: 'Payroll obligation subledger and settlement tie-out (#613, #615)',
    openFollowUps: Object.freeze(['#131']),
  }),
  treasury: Object.freeze({
    moduleKey: 'treasury',
    role: 'trusted_events',
    entryPoint: 'apps/treasury/service.js -> packages/shared-outbox',
    outboxTable: 'treasury_events_outbox',
    dispatcher: 'dispatchTreasuryOutbox',
    idempotencyScope: 'ledger_id + bank_tx_or_transfer_id + idempotency_key',
    reconciliationContract: 'Bank/clearing control-account tie-out and reconciliation statements',
    openFollowUps: Object.freeze(['#132', '#197']),
  }),
  assets: Object.freeze({
    moduleKey: 'assets',
    role: 'trusted_events',
    entryPoint: 'apps/assets/service.js -> packages/shared-outbox',
    outboxTable: 'asset_events_outbox',
    dispatcher: 'dispatchAssetsOutbox',
    idempotencyScope: 'book_id + asset_event_id + idempotency_key',
    reconciliationContract: 'Fixed asset register NBV tie-out to Books Asset & Accum Depr controls',
    openFollowUps: Object.freeze(['#228', '#247']),
  }),
  projects: Object.freeze({
    moduleKey: 'projects',
    role: 'trusted_events',
    entryPoint: 'apps/projects/service.js -> packages/shared-outbox',
    outboxTable: 'project_events_outbox',
    dispatcher: 'dispatchProjectsOutbox',
    idempotencyScope: 'ledger_id + project_cost_or_wip_id + idempotency_key',
    reconciliationContract: 'WIP/CapEx control-balance reconciliation (`getControlBalanceReconciliation`)',
    openFollowUps: Object.freeze(['#232']),
  }),
  investments: Object.freeze({
    moduleKey: 'investments',
    role: 'trusted_events',
    entryPoint: 'apps/investments/service.js -> packages/shared-outbox',
    outboxTable: 'investment_events_outbox',
    dispatcher: 'dispatchInvestmentsOutbox',
    idempotencyScope: 'book_id + trade_or_lot_id + idempotency_key',
    reconciliationContract: 'Portfolio carrying-cost control-account tie-out',
    openFollowUps: Object.freeze(['#233']),
  }),
  tax: Object.freeze({
    moduleKey: 'tax',
    role: 'none',
    entryPoint: 'Read-only statutory BAS/IAS/tax workpaper analytics over Books & subledgers',
    outboxTable: null,
    dispatcher: null,
    idempotencyScope: 'period_id + book_id',
    reconciliationContract: 'Reconciles GST/tax workpapers against Books tax control accounts',
    openFollowUps: Object.freeze([]),
  }),
});

/**
 * Validate that every registered ERP module in `MODULE_ROLE_CATALOG` declares a
 * complete contract entry in `CROSS_MODULE_CONTRACT_REGISTRY` with zero drift.
 *
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateCrossModuleContractRegistry() {
  const errors = [];
  const registered = Object.keys(MODULE_ROLE_CATALOG).sort();
  const declared = Object.keys(CROSS_MODULE_CONTRACT_REGISTRY).sort();

  for (const modKey of registered) {
    if (!CROSS_MODULE_CONTRACT_REGISTRY[modKey]) {
      errors.push(`Registered module "${modKey}" is missing from CROSS_MODULE_CONTRACT_REGISTRY.`);
    }
  }
  for (const modKey of declared) {
    if (!MODULE_ROLE_CATALOG[modKey]) {
      errors.push(`Undeclared module "${modKey}" exists in CROSS_MODULE_CONTRACT_REGISTRY.`);
      continue;
    }
    const c = CROSS_MODULE_CONTRACT_REGISTRY[modKey];
    if (!MODULE_CONTRACT_ROLES.includes(c.role)) {
      errors.push(`Module "${modKey}" has invalid contract role "${c.role}".`);
    }
    if (!c.entryPoint || !c.idempotencyScope || !c.reconciliationContract) {
      errors.push(`Module "${modKey}" is missing required contract metadata.`);
    }
    if ((c.role === 'trusted_events' || c.role === 'hybrid') && (!c.outboxTable || !c.dispatcher)) {
      errors.push(`Producer module "${modKey}" must declare both outboxTable and dispatcher.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a versioned cross-module ledger-event envelope fail-closed.
 *
 * @param {Record<string, unknown>} envelope
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateEventEnvelope(envelope) {
  const errors = [];
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return { valid: false, errors: ['Envelope must be a plain object.'] };
  }
  if (!SUPPORTED_ENVELOPE_VERSIONS.includes(String(envelope.schemaVersion || ''))) {
    errors.push(`Unsupported schemaVersion "${envelope.schemaVersion}".`);
  }
  if (typeof envelope.eventType !== 'string' || !/^[A-Z][A-Z0-9_]{2,80}$/.test(envelope.eventType)) {
    errors.push(`Invalid eventType "${envelope.eventType}".`);
  }
  if (typeof envelope.sourceSystem !== 'string' || !/^entry\.[a-z0-9._-]+$/.test(envelope.sourceSystem)) {
    errors.push(`Invalid sourceSystem "${envelope.sourceSystem}".`);
  }
  if (typeof envelope.idempotencyKey !== 'string' || envelope.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (!Number.isSafeInteger(Number(envelope.ledgerId)) || Number(envelope.ledgerId) <= 0) {
    errors.push('ledgerId must be a positive safe integer.');
  }
  if (typeof envelope.effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(envelope.effectiveDate)) {
    errors.push('effectiveDate must start with YYYY-MM-DD.');
  }
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
    errors.push('payload must be a JSON object.');
  }
  // Reject caller-supplied trust spoofing fields inside the envelope
  for (const forbidden of ['trustedProducer', 'verifiedSignature', 'bypassAuth']) {
    if (forbidden in envelope) {
      errors.push(`Caller-supplied trust attribute "${forbidden}" is forbidden in event envelopes.`);
    }
  }
  return { valid: errors.length === 0, errors };
}
