/**
 * Canonical Cross-Module Interaction Traceability & Contract Registry (#1197 / #1131).
 *
 * Maps every declared Books command (6), every Books supported ledger event (68),
 * and every distinct non-posting cross-module interaction (queries, operational
 * acknowledgements, handoffs, Tax read-only workpapers, and the legacy Stock direct-call path.
 * Catalog Admin promotion) to its verified production producer, outbox/transport,
 * receiver boundary, explicit disposition, accountable owner, and follow-up issue.
 *
 * Payload JSON Schemas remain owned by #1131 (now unblocked by this trace).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCOUNTING_COMMAND_CONTRACTS } from '../accounting/commands.js';
import { SUPPORTED_ACCOUNTING_COMMAND_VERSIONS } from './compatibility.js';
import {
  SUPPORTED_LEDGER_EVENT_TYPES,
  resolveEventNamespaceOwner,
} from '../accounting/ledger-events.js';
import { LEDGER_EVENT_DEPRECATED_ALIASES } from './books-ledger-event-types.js';
import {
  ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS,
  ACCOUNTING_COMMAND_RESPONSE_SCHEMA,
  LEDGER_EVENT_RESPONSE_SCHEMA,
  NON_POSTING_INTERACTION_SCHEMAS,
} from './contract-schema-validator.js';
import {
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY,
  booksLedgerEventSchemaPairKey,
} from './books-ledger-event-schema-registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');

export const INTERACTION_CONTRACT_REGISTRY_VERSION = '2.4.0';

export const VALID_INTERACTION_DISPOSITIONS = Object.freeze([
  'IMPLEMENTED',
  'PARTIAL',
  'DECLARED_ONLY',
  'TEST_ONLY',
  'DUPLICATED_FRAGMENTED',
  'DEFERRED',
  'RETIRED',
]);

const freeze = (value) => Object.freeze(value);

/**
 * Verified source-level caller trace for all 6 Books command declarations (#1197 AC-01.1b).
 */
const COMMAND_CALLER_TRACE = Object.freeze({
  'invoice.issue': {
    owner: 'external-or-api-caller',
    sourcePath: null,
    symbol: null,
    sourceStatus: 'no-verified-first-party-module-caller',
    disposition: 'DECLARED_ONLY',
    followUpIssue: '#1131',
    note: 'Published external Books command API; Receivables uses AR_INVOICE_POSTED outbox events rather than this command.',
  },
  'receipt.record': {
    owner: 'external-or-api-caller',
    sourcePath: null,
    symbol: null,
    sourceStatus: 'no-verified-first-party-module-caller',
    disposition: 'DECLARED_ONLY',
    followUpIssue: '#1131',
    note: 'Published external Books command API; Receivables uses AR_CASH_RECEIVED outbox events rather than this command.',
  },
  'bill.record': {
    owner: 'external-or-api-caller',
    sourcePath: null,
    symbol: null,
    sourceStatus: 'no-verified-first-party-module-caller',
    disposition: 'DECLARED_ONLY',
    followUpIssue: '#1131',
    note: 'Published external Books command API; Payables uses PAYABLES_INVOICE_POSTED outbox events rather than this command.',
  },
  'bill.pay': {
    owner: 'external-or-api-caller',
    sourcePath: null,
    symbol: null,
    sourceStatus: 'no-verified-first-party-module-caller',
    disposition: 'DECLARED_ONLY',
    followUpIssue: '#1131',
    note: 'Published external Books command API; Treasury uses TREASURY_AP_PAYMENT_SETTLED outbox events rather than this command.',
  },
  'journal.post_external': {
    owner: 'entry.pay',
    sourcePath: 'apps/payroll/run-lifecycle-service.js',
    symbol: 'journal.post_external',
    sourceStatus: 'verified-production-caller-in-process',
    disposition: 'PARTIAL',
    followUpIssue: '#1179',
    note: 'Invoked by Payroll run lifecycle via durable payroll_posting_operations intent; API-only transport migration tracked by #1179 / #1035.',
  },
  'journal.reverse': {
    owner: 'external-or-api-caller',
    sourcePath: null,
    symbol: null,
    sourceStatus: 'no-verified-first-party-module-caller',
    disposition: 'DECLARED_ONLY',
    followUpIssue: '#1131',
    note: 'Published external Books reversal command API; no first-party satellite HTTP caller verified.',
  },
});

/**
 * Source-backed producer trace for all 68 SUPPORTED_LEDGER_EVENT_TYPES (#1197 AC-01.1a, AC-02.1).
 * A non-null sourcePath proves a source declaration only; disposition distinguishes IMPLEMENTED
 * production paths from PARTIAL service-level/unmounted paths. sourcePath: null is receiver-only.
 */
