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
    dispatcher: 'dispatchLeasingOutbox',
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
    entryPoint: 'apps/stock/app.js: core stock_inventory_outbox -> Books API; consumables stock_outbox -> shared outbox',
    outboxTable: 'stock_outbox',
    dispatcher: 'dispatchSharedOutbox (consumables) + dispatchInventoryOutbox (core perpetual inventory)',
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
    reconciliationContract: 'PROJECT_WIP and PROJECT_CONTRACT_LIABILITY control-balance reconciliation over the #1119 API-only HTTP bridge (`getControlBalanceReconciliation`)',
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

export const PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION = '1.0';
export const PAYABLES_CAPITAL_PURCHASE_EVENT_TYPES = Object.freeze([
  'PAYABLES_CAPITAL_PURCHASE_REQUESTED',
  'PAYABLES_CAPITAL_PURCHASE_REVERSED',
]);
export const CAPITAL_ALLOCATION_MODES = Object.freeze(['SINGLE_ASSET', 'SPLIT_ASSETS', 'APPEND_TO_ASSET']);
const VALID_TAX_TREATMENTS = new Set(['NONE', 'GST_FREE', 'TAX_EXCLUSIVE']);

/**
 * Validate a versioned Payables-to-Assets capital purchase request or reversal
 * contract payload fail-closed (#1183 AC-02.1).
 *
 * @param {Record<string, unknown>} payload
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePayablesCapitalPurchaseRequest(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Capital purchase payload must be a plain object.'] };
  }
  if (String(payload.contractVersion || '') !== PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PAYABLES_CAPITAL_PURCHASE_CONTRACT_VERSION}").`);
  }
  const eventType = String(payload.eventType || '');
  if (!PAYABLES_CAPITAL_PURCHASE_EVENT_TYPES.includes(eventType)) {
    errors.push(`Unsupported eventType "${eventType}".`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.books.ap') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.books.ap").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) {
    errors.push('entityId is required.');
  }
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) {
    errors.push('ledgerId must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(Number(payload.sourceInvoiceId)) || Number(payload.sourceInvoiceId) <= 0) {
    errors.push('sourceInvoiceId must be a positive safe integer.');
  }
  if (typeof payload.sourceInvoiceLineId !== 'string' || !payload.sourceInvoiceLineId.trim()) {
    errors.push('sourceInvoiceLineId is required.');
  }
  if (typeof payload.effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(payload.effectiveDate)) {
    errors.push('effectiveDate must start with YYYY-MM-DD.');
  }

  for (const forbidden of ['trustedProducer', 'verifiedSignature', 'bypassAuth']) {
    if (forbidden in payload) {
      errors.push(`Caller-supplied trust attribute "${forbidden}" is forbidden.`);
    }
  }

  if (eventType === 'PAYABLES_CAPITAL_PURCHASE_REQUESTED') {
    if (String(payload.capitalClassification || '').toUpperCase() !== 'CAPITAL') {
      errors.push('capitalClassification must be explicitly "CAPITAL" (non-capital invoices cannot be auto-capitalised).');
    }
    if (!Number.isSafeInteger(Number(payload.supplierId)) || Number(payload.supplierId) <= 0) {
      errors.push('supplierId must be a positive safe integer.');
    }
    if (typeof payload.invoiceNumber !== 'string' || !payload.invoiceNumber.trim()) {
      errors.push('invoiceNumber is required.');
    }
    if (typeof payload.currency !== 'string' || !/^[A-Z]{3}$/.test(payload.currency.trim().toUpperCase())) {
      errors.push('currency must be a 3-letter ISO code.');
    }
    const netAmountCents = Number(payload.netAmountCents);
    if (!Number.isSafeInteger(netAmountCents) || netAmountCents <= 0) {
      errors.push('netAmountCents must be a positive integer.');
    }
    const taxCents = Number(payload.taxCents ?? 0);
    if (!Number.isSafeInteger(taxCents) || taxCents < 0) {
      errors.push('taxCents must be a non-negative integer.');
    }
    const taxTreatment = String(payload.taxTreatment || 'NONE').toUpperCase();
    if (!VALID_TAX_TREATMENTS.has(taxTreatment)) {
      errors.push(`Invalid taxTreatment "${taxTreatment}".`);
    }
    if (typeof payload.assetClass !== 'string' || !payload.assetClass.trim()) {
      errors.push('assetClass is required.');
    }
    const mode = String(payload.allocationMode || 'SINGLE_ASSET').toUpperCase();
    if (!CAPITAL_ALLOCATION_MODES.includes(mode)) {
      errors.push(`Invalid allocationMode "${mode}".`);
    }
    if (mode === 'SPLIT_ASSETS') {
      const allocs = payload.assetAllocations;
      if (!Array.isArray(allocs) || allocs.length < 2) {
        errors.push('SPLIT_ASSETS requires assetAllocations with at least 2 entries.');
      } else {
        let sum = 0;
        for (const a of allocs) {
          const amt = Number(a?.amountCents);
          if (!Number.isSafeInteger(amt) || amt <= 0) {
            errors.push('Every split assetAllocation must have a positive integer amountCents.');
          } else {
            sum += amt;
          }
        }
        if (Number.isSafeInteger(netAmountCents) && sum !== netAmountCents) {
          errors.push(`SPLIT_ASSETS allocations sum (${sum}) must equal netAmountCents (${netAmountCents}).`);
        }
      }
    }
    if (mode === 'APPEND_TO_ASSET') {
      const hasTarget =
        (Number.isSafeInteger(Number(payload.targetAssetId)) && Number(payload.targetAssetId) > 0) ||
        (typeof payload.targetAssetCode === 'string' && payload.targetAssetCode.trim().length > 0);
      if (!hasTarget) {
        errors.push('APPEND_TO_ASSET requires targetAssetId or targetAssetCode.');
      }
    }
  }

  if (eventType === 'PAYABLES_CAPITAL_PURCHASE_REVERSED') {
    if (typeof payload.reason !== 'string' || !payload.reason.trim()) {
      errors.push('reason is required for PAYABLES_CAPITAL_PURCHASE_REVERSED.');
    }
  }

  if (!payload.initiatingPrincipal || !String(payload.initiatingPrincipal.id || '').trim()) {
    errors.push('initiatingPrincipal.id is required for cross-module provenance (#1102).');
  }

  return { valid: errors.length === 0, errors };
}

export const PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION = '1.0';
export const PAYABLES_STOCK_EVENT_TYPES = Object.freeze([
  'PAYABLES_PURCHASE_ORDER_EXPECTED_RECEIPT',
  'STOCK_GOODS_RECEIPT_CONFIRMED',
  'STOCK_GOODS_RECEIPT_RETURNED',
]);
const VALID_RECEIPT_INSPECTION_STATUSES = new Set(['PASSED', 'PARTIAL_REJECT', 'HOLD']);
const FORBIDDEN_CROSS_MODULE_KEYS = Object.freeze([
  'trustedProducer',
  'verifiedSignature',
  'bypassAuth',
  'journalLines',
  'postingLines',
  'glLines',
]);

/**
 * Validate a versioned Payables-to-Stock expected goods-receipt payload (#1120).
 */
export function validatePayablesExpectedReceiptPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Expected receipt payload must be a plain object.'] };
  }
  for (const key of FORBIDDEN_CROSS_MODULE_KEYS) {
    if (key in payload) errors.push(`Forbidden key "${key}" is not allowed in Payables-Stock payloads.`);
  }
  if (String(payload.contractVersion || '') !== PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION}").`);
  }
  if (String(payload.eventType || '') !== 'PAYABLES_PURCHASE_ORDER_EXPECTED_RECEIPT') {
    errors.push(`Unsupported eventType "${payload.eventType}".`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.books.ap') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.books.ap").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) {
    errors.push('entityId is required.');
  }
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) {
    errors.push('ledgerId must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(Number(payload.supplierId)) || Number(payload.supplierId) <= 0) {
    errors.push('supplierId must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(Number(payload.purchaseOrderId)) || Number(payload.purchaseOrderId) <= 0) {
    errors.push('purchaseOrderId must be a positive safe integer.');
  }
  if (typeof payload.poNumber !== 'string' || !payload.poNumber.trim()) {
    errors.push('poNumber is required.');
  }
  if (typeof payload.expectedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.expectedDate)) {
    errors.push('expectedDate must be YYYY-MM-DD.');
  }
  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    errors.push('lines must be a non-empty array.');
  } else {
    for (const line of payload.lines) {
      if (!line || typeof line !== 'object') {
        errors.push('Every expected receipt line must be an object.');
        continue;
      }
      if (typeof line.sku !== 'string' || !line.sku.trim()) errors.push('Each line requires a non-empty sku.');
      if (!Number.isFinite(Number(line.orderedQuantity)) || Number(line.orderedQuantity) <= 0) {
        errors.push('Each line requires positive orderedQuantity.');
      }
      if (!Number.isSafeInteger(Number(line.unitCostCents)) || Number(line.unitCostCents) < 0) {
        errors.push('Each line requires non-negative integer unitCostCents.');
      }
      const landed = Number(line.landedCostCents ?? 0);
      if (!Number.isSafeInteger(landed) || landed < 0) {
        errors.push('Each line landedCostCents must be a non-negative integer.');
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validate a versioned Stock-to-Payables goods-receipt confirmation or return payload (#1120).
 */
export function validateStockGoodsReceiptConfirmation(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Stock goods-receipt confirmation payload must be a plain object.'] };
  }
  for (const key of FORBIDDEN_CROSS_MODULE_KEYS) {
    if (key in payload) errors.push(`Forbidden key "${key}" is not allowed in Stock-Payables payloads.`);
  }
  if (String(payload.contractVersion || '') !== PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION}").`);
  }
  const eventType = String(payload.eventType || '');
  if (eventType !== 'STOCK_GOODS_RECEIPT_CONFIRMED' && eventType !== 'STOCK_GOODS_RECEIPT_RETURNED') {
    errors.push(`Unsupported eventType "${eventType}".`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.stock') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.stock").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) {
    errors.push('entityId is required.');
  }
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) {
    errors.push('ledgerId must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(Number(payload.supplierId)) || Number(payload.supplierId) <= 0) {
    errors.push('supplierId must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(Number(payload.purchaseOrderId)) || Number(payload.purchaseOrderId) <= 0) {
    errors.push('purchaseOrderId must be a positive safe integer.');
  }
  if (typeof payload.poNumber !== 'string' || !payload.poNumber.trim()) {
    errors.push('poNumber is required.');
  }
  if (typeof payload.receiptNumber !== 'string' || !payload.receiptNumber.trim()) {
    errors.push('receiptNumber is required.');
  }
  if (!Number.isSafeInteger(Number(payload.stockMovementId)) || Number(payload.stockMovementId) <= 0) {
    errors.push('stockMovementId must be a positive safe integer.');
  }
  if (typeof payload.sku !== 'string' || !payload.sku.trim()) {
    errors.push('sku is required.');
  }
  const acceptedQty = Number(payload.acceptedQuantity);
  const rejectedQty = Number(payload.rejectedQuantity ?? 0);
  if (!Number.isFinite(acceptedQty) || acceptedQty < 0) {
    errors.push('acceptedQuantity must be a non-negative finite number.');
  }
  if (!Number.isFinite(rejectedQty) || rejectedQty < 0) {
    errors.push('rejectedQuantity must be a non-negative finite number.');
  }
  if (acceptedQty === 0 && rejectedQty === 0) {
    errors.push('At least one of acceptedQuantity or rejectedQuantity must be positive.');
  }
  const unitCostCents = Number(payload.unitCostCents);
  const landedCostCents = Number(payload.landedCostCents ?? 0);
  const confirmedValueCents = Number(payload.confirmedValueCents);
  if (!Number.isSafeInteger(unitCostCents) || unitCostCents < 0) {
    errors.push('unitCostCents must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(landedCostCents) || landedCostCents < 0) {
    errors.push('landedCostCents must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(confirmedValueCents) || confirmedValueCents < 0) {
    errors.push('confirmedValueCents must be a non-negative safe integer.');
  } else if (Number.isFinite(acceptedQty) && Number.isSafeInteger(unitCostCents) && Number.isSafeInteger(landedCostCents)) {
    const expectedCents = Math.round(acceptedQty * unitCostCents) + landedCostCents;
    if (confirmedValueCents !== expectedCents) {
      errors.push(`confirmedValueCents (${confirmedValueCents}) must equal acceptedQuantity * unitCostCents + landedCostCents (${expectedCents}).`);
    }
  }
  const inspectionStatus = String(payload.inspectionStatus || 'PASSED').toUpperCase();
  if (!VALID_RECEIPT_INSPECTION_STATUSES.has(inspectionStatus)) {
    errors.push(`inspectionStatus must be PASSED, PARTIAL_REJECT, or HOLD.`);
  }
  if (typeof payload.effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.effectiveDate)) {
    errors.push('effectiveDate must be YYYY-MM-DD.');
  }
  return { valid: errors.length === 0, errors };
}

export const PROJECT_STOCK_MATERIAL_CONTRACT_VERSION = '1.0';
export const PROJECT_STOCK_MATERIAL_EVENT_TYPES = Object.freeze([
  'PROJECT_MATERIAL_REQUESTED',
  'STOCK_PROJECT_MATERIAL_ISSUED',
  'STOCK_PROJECT_MATERIAL_RETURNED',
]);

function isCalendarDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

/**
 * Validate a Projects-to-Stock project material request payload (#1116).
 */
export function validateProjectMaterialRequestPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Project material request payload must be a plain object.'] };
  }
  for (const key of FORBIDDEN_CROSS_MODULE_KEYS) {
    if (key in payload) errors.push(`Forbidden key "${key}" is not allowed in Projects-Stock payloads.`);
  }
  if (String(payload.contractVersion || '') !== PROJECT_STOCK_MATERIAL_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PROJECT_STOCK_MATERIAL_CONTRACT_VERSION}").`);
  }
  if (String(payload.eventType || '') !== 'PROJECT_MATERIAL_REQUESTED') {
    errors.push(`Unsupported eventType "${payload.eventType}".`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.projects') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.projects").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) errors.push('entityId is required.');
  if (typeof payload.bookId !== 'string' || !payload.bookId.trim()) errors.push('bookId is required.');
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) errors.push('ledgerId must be a positive safe integer.');
  for (const field of ['projectRequestId', 'projectId', 'wbsElementId']) {
    if (!Number.isSafeInteger(Number(payload[field])) || Number(payload[field]) <= 0) errors.push(`${field} must be a positive safe integer.`);
  }
  if (typeof payload.projectCode !== 'string' || !payload.projectCode.trim()) errors.push('projectCode is required.');
  if (typeof payload.wbsCode !== 'string' || !payload.wbsCode.trim()) errors.push('wbsCode is required.');
  if (!isCalendarDate(payload.requiredDate)) errors.push('requiredDate must be a valid YYYY-MM-DD date.');
  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    errors.push('lines must be a non-empty array.');
  } else {
    const lineNos = new Set();
    const skus = new Set();
    for (const line of payload.lines) {
      if (!line || typeof line !== 'object' || Array.isArray(line)) {
        errors.push('Every material request line must be an object.');
        continue;
      }
      const lineNo = Number(line.lineNo);
      if (!Number.isSafeInteger(lineNo) || lineNo <= 0 || lineNos.has(lineNo)) errors.push('Each lineNo must be a unique positive integer.');
      lineNos.add(lineNo);
      const sku = String(line.sku || '').trim().toUpperCase();
      if (!sku) errors.push('Each line requires a non-empty sku.');
      if (sku && skus.has(sku)) errors.push('Each material request line must have a unique sku.');
      skus.add(sku);
      if (!Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0) errors.push('Each line requires positive quantity.');
      if (line.uom !== undefined && (typeof line.uom !== 'string' || !line.uom.trim())) errors.push('line.uom must be non-empty when supplied.');
      if (line.warehouseCode !== undefined && (typeof line.warehouseCode !== 'string' || !line.warehouseCode.trim())) errors.push('line.warehouseCode must be non-empty when supplied.');
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Validate a Stock-to-Projects actual material consumption or return cost payload (#1116).
 */
export function validateStockProjectMaterialCostPayload(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Stock project material cost payload must be a plain object.'] };
  }
  for (const key of FORBIDDEN_CROSS_MODULE_KEYS) {
    if (key in payload) errors.push(`Forbidden key "${key}" is not allowed in Projects-Stock payloads.`);
  }
  if (String(payload.contractVersion || '') !== PROJECT_STOCK_MATERIAL_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PROJECT_STOCK_MATERIAL_CONTRACT_VERSION}").`);
  }
  const eventType = String(payload.eventType || '');
  if (eventType !== 'STOCK_PROJECT_MATERIAL_ISSUED' && eventType !== 'STOCK_PROJECT_MATERIAL_RETURNED') {
    errors.push(`Unsupported eventType "${eventType}".`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.stock') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.stock").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) errors.push('entityId is required.');
  if (typeof payload.bookId !== 'string' || !payload.bookId.trim()) errors.push('bookId is required.');
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) errors.push('ledgerId must be a positive safe integer.');
  for (const field of ['projectRequestId', 'stockRequestId', 'stockRequestLineId', 'projectId', 'wbsElementId', 'stockMovementId', 'stockItemId', 'sourceBooksEventId', 'journalEntryId']) {
    if (!Number.isSafeInteger(Number(payload[field])) || Number(payload[field]) <= 0) errors.push(`${field} must be a positive safe integer.`);
  }
  if (eventType === 'STOCK_PROJECT_MATERIAL_RETURNED' && (!Number.isSafeInteger(Number(payload.originalMovementId)) || Number(payload.originalMovementId) <= 0)) {
    errors.push('originalMovementId is required for a returned material cost event.');
  }
  if (typeof payload.sku !== 'string' || !payload.sku.trim()) errors.push('sku is required.');
  if (!Number.isFinite(Number(payload.quantity)) || Number(payload.quantity) <= 0) errors.push('quantity must be positive.');
  if (!Number.isSafeInteger(Number(payload.unitCostCents)) || Number(payload.unitCostCents) < 0) errors.push('unitCostCents must be a non-negative safe integer.');
  if (!Number.isSafeInteger(Number(payload.amountCents)) || Number(payload.amountCents) <= 0) errors.push('amountCents must be a positive safe integer.');
  if (!['fifo', 'weighted_average'].includes(String(payload.costingMethod || '').toLowerCase())) errors.push('costingMethod must be fifo or weighted_average.');
  if (typeof payload.currency !== 'string' || !/^[A-Z]{3}$/.test(payload.currency)) errors.push('currency must be a three-letter uppercase code.');
  if (!isCalendarDate(payload.effectiveDate)) errors.push('effectiveDate must be a valid YYYY-MM-DD date.');
  if (typeof payload.warehouseCode !== 'string' || !payload.warehouseCode.trim()) errors.push('warehouseCode is required.');
  if (eventType === 'STOCK_PROJECT_MATERIAL_RETURNED' && (typeof payload.reason !== 'string' || payload.reason.trim().length < 10)) {
    errors.push('reason must contain at least 10 characters for a returned material cost event.');
  }
  return { valid: errors.length === 0, errors };
}

export const PROJECT_BILLING_CONTRACT_VERSION = '1.0';
export const PROJECT_BILLING_EVENT_TYPES = Object.freeze([
  'PROJECT_BILLING_INVOICE_REQUESTED',
  'PROJECT_BILLING_CREDIT_NOTE_REQUESTED',
]);

function validateProjectBillingCommon(payload, errors, expectedEventType) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    errors.push('Project billing payload must be a plain object.');
    return;
  }
  for (const key of FORBIDDEN_CROSS_MODULE_KEYS) {
    if (key in payload) errors.push(`Forbidden key "${key}" is not allowed in Projects-Receivables billing payloads.`);
  }
  if (String(payload.contractVersion || '') !== PROJECT_BILLING_CONTRACT_VERSION) {
    errors.push(`Unsupported contractVersion "${payload.contractVersion}" (expected "${PROJECT_BILLING_CONTRACT_VERSION}").`);
  }
  if (String(payload.eventType || '') !== expectedEventType) {
    errors.push(`Unsupported eventType "${payload.eventType}" (expected "${expectedEventType}").`);
  }
  if (String(payload.sourceSystem || '') !== 'entry.projects') {
    errors.push(`Invalid sourceSystem "${payload.sourceSystem}" (expected "entry.projects").`);
  }
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim().length < 6) {
    errors.push('idempotencyKey must be a stable non-empty string (min 6 chars).');
  }
  if (typeof payload.entityId !== 'string' || !payload.entityId.trim()) errors.push('entityId is required.');
  if (typeof payload.bookId !== 'string' || !payload.bookId.trim()) errors.push('bookId is required.');
  if (!Number.isSafeInteger(Number(payload.ledgerId)) || Number(payload.ledgerId) <= 0) errors.push('ledgerId must be a positive safe integer.');
  for (const field of ['sourceRequestId', 'projectId', 'customerId']) {
    if (!Number.isSafeInteger(Number(payload[field])) || Number(payload[field]) <= 0) errors.push(`${field} must be a positive safe integer.`);
  }
  if (typeof payload.projectCode !== 'string' || !payload.projectCode.trim()) errors.push('projectCode is required.');
  if (typeof payload.currency !== 'string' || !/^[A-Z]{3}$/.test(payload.currency)) errors.push('currency must be a three-letter uppercase code.');
}

export function validateProjectBillingInvoiceRequestPayload(payload) {
  const errors = [];
  validateProjectBillingCommon(payload, errors, 'PROJECT_BILLING_INVOICE_REQUESTED');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { valid: false, errors };
  if (typeof payload.invoiceNumber !== 'string' || !payload.invoiceNumber.trim()) errors.push('invoiceNumber is required.');
  if (!isCalendarDate(payload.issueDate)) errors.push('issueDate must be a valid YYYY-MM-DD date.');
  if (payload.dueDate !== null && payload.dueDate !== undefined && !isCalendarDate(payload.dueDate)) errors.push('dueDate must be a valid YYYY-MM-DD date when supplied.');
  if (String(payload.taxTreatment || '') !== 'TAX_EXCLUSIVE') errors.push('taxTreatment must be TAX_EXCLUSIVE.');
  if (!Array.isArray(payload.lines) || payload.lines.length === 0 || payload.lines.length > 500) {
    errors.push('lines must contain between 1 and 500 invoice request lines.');
  } else {
    const lineNos = new Set();
    const sourceKeys = new Set();
    for (const line of payload.lines) {
      if (!line || typeof line !== 'object' || Array.isArray(line)) {
        errors.push('Every project billing line must be an object.');
        continue;
      }
      const lineNo = Number(line.lineNo);
      if (!Number.isSafeInteger(lineNo) || lineNo <= 0 || lineNos.has(lineNo)) errors.push('Each lineNo must be a unique positive integer.');
      lineNos.add(lineNo);
      const sourceType = String(line.sourceType || '').trim().toUpperCase();
      const sourceId = Number(line.sourceId);
      if (!['TIME', 'EXPENSE', 'MILESTONE'].includes(sourceType)) errors.push('sourceType must be TIME, EXPENSE or MILESTONE.');
      if (!Number.isSafeInteger(sourceId) || sourceId <= 0) errors.push('sourceId must be a positive safe integer.');
      const sourceKey = `${sourceType}:${sourceId}`;
      if (sourceKeys.has(sourceKey)) errors.push('A source WIP row may appear only once in a billing request.');
      sourceKeys.add(sourceKey);
      if (!Number.isSafeInteger(Number(line.amountCents)) || Number(line.amountCents) <= 0) errors.push('Each line requires positive integer amountCents.');
      if (typeof line.description !== 'string' || !line.description.trim()) errors.push('Each line requires a non-empty description.');
      if (typeof line.taxCode !== 'string' || !line.taxCode.trim()) errors.push('Each line requires a taxCode.');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateProjectBillingCreditNoteRequestPayload(payload) {
  const errors = [];
  validateProjectBillingCommon(payload, errors, 'PROJECT_BILLING_CREDIT_NOTE_REQUESTED');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { valid: false, errors };
  for (const field of ['originalSourceRequestId', 'originalReceivablesInvoiceId', 'amountCents']) {
    if (!Number.isSafeInteger(Number(payload[field])) || Number(payload[field]) <= 0) errors.push(`${field} must be a positive safe integer.`);
  }
  if (typeof payload.creditMemoNumber !== 'string' || !payload.creditMemoNumber.trim()) errors.push('creditMemoNumber is required.');
  if (!isCalendarDate(payload.memoDate)) errors.push('memoDate must be a valid YYYY-MM-DD date.');
  if (typeof payload.reason !== 'string' || payload.reason.trim().length < 10) errors.push('reason must contain at least 10 characters.');
  return { valid: errors.length === 0, errors };
}