const EVENT_PRODUCER_TRACE = Object.freeze({
  // Leasing (9 deprecated dot.lowercase aliases retained for Books dual-acceptance replay + 14 active canonical producers + 5 handler-only)
  'lease.accepted': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.commenced': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.schedule_posted': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.modified': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.rate_adjusted': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.casualty_settled': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.terminated_early': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.expired': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'lease.asset_disposed': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_ACCEPTED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_COMMENCED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_SCHEDULE_POSTED: { sourcePath: 'apps/leasing/public/leasing-app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_MODIFIED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_RATE_ADJUSTED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_CASUALTY_SETTLED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_TERMINATED_EARLY: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_EXPIRED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_ASSET_DISPOSED: { sourcePath: 'apps/leasing/app.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_RENT_BILLED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_PERIOD_ACCRUAL: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_PAYMENT_SETTLED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_MODIFIED_OR_REMEASURED: { sourcePath: 'apps/leasing/enterprise-service.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_LIABILITY_RECLASSIFIED: { sourcePath: 'apps/leasing/enterprise-service.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_CASUALTY_OR_TERMINATED: { sourcePath: 'apps/leasing/enterprise-service.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_RESIDUAL_DISPOSED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_CREDIT_ADJUSTMENT: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  LEASE_NOVATED_OPENING_RECORDED: { sourcePath: 'apps/leasing/novated-opening.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },
  LEASE_NOVATED_OPENING_REVERSED: { sourcePath: 'apps/leasing/novated-opening.js', outboxTable: 'outbox_events', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Treasury (5 Books outbox producers; 2 service-level direct Books callbacks not mounted; 2 handler-only entries)
  TREASURY_OPENING_RECORDED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'PARTIAL', followUpIssue: '#1133' },
  TREASURY_TRANSFER_SETTLED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  TREASURY_AR_RECEIPT_SETTLED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'PARTIAL', followUpIssue: '#1042' },
  TREASURY_AP_PAYMENT_SETTLED: { sourcePath: 'apps/treasury/service.js', outboxTable: null, disposition: 'PARTIAL', followUpIssue: '#1042' },
  TREASURY_AP_PAYMENT_RETURNED: { sourcePath: 'apps/treasury/service.js', outboxTable: null, disposition: 'PARTIAL', followUpIssue: '#1042' },
  TREASURY_PROVIDER_PAYMENT_POSTED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  TREASURY_BANK_FEE_POSTED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  TREASURY_INTEREST_EARNED: { sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  TREASURY_DEPOSIT_PLACED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1133' },
  TREASURY_DEPOSIT_MATURED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1133' },

  // Loans (5 active producers, 1 handler-only vocabulary entry)
  LOAN_OPENING_RECORDED: { sourcePath: 'apps/loans/corporate-debt-service.js', outboxTable: 'loan_events_outbox', disposition: 'PARTIAL', followUpIssue: '#1112' },
  LOAN_INTEREST_ACCRUED: { sourcePath: 'apps/loans/corporate-debt-service.js', outboxTable: 'loan_events_outbox', disposition: 'PARTIAL', followUpIssue: '#1112' },
  LOAN_REPAYMENT_POSTED: { sourcePath: 'apps/loans/corporate-debt-service.js', outboxTable: 'loan_events_outbox', disposition: 'PARTIAL', followUpIssue: '#1112' },
  LOAN_INTEREST_ADJUSTED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1112' },
  LOAN_LIABILITY_RECLASSIFIED: { sourcePath: 'apps/loans/corporate-debt-service.js', outboxTable: 'loan_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  LOAN_MODIFIED_OR_EXTINGUISHED: { sourcePath: 'apps/loans/corporate-debt-service.js', outboxTable: 'loan_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Payables (1 active producer, 1 handler-only vocabulary entry)
  PAYABLES_INVOICE_POSTED: { sourcePath: 'apps/payables/service.js', outboxTable: 'payables_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  PAYABLES_PAYMENT_DISPATCHED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1030' },

  // Receivables (10 active producers)
  AR_INVOICE_POSTED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_CREDIT_MEMO_POSTED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_DEBIT_MEMO_POSTED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_LATE_FEE_POSTED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_CASH_RECEIVED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_CASH_APPLIED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_CASH_APPLICATION_REVERSED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_CASH_RECEIPT_REVERSED: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_BAD_DEBT_PROVISION: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  AR_WRITE_OFF: { sourcePath: 'apps/receivables/service.js', outboxTable: 'ar_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Stock consumables (3 active producers; core perpetual inventory is tracked separately under #1110 / #1200)
  // Stock core perpetual inventory (durable API/outbox path #1110; compensation implementation #1202)
  STOCK_INVENTORY_PURCHASED: { sourcePath: 'apps/stock/inventory-service.js', outboxTable: 'stock_inventory_outbox', disposition: 'PARTIAL', followUpIssue: '#1110' },
  STOCK_INVENTORY_SOLD: { sourcePath: 'apps/stock/inventory-service.js', outboxTable: 'stock_inventory_outbox', disposition: 'PARTIAL', followUpIssue: '#1110' },
  STOCK_INVENTORY_COUNT_ADJUSTED: { sourcePath: 'apps/stock/inventory-service.js', outboxTable: 'stock_inventory_outbox', disposition: 'PARTIAL', followUpIssue: '#1110' },
  STOCK_INVENTORY_MOVEMENT_REVERSED: { sourcePath: 'apps/stock/inventory-service.js', outboxTable: 'stock_inventory_outbox', disposition: 'PARTIAL', followUpIssue: '#1202' },
  // Contract-only under #1205 AC-03.1; no production event producer/outbox exists until later ACs.
  STOCK_INVENTORY_COST_REVALUED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1205' },
  STOCK_CONSUMABLE_PURCHASED: { sourcePath: 'apps/stock/consumables.js', outboxTable: 'stock_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  STOCK_CONSUMABLE_CONSUMED: { sourcePath: 'apps/stock/consumables.js', outboxTable: 'stock_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  STOCK_CONSUMABLE_ADJUSTED: { sourcePath: 'apps/stock/consumables.js', outboxTable: 'stock_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Payroll posts exclusively through the durable journal.post_external command path; no ledger-event producer exists.

  // Projects (1 active producer, 2 handler-only vocabulary entries)
  PROJECT_COST_ALLOCATED: { sourcePath: 'apps/projects/service.js', outboxTable: 'project_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  PROJECT_BILLABLE_WIP_ACCUMULATED: { sourcePath: 'apps/projects/service.js', outboxTable: 'project_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  PROJECT_BILLABLE_WIP_RELEASED: { sourcePath: 'apps/projects/service.js', outboxTable: 'project_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  PROJECT_POC_REVALUED: { sourcePath: 'apps/projects/service.js', outboxTable: 'project_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  PROJECT_WIP_RECOGNIZED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1181' },
  PROJECT_ASSET_CAPITALIZED: { sourcePath: 'apps/projects/service.js', outboxTable: 'project_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Investments (canonical UPPER_SNAKE_CASE + deprecated dot.lowercase aliases)
  INVESTMENT_TRADE_SETTLED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1040' },
  INVESTMENT_TRADE_BUY: { sourcePath: 'apps/investments/service.js', outboxTable: 'investment_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  INVESTMENT_TRADE_SELL: { sourcePath: 'apps/investments/service.js', outboxTable: 'investment_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  INVESTMENT_DIVIDEND_RECEIVED: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1040' },
  INVESTMENT_REALIZED_GAIN: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1040' },
  'investment.trade_buy': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'investment.trade_sell': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'investment.dividend_received': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1040' },
  'investment.realized_gain': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1040' },

  // Assets (3 active producers)
  ASSET_CAPITALIZED: { sourcePath: 'apps/assets/service.js', outboxTable: 'asset_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  ASSET_DEPRECIATION_POSTED: { sourcePath: 'apps/assets/service.js', outboxTable: 'asset_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  ASSET_DISPOSED: { sourcePath: 'apps/assets/service.js', outboxTable: 'asset_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },
  ASSET_IMPAIRED: { sourcePath: 'apps/assets/service.js', outboxTable: 'asset_events_outbox', disposition: 'IMPLEMENTED', followUpIssue: null },

  // Generic Books operational events (no first-party satellite producer; require journal.create)
  BOOKS_OPERATIONAL_EXPENSE: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1131' },
  BOOKS_OPERATIONAL_REVENUE: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1131' },
  BOOKS_OPERATIONAL_TRANSFER: { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1131' },
  'operational.expense': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'operational.revenue': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
  'operational.transfer': { sourcePath: null, outboxTable: null, disposition: 'DECLARED_ONLY', followUpIssue: '#1208' },
});

const commandRecords = Object.values(ACCOUNTING_COMMAND_CONTRACTS).map((contract) => {
  const trace = COMMAND_CALLER_TRACE[contract.commandType];
  const payloadSchema = ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS[contract.commandType] || null;
  return freeze({
    contractId: `books.command.${contract.commandType}`,
    interactionType: 'command',
    name: contract.commandType,
    version: String(SUPPORTED_ACCOUNTING_COMMAND_VERSIONS[0]),
    versionStatus: 'explicit commandVersion field; supported versions [1], default 1; unsupported values fail with 400 UNSUPPORTED_COMMAND_VERSION',
    producer: freeze({
      owner: trace?.owner || 'authenticated-caller',
      sourcePath: trace?.sourcePath || null,
      symbol: trace?.symbol || null,
      sourceStatus: trace?.sourceStatus || 'no-verified-first-party-module-caller',
    }),
    receiver: freeze({
      owner: 'entry.books',
      sourcePath: 'src/controllers/accounting-commands.js',
      boundary: 'POST /api/v1/accounting/commands',
    }),
    disposition: trace?.disposition || 'DECLARED_ONLY',
    accountableOwner: trace?.owner || 'entry.books',
    followUpIssue: trace?.followUpIssue || '#1131',
    payloadSchema,
    responseSchema: ACCOUNTING_COMMAND_RESPONSE_SCHEMA,
    schemaStatus: payloadSchema ? 'schema-defined' : 'descriptive-only',
    enforcementBoundary: 'src/models/accounting/commands.js::executeCommand',
    currentValidation: 'Canonical JSON-Schema validation enforced before mutation in executeCommand() plus domain/accounting rules',
    declaredRequiredFields: freeze([...contract.requiredFields]),
    scope: freeze({ tenantScoped: true, ledgerScoped: true, entityScoped: true }),
    securityAuthority: freeze({ requiredPermission: contract.requiredPermission, authentication: 'session-or-api-token' }),
    idempotency: freeze({ keyScope: 'ledger_id + source_system + external_reference', conflictStatus: 409 }),
    delivery: freeze({ transport: 'http-sync', ordering: 'single-transaction' }),
    acknowledgement: freeze({ synchronous: true, returnsResourceIds: true }),
    failureAndRecovery: freeze({ schemaErrorStatus: 400, schemaErrorCode: 'COMMAND_SCHEMA_VALIDATION_FAILED', retryableOn4xx: false }),
    lifecycle: freeze({ status: 'active', deprecationNotice: null }),
  });
});

const eventRecords = SUPPORTED_LEDGER_EVENT_TYPES.map((eventType) => {
  const owner = resolveEventNamespaceOwner(eventType);
  const trace = EVENT_PRODUCER_TRACE[eventType];
  const hasProducer = Boolean(trace?.sourcePath);
  const schemaRegistration = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[
    booksLedgerEventSchemaPairKey(eventType, 1)
  ];
  if (!schemaRegistration) {
    throw new Error(`Books event ${eventType}/1 has no immutable schema registration.`);
  }
  return freeze({
    contractId: schemaRegistration.contractId,
    interactionType: 'event',
    name: eventType,
    version: String(schemaRegistration.eventVersion),
    schemaRegistration,
    schemaId: schemaRegistration.schemaId,
    schemaArtifact: schemaRegistration.schemaArtifact,
    schemaSha256: schemaRegistration.schemaSha256,
    schemaLifecycleStatus: schemaRegistration.lifecycleStatus,
    schemaImplementationStatus: schemaRegistration.implementationStatus,
    producer: freeze({
      owner: owner || 'external-or-books-internal',
      sourcePath: trace?.sourcePath || null,
      outboxTable: trace?.outboxTable || null,
      sourceStatus: !hasProducer
        ? 'receiver-handler-only-no-producer'
        : trace?.disposition === 'IMPLEMENTED'
          ? 'verified-production-producer'
          : `source-backed-${String(trace?.disposition || 'PARTIAL').toLowerCase()}`,
    }),
    receiver: freeze({
      owner: 'entry.books',
      sourcePath: 'src/controllers/ledger-events.js',
      boundary: 'POST /api/v1/ledger-events',
    }),
    disposition: trace?.disposition || 'DECLARED_ONLY',
    accountableOwner: owner || 'entry.books',
    followUpIssue: trace?.followUpIssue || null,
    payloadSchema: schemaRegistration.schema,
    responseSchema: LEDGER_EVENT_RESPONSE_SCHEMA,
    schemaStatus: 'schema-defined',
    enforcementBoundary: 'src/models/accounting/ledger-events.js::processLedgerEvent',
    currentValidation: 'Production receiver resolves the exact ACTIVE immutable (eventType, eventVersion) registration and validates its pinned payload schema before inbox/journal mutation; unregistered pairs fail closed as EVENT_SCHEMA_VALIDATION_FAILED.',
    scope: freeze({ tenantScoped: true, ledgerScoped: true, entityScoped: true }),
    securityAuthority: freeze({
      authentication: owner ? 'signed-module-hmac+provenance' : 'session-or-api-token+journal.create',
      namespaceOwner: owner || 'entry.books',
    }),
    idempotency: freeze({ keyScope: 'ledger_id + source_system + idempotency_key', replayStatus: 200 }),
    delivery: freeze({ transport: 'transactional-outbox-http', eventVersion: 1 }),
    acknowledgement: freeze({ synchronous: true, returnsEventAndJournalIds: true }),
    failureAndRecovery: freeze({
      schemaErrorStatus: 400,
      schemaErrorCode: 'EVENT_SCHEMA_VALIDATION_FAILED',
      durableRejectionTable: 'ledger_events_rejections',
      retryableOn4xx: false,
    }),
    lifecycle: (() => {
      const replacedByEventType = LEDGER_EVENT_DEPRECATED_ALIASES[eventType] || null;
      if (!replacedByEventType) {
        return freeze({ status: hasProducer ? 'active' : 'receiver-vocabulary-only', deprecationNotice: null });
      }
      const replacementReg = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[
        booksLedgerEventSchemaPairKey(replacedByEventType, 1)
      ];
      return freeze({
        status: 'deprecated',
        deprecationNotice: `Deprecated alias per ADR-0043 (#1208); emit canonical "${replacedByEventType}" instead.`,
        replacedByEventType,
        replacedByContractId: replacementReg ? replacementReg.contractId : null,
        sunsetCriteria: 'Zero active producers, zero pending/failed/dead_letter outbox rows across one release cycle, and migrated tenant Posting Rules.',
      });
    })(),
  });
});

/**
 * Distinct non-posting cross-module interactions (queries, operational acknowledgements,
 * handoffs, Tax read-only workpapers, Stock direct perpetual inventory, Catalog promotion)
 * per #1197 AC-01.1(d) & AC-01.1(e).
 */
const nonPostingInteractionRecords = Object.freeze([
  freeze({
    contractId: 'payroll.ack.deduction_acknowledged',
    interactionType: 'acknowledgement',
    name: 'PAYROLL_DEDUCTION_ACKNOWLEDGED',
    version: '1',
    producer: freeze({ owner: 'entry.pay', sourcePath: 'apps/payroll/run-lifecycle-service.js', outboxTable: 'payroll_acknowledgement_outbox', sourceStatus: 'verified-production-producer' }),
    receiver: freeze({ owner: 'entry.lease', sourcePath: 'apps/leasing/app.js', boundary: 'POST /api/v1/novated/payroll-acknowledgements' }),
    disposition: 'PARTIAL',
    accountableOwner: 'entry.pay',
    followUpIssue: '#1182',
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Leasing employee-vehicle event validator',
  }),
  freeze({
    contractId: 'treasury.ack.provider_remittance',
    interactionType: 'acknowledgement',
    name: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
    version: '1',
    producer: freeze({ owner: 'entry.treasury', sourcePath: 'apps/treasury/service.js', outboxTable: 'treasury_remittance_outbox', sourceStatus: 'verified-production-producer' }),
    receiver: freeze({ owner: 'entry.lease', sourcePath: 'apps/leasing/app.js', boundary: 'POST /api/v1/novated/provider-remittances' }),
    disposition: 'PARTIAL',
    accountableOwner: 'entry.treasury',
    followUpIssue: '#1042',
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Leasing employee-vehicle remittance validator',
  }),
  freeze({
    contractId: 'books.query.control_balances',
    interactionType: 'query',
    name: 'fetchSubledgerBalances',
    version: '1.1',
    producer: freeze({ owner: 'entry.books', sourcePath: 'src/models/ledger/subledger-balance-client.js', outboxTable: null, sourceStatus: 'verified-production-caller-http-only' }),
    receiver: freeze({ owner: 'entry.subledgers', sourcePath: 'src/app.js', boundary: 'control-reconciliation 1.1 HTTP-only (Leasing, Receivables, Loans, Treasury, Investments, Assets, Payables, Payroll, Projects, Stock)' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.books',
    followUpIssue: null,
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'API-only Books reconciliation bridge across all 10 control-account subledgers with fail-closed scope and ownership checks (#1119)',
  }),
  freeze({
    contractId: 'loans.query.treasury_cleared_balance',
    interactionType: 'query',
    name: 'fetchTreasuryDailyBalances',
    version: '1.0',
    versionStatus: 'HTTP query with signed v2 security envelope',
    producer: freeze({ owner: 'entry.loan', sourcePath: 'apps/loans/treasury-api-client.js', outboxTable: null, sourceStatus: 'verified-production-caller-http-only' }),
    receiver: freeze({ owner: 'entry.treasury', sourcePath: 'apps/treasury/app.js', boundary: 'GET /api/v1/accounts/:id/daily-balances with loans:offset_balance:read authority and scope checks' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.loan',
    followUpIssue: null,
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'API-only signed daily cleared balance query with facility offset-account ownership and body-balance rejection (#1033 AC-08.2)',
  }),
  freeze({
    contractId: 'payables.stock.expected_receipt',
    interactionType: 'command',
    name: 'validatePayablesExpectedReceiptPayload',
    version: '1.0',
    producer: freeze({ owner: 'entry.books.ap', sourcePath: 'src/models/shared/cross-module-contracts.js', outboxTable: null, sourceStatus: 'verified-contract-validator' }),
    receiver: freeze({ owner: 'entry.stock', sourcePath: 'apps/stock/payables-receipt-bridge.js', boundary: 'Payables-Stock expected goods-receipt 1.0 contract (#1120)' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.books.ap',
    followUpIssue: null,
    payloadSchema: freeze({
      $id: 'entry://schemas/payables/command/stock-expected-receipt/v1.0',
      type: 'object',
      required: ['contractVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'entityId', 'ledgerId', 'supplierId', 'purchaseOrderId', 'poNumber', 'expectedDate', 'lines'],
    }),
    responseSchema: freeze({
      $id: 'entry://schemas/payables/response/stock-expected-receipt/v1.0',
      type: 'object',
      required: ['valid', 'errors'],
    }),
    schemaStatus: 'schema-defined',
    currentValidation: 'Version 1.0 expected-receipt validator (SKU, quantity, unit/landed cost, forbidden GL/trust key rejection)',
  }),
  freeze({
    contractId: 'stock.payables.goods_receipt_confirmation',
    interactionType: 'event',
    name: 'dispatchStockPayablesReceiptOutbox',
    version: '1.0',
    producer: freeze({ owner: 'entry.stock', sourcePath: 'apps/stock/payables-receipt-bridge.js', outboxTable: 'stock_payables_receipt_outbox', sourceStatus: 'verified-production-outbox-http' }),
    receiver: freeze({ owner: 'entry.books.ap', sourcePath: 'apps/payables/app.js', boundary: 'POST /payables/api/v1/internal/stock-receipt-confirmations (HMAC X-Entry-Module-Auth + v2 security envelope, #1120)' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.stock',
    followUpIssue: null,
    payloadSchema: freeze({
      $id: 'entry://schemas/stock/event/payables-goods-receipt-confirmation/v1.0',
      type: 'object',
      required: ['contractVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'entityId', 'ledgerId', 'supplierId', 'purchaseOrderId', 'poNumber', 'receiptNumber', 'stockMovementId', 'sku', 'acceptedQuantity', 'unitCostCents', 'confirmedValueCents', 'inspectionStatus', 'effectiveDate'],
    }),
    responseSchema: freeze({
      $id: 'entry://schemas/stock/response/payables-goods-receipt-confirmation/v1.0',
      type: 'object',
      required: ['payablesReceiptId', 'idempotentReplay'],
    }),
    schemaStatus: 'schema-defined',
    currentValidation: 'Signed Stock-to-Payables receipt confirmation & return contract feeding 3-way match (#1120)',
  }),
  freeze({
    contractId: 'payables.handoff.treasury_batch',
    interactionType: 'command',
    name: 'dispatchPayablesTreasuryHandoffs',
    version: '1',
    producer: freeze({ owner: 'entry.books.ap', sourcePath: 'apps/payables/service.js', outboxTable: null, sourceStatus: 'verified-service-method' }),
    receiver: freeze({ owner: 'entry.treasury', sourcePath: 'apps/treasury/service.js', boundary: 'acceptPayablesHandoff' }),
    disposition: 'PARTIAL',
    accountableOwner: 'entry.books.ap',
    followUpIssue: '#1111',
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Payables-to-Treasury payment batch handoff',
  }),
  freeze({
    contractId: 'projects.receivables.billing_invoice_request',
    interactionType: 'command',
    name: 'dispatchBillingRequests:PROJECT_BILLING_INVOICE_REQUESTED',
    version: '1.0',
    producer: freeze({ owner: 'entry.projects', sourcePath: 'apps/projects/job-costing.js', outboxTable: 'project_billing_requests', sourceStatus: 'verified-production-signed-http' }),
    receiver: freeze({ owner: 'entry.books.ar', sourcePath: 'apps/receivables/app.js', boundary: 'POST /api/v1/internal/project-billing-requests with receivables:wip_invoice:create authority and explicit scope' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.projects',
    followUpIssue: null,
    payloadSchema: freeze({
      $id: 'entry://schemas/projects/command/receivables-billing-invoice-request/v1.0',
      type: 'object',
      required: ['contractVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'entityId', 'bookId', 'ledgerId', 'sourceRequestId', 'projectId', 'projectCode', 'customerId', 'invoiceNumber', 'issueDate', 'currency', 'taxTreatment', 'lines'],
    }),
    responseSchema: freeze({
      $id: 'entry://schemas/books-ar/response/project-billing-invoice-ack/v1.0',
      type: 'object',
      required: ['invoiceId', 'invoiceNumber', 'invoiceStatus', 'postingStatus', 'outboxStatus', 'idempotentReplay'],
    }),
    schemaStatus: 'schema-defined',
    currentValidation: 'Version 1.0 Projects billable WIP/time/expense/milestone invoice request and acknowledgement (#1117)',
  }),
  freeze({
    contractId: 'projects.receivables.billing_credit_note_request',
    interactionType: 'command',
    name: 'dispatchBillingRequests:PROJECT_BILLING_CREDIT_NOTE_REQUESTED',
    version: '1.0',
    producer: freeze({ owner: 'entry.projects', sourcePath: 'apps/projects/job-costing.js', outboxTable: 'project_billing_requests', sourceStatus: 'verified-production-signed-http' }),
    receiver: freeze({ owner: 'entry.books.ar', sourcePath: 'apps/receivables/app.js', boundary: 'POST /api/v1/internal/project-billing-requests credit-note branch' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.projects',
    followUpIssue: null,
    payloadSchema: freeze({
      $id: 'entry://schemas/projects/command/receivables-billing-credit-note-request/v1.0',
      type: 'object',
      required: ['contractVersion', 'eventType', 'sourceSystem', 'idempotencyKey', 'entityId', 'bookId', 'ledgerId', 'sourceRequestId', 'originalSourceRequestId', 'originalReceivablesInvoiceId', 'projectId', 'projectCode', 'customerId', 'creditMemoNumber', 'memoDate', 'reason', 'currency', 'amountCents'],
    }),
    responseSchema: freeze({
      $id: 'entry://schemas/books-ar/response/project-billing-credit-note-ack/v1.0',
      type: 'object',
      required: ['invoiceId', 'creditMemoId', 'creditMemoNumber', 'invoiceType', 'approvalStatus', 'outboxStatus', 'idempotentReplay'],
    }),
    schemaStatus: 'schema-defined',
    currentValidation: 'Version 1.0 Projects billing credit-note/reversal request and acknowledgement (#1117)',
  }),
  freeze({
    contractId: 'tax.query.books_workpapers',
    interactionType: 'query',
    name: 'tax.books_workpaper_read',
    version: '1',
    producer: freeze({ owner: 'entry.tax', sourcePath: 'apps/tax/service.js', outboxTable: null, sourceStatus: 'verified-read-only-consumer' }),
    receiver: freeze({ owner: 'entry.books', sourcePath: 'apps/tax/app.js', boundary: 'Read-only GST/BAS/FBT workpaper query (0 Tax posting producers)' }),
    disposition: 'PARTIAL',
    accountableOwner: 'entry.tax',
    followUpIssue: '#1037',
    payloadSchema: null,
    schemaStatus: 'descriptive-only',
    currentValidation: 'Read-only statutory analytics; no Tax-to-Books posting producer exists',
  }),
  freeze({
    contractId: 'loan.ingest.tax_interest_summary',
    interactionType: 'event',
    name: 'ingestLoanInterestSummary',
    version: '1',
    producer: freeze({ owner: 'entry.loan', sourcePath: null, outboxTable: null, sourceStatus: 'receiver-handler-only-no-producer' }),
    receiver: freeze({ owner: 'entry.tax', sourcePath: 'apps/tax/service.js', boundary: 'apps/tax/app.js -> ingestLoanInterestSummary' }),
    disposition: 'DECLARED_ONLY',
    accountableOwner: 'entry.tax',
    followUpIssue: '#1037',
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Tax receiver exists; no verified Loan producer call site',
  }),
  freeze({
    contractId: 'stock.direct.perpetual_inventory',
    interactionType: 'command',
    name: 'recordInventoryPurchase',
    version: null,
    versionStatus: 'Retired on 2026-12-31 by PR #1199; replacement is the three Stock API/outbox events; AC-04.1 reconciliation remains open under #1110',
    producer: freeze({ owner: 'entry.stock', sourcePath: 'apps/stock/inventory-service.js', outboxTable: null, sourceStatus: 'retired-legacy-in-process-caller' }),
    receiver: freeze({ owner: 'entry.books', sourcePath: 'src/models/ledger/ledger.js', boundary: 'Retired direct ledger.createJournalEntry path; replaced by signed POST /api/v1/ledger-events for the three Stock inventory events' }),
    disposition: 'RETIRED',
    accountableOwner: 'entry.stock',
    followUpIssue: '#1110',
    payloadSchema: null,
    schemaStatus: 'descriptive-only',
    currentValidation: 'No active Stock direct Books ledger caller remains in normal runtime; only the bounded first-open legacy migration retains Books DB access',
  }),
  freeze({
    contractId: 'catalog.platform.change_package_promote',
    interactionType: 'command',
    name: 'applyConfigPackage',
    version: '1',
    producer: freeze({ owner: 'entry.catalog', sourcePath: 'src/models/catalog/catalog.js', outboxTable: null, sourceStatus: 'verified-platform-caller' }),
    receiver: freeze({ owner: 'entry.books', sourcePath: 'src/models/catalog/change-packages.js', boundary: 'Synchronous Catalog Admin promotion with promotionCorrelationId' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.catalog',
    followUpIssue: null,
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Signed change-package SHA-256 verification and atomic target DB apply',
  }),
  freeze({
    contractId: 'books.governance_audit.v2',
    interactionType: 'event',
    name: 'books.control_account.configured',
    version: '2',
    producer: freeze({ owner: 'entry.books', sourcePath: 'src/models/ledger/governance-audit-outbox.js', outboxTable: 'books_governance_audit_outbox', sourceStatus: 'verified-production-producer' }),
    receiver: freeze({ owner: 'entry.erp', sourcePath: 'src/models/erp/governance-audit-receiver.js', boundary: 'erpStore.receiveBooksGovernanceAuditIntent (shared contract in src/models/shared/governance-audit-contract.js)' }),
    disposition: 'IMPLEMENTED',
    accountableOwner: 'entry.books',
    followUpIssue: null,
    payloadSchema: null,
    schemaStatus: 'schema-defined',
    currentValidation: 'Shared v2 contract validated independently by Books producer and ERP receiver via src/models/shared/governance-audit-contract.js',
  }),
].map((record) => {
  const schemaEntry = NON_POSTING_INTERACTION_SCHEMAS[record.contractId] || null;
  return freeze({
    ...record,
    payloadSchema: schemaEntry ? schemaEntry.request : (record.payloadSchema || null),
    responseSchema: schemaEntry ? schemaEntry.response : (record.responseSchema || null),
    schemaStatus: schemaEntry || record.payloadSchema ? 'schema-defined' : record.schemaStatus,
    scope: freeze({ tenantScoped: true, ledgerScoped: true }),
    securityAuthority: freeze({ authentication: 'first-party-boundary' }),
    idempotency: freeze({ keyScope: record.interactionType === 'query' ? 'read-only-idempotent' : 'source_event_or_idempotency_key' }),
    delivery: freeze({ transport: record.producer.outboxTable ? 'transactional-outbox' : 'direct-or-http' }),
    acknowledgement: freeze({ synchronous: true }),
    failureAndRecovery: freeze({ retryableOn4xx: false }),
    lifecycle: freeze({ status: record.disposition === 'IMPLEMENTED' ? 'active' : 'partial', deprecationNotice: null }),
  });
}));

export const INTERACTION_CONTRACT_REGISTRY = freeze([
  ...commandRecords,
  ...eventRecords,
  ...nonPostingInteractionRecords,
]);

export function validateInteractionContractInventory({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const errors = [];
  const ids = new Set();

  for (const contract of INTERACTION_CONTRACT_REGISTRY) {
    if (ids.has(contract.contractId)) errors.push(`Duplicate contract ID: ${contract.contractId}`);
    ids.add(contract.contractId);

    if (!contract.name || (!contract.version && !contract.versionStatus) || !contract.producer || !contract.receiver) {
      errors.push(`Incomplete interaction identity or boundary: ${contract.contractId}`);
    }
    if (!VALID_INTERACTION_DISPOSITIONS.includes(contract.disposition)) {
      errors.push(`Invalid disposition "${contract.disposition}" on ${contract.contractId}`);
    }
    if (!contract.accountableOwner) {
      errors.push(`Missing accountableOwner on ${contract.contractId}`);
    }
    if (contract.disposition !== 'IMPLEMENTED' && !contract.followUpIssue) {
      errors.push(`Non-IMPLEMENTED interaction ${contract.contractId} (${contract.disposition}) must link a followUpIssue.`);
    }
    if (!contract.receiver.owner || !contract.receiver.sourcePath || !contract.receiver.boundary) {
      errors.push(`Missing receiver boundary: ${contract.contractId}`);
    }
    if (contract.payloadSchema !== null && contract.schemaStatus !== 'schema-defined') {
      errors.push(`Schema status disagrees with payload schema: ${contract.contractId}`);
    }
    if (!contract.payloadSchema || typeof contract.payloadSchema !== 'object') {
      errors.push(`Missing machine-readable payloadSchema on ${contract.contractId}`);
    }
    if (!contract.responseSchema || typeof contract.responseSchema !== 'object') {
      errors.push(`Missing machine-readable responseSchema on ${contract.contractId}`);
    }
    if (!contract.scope || !contract.securityAuthority || !contract.idempotency || !contract.lifecycle) {
      errors.push(`Missing required contract lifecycle/security metadata on ${contract.contractId}`);
    }

    // Executable drift check (#1197 AC-04.2): verify declared producer sourcePath exists on disk
    // and actually references the interaction name (preventing silent stale mappings)
    if (contract.producer.sourcePath) {
      const absProducer = path.join(repoRoot, contract.producer.sourcePath);
      if (!fs.existsSync(absProducer)) {
        errors.push(`Missing producer sourcePath "${contract.producer.sourcePath}" for ${contract.contractId}`);
      } else if (contract.interactionType === 'event' || contract.interactionType === 'acknowledgement') {
        const content = fs.readFileSync(absProducer, 'utf8');
        if (!content.includes(contract.name)) {
          errors.push(`Producer "${contract.producer.sourcePath}" does not reference "${contract.name}" (${contract.contractId}).`);
        }
      }
    }
    if (contract.receiver.sourcePath) {
      const absReceiver = path.join(repoRoot, contract.receiver.sourcePath);
      if (!fs.existsSync(absReceiver)) {
        errors.push(`Missing receiver sourcePath "${contract.receiver.sourcePath}" for ${contract.contractId}`);
      }
    }
  }

  const expectedCommands = Object.keys(ACCOUNTING_COMMAND_CONTRACTS).length;
  if (commandRecords.length !== expectedCommands) {
    errors.push('Command inventory does not match ACCOUNTING_COMMAND_CONTRACTS.');
  }
  if (eventRecords.length !== SUPPORTED_LEDGER_EVENT_TYPES.length) {
    errors.push('Event inventory does not match SUPPORTED_LEDGER_EVENT_TYPES.');
  }

  return {
    valid: errors.length === 0,
    errors,
    counts: {
      commands: commandRecords.length,
      events: eventRecords.length,
      nonPosting: nonPostingInteractionRecords.length,
      total: INTERACTION_CONTRACT_REGISTRY.length,
      sourceBackedProducers: eventRecords.filter((c) => c.producer.sourcePath !== null).length,
      verifiedProducers: eventRecords.filter((c) => c.producer.sourcePath !== null && c.disposition === 'IMPLEMENTED').length,
      partialProducers: eventRecords.filter((c) => c.producer.sourcePath !== null && c.disposition === 'PARTIAL').length,
      handlerOnlyEvents: eventRecords.filter((c) => c.producer.sourcePath === null).length,
      implemented: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.disposition === 'IMPLEMENTED').length,
      partial: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.disposition === 'PARTIAL').length,
      declaredOnly: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.disposition === 'DECLARED_ONLY').length,
      schemaDefined: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.schemaStatus === 'schema-defined').length,
      schemaGaps: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.payloadSchema === null).length,
    },
  };
}
