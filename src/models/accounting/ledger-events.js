/**
 * Authoritative Ledger Events Inbox (`src/models/accounting/ledger-events.js`).
 *
 * Implements the `Entry.Books` side of the Transactional Outbox -> Financial
 * Posting contract (`ADR-0006`, `ADR-0010`, `ledger-events 1.2`).
 *
 * Tier 3 operational modules (e.g., `Entry.Lease`) submit business events with
 * mandatory `Idempotency-Key`, `X-Request-Id`, `X-Entity-Id`, `X-Ledger-Id`,
 * and optional `X-Module-Guid`. `Entry.Books` resolves canonical module identity
 * (`ADR-0007`), applies configurable Posting Rules (`books-api 1.2`), enforces
 * control-account ownership (`ADR-0006`) and period locks (`423 PERIOD_LOCKED`),
 * posts balanced double-entry journals inside `withTransaction`, and records
 * the deduplicated result in `ledger_events_inbox`.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { normalizeProvenanceEnvelope, computeProvenanceDigest } from '../../../packages/shared-config/index.js';
import { LedgerError, validateDate } from '../ledger/ledger.js';
import { formatCentsToDecimal, parsePositiveCents, parsePositiveDecimalToCents } from '../ledger/accounting-helpers.js';
import {
  buildLinesFromPostingRule,
  createPostingRulesService,
  normalizeRuleEventType,
  normalizeRuleModuleKey,
  POSTING_RULE_ERROR_CODES,
} from './posting-rules.js';
import { resolveCanonicalModuleId } from '../shared/module-registry.js';
import { validateLiveLedgerEventContract } from '../shared/contract-schema-validator.js';
import {
  SUPPORTED_LEDGER_EVENT_TYPES,
  resolveCanonicalLedgerEventType,
} from '../shared/books-ledger-event-types.js';
import {
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY,
  booksLedgerEventSchemaPairKey,
} from '../shared/books-ledger-event-schema-registry.js';
export {
  SUPPORTED_LEDGER_EVENT_TYPES,
  LEDGER_EVENT_DEPRECATED_ALIASES,
  resolveCanonicalLedgerEventType,
} from '../shared/books-ledger-event-types.js';
import { recordCurrentTraceEvent } from '../../middleware/request-tracing.js';
import {
  inferControlAccountRole,
  normalizeOwnerModuleKey,
  verifySubledgerAccountOwnership,
} from '../ledger/control-accounts.js';
import { resolveCanonicalTieOutRole, resolvePostingControlAccount } from '../ledger/control-account-role-resolver.js';
import { ControlAccountRoleError } from '../ledger/control-account-role-registry.js';

export const TRUSTED_EVENT_PRODUCER_NAMESPACES = Object.freeze({
  'entry.lease': ['lease.', 'LEASE_'],
  'entry.loan': ['loan.', 'LOAN_'],
  'entry.treasury': ['treasury.', 'TREASURY_'],
  'entry.books.ap': ['payables.', 'PAYABLES_'],
  'entry.books.ar': ['receivables.', 'RECEIVABLES_', 'AR_'],
  'entry.stock': ['stock.', 'STOCK_'],
  'entry.pay': ['payroll.', 'PAYROLL_'],
  'entry.projects': ['project.', 'PROJECT_'],
  'entry.investments': ['investment.', 'INVESTMENT_'],
  'entry.assets': ['asset.', 'ASSET_'],
  'entry.books': ['operational.', 'books.', 'BOOKS_'],
});

const FORBIDDEN_RAW_LINE_KEYS = Object.freeze([
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
]);

export function resolveRegisteredCustomEventProducerOwner(
  eventType,
  eventVersion = 1,
  registry = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY
) {
  if (typeof eventType !== 'string' || !Number.isSafeInteger(eventVersion) || eventVersion <= 0) return null;
  const registration = registry?.[booksLedgerEventSchemaPairKey(eventType, eventVersion)];
  if (!registration
    || registration.eventType !== eventType
    || registration.eventVersion !== eventVersion
    || registration.lifecycleStatus !== 'ACTIVE') return null;

  const owner = registration.businessOwner;
  const ownerPrefix = `custom.${owner}.`;
  const suffix = eventType.startsWith(ownerPrefix) ? eventType.slice(ownerPrefix.length) : '';
  if (!suffix || !/^[a-z][a-z0-9._:-]{0,99}$/.test(suffix)) return null;
  if (!Array.isArray(registration.producers) || registration.producers.length === 0
    || !registration.producers.every((producer) => producer?.module === owner)) return null;
  return owner;
}

export function resolveEventNamespaceOwner(eventType, eventVersion = 1) {
  const registeredCustomOwner = resolveRegisteredCustomEventProducerOwner(eventType, eventVersion);
  if (registeredCustomOwner) return registeredCustomOwner;

  const raw = String(eventType || '').trim();
  for (const [moduleKey, prefixes] of Object.entries(TRUSTED_EVENT_PRODUCER_NAMESPACES)) {
    if (moduleKey === 'entry.books') continue;
    for (const prefix of prefixes) {
      if (raw.startsWith(prefix) || raw.toLowerCase().startsWith(prefix.toLowerCase())) {
        return moduleKey;
      }
    }
  }
  return null;
}

export function assertTrustedEventProducer({ sourceSystem, eventType, eventVersion = 1, verifiedModuleProducer = false } = {}) {
  const namespaceOwner = resolveEventNamespaceOwner(eventType, eventVersion);
  if (!namespaceOwner) return;

  if (!verifiedModuleProducer) {
    throw new LedgerError(
      `A valid signed first-party module identity is required to publish "${eventType}".`,
      403,
      'UNTRUSTED_EVENT_PRODUCER',
      { eventType, requiredProducer: namespaceOwner, nonRetryable: true }
    );
  }

  // The authenticated actor is the initiator, not the event producer. An
  // integration may initiate an authorised module workflow; only the module's
  // independently verified signature authorises its privileged event.
  const canonicalSource = resolveCanonicalModuleId(sourceSystem, { allowExternal: false });
  if (!canonicalSource || canonicalSource !== namespaceOwner) {
    throw new LedgerError(
      `Source "${sourceSystem || 'external'}" is not authorized to publish privileged "${namespaceOwner}" event "${eventType}". External callers must submit business intent via POST /api/v1/accounting/commands.`,
      403,
      'UNTRUSTED_EVENT_PRODUCER',
      {
        eventType,
        sourceSystem: sourceSystem || 'external',
        canonicalSource: canonicalSource || null,
        requiredProducer: namespaceOwner,
        nonRetryable: true,
      }
    );
  }
}

export function assertNoArbitraryEventLines(eventType, payload = {}) {
  if (!payload || typeof payload !== 'object') return;
  for (const key of FORBIDDEN_RAW_LINE_KEYS) {
    if (payload[key] !== undefined) {
      throw new LedgerError(
        `Ledger event "${eventType}" does not accept arbitrary posting lines ("${key}"). Entry.Books derives double-entry postings via Posting Rules.`,
        400,
        'ARBITRARY_POSTING_LINES_FORBIDDEN',
        { eventType, forbiddenKey: key, nonRetryable: true }
      );
    }
  }
  if (Array.isArray(payload.lines)) {
    for (const line of payload.lines) {
      if (
        line &&
        (line.debit !== undefined ||
          line.credit !== undefined ||
          line.debitCents !== undefined ||
          line.creditCents !== undefined)
      ) {
        throw new LedgerError(
          `Ledger event "${eventType}" does not allow raw debit/credit posting lines. Submit structured business event fields instead.`,
          400,
          'ARBITRARY_POSTING_LINES_FORBIDDEN',
          { eventType, nonRetryable: true }
        );
      }
    }
  }
}


export function ensureLedgerEventsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_events_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      source_system TEXT NOT NULL DEFAULT 'external',
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL,
      external_ref TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      payload_hash TEXT NOT NULL,
      journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_events_inbox_lookup
      ON ledger_events_inbox(ledger_id, event_type, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ledger_events_inbox_req
      ON ledger_events_inbox(request_id);

    CREATE TABLE IF NOT EXISTS ledger_events_rejections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL DEFAULT '',
      source_system TEXT NOT NULL DEFAULT 'external',
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      external_ref TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      error_code TEXT NOT NULL,
      error_message TEXT NOT NULL,
      http_status INTEGER NOT NULL DEFAULT 400,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_events_rejections_lookup
      ON ledger_events_rejections(ledger_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS ar_invoice_tax_allocations (
      ledger_id INTEGER NOT NULL,
      source_module_guid TEXT NOT NULL,
      invoice_id INTEGER NOT NULL,
      source_line_id INTEGER NOT NULL,
      line_number INTEGER NOT NULL,
      tax_code_id INTEGER NOT NULL,
      tax_code_version_id INTEGER,
      tax_rate_bps INTEGER NOT NULL,
      applies_to TEXT NOT NULL DEFAULT 'sales',
      is_recoverable INTEGER NOT NULL DEFAULT 1,
      report_category TEXT NOT NULL DEFAULT 'standard',
      net_amount_cents INTEGER NOT NULL CHECK (net_amount_cents >= 0),
      tax_amount_cents INTEGER NOT NULL CHECK (tax_amount_cents >= 0),
      credited_net_cents INTEGER NOT NULL DEFAULT 0 CHECK (credited_net_cents >= 0),
      credited_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (credited_tax_cents >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      PRIMARY KEY (ledger_id, source_module_guid, invoice_id, source_line_id)
    );
    CREATE INDEX IF NOT EXISTS idx_ar_invoice_tax_allocations_source
      ON ar_invoice_tax_allocations(ledger_id, source_module_guid, invoice_id, line_number);

    CREATE TABLE IF NOT EXISTS ar_credit_memo_tax_events (
      ledger_id INTEGER NOT NULL,
      source_module_guid TEXT NOT NULL,
      credit_memo_id INTEGER NOT NULL,
      original_invoice_id INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      PRIMARY KEY (ledger_id, source_module_guid, credit_memo_id),
      UNIQUE (ledger_id, source_module_guid, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS treasury_ar_receipt_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      source_ar_receipt_event_id INTEGER NOT NULL,
      treasury_module_guid TEXT NOT NULL,
      treasury_transaction_id INTEGER NOT NULL,
      treasury_account_id INTEGER NOT NULL,
      statement_import_id INTEGER NOT NULL,
      statement_file_sha256 TEXT NOT NULL,
      statement_line_id INTEGER NOT NULL,
      bank_gl_account_id INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, source_ar_receipt_event_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, treasury_transaction_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS payables_invoice_provenance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      source_module_guid TEXT NOT NULL DEFAULT '',
      invoice_id INTEGER NOT NULL CHECK (invoice_id > 0),
      supplier_id INTEGER NOT NULL CHECK (supplier_id > 0),
      source_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      ap_control_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, source_module_guid, invoice_id)
    );

    CREATE TABLE IF NOT EXISTS treasury_provider_payment_postings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      treasury_module_guid TEXT NOT NULL,
      payment_id INTEGER NOT NULL CHECK (payment_id > 0),
      source_account_id INTEGER NOT NULL CHECK (source_account_id > 0),
      bank_gl_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      debit_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL CHECK (transaction_id > 0),
      statement_import_id INTEGER NOT NULL CHECK (statement_import_id > 0),
      statement_file_sha256 TEXT NOT NULL,
      source_format TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      statement_line_id INTEGER NOT NULL CHECK (statement_line_id > 0),
      line_number INTEGER NOT NULL CHECK (line_number > 0),
      parsed_record_sha256 TEXT NOT NULL,
      external_reference TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      value_date TEXT NOT NULL,
      posted_date TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      books_ledger_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, payment_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, transaction_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, statement_import_id, statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS treasury_ap_payment_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      payables_payment_batch_id INTEGER NOT NULL CHECK (payables_payment_batch_id > 0),
      payables_payment_item_id INTEGER NOT NULL CHECK (payables_payment_item_id > 0),
      invoice_id INTEGER NOT NULL CHECK (invoice_id > 0),
      supplier_id INTEGER NOT NULL CHECK (supplier_id > 0),
      payment_item_idempotency_key TEXT NOT NULL,
      handoff_event_id TEXT NOT NULL,
      handoff_payload_sha256 TEXT NOT NULL,
      source_invoice_event_id INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      source_invoice_journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      payables_module_guid TEXT NOT NULL,
      ap_control_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      treasury_module_guid TEXT NOT NULL,
      treasury_payment_id INTEGER NOT NULL CHECK (treasury_payment_id > 0),
      treasury_account_id INTEGER NOT NULL CHECK (treasury_account_id > 0),
      execution_reference TEXT NOT NULL,
      execution_recorded_at TEXT NOT NULL,
      treasury_transaction_id INTEGER NOT NULL CHECK (treasury_transaction_id > 0),
      statement_import_id INTEGER NOT NULL CHECK (statement_import_id > 0),
      statement_file_sha256 TEXT NOT NULL,
      source_format TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      statement_line_id INTEGER NOT NULL CHECK (statement_line_id > 0),
      line_number INTEGER NOT NULL CHECK (line_number > 0),
      parsed_record_sha256 TEXT NOT NULL,
      bank_gl_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      value_date TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      books_ledger_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, payables_payment_item_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, treasury_payment_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, treasury_transaction_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, statement_import_id, statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS treasury_ap_payment_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      original_settlement_id INTEGER NOT NULL UNIQUE REFERENCES treasury_ap_payment_settlements(id) ON DELETE RESTRICT,
      original_treasury_event_id TEXT NOT NULL,
      original_books_ledger_event_id INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      original_books_journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      payables_payment_batch_id INTEGER NOT NULL CHECK (payables_payment_batch_id > 0),
      payables_payment_item_id INTEGER NOT NULL CHECK (payables_payment_item_id > 0),
      invoice_id INTEGER NOT NULL CHECK (invoice_id > 0),
      supplier_id INTEGER NOT NULL CHECK (supplier_id > 0),
      treasury_module_guid TEXT NOT NULL,
      treasury_return_transaction_id INTEGER NOT NULL CHECK (treasury_return_transaction_id > 0),
      statement_import_id INTEGER NOT NULL CHECK (statement_import_id > 0),
      statement_file_sha256 TEXT NOT NULL,
      source_format TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      statement_line_id INTEGER NOT NULL CHECK (statement_line_id > 0),
      line_number INTEGER NOT NULL CHECK (line_number > 0),
      parsed_record_sha256 TEXT NOT NULL,
      bank_gl_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      ap_control_account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      bank_value_date TEXT NOT NULL,
      posting_date TEXT NOT NULL,
      match_decision_id TEXT NOT NULL,
      match_approved_by TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      books_ledger_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, original_settlement_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, treasury_return_transaction_id),
      UNIQUE (entity_id, ledger_id, treasury_module_guid, statement_import_id, statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS novated_opening_balance_postings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      source_system TEXT NOT NULL,
      source_module_guid TEXT NOT NULL DEFAULT '',
      profile_id INTEGER NOT NULL,
      opening_version INTEGER NOT NULL CHECK (opening_version > 0),
      source_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      posting_lines_json TEXT NOT NULL,
      reversed_by_event_id INTEGER REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      reversal_journal_entry_id INTEGER REFERENCES journal_entries(id) ON DELETE RESTRICT,
      reversal_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, source_system, profile_id, opening_version)
    );
    CREATE INDEX IF NOT EXISTS idx_novated_opening_balance_profile
      ON novated_opening_balance_postings(entity_id, ledger_id, profile_id, opening_version);

    CREATE TABLE IF NOT EXISTS stock_inventory_event_reversals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      original_event_id INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      original_journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      reversal_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      reversal_journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      source_module_guid TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, original_event_id),
      UNIQUE (entity_id, ledger_id, original_journal_entry_id)
    );

    CREATE TABLE IF NOT EXISTS stock_inventory_cost_revaluations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      source_module_guid TEXT NOT NULL DEFAULT '',
      correction_id INTEGER NOT NULL CHECK (correction_id > 0),
      replay_id TEXT NOT NULL,
      item_id INTEGER NOT NULL CHECK (item_id > 0),
      corrected_movement_id INTEGER NOT NULL CHECK (corrected_movement_id > 0),
      affected_issue_movement_id INTEGER NOT NULL CHECK (affected_issue_movement_id > 0),
      corrected_movement_books_event_id INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      corrected_movement_journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      affected_issue_books_event_id INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      affected_issue_journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
      costing_method TEXT NOT NULL CHECK (costing_method IN ('fifo', 'weighted_average')),
      recorded_cost_cents INTEGER NOT NULL CHECK (recorded_cost_cents >= 0),
      recalculated_cost_cents INTEGER NOT NULL CHECK (recalculated_cost_cents >= 0),
      cost_delta_cents INTEGER NOT NULL CHECK (cost_delta_cents != 0),
      compensation_event_id INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      compensation_journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, correction_id, replay_id, affected_issue_movement_id)
    );
    CREATE TABLE IF NOT EXISTS project_cost_allocation_links (
      id                            INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id                     INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE RESTRICT,
      source_books_event_id         INTEGER NOT NULL REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      project_cost_event_id         INTEGER NOT NULL UNIQUE REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      original_books_event_id       INTEGER REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      allocation_identity           TEXT NOT NULL DEFAULT '',
      project_id                    INTEGER NOT NULL,
      wbs_element_id                INTEGER NOT NULL,
      amount_cents                  INTEGER NOT NULL CHECK (amount_cents > 0),
      signed_amount_cents           INTEGER NOT NULL,
      is_reversal                   INTEGER NOT NULL DEFAULT 0 CHECK (is_reversal IN (0, 1)),
      status                        TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
      reversed_by_books_event_id    INTEGER REFERENCES ledger_events_inbox(id) ON DELETE RESTRICT,
      created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_project_cost_allocation_source
      ON project_cost_allocation_links(ledger_id, source_books_event_id);
  `);

  const settlementColumns = new Set(db.prepare('PRAGMA table_info(treasury_ar_receipt_settlements)').all().map((column) => column.name));
  if (!settlementColumns.has('statement_file_sha256')) {
    db.exec("ALTER TABLE treasury_ar_receipt_settlements ADD COLUMN statement_file_sha256 TEXT NOT NULL DEFAULT '';");
  }
  const allocationColumns = new Set(db.prepare('PRAGMA table_info(ar_invoice_tax_allocations)').all().map((column) => column.name));
  for (const [column, declaration] of [
    ['tax_code_version_id', 'INTEGER'],
    ['applies_to', "TEXT NOT NULL DEFAULT 'sales'"],
    ['is_recoverable', 'INTEGER NOT NULL DEFAULT 1'],
    ['report_category', "TEXT NOT NULL DEFAULT 'standard'"],
  ]) {
    if (!allocationColumns.has(column)) db.exec(`ALTER TABLE ar_invoice_tax_allocations ADD COLUMN ${column} ${declaration};`);
  }
  const inboxColumns = new Set(db.prepare('PRAGMA table_info(ledger_events_inbox)').all().map((column) => column.name));
  for (const [column, declaration] of [
    ['result_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['initiating_actor_id', "TEXT NOT NULL DEFAULT ''"],
    ['initiating_actor_type', "TEXT NOT NULL DEFAULT ''"],
    ['initiating_actor_label', "TEXT NOT NULL DEFAULT ''"],
    ['initiated_at', "TEXT NOT NULL DEFAULT ''"],
    ['source_action_ref', "TEXT NOT NULL DEFAULT ''"],
    ['source_record_ref', "TEXT NOT NULL DEFAULT ''"],
    ['source_audit_ref', "TEXT NOT NULL DEFAULT ''"],
    ['source_event_ref', "TEXT NOT NULL DEFAULT ''"],
    ['dispatcher_actor_id', "TEXT NOT NULL DEFAULT ''"],
    ['provenance_verified', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!inboxColumns.has(column)) {
      db.exec(`ALTER TABLE ledger_events_inbox ADD COLUMN ${column} ${declaration};`);
    }
  }
}

function canonicalJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function stablePayloadHash(obj) {
  return crypto.createHash('sha256').update(canonicalJson(obj ?? {})).digest('hex');
}

export function createLedgerEventsService(db, ledger) {
  ensureLedgerEventsSchema(db);

  function resolveAccountByIdOrFallback(ledgerId, accountId, preferredTypes, namePattern, label) {
    const accounts = ledger.listAccounts(ledgerId).filter((a) => !a.isArchived);
    if (accountId) {
      const found = accounts.find((a) => Number(a.id) === Number(accountId));
      if (!found) {
        recordCurrentTraceEvent('ledger.account.resolution_failed', { ledgerId: Number(ledgerId), accountId: Number(accountId), resolution: 'configured' }, 'error');
        throw new LedgerError(`${label} (#${accountId}) does not exist in ledger #${ledgerId}.`, 400);
      }
      if (!preferredTypes.includes(found.type)) {
        recordCurrentTraceEvent('ledger.account.resolution_failed', {
          ledgerId: Number(ledgerId), accountId: Number(found.id), accountType: found.type,
          expectedTypes: preferredTypes, resolution: 'configured_type_mismatch',
        }, 'error');
        throw new LedgerError(
          `${label} (#${accountId}) must be an ${preferredTypes.join('/')} account; found ${found.type}.`,
          400,
          'ACCOUNT_TYPE_MISMATCH',
          { accountId: Number(found.id), actualType: found.type, expectedTypes: preferredTypes, nonRetryable: true }
        );
      }
      recordCurrentTraceEvent('ledger.account.resolved', { ledgerId: Number(ledgerId), accountId: Number(found.id), accountType: found.type, resolution: 'configured' });
      return found;
    }
    const candidates = accounts.filter((a) => preferredTypes.includes(a.type));
    const matched = (namePattern && candidates.find((a) => namePattern.test(`${a.code} ${a.name}`))) || candidates[0];
    if (!matched) {
      recordCurrentTraceEvent('ledger.account.resolution_failed', { ledgerId: Number(ledgerId), expectedTypes: preferredTypes }, 'error');
      throw new LedgerError(`No active ${preferredTypes.join('/')} account available in ledger #${ledgerId} for ${label}.`, 400);
    }
    recordCurrentTraceEvent('ledger.account.resolved', { ledgerId: Number(ledgerId), accountId: Number(matched.id), accountType: matched.type, resolution: 'fallback' });
    return matched;
  }


  function leasePostingError(message, code, details = {}) {
    return new LedgerError(message, 422, code, { ...details, nonRetryable: true });
  }

  function readLeasePostingCents(value, label, {
    code = 'LEASE_POSTING_PAYLOAD_INVALID',
    allowZero = true,
    allowNegative = false,
  } = {}) {
    const amount = Number(value);
    if (!Number.isSafeInteger(amount)) {
      throw leasePostingError(`${label} must be an integer number of cents.`, code, { field: label });
    }
    if (!allowNegative && amount < 0) {
      throw leasePostingError(`${label} must not be negative.`, code, { field: label, value: amount });
    }
    if (!allowZero && amount === 0) {
      throw leasePostingError(`${label} must be a non-zero amount.`, code, { field: label });
    }
    return amount;
  }

  function pushLeasePostingLine(lines, accountId, debitCents, creditCents) {
    if (debitCents === 0 && creditCents === 0) return;
    lines.push({
      accountId: Number(accountId),
      debit: debitCents > 0 ? formatCentsToDecimal(debitCents) : '0',
      credit: creditCents > 0 ? formatCentsToDecimal(creditCents) : '0',
    });
  }

  function listLeaseControlAccounts(resolvedLedger) {
    const ledgerId = Number(resolvedLedger.id);
    return ledger
      .listAccounts(ledgerId)
      .filter((account) =>
        account.isActive &&
        !account.isArchived &&
        account.isControlAccount &&
        normalizeOwnerModuleKey(account.ownerModuleKey) === 'entry.lease'
      )
      .map((account) => ({
        account,
        tieOutRole: resolveCanonicalTieOutRole(db, ledgerId, account.id) || inferControlAccountRole(account),
      }));
  }

  function selectLeaseControlAccount(resolvedLedger, sourceModuleGuid, matches, {
    label,
    missingCode,
    ambiguousCode,
  }) {
    if (matches.length === 0) {
      throw leasePostingError(
        `Books requires an active Entry.Lease control account for ${label}. Configure and assign the account before posting this lease event.`,
        missingCode,
        { label }
      );
    }
    if (matches.length > 1) {
      throw leasePostingError(
        `Books found multiple active Entry.Lease control accounts for ${label}; the mapping is ambiguous. Assign exactly one canonical role.`,
        ambiguousCode,
        { label, accountIds: matches.map(({ account }) => Number(account.id)) }
      );
    }
    const account = matches[0].account;
    verifySubledgerAccountOwnership(
      account,
      { moduleKey: 'entry.lease', moduleGuid: sourceModuleGuid || null },
      LedgerError
    );
    return account;
  }

  function resolveLeaseRouAssetAccount(resolvedLedger, sourceModuleGuid) {
    const matches = listLeaseControlAccounts(resolvedLedger).filter(
      ({ tieOutRole }) => tieOutRole === 'ROU_ASSET'
    );
    return selectLeaseControlAccount(resolvedLedger, sourceModuleGuid, matches, {
      label: 'Right-of-Use Asset',
      missingCode: 'LEASE_ROU_CONTROL_ACCOUNT_REQUIRED',
      ambiguousCode: 'LEASE_ROU_CONTROL_ACCOUNT_AMBIGUOUS',
    });
  }

  function resolveLeaseLiabilityAccount(resolvedLedger, sourceModuleGuid) {
    const all = listLeaseControlAccounts(resolvedLedger);
    const nonCurrent = all.filter(({ tieOutRole }) => tieOutRole === 'LEASE_LIABILITY_NON_CURRENT');
    const generic = all.filter(({ tieOutRole }) => tieOutRole === 'LEASE_LIABILITY');
    const current = all.filter(({ tieOutRole }) => tieOutRole === 'LEASE_LIABILITY_CURRENT');
    const preferred = nonCurrent.length > 0 ? nonCurrent : (generic.length > 0 ? generic : current);
    return selectLeaseControlAccount(resolvedLedger, sourceModuleGuid, preferred, {
      label: 'Lease Liability',
      missingCode: 'LEASE_LIABILITY_CONTROL_ACCOUNT_REQUIRED',
      ambiguousCode: 'LEASE_LIABILITY_CONTROL_ACCOUNT_AMBIGUOUS',
    });
  }

  function resolveLeaseLiabilityReclassificationAccounts(resolvedLedger, sourceModuleGuid) {
    const all = listLeaseControlAccounts(resolvedLedger);
    const isCurrentName = ({ account }) =>
      /\bcurrent\b/i.test(String(account.name || '')) && !/non[-\s]?current/i.test(String(account.name || ''));
    const currentMatches = all.filter(({ account, tieOutRole }) =>
      tieOutRole === 'LEASE_LIABILITY_CURRENT' ||
      (tieOutRole === 'LEASE_LIABILITY' && isCurrentName({ account }))
    );
    const nonCurrentMatches = all.filter(({ account, tieOutRole }) =>
      tieOutRole === 'LEASE_LIABILITY_NON_CURRENT' ||
      (tieOutRole === 'LEASE_LIABILITY' && !isCurrentName({ account }))
    );
    const current = selectLeaseControlAccount(resolvedLedger, sourceModuleGuid, currentMatches, {
      label: 'current Lease Liability',
      missingCode: 'LEASE_RECLASSIFICATION_CURRENT_ACCOUNT_REQUIRED',
      ambiguousCode: 'LEASE_RECLASSIFICATION_CURRENT_ACCOUNT_AMBIGUOUS',
    });
    const nonCurrent = selectLeaseControlAccount(resolvedLedger, sourceModuleGuid, nonCurrentMatches, {
      label: 'non-current Lease Liability',
      missingCode: 'LEASE_RECLASSIFICATION_NON_CURRENT_ACCOUNT_REQUIRED',
      ambiguousCode: 'LEASE_RECLASSIFICATION_NON_CURRENT_ACCOUNT_AMBIGUOUS',
    });
    if (Number(current.id) === Number(nonCurrent.id)) {
      throw leasePostingError(
        'Books requires distinct current and non-current Entry.Lease liability control accounts for lease liability reclassification.',
        'LEASE_RECLASSIFICATION_ACCOUNTS_DISTINCT_REQUIRED',
        { accountId: Number(current.id) }
      );
    }
    return { currentAccount: current, nonCurrentAccount: nonCurrent };
  }

  function resolveLeasePnlAccount(resolvedLedger, type, pattern, label) {
    const candidates = ledger
      .listAccounts(resolvedLedger.id)
      .filter((account) =>
        account.isActive &&
        !account.isArchived &&
        !account.isControlAccount &&
        !account.isContra &&
        account.type === type
      );
    const matched = candidates.find((account) => pattern.test(`${account.code} ${account.name}`)) || candidates[0];
    if (!matched) {
      throw leasePostingError(
        `No active non-control ${type} account is available for ${label} in ledger #${resolvedLedger.id}.`,
        'LEASE_PNL_ACCOUNT_REQUIRED',
        { label, accountType: type }
      );
    }
    return matched;
  }

  function resolveLeaseSettlementAssetAccount(resolvedLedger) {
    const candidates = ledger
      .listAccounts(resolvedLedger.id)
      .filter((account) =>
        account.isActive &&
        !account.isArchived &&
        !account.isControlAccount &&
        !account.isContra &&
        account.type === 'asset'
      );
    const matched =
      candidates.find((account) => /lease.*(settlement|clearing)|(settlement|clearing).*lease/i.test(`${account.code} ${account.name}`))
      || candidates.find((account) => /cash|bank|settlement|clearing/i.test(`${account.code} ${account.name}`))
      || candidates[0];
    if (!matched) {
      throw leasePostingError(
        `No active non-control asset account is available for the lease termination settlement in ledger #${resolvedLedger.id}.`,
        'LEASE_SETTLEMENT_ACCOUNT_REQUIRED',
        { accountType: 'asset' }
      );
    }
    return matched;
  }

  function buildLeaseRemeasurementPosting({ resolvedLedger, sourceModuleGuid, payload = {} } = {}) {
    const code = 'LEASE_REMEASUREMENT_PAYLOAD_INVALID';
    const isFx = payload.aasb121FxRemeasurement === true;
    const isCpi = !isFx && payload.remeasured === true && payload.liabilityAdjustmentCents !== undefined;

    let liabilityAdjustmentCents;
    let rouAdjustmentCents;
    let pnlGainLossCents;

    if (isFx) {
      const unrealizedFxGainLossCents = readLeasePostingCents(
        payload.unrealizedFxGainLossCents,
        'unrealizedFxGainLossCents',
        { code, allowZero: false, allowNegative: true }
      );
      const amountCents = readLeasePostingCents(payload.amountCents, 'amountCents', { code, allowZero: false });
      if (amountCents !== Math.abs(unrealizedFxGainLossCents)) {
        throw leasePostingError(
          'amountCents must equal the absolute unrealized FX gain/loss for an AASB 121 lease remeasurement.',
          code,
          { amountCents, unrealizedFxGainLossCents }
        );
      }
      liabilityAdjustmentCents = -unrealizedFxGainLossCents;
      rouAdjustmentCents = 0;
      pnlGainLossCents = unrealizedFxGainLossCents;
    } else if (isCpi) {
      liabilityAdjustmentCents = readLeasePostingCents(
        payload.liabilityAdjustmentCents,
        'liabilityAdjustmentCents',
        { code, allowZero: false, allowNegative: true }
      );
      rouAdjustmentCents = liabilityAdjustmentCents;
      pnlGainLossCents = 0;
    } else {
      const modificationType = String(payload.modificationType || '');
      if (!['PARTIAL_SCOPE_REDUCTION', 'TERM_EXTENSION_REASSESSMENT', 'CPI_INDEX_ESCALATION'].includes(modificationType)) {
        throw leasePostingError(
          `Unsupported lease modification type "${modificationType}" for LEASE_MODIFIED_OR_REMEASURED.`,
          code,
          { modificationType }
        );
      }
      liabilityAdjustmentCents = readLeasePostingCents(
        payload.liabilityAdjustmentCents,
        'liabilityAdjustmentCents',
        { code, allowNegative: true }
      );
      rouAdjustmentCents = readLeasePostingCents(
        payload.rouAdjustmentCents,
        'rouAdjustmentCents',
        { code, allowNegative: true }
      );
      pnlGainLossCents = readLeasePostingCents(
        payload.pnlGainLossCents,
        'pnlGainLossCents',
        { code, allowNegative: true }
      );
      if (pnlGainLossCents !== rouAdjustmentCents - liabilityAdjustmentCents) {
        throw leasePostingError(
          'Lease modification adjustments must satisfy pnlGainLossCents = rouAdjustmentCents - liabilityAdjustmentCents.',
          code,
          { liabilityAdjustmentCents, rouAdjustmentCents, pnlGainLossCents }
        );
      }
      if (liabilityAdjustmentCents === 0 && rouAdjustmentCents === 0 && pnlGainLossCents === 0) {
        throw leasePostingError('Lease modification has no financial effect to post.', code);
      }
    }

    const lines = [];
    if (liabilityAdjustmentCents !== 0) {
      const liabilityAccount = resolveLeaseLiabilityAccount(resolvedLedger, sourceModuleGuid);
      pushLeasePostingLine(
        lines,
        liabilityAccount.id,
        liabilityAdjustmentCents < 0 ? -liabilityAdjustmentCents : 0,
        liabilityAdjustmentCents > 0 ? liabilityAdjustmentCents : 0
      );
    }
    if (rouAdjustmentCents !== 0) {
      const rouAccount = resolveLeaseRouAssetAccount(resolvedLedger, sourceModuleGuid);
      pushLeasePostingLine(
        lines,
        rouAccount.id,
        rouAdjustmentCents > 0 ? rouAdjustmentCents : 0,
        rouAdjustmentCents < 0 ? -rouAdjustmentCents : 0
      );
    }
    if (pnlGainLossCents > 0) {
      const gainAccount = resolveLeasePnlAccount(
        resolvedLedger,
        'income',
        /lease.*gain|gain.*lease|remeasure|modification|other\s+income/i,
        'Lease remeasurement gain account'
      );
      pushLeasePostingLine(lines, gainAccount.id, 0, pnlGainLossCents);
    } else if (pnlGainLossCents < 0) {
      const lossAccount = resolveLeasePnlAccount(
        resolvedLedger,
        'expense',
        /lease.*loss|loss.*lease|remeasure|modification/i,
        'Lease remeasurement loss account'
      );
      pushLeasePostingLine(lines, lossAccount.id, -pnlGainLossCents, 0);
    }
    if (lines.length === 0) {
      throw leasePostingError('Lease remeasurement has no financial effect to post.', code);
    }
    return { variant: isFx ? 'AASB121_FX' : isCpi ? 'CPI_REMEASUREMENT' : 'MODIFICATION', lines };
  }

  function buildLeaseLiabilityReclassificationPosting({
    resolvedLedger,
    sourceModuleGuid,
    effectiveDate,
    payload = {},
  } = {}) {
    const code = 'LEASE_RECLASSIFICATION_PAYLOAD_INVALID';
    const amountCents = readLeasePostingCents(payload.amountCents, 'amountCents', { code, allowZero: false });
    const totalCurrentCents = readLeasePostingCents(payload.totalCurrentCents, 'totalCurrentCents', {
      code,
      allowZero: false,
    });
    const totalNonCurrentCents = readLeasePostingCents(payload.totalNonCurrentCents, 'totalNonCurrentCents', { code });
    const totalCarryingCents = readLeasePostingCents(payload.totalCarryingCents, 'totalCarryingCents', {
      code,
      allowZero: false,
    });
    if (amountCents !== totalCurrentCents) {
      throw leasePostingError(
        'Lease reclassification amountCents must equal totalCurrentCents.',
        code,
        { amountCents, totalCurrentCents }
      );
    }
    if (totalCarryingCents !== totalCurrentCents + totalNonCurrentCents) {
      throw leasePostingError(
        'Lease reclassification totals must satisfy totalCarryingCents = totalCurrentCents + totalNonCurrentCents.',
        code,
        { totalCarryingCents, totalCurrentCents, totalNonCurrentCents }
      );
    }
    const asOfDate = String(payload.asOfDate || '').slice(0, 10);
    if (!asOfDate || asOfDate !== String(effectiveDate || '').slice(0, 10)) {
      throw leasePostingError(
        'Lease reclassification asOfDate must match the event effectiveDate.',
        code,
        { asOfDate, effectiveDate: String(effectiveDate || '').slice(0, 10) }
      );
    }
    const { currentAccount, nonCurrentAccount } = resolveLeaseLiabilityReclassificationAccounts(
      resolvedLedger,
      sourceModuleGuid
    );
    const lines = [];
    pushLeasePostingLine(lines, nonCurrentAccount.id, amountCents, 0);
    pushLeasePostingLine(lines, currentAccount.id, 0, amountCents);
    return { lines, currentAccountId: Number(currentAccount.id), nonCurrentAccountId: Number(nonCurrentAccount.id) };
  }

  function buildLeaseTerminationPosting({ resolvedLedger, sourceModuleGuid, payload = {} } = {}) {
    const code = 'LEASE_TERMINATION_PAYLOAD_INVALID';
    const modificationType = String(payload.modificationType || '').toUpperCase();
    if (modificationType !== 'EARLY_TERMINATION') {
      throw leasePostingError(
        `LEASE_CASUALTY_OR_TERMINATED only supports EARLY_TERMINATION; received "${modificationType}".`,
        code,
        { modificationType }
      );
    }
    const amountCents = readLeasePostingCents(payload.amountCents, 'amountCents', { code, allowZero: false });
    const liabilityAdjustmentCents = readLeasePostingCents(
      payload.liabilityAdjustmentCents,
      'liabilityAdjustmentCents',
      { code, allowNegative: true }
    );
    const rouAdjustmentCents = readLeasePostingCents(payload.rouAdjustmentCents, 'rouAdjustmentCents', {
      code,
      allowNegative: true,
    });
    const pnlGainLossCents = readLeasePostingCents(payload.pnlGainLossCents, 'pnlGainLossCents', {
      code,
      allowNegative: true,
    });
    if (liabilityAdjustmentCents > 0 || rouAdjustmentCents > 0) {
      throw leasePostingError(
        'Lease termination adjustments cannot increase the lease liability or Right-of-Use asset.',
        code,
        { liabilityAdjustmentCents, rouAdjustmentCents }
      );
    }
    const expectedAmountCents = Math.max(
      Math.abs(liabilityAdjustmentCents),
      Math.abs(rouAdjustmentCents),
      Math.abs(pnlGainLossCents),
      1
    );
    if (amountCents !== expectedAmountCents) {
      throw leasePostingError(
        'Lease termination amountCents must equal the largest absolute adjustment or P&L amount.',
        code,
        { amountCents, expectedAmountCents }
      );
    }
    if (liabilityAdjustmentCents === 0 && rouAdjustmentCents === 0 && pnlGainLossCents === 0) {
      throw leasePostingError('Lease termination has no financial effect to post.', code);
    }
    const settlementPenaltyCents = rouAdjustmentCents - liabilityAdjustmentCents - pnlGainLossCents;
    if (settlementPenaltyCents < 0) {
      throw leasePostingError(
        'Lease termination facts are inconsistent: the implied termination penalty is negative.',
        code,
        { liabilityAdjustmentCents, rouAdjustmentCents, pnlGainLossCents, settlementPenaltyCents }
      );
    }

    const lines = [];
    if (liabilityAdjustmentCents < 0) {
      const liabilityAccount = resolveLeaseLiabilityAccount(resolvedLedger, sourceModuleGuid);
      pushLeasePostingLine(lines, liabilityAccount.id, -liabilityAdjustmentCents, 0);
    }
    if (rouAdjustmentCents < 0) {
      const rouAccount = resolveLeaseRouAssetAccount(resolvedLedger, sourceModuleGuid);
      pushLeasePostingLine(lines, rouAccount.id, 0, -rouAdjustmentCents);
    }
    if (pnlGainLossCents > 0) {
      const gainAccount = resolveLeasePnlAccount(
        resolvedLedger,
        'income',
        /lease.*gain|gain.*lease|termination|settlement|other\s+income/i,
        'Lease termination gain account'
      );
      pushLeasePostingLine(lines, gainAccount.id, 0, pnlGainLossCents);
    } else if (pnlGainLossCents < 0) {
      const lossAccount = resolveLeasePnlAccount(
        resolvedLedger,
        'expense',
        /lease.*loss|loss.*lease|termination|settlement/i,
        'Lease termination loss account'
      );
      pushLeasePostingLine(lines, lossAccount.id, -pnlGainLossCents, 0);
    }
    if (settlementPenaltyCents > 0) {
      const settlementAccount = resolveLeaseSettlementAssetAccount(resolvedLedger);
      pushLeasePostingLine(lines, settlementAccount.id, 0, settlementPenaltyCents);
    }
    return { lines, settlementPenaltyCents };
  }

  function requireStockEventId(value, label) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new LedgerError(`Stock event requires a positive ${label}.`, 400, 'STOCK_EVENT_ID_INVALID', { nonRetryable: true });
    }
    return id;
  }

  function requireStockEventQuantity(value, label = 'quantity') {
    const quantity = Number(value);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new LedgerError(`Stock event requires a positive ${label}.`, 400, 'STOCK_EVENT_QUANTITY_INVALID', { nonRetryable: true });
    }
    return quantity;
  }

  function requireStockEventAccountId(value, label) {
    return requireStockEventId(value, `${label} account ID`);
  }

  function buildNovatedOpeningBalancePosting({ resolvedLedger, sourceModuleGuid, payload = {} } = {}) {
    const profileId = Number(payload.profileId);
    const openingVersion = Number(payload.openingVersion);
    const openingPoolCents = Number(payload.openingPoolCents ?? 0);
    if (!Number.isSafeInteger(profileId) || profileId <= 0) {
      throw new LedgerError('Novated opening event requires a positive profileId.', 400, 'INVALID_NOVATED_OPENING_PROFILE', { nonRetryable: true });
    }
    if (!Number.isSafeInteger(openingVersion) || openingVersion <= 0) {
      throw new LedgerError('Novated opening event requires a positive openingVersion.', 400, 'INVALID_NOVATED_OPENING_VERSION', { nonRetryable: true });
    }
    if (!Number.isSafeInteger(openingPoolCents) || openingPoolCents < 0) {
      throw new LedgerError('openingPoolCents must be a non-negative integer number of cents.', 400, 'INVALID_NOVATED_OPENING_AMOUNT', { nonRetryable: true });
    }
    if (!Array.isArray(payload.deeds)) {
      throw new LedgerError('Novated opening event requires a deeds array.', 400, 'INVALID_NOVATED_OPENING_DEEDS', { nonRetryable: true });
    }

    const accounts = ledger.listAccounts(resolvedLedger.id);
    const byId = (id) => accounts.find((account) => Number(account.id) === Number(id));
    const requireActiveAccount = (accountId, label) => {
      if (!Number.isSafeInteger(Number(accountId)) || Number(accountId) <= 0) {
        throw new LedgerError(`${label} requires an explicit positive account ID.`, 400, 'NOVATED_OPENING_ACCOUNT_REQUIRED', {
          accountLabel: label, accountId: accountId ?? null, nonRetryable: true,
        });
      }
      const account = byId(accountId);
      if (!account) {
        throw new LedgerError(`${label} (#${accountId}) does not exist in ledger #${resolvedLedger.id}.`, 400, 'ACCOUNT_NOT_FOUND', {
          accountId: Number(accountId), nonRetryable: true,
        });
      }
      if (!account.isActive || account.isArchived) {
        throw new LedgerError(`${label} (#${accountId}) is not active.`, 400, 'ACCOUNT_INACTIVE', {
          accountId: Number(account.id), nonRetryable: true,
        });
      }
      return account;
    };
    const requireNovatedControlAccount = (accountId, label, expectedType, expectedRole) => {
      const account = requireActiveAccount(accountId, label);
      if (account.type !== expectedType) {
        throw new LedgerError(`${label} (#${account.id}) must be a ${expectedType} account; found ${account.type}.`, 400, 'ACCOUNT_TYPE_MISMATCH', {
          accountId: Number(account.id), actualType: account.type, expectedTypes: [expectedType], nonRetryable: true,
        });
      }
      const resolvedRole = resolveCanonicalTieOutRole(db, resolvedLedger.id, account.id) || inferControlAccountRole(account);
      if (!account.isControlAccount || resolvedRole !== expectedRole) {
        throw new LedgerError(`${label} (#${account.id}) must be an Entry.Lease ${expectedRole} control account.`, 400, 'NOVATED_CONTROL_ACCOUNT_ROLE_MISMATCH', {
          accountId: Number(account.id), expectedRole, actualRole: resolvedRole, nonRetryable: true,
        });
      }
      verifySubledgerAccountOwnership(account, { moduleKey: 'entry.lease', moduleGuid: sourceModuleGuid || null }, LedgerError);
      return account;
    };

    const seenDeedIds = new Set();
    const lines = [];
    let residualTotalCents = 0;
    for (const [index, deed] of payload.deeds.entries()) {
      const deedId = Number(deed?.deedId);
      const residualSavingsCents = Number(deed?.residualSavingsCents ?? 0);
      if (!Number.isSafeInteger(deedId) || deedId <= 0 || seenDeedIds.has(deedId)) {
        throw new LedgerError('Each Novated opening deed must have a unique positive deedId.', 400, 'INVALID_NOVATED_OPENING_DEED', {
          deedIndex: index, deedId: deed?.deedId ?? null, nonRetryable: true,
        });
      }
      seenDeedIds.add(deedId);
      if (!Number.isSafeInteger(residualSavingsCents) || residualSavingsCents < 0) {
        throw new LedgerError('Residual savings opening balances must be non-negative integer cents.', 400, 'INVALID_NOVATED_OPENING_AMOUNT', {
          deedId, nonRetryable: true,
        });
      }
      if (residualSavingsCents === 0) continue;
      const account = requireNovatedControlAccount(
        deed.residualAssetAccountId,
        `Residual Savings asset for deed #${deedId}`,
        'asset',
        'NOVATED_RESIDUAL_ASSET'
      );
      residualTotalCents += residualSavingsCents;
      if (!Number.isSafeInteger(residualTotalCents)) {
        throw new LedgerError('Combined residual savings opening balance exceeds the supported integer-cent range.', 400, 'INVALID_NOVATED_OPENING_AMOUNT', { nonRetryable: true });
      }
      lines.push({ accountId: Number(account.id), debit: formatCentsToDecimal(residualSavingsCents), credit: '0' });
    }

    if (residualTotalCents === 0 && openingPoolCents === 0) {
      throw new LedgerError('Novated opening event contains no non-zero opening balances.', 400, 'EMPTY_NOVATED_OPENING_BALANCE', { nonRetryable: true });
    }

    if (openingPoolCents > 0) {
      const poolAccount = requireNovatedControlAccount(
        payload.poolAssetAccountId,
        'Novated Packaging Pool asset',
        'asset',
        'NOVATED_PACKAGING_POOL'
      );
      lines.push({ accountId: Number(poolAccount.id), debit: formatCentsToDecimal(openingPoolCents), credit: '0' });
    }

    const equityDifferenceCents = residualTotalCents + openingPoolCents;
    if (equityDifferenceCents !== 0) {
      const equityAccount = requireActiveAccount(payload.openingBalanceEquityAccountId, 'Opening Balance Equity account');
      if (equityAccount.type !== 'equity' || equityAccount.isControlAccount ||
          !/opening\s+balances?\s+equity/i.test(`${equityAccount.code} ${equityAccount.name}`)) {
        throw new LedgerError('Opening Balance Equity must be an active, non-control equity account explicitly named Opening Balance Equity.', 400, 'OPENING_BALANCE_EQUITY_ACCOUNT_REQUIRED', {
          accountId: Number(equityAccount.id), actualType: equityAccount.type,
          isControlAccount: Boolean(equityAccount.isControlAccount), nonRetryable: true,
        });
      }
      lines.push(equityDifferenceCents > 0
        ? { accountId: Number(equityAccount.id), debit: '0', credit: formatCentsToDecimal(equityDifferenceCents) }
        : { accountId: Number(equityAccount.id), debit: formatCentsToDecimal(-equityDifferenceCents), credit: '0' });
    }

    return { profileId, openingVersion, lines, residualTotalCents, openingPoolCents };
  }

  function buildNovatedOpeningBalanceReversal({ resolvedLedger, sourceModuleGuid, entityId, payload = {} } = {}) {
    const profileId = Number(payload.profileId);
    const openingVersion = Number(payload.openingVersion);
    const originalEventId = Number(payload.originalEventId);
    const reason = String(payload.reason || '').trim();
    if (!Number.isSafeInteger(profileId) || profileId <= 0 ||
        !Number.isSafeInteger(openingVersion) || openingVersion <= 0 ||
        !Number.isSafeInteger(originalEventId) || originalEventId <= 0) {
      throw new LedgerError('Novated opening reversal requires profileId, openingVersion and originalEventId.', 400, 'INVALID_NOVATED_OPENING_REVERSAL', { nonRetryable: true });
    }
    if (reason.length < 5) {
      throw new LedgerError('A Novated opening reversal reason of at least five characters is required.', 400, 'NOVATED_OPENING_REVERSAL_REASON_REQUIRED', { nonRetryable: true });
    }
    const original = db.prepare(
      'SELECT * FROM novated_opening_balance_postings WHERE entity_id = ? AND ledger_id = ? AND source_system = ? AND profile_id = ? AND opening_version = ?'
    ).get(String(entityId || 'default'), Number(resolvedLedger.id), 'entry.lease', profileId, openingVersion);
    if (!original || Number(original.source_event_id) !== originalEventId) {
      throw new LedgerError('The referenced Novated opening event does not match this profile and version.', 404, 'NOVATED_OPENING_ORIGIN_NOT_FOUND', { profileId, openingVersion, originalEventId, nonRetryable: true });
    }
    if (String(original.source_module_guid || '') !== String(sourceModuleGuid || '')) {
      throw new LedgerError('The Novated opening reversal must be published by the same Entry.Lease module instance as the original event.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
    }
    if (original.reversed_by_event_id !== null && original.reversed_by_event_id !== undefined) {
      throw new LedgerError('This Novated opening version has already been reversed.', 409, 'NOVATED_OPENING_ALREADY_REVERSED', {
        profileId, openingVersion, reversalEventId: Number(original.reversed_by_event_id), nonRetryable: true,
      });
    }
    let originalLines;
    try {
      originalLines = JSON.parse(original.posting_lines_json || '[]');
    } catch {
      throw new LedgerError('The original Novated opening posting evidence is invalid and cannot be reversed automatically.', 500, 'NOVATED_OPENING_POSTING_EVIDENCE_INVALID', { nonRetryable: true });
    }
    if (!Array.isArray(originalLines) || originalLines.length < 2 ||
        originalLines.some((line) => !Number.isSafeInteger(Number(line.accountId)) || Number(line.accountId) <= 0)) {
      throw new LedgerError('The original Novated opening posting evidence is incomplete and cannot be reversed automatically.', 500, 'NOVATED_OPENING_POSTING_EVIDENCE_INVALID', { nonRetryable: true });
    }
    return {
      postingId: Number(original.id),
      originalJournalEntryId: Number(original.journal_entry_id),
      profileId,
      openingVersion,
      reason,
      lines: originalLines.map((line) => ({
        accountId: Number(line.accountId),
        debit: String(line.credit || '0'),
        credit: String(line.debit || '0'),
      })),
    };
  }

  function buildStockMovementReversal({ resolvedLedger, sourceModuleGuid, entityId, effectiveDate, externalRef, provenance, verifiedProvenance, payload = {} } = {}) {
    const originalMovementId = Number(payload.originalMovementId);
    const originalEventId = Number(payload.originalBooksEventId);
    const originalJournalEntryId = Number(payload.originalJournalEntryId);
    const compensatingMovementId = Number(payload.compensatingMovementId);
    const originalEventType = String(payload.originalEventType || '').trim();
    const reason = String(payload.reason || '').trim();
    const reversalDate = validateDate(payload.reversalDate).slice(0, 10);
    if (reversalDate !== validateDate(effectiveDate).slice(0, 10) || String(externalRef || '') !== `stock-inventory-movement:${compensatingMovementId}`) {
      throw new LedgerError('Stock compensation effective date and external reference must match its signed payload.', 400, 'STOCK_MOVEMENT_REVERSAL_ENVELOPE_MISMATCH', { nonRetryable: true });
    }
    const ids = [originalMovementId, originalEventId, originalJournalEntryId, compensatingMovementId];
    const cleanModuleGuid = String(sourceModuleGuid || '').trim();
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new LedgerError('Stock movement reversal requires positive original movement, Books event/journal and compensating movement IDs plus a verified module instance.', 400, 'STOCK_MOVEMENT_REVERSAL_PAYLOAD_INVALID', { nonRetryable: true });
    }
    if (!verifiedProvenance || !provenance ||
        provenance.sourceActionRef !== 'stock.inventory.movement_reverse' ||
        provenance.sourceRecordRef !== `inventory_movements:${compensatingMovementId}` ||
        !String(provenance.sourceEventRef || '').startsWith('stock_inventory_outbox:')) {
      throw new LedgerError('Stock reversal requires verified initiating-principal provenance linked to the compensating movement and outbox event.', 403, 'STOCK_MOVEMENT_REVERSAL_PROVENANCE_REQUIRED', { nonRetryable: true });
    }
    if (!['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'].includes(originalEventType)) {
      throw new LedgerError('Stock movement reversal references an unsupported original event type.', 400, 'STOCK_MOVEMENT_REVERSAL_ORIGINAL_TYPE_INVALID', { nonRetryable: true });
    }
    if (reason.length < 10 || reason.length > 200) {
      throw new LedgerError('Stock movement reversal requires a reason between 10 and 1000 characters.', 400, 'STOCK_MOVEMENT_REVERSAL_REASON_REQUIRED', { nonRetryable: true });
    }
    const originalEvent = db.prepare(`
      SELECT id, event_type AS eventType, source_system AS sourceSystem,
             entity_id AS entityId, ledger_id AS ledgerId,
             external_ref AS externalRef, journal_entry_id AS journalEntryId,
             initiating_actor_id AS initiatingActorId,
             initiating_actor_type AS initiatingActorType, source_action_ref AS sourceActionRef,
             source_record_ref AS sourceRecordRef, source_event_ref AS sourceEventRef,
             provenance_verified AS provenanceVerified
      FROM ledger_events_inbox WHERE id = ?
    `).get(originalEventId);
    if (!originalEvent || originalEvent.eventType !== originalEventType ||
        originalEvent.sourceSystem !== 'entry.stock' ||
        originalEvent.entityId !== String(entityId) ||
        Number(originalEvent.ledgerId) !== Number(resolvedLedger.id) ||
        Number(originalEvent.journalEntryId) !== originalJournalEntryId ||
        originalEvent.externalRef !== `stock-inventory-movement:${originalMovementId}` ||
        Number(originalEvent.provenanceVerified) !== 1 ||
        !String(originalEvent.initiatingActorId || '').trim() ||
        !String(originalEvent.initiatingActorType || '').trim() ||
        !['stock.inventory.purchase', 'stock.inventory.sale', 'stock.inventory.count_adjustment'].includes(originalEvent.sourceActionRef) ||
        originalEvent.sourceRecordRef !== `inventory_movements:${originalMovementId}` ||
        !String(originalEvent.sourceEventRef || '').startsWith('stock_inventory_outbox:')) {
      throw new LedgerError('Original Books event does not match the Stock movement, event type, journal, entity and ledger supplied for reversal.', 409, 'STOCK_MOVEMENT_REVERSAL_ORIGIN_MISMATCH', { nonRetryable: true });
    }
    const originalJournal = db.prepare(`
      SELECT id, entry_date AS entryDate, source_channel AS sourceChannel, source_module_key AS sourceModuleKey,
             source_module_guid AS sourceModuleGuid, voided_by_entry_id AS voidedByEntryId
      FROM journal_entries WHERE id = ? AND ledger_id = ?
    `).get(originalJournalEntryId, Number(resolvedLedger.id));
    if (!originalJournal || originalJournal.sourceChannel !== 'SUBLEDGER_API' ||
        originalJournal.sourceModuleKey !== 'entry.stock' ||
        String(originalJournal.sourceModuleGuid || '') !== cleanModuleGuid ||
        reversalDate < String(originalJournal.entryDate || '').slice(0, 10) ||
        originalJournal.voidedByEntryId !== null) {
      throw new LedgerError('Original journal is not an un-reversed SUBLEDGER_API posting from this exact Stock module instance.', 409, 'STOCK_MOVEMENT_REVERSAL_JOURNAL_INVALID', { nonRetryable: true });
    }
    const prior = db.prepare(`
      SELECT id FROM stock_inventory_event_reversals
      WHERE entity_id = ? AND ledger_id = ? AND original_event_id = ?
    `).get(String(entityId), Number(resolvedLedger.id), originalEventId);
    if (prior) {
      throw new LedgerError('The original Stock Books event has already been reversed.', 409, 'STOCK_MOVEMENT_ALREADY_REVERSED', { reversalId: Number(prior.id), nonRetryable: true });
    }
    return {
      originalMovementId, originalEventId, originalJournalEntryId,
      compensatingMovementId, originalEventType, reason, reversalDate,
      sourceModuleGuid: cleanModuleGuid,
    };
  }

  function buildStockCostRevaluationPosting({ resolvedLedger, sourceModuleGuid, entityId, effectiveDate, payload = {} } = {}) {
    const cleanModuleGuid = String(sourceModuleGuid || '').trim();
    if (!cleanModuleGuid) {
      throw new LedgerError(
        'STOCK_INVENTORY_COST_REVALUED requires a verified Stock module instance GUID (X-Module-Guid).',
        403,
        'STOCK_COST_REVALUATION_MODULE_GUID_REQUIRED',
        { nonRetryable: true }
      );
    }
    const correctionId = Number(payload.correctionId);
    const replayId = String(payload.replayId || '').trim();
    const itemId = Number(payload.itemId);
    const correctedMovementId = Number(payload.correctedMovementId);
    const affectedIssueMovementId = Number(payload.affectedIssueMovementId);
    const correctedEventId = Number(payload.correctedMovementBooksEventId);
    const correctedJournalId = Number(payload.correctedMovementJournalEntryId);
    const affectedEventId = Number(payload.affectedIssueBooksEventId);
    const affectedJournalId = Number(payload.affectedIssueJournalEntryId);
    const correctedEventType = String(payload.correctedMovementEventType || '').trim();
    const affectedEventType = String(payload.affectedIssueEventType || '').trim();
    const costingMethod = String(payload.costingMethod || '').trim();
    const recordedCostCents = Number(payload.recordedCostCents);
    const recalculatedCostCents = Number(payload.recalculatedCostCents);
    const costDeltaCents = Number(payload.costDeltaCents);

    const correctedInbox = db.prepare(`
      SELECT id, event_type AS eventType, source_system AS sourceSystem,
             entity_id AS entityId, ledger_id AS ledgerId, journal_entry_id AS journalEntryId
      FROM ledger_events_inbox WHERE id = ?
    `).get(correctedEventId);
    const affectedInbox = db.prepare(`
      SELECT id, event_type AS eventType, source_system AS sourceSystem,
             entity_id AS entityId, ledger_id AS ledgerId, journal_entry_id AS journalEntryId
      FROM ledger_events_inbox WHERE id = ?
    `).get(affectedEventId);

    if (
      !correctedInbox ||
      correctedInbox.sourceSystem !== 'entry.stock' ||
      correctedInbox.entityId !== String(entityId) ||
      Number(correctedInbox.ledgerId) !== Number(resolvedLedger.id) ||
      Number(correctedInbox.journalEntryId) !== correctedJournalId ||
      correctedInbox.eventType !== correctedEventType ||
      !affectedInbox ||
      affectedInbox.sourceSystem !== 'entry.stock' ||
      affectedInbox.entityId !== String(entityId) ||
      Number(affectedInbox.ledgerId) !== Number(resolvedLedger.id) ||
      Number(affectedInbox.journalEntryId) !== affectedJournalId ||
      affectedInbox.eventType !== affectedEventType
    ) {
      throw new LedgerError(
        'Original Books posting evidence for corrected or affected Stock movement does not match the active entity, ledger, event type, or journal.',
        409,
        'STOCK_COST_REVALUATION_ORIGIN_MISMATCH',
        { nonRetryable: true }
      );
    }

    const correctedJournal = db.prepare(`
      SELECT id, entry_date AS entryDate, source_channel AS sourceChannel,
             source_module_key AS sourceModuleKey, source_module_guid AS sourceModuleGuid
      FROM journal_entries WHERE id = ? AND ledger_id = ?
    `).get(correctedJournalId, Number(resolvedLedger.id));
    const affectedJournal = db.prepare(`
      SELECT id, entry_date AS entryDate, source_channel AS sourceChannel,
             source_module_key AS sourceModuleKey, source_module_guid AS sourceModuleGuid,
             voided_by_entry_id AS voidedByEntryId
      FROM journal_entries WHERE id = ? AND ledger_id = ?
    `).get(affectedJournalId, Number(resolvedLedger.id));

    if (
      !correctedJournal ||
      correctedJournal.sourceChannel !== 'SUBLEDGER_API' ||
      correctedJournal.sourceModuleKey !== 'entry.stock' ||
      String(correctedJournal.sourceModuleGuid || '') !== cleanModuleGuid ||
      !affectedJournal ||
      affectedJournal.sourceChannel !== 'SUBLEDGER_API' ||
      affectedJournal.sourceModuleKey !== 'entry.stock' ||
      String(affectedJournal.sourceModuleGuid || '') !== cleanModuleGuid
    ) {
      throw new LedgerError(
        'Original Books journals must belong to this exact Stock module instance via SUBLEDGER_API.',
        409,
        'STOCK_COST_REVALUATION_JOURNAL_INVALID',
        { nonRetryable: true }
      );
    }

    const priorReversal = db.prepare(`
      SELECT id FROM stock_inventory_event_reversals
      WHERE entity_id = ? AND ledger_id = ? AND original_event_id = ?
    `).get(String(entityId), Number(resolvedLedger.id), affectedEventId);
    if (affectedJournal.voidedByEntryId !== null || priorReversal) {
      throw new LedgerError(
        'An already-reversed or voided downstream Stock issue cannot be cost-revalued.',
        409,
        'STOCK_COST_REVALUATION_ISSUE_REVERSED',
        { nonRetryable: true }
      );
    }

    const cleanEffectiveDate = validateDate(effectiveDate).slice(0, 10);
    if (cleanEffectiveDate < String(affectedJournal.entryDate || '').slice(0, 10)) {
      throw new LedgerError(
        'Cost-revaluation effectiveDate cannot precede the affected issue journal date.',
        409,
        'STOCK_COST_REVALUATION_DATE_INVALID',
        { nonRetryable: true }
      );
    }

    const existingReval = db.prepare(`
      SELECT id FROM stock_inventory_cost_revaluations
      WHERE entity_id = ? AND ledger_id = ? AND correction_id = ? AND replay_id = ? AND affected_issue_movement_id = ?
    `).get(String(entityId), Number(resolvedLedger.id), correctionId, replayId, affectedIssueMovementId);
    if (existingReval) {
      throw new LedgerError(
        'This Stock cost-revaluation compensation has already been posted.',
        409,
        'STOCK_COST_REVALUATION_ALREADY_POSTED',
        { existingId: Number(existingReval.id), nonRetryable: true }
      );
    }

    const originalLines = db.prepare(`
      SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents,
             a.type AS accountType
      FROM journal_lines jl
      JOIN accounts a ON a.id = jl.account_id
      WHERE jl.entry_id = ?
      ORDER BY jl.id ASC
    `).all(affectedJournalId);

    const inventoryAssetLine = originalLines.find((l) => l.accountType === 'asset' && Number(l.creditCents) > 0)
      || originalLines.find((l) => l.accountType === 'asset' && Number(l.debitCents) > 0);
    const cogsExpenseLine = originalLines.find((l) => l.accountType === 'expense' && Number(l.debitCents) > 0)
      || originalLines.find((l) => l.accountType === 'expense' && Number(l.creditCents) > 0);

    if (!inventoryAssetLine || !cogsExpenseLine) {
      throw new LedgerError(
        'Affected Stock issue journal lacks identifiable Inventory Asset and COGS Expense lines for compensation.',
        409,
        'STOCK_COST_REVALUATION_ACCOUNTS_UNRESOLVED',
        { nonRetryable: true }
      );
    }

    const trustedPostedCostCents = Number(inventoryAssetLine.creditCents || inventoryAssetLine.debitCents);
    if (trustedPostedCostCents !== recordedCostCents) {
      throw new LedgerError(
        `Supplied recordedCostCents (${recordedCostCents}) does not match authoritative Books posted cost (${trustedPostedCostCents}).`,
        409,
        'STOCK_COST_REVALUATION_RECORDED_COST_MISMATCH',
        { recordedCostCents, trustedPostedCostCents, nonRetryable: true }
      );
    }

    const absDelta = Math.abs(costDeltaCents);
    const amountDec = formatCentsToDecimal(absDelta);
    const lines = costDeltaCents > 0
      ? [
          { accountId: Number(cogsExpenseLine.accountId), debit: amountDec, credit: '0', memo: `Stock ${costingMethod} revaluation increase (correction #${correctionId}, issue #${affectedIssueMovementId})` },
          { accountId: Number(inventoryAssetLine.accountId), debit: '0', credit: amountDec, memo: `Stock ${costingMethod} revaluation increase (correction #${correctionId}, issue #${affectedIssueMovementId})` },
        ]
      : [
          { accountId: Number(inventoryAssetLine.accountId), debit: amountDec, credit: '0', memo: `Stock ${costingMethod} revaluation decrease (correction #${correctionId}, issue #${affectedIssueMovementId})` },
          { accountId: Number(cogsExpenseLine.accountId), debit: '0', credit: amountDec, memo: `Stock ${costingMethod} revaluation decrease (correction #${correctionId}, issue #${affectedIssueMovementId})` },
        ];

    return {
      sourceModuleGuid: cleanModuleGuid,
      correctionId,
      replayId,
      itemId,
      correctedMovementId,
      affectedIssueMovementId,
      correctedEventId,
      correctedJournalId,
      affectedEventId,
      affectedJournalId,
      costingMethod,
      recordedCostCents,
      recalculatedCostCents,
      costDeltaCents,
      lines,
    };
  }

  function buildTreasuryArReceiptSettlement({ resolvedLedger, sourceModuleGuid, entityId, payload = {} } = {}) {
    const sourceEventId = Number(payload.sourceArReceiptEventId);
    const treasuryTransactionId = Number(payload.treasuryTransactionId || payload.transactionId);
    const treasuryAccountId = Number(payload.treasuryAccountId);
    const statementImportId = Number(payload.statementImportId);
    const statementFileSha256 = String(payload.statementFileSha256 || '').trim().toLowerCase();
    const statementLineId = Number(payload.statementLineId);
    const bankGlAccountId = Number(payload.bankGlAccountId);
    const amountCents = Number(payload.amountCents);
    const currency = String(payload.currency || '').trim().toUpperCase();
    const requiredIds = [sourceEventId, treasuryTransactionId, treasuryAccountId, statementImportId, statementLineId, bankGlAccountId];
    if (!sourceModuleGuid || requiredIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
        !/^[a-f0-9]{64}$/.test(statementFileSha256) || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new LedgerError('Treasury AR settlement requires a verified module instance, source receipt event, statement provenance, bank account and positive integer-cent amount.', 400, 'TREASURY_AR_SETTLEMENT_PAYLOAD_INVALID', { nonRetryable: true });
    }
    if (!currency || currency !== String(resolvedLedger.currency || '').toUpperCase()) {
      throw new LedgerError('Treasury AR settlement currency must equal the Books ledger functional currency.', 422, 'TREASURY_AR_SETTLEMENT_CURRENCY_MISMATCH', { expectedCurrency: resolvedLedger.currency, actualCurrency: currency, nonRetryable: true });
    }

    const sourceEvent = db.prepare("SELECT id, event_type AS eventType, source_system AS sourceSystem, entity_id AS entityId, ledger_id AS ledgerId, journal_entry_id AS journalEntryId FROM ledger_events_inbox WHERE id = ?").get(sourceEventId);
    if (!sourceEvent || sourceEvent.eventType !== 'AR_CASH_RECEIVED' || sourceEvent.sourceSystem !== 'entry.books.ar' ||
        sourceEvent.entityId !== String(entityId) || Number(sourceEvent.ledgerId) !== Number(resolvedLedger.id)) {
      throw new LedgerError('Referenced AR receipt event does not exist in this entity and ledger or is not a posted AR_CASH_RECEIVED event.', 409, 'AR_RECEIPT_SOURCE_EVENT_INVALID', { sourceArReceiptEventId: sourceEventId, nonRetryable: true });
    }

    const sourceJournal = db.prepare('SELECT source_module_key AS sourceModuleKey, source_module_guid AS sourceModuleGuid, voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ? AND ledger_id = ?').get(Number(sourceEvent.journalEntryId), Number(resolvedLedger.id));
    if (!sourceJournal || sourceJournal.sourceModuleKey !== 'entry.books.ar' || sourceJournal.voidedByEntryId) {
      throw new LedgerError('Source AR receipt journal is missing its Receivables producer provenance.', 409, 'AR_RECEIPT_SOURCE_JOURNAL_INVALID', { sourceArReceiptEventId: sourceEventId, nonRetryable: true });
    }

    const receiptLines = db.prepare('SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents, a.code, a.name, a.type, a.is_active AS isActive, a.is_contra AS isContra, a.is_control_account AS isControlAccount, a.owner_module_key AS ownerModuleKey, a.owner_module_guid AS ownerModuleGuid FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = ? ORDER BY jl.id ASC').all(Number(sourceEvent.journalEntryId));
    const clearingLine = receiptLines.find((line) => Number(line.debitCents) > 0 && Number(line.creditCents) === 0 &&
      line.type === 'asset' && Boolean(line.isActive) && !Boolean(line.isContra) && Boolean(line.isControlAccount) &&
      line.ownerModuleKey === 'entry.books.ar' && /ar cash clearing|unapplied cash clearing|undeposited funds/i.test(line.code + ' ' + line.name));
    const unappliedLine = receiptLines.find((line) => Number(line.creditCents) > 0 && Number(line.debitCents) === 0 &&
      line.type === 'liability' && Boolean(line.isActive) && !Boolean(line.isContra) && Boolean(line.isControlAccount) &&
      line.ownerModuleKey === 'entry.books.ar' && /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(line.code + ' ' + line.name));
    if (receiptLines.length !== 2 || !clearingLine || !unappliedLine ||
        Number(clearingLine.debitCents) !== Number(unappliedLine.creditCents) ||
        Number(clearingLine.debitCents) !== amountCents ||
        (clearingLine.ownerModuleGuid && String(clearingLine.ownerModuleGuid) !== String(sourceJournal.sourceModuleGuid || '')) ||
        (unappliedLine.ownerModuleGuid && String(unappliedLine.ownerModuleGuid) !== String(sourceJournal.sourceModuleGuid || ''))) {
      throw new LedgerError('Source AR receipt journal does not contain the exact AR-owned cash-clearing debit and unapplied-cash credit required for settlement.', 409, 'AR_RECEIPT_SOURCE_JOURNAL_INVALID', { sourceArReceiptEventId: sourceEventId, nonRetryable: true });
    }

    const bankAccount = ledger.listAccounts(resolvedLedger.id).find((account) => Number(account.id) === bankGlAccountId);
    if (!bankAccount || !bankAccount.isActive || !bankAccount.isControlAccount || bankAccount.type !== 'asset' ||
        bankAccount.isContra || bankAccount.ownerModuleKey !== 'entry.treasury' ||
        !/cash|bank|treasury|offset/i.test(bankAccount.code + ' ' + bankAccount.name) ||
        (bankAccount.ownerModuleGuid && String(bankAccount.ownerModuleGuid) !== String(sourceModuleGuid))) {
      throw new LedgerError('Treasury bank GL account must be an active Treasury-owned cash/bank asset control account for the signed Treasury module instance.', 403, 'TREASURY_BANK_CONTROL_ACCOUNT_INVALID', { bankGlAccountId, nonRetryable: true });
    }

    const prior = db.prepare('SELECT id FROM treasury_ar_receipt_settlements WHERE entity_id = ? AND ledger_id = ? AND (source_ar_receipt_event_id = ? OR (treasury_module_guid = ? AND treasury_transaction_id = ?) OR (treasury_module_guid = ? AND statement_line_id = ?))').get(
      String(entityId), Number(resolvedLedger.id), sourceEventId, String(sourceModuleGuid), treasuryTransactionId, String(sourceModuleGuid), statementLineId
    );
    if (prior) {
      throw new LedgerError('AR receipt, Treasury transaction or statement line has already been used by a settlement.', 409, 'TREASURY_AR_SETTLEMENT_ALREADY_EXISTS', { settlementId: Number(prior.id), nonRetryable: true });
    }

    return {
      amountCents,
      sourceArReceiptEventId: sourceEventId,
      treasuryTransactionId,
      treasuryAccountId,
      statementImportId,
      statementFileSha256,
      statementLineId,
      bankGlAccountId,
      currency,
      arCashClearingAccountId: Number(clearingLine.accountId),
      arModuleGuid: sourceJournal.sourceModuleGuid || null,
      lines: [
        { accountId: bankGlAccountId, debit: formatCentsToDecimal(amountCents), credit: '0' },
        { accountId: Number(clearingLine.accountId), debit: '0', credit: formatCentsToDecimal(amountCents) },
      ],
      settlementContract: {
        kind: 'AR_RECEIPT_BANK_SETTLEMENT',
        bankAccountId: bankGlAccountId,
        arCashClearingAccountId: Number(clearingLine.accountId),
        arModuleGuid: sourceJournal.sourceModuleGuid || null,
      },
    };
  }

  function isPositiveInt(val) {
    return Number.isSafeInteger(Number(val)) && Number(val) > 0;
  }

  function isSha256Hex(val) {
    return /^[a-f0-9]{64}$/.test(String(val || '').trim().toLowerCase());
  }

  function isIsoDateOnly(val) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(val || '').trim());
  }

  function resolveReturnPostingDate(ledgerId, bankValueDate) {
    const cleanDate = String(bankValueDate || '').trim();
    const lockedPeriod = db.prepare(
      "SELECT id, start_date AS startDate, end_date AS endDate, status FROM fiscal_periods WHERE ledger_id = ? AND start_date <= ? AND end_date >= ? AND status != 'open' LIMIT 1"
    ).get(Number(ledgerId), cleanDate, cleanDate);
    if (!lockedPeriod) {
      return cleanDate;
    }
    const today = utcNowIso().slice(0, 10);
    const todayOpen = db.prepare(
      "SELECT id FROM fiscal_periods WHERE ledger_id = ? AND start_date <= ? AND end_date >= ? AND status = 'open' LIMIT 1"
    ).get(Number(ledgerId), today, today);
    if (todayOpen) {
      return today;
    }
    const nextOpen = db.prepare(
      "SELECT start_date AS startDate FROM fiscal_periods WHERE ledger_id = ? AND status = 'open' AND end_date >= ? ORDER BY start_date ASC LIMIT 1"
    ).get(Number(ledgerId), lockedPeriod.endDate);
    if (nextOpen?.startDate) {
      return String(nextOpen.startDate);
    }
    const anyOpen = db.prepare(
      "SELECT start_date AS startDate FROM fiscal_periods WHERE ledger_id = ? AND status = 'open' ORDER BY start_date ASC LIMIT 1"
    ).get(Number(ledgerId));
    if (anyOpen?.startDate) {
      return String(anyOpen.startDate);
    }
    throw new LedgerError(
      `Bank return value date ${cleanDate} falls in a closed accounting period and no eligible open period exists in ledger ${ledgerId}.`,
      409,
      'TREASURY_AP_RETURN_NO_OPEN_PERIOD',
      { ledgerId: Number(ledgerId), bankValueDate: cleanDate, nonRetryable: false }
    );
  }

  function buildTreasuryProviderPaymentPosting({
    resolvedLedger,
    sourceModuleGuid,
    entityId,
    matchedRule,
    payload = {},
  } = {}) {
    const code = 'TREASURY_PROVIDER_PAYMENT_PAYLOAD_INVALID';
    const requiredPositiveIds = [
      'paymentId', 'sourceAccountId', 'bankGlAccountId', 'transactionId',
      'statementImportId', 'statementLineId', 'lineNumber',
    ];
    if (Number(payload.contractVersion) !== 1) {
      throw new LedgerError('TREASURY_PROVIDER_PAYMENT_POSTED requires contractVersion = 1.', 400, code, { nonRetryable: true });
    }
    for (const field of requiredPositiveIds) {
      if (!isPositiveInt(payload[field])) {
        throw new LedgerError(`TREASURY_PROVIDER_PAYMENT_POSTED requires a positive integer ${field}.`, 400, code, { field, nonRetryable: true });
      }
    }
    const amountCents = Number(payload.amountCents);
    const signedAmountCents = Number(payload.signedAmountCents);
    const currency = String(payload.currency || '').trim().toUpperCase();
    const sourceFormat = String(payload.sourceFormat || '').trim().toUpperCase();
    const parserVersion = String(payload.parserVersion || '').trim();
    const externalReference = String(payload.externalReference || '').trim();
    const counterpartyName = String(payload.counterpartyName || '').trim();
    const statementFileSha256 = String(payload.statementFileSha256 || '').trim().toLowerCase();
    const parsedRecordSha256 = String(payload.parsedRecordSha256 || '').trim().toLowerCase();
    const valueDate = String(payload.valueDate || '').trim();
    const postedDate = String(payload.postedDate || '').trim();
    if (
      !Number.isSafeInteger(amountCents) || amountCents <= 0 ||
      !Number.isSafeInteger(signedAmountCents) || signedAmountCents !== -amountCents ||
      !/^[A-Z]{3}$/.test(currency) ||
      sourceFormat !== 'CSV' ||
      !parserVersion || !externalReference || !counterpartyName ||
      !isSha256Hex(statementFileSha256) || !isSha256Hex(parsedRecordSha256) ||
      !isIsoDateOnly(valueDate) || !isIsoDateOnly(postedDate)
    ) {
      throw new LedgerError(
        'TREASURY_PROVIDER_PAYMENT_POSTED requires complete matched statement evidence, a negative signed amount and a positive matching payment amount in ledger currency.',
        422,
        code,
        { nonRetryable: true }
      );
    }
    if (String(resolvedLedger.currency || '').trim().toUpperCase() !== currency) {
      throw new LedgerError('Provider payment currency must equal the Books ledger functional currency.', 422, 'TREASURY_PROVIDER_PAYMENT_CURRENCY_MISMATCH', { nonRetryable: true });
    }
    if (!matchedRule) {
      throw new LedgerError(
        'TREASURY_PROVIDER_PAYMENT_POSTED requires an explicit Books posting rule for its debit account.',
        422,
        'TREASURY_PROVIDER_PAYMENT_POSTING_RULE_REQUIRED',
        { moduleKey: 'entry.treasury', eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED', nonRetryable: true }
      );
    }
    if (
      String(matchedRule.taxTreatment || 'NONE').toUpperCase() !== 'NONE' ||
      Number(matchedRule.taxRateBps || 0) !== 0 ||
      matchedRule.taxAccountId
    ) {
      throw new LedgerError('TREASURY_PROVIDER_PAYMENT_POSTED posting rule must be a zero-tax NONE rule.', 422, 'TREASURY_PROVIDER_PAYMENT_TAX_RULE_INVALID', { postingRuleId: matchedRule.id, nonRetryable: true });
    }

    const ledgerId = Number(resolvedLedger.id);
    const accounts = ledger.listAccounts(ledgerId);
    const byId = (id) => accounts.find((account) => Number(account.id) === Number(id));
    const debitAccount = byId(matchedRule.debitAccountId);
    const bankAccount = byId(matchedRule.creditAccountId);
    if (!debitAccount || !debitAccount.isActive || debitAccount.isContra ||
        !['asset', 'expense', 'liability'].includes(debitAccount.type)) {
      throw new LedgerError(
        'Provider payment posting rule debit side must be an active, non-contra asset, expense or liability account.',
        422,
        'TREASURY_PROVIDER_PAYMENT_DEBIT_ACCOUNT_INVALID',
        { postingRuleId: matchedRule.id, accountId: Number(matchedRule.debitAccountId), nonRetryable: true }
      );
    }
    const debitIsControl = Boolean(debitAccount.isControlAccount);
    if (debitIsControl) {
      const debitRole = resolveCanonicalTieOutRole(db, ledgerId, debitAccount.id);
      const inferredRole = inferControlAccountRole(debitAccount);
      const name = `${debitAccount.code} ${debitAccount.name}`;
      const approvedPayrollClearing =
        normalizeOwnerModuleKey(debitAccount.ownerModuleKey) === 'entry.pay' &&
        (debitRole === 'PAYROLL_CLEARING' || inferredRole === 'NOVATED_PRETAX_DEDUCTION_LIABILITY' ||
          /novated.*(pre.?tax|post.?tax|deduction).*clearing|payroll\s+clearing/i.test(name));
      if (!approvedPayrollClearing) {
        throw new LedgerError(
          'Provider payment control-account debit must be an approved Payroll novated-clearing liability account.',
          403,
          'TREASURY_PROVIDER_PAYMENT_DEBIT_OWNERSHIP_INVALID',
          { postingRuleId: matchedRule.id, accountId: Number(debitAccount.id), nonRetryable: true }
        );
      }
    }
    const bankRole = resolveCanonicalTieOutRole(db, ledgerId, bankAccount?.id);
    if (!bankAccount || !bankAccount.isActive || bankAccount.isContra ||
        bankAccount.type !== 'asset' || !bankAccount.isControlAccount ||
        normalizeOwnerModuleKey(bankAccount.ownerModuleKey) !== 'entry.treasury' ||
        Number(bankAccount.id) !== Number(payload.bankGlAccountId) ||
        !/cash|bank|treasury|offset/i.test(`${bankAccount.code} ${bankAccount.name}`) ||
        (bankAccount.ownerModuleGuid && String(bankAccount.ownerModuleGuid) !== String(sourceModuleGuid)) ||
        (bankRole && bankRole !== 'TREASURY_CASH')) {
      throw new LedgerError(
        'Provider payment posting rule credit side must be the active Treasury-owned bank control account mapped by bankGlAccountId.',
        403,
        'TREASURY_PROVIDER_PAYMENT_BANK_ACCOUNT_INVALID',
        { postingRuleId: matchedRule.id, accountId: matchedRule.creditAccountId, bankGlAccountId: Number(payload.bankGlAccountId), nonRetryable: true }
      );
    }

    const prior = db.prepare(
      `SELECT id FROM treasury_provider_payment_postings
       WHERE entity_id = ? AND ledger_id = ? AND treasury_module_guid = ? AND
             (payment_id = ? OR transaction_id = ? OR (statement_import_id = ? AND statement_line_id = ?))`
    ).get(
      String(entityId), ledgerId, String(sourceModuleGuid),
      Number(payload.paymentId), Number(payload.transactionId),
      Number(payload.statementImportId), Number(payload.statementLineId)
    );
    if (prior) {
      throw new LedgerError(
        'Provider payment, Treasury transaction or statement line has already been posted to Books.',
        409,
        'TREASURY_PROVIDER_PAYMENT_ALREADY_POSTED',
        { postingId: Number(prior.id), nonRetryable: true }
      );
    }

    return {
      paymentId: Number(payload.paymentId),
      sourceAccountId: Number(payload.sourceAccountId),
      bankGlAccountId: Number(payload.bankGlAccountId),
      debitAccountId: Number(debitAccount.id),
      transactionId: Number(payload.transactionId),
      statementImportId: Number(payload.statementImportId),
      statementFileSha256,
      sourceFormat,
      parserVersion,
      statementLineId: Number(payload.statementLineId),
      lineNumber: Number(payload.lineNumber),
      parsedRecordSha256,
      externalReference,
      amountCents,
      currency,
      valueDate,
      postedDate,
      lines: [
        { accountId: Number(debitAccount.id), debit: formatCentsToDecimal(amountCents), credit: '0' },
        { accountId: Number(bankAccount.id), debit: '0', credit: formatCentsToDecimal(amountCents) },
      ],
      settlementContract: {
        kind: 'TREASURY_PROVIDER_PAYMENT_SETTLEMENT',
        ledgerId,
        bankAccountId: Number(bankAccount.id),
        debitAccountId: Number(debitAccount.id),
        payrollModuleGuid: debitIsControl ? (debitAccount.ownerModuleGuid || null) : null,
        amountCents,
      },
    };
  }

  function buildTreasuryApPaymentSettlement({ resolvedLedger, sourceModuleGuid, entityId, payload = {} } = {}) {
    if (Number(payload.contractVersion) !== 1) {
      throw new LedgerError('TREASURY_AP_PAYMENT_SETTLED requires contractVersion = 1.', 400, 'TREASURY_AP_SETTLEMENT_CONTRACT_VERSION_INVALID', { nonRetryable: true });
    }
    const payables = payload.payables || {};
    const booksInvoice = payload.booksInvoice || {};
    const treasuryPayment = payload.treasuryPayment || {};
    const treasuryTx = payload.treasuryTransaction || {};
    const evidence = payload.statementEvidence || {};

    const paymentBatchId = Number(payables.paymentBatchId);
    const paymentItemId = Number(payables.paymentItemId);
    const invoiceId = Number(payables.invoiceId);
    const supplierId = Number(payables.supplierId);
    const paymentItemIdempotencyKey = String(payables.paymentItemIdempotencyKey || '').trim();
    const handoffEventId = String(payables.handoffEventId || '').trim();
    const handoffPayloadSha256 = String(payables.handoffPayloadSha256 || '').trim().toLowerCase();

    const sourceInvoiceEventId = Number(booksInvoice.ledgerEventId);
    const sourceInvoiceJournalEntryId = Number(booksInvoice.journalEntryId);
    const invoiceAmountCents = Number(booksInvoice.amountCents);
    const invoiceCurrency = String(booksInvoice.currency || '').trim().toUpperCase();

    const treasuryPaymentId = Number(treasuryPayment.paymentId);
    const treasuryAccountId = Number(treasuryPayment.treasuryAccountId);
    const executionReference = String(treasuryPayment.executionReference || '').trim();
    const executionRecordedAt = String(treasuryPayment.executionRecordedAt || '').trim();

    const treasuryTransactionId = Number(treasuryTx.transactionId);
    const txAmountCents = Number(treasuryTx.amountCents);
    const txCurrency = String(treasuryTx.currency || '').trim().toUpperCase();
    const txValueDate = String(treasuryTx.valueDate || '').trim();

    const statementImportId = Number(evidence.statementImportId);
    const statementFileSha256 = String(evidence.statementFileSha256 || '').trim().toLowerCase();
    const sourceFormat = String(evidence.sourceFormat || 'CSV').trim().toUpperCase();
    const parserVersion = String(evidence.parserVersion || '').trim();
    const statementLineId = Number(evidence.statementLineId);
    const lineNumber = Number(evidence.lineNumber);
    const parsedRecordSha256 = String(evidence.parsedRecordSha256 || '').trim().toLowerCase();
    const signedAmountCents = Number(evidence.signedAmountCents);
    const evidenceCurrency = String(evidence.currency || '').trim().toUpperCase();
    const evidenceValueDate = String(evidence.valueDate || '').trim();

    const bankGlAccountId = Number(payload.bankGlAccountId);

    const requiredPositiveIds = [
      paymentBatchId, paymentItemId, invoiceId, supplierId,
      sourceInvoiceEventId, sourceInvoiceJournalEntryId, invoiceAmountCents,
      treasuryPaymentId, treasuryAccountId,
      treasuryTransactionId, txAmountCents,
      statementImportId, statementLineId, lineNumber,
      bankGlAccountId,
    ];
    if (
      !sourceModuleGuid ||
      requiredPositiveIds.some((v) => !isPositiveInt(v)) ||
      !paymentItemIdempotencyKey || !handoffEventId || !executionReference || !executionRecordedAt || !parserVersion ||
      !isSha256Hex(handoffPayloadSha256) || !isSha256Hex(statementFileSha256) || !isSha256Hex(parsedRecordSha256) ||
      !Number.isSafeInteger(signedAmountCents) || signedAmountCents >= 0 ||
      !isIsoDateOnly(txValueDate) || !isIsoDateOnly(evidenceValueDate)
    ) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_SETTLED requires complete Payables, Books invoice, Treasury payment, outgoing transaction and negative statement-line evidence.',
        400,
        'TREASURY_AP_SETTLEMENT_PAYLOAD_INVALID',
        { nonRetryable: true }
      );
    }

    if (sourceInvoiceEventId === sourceInvoiceJournalEntryId && !db.prepare('SELECT id FROM payables_invoice_provenance WHERE entity_id = ? AND ledger_id = ? AND source_event_id = ? AND journal_entry_id = ?').get(String(entityId), Number(resolvedLedger.id), sourceInvoiceEventId, sourceInvoiceJournalEntryId)) {
      throw new LedgerError('Books invoice ledgerEventId and journalEntryId do not match a posted invoice provenance record.', 409, 'AP_INVOICE_PROVENANCE_INVALID', { nonRetryable: true });
    }

    const ledgerCurrency = String(resolvedLedger.currency || '').toUpperCase();
    if (invoiceCurrency !== ledgerCurrency || txCurrency !== ledgerCurrency || evidenceCurrency !== ledgerCurrency) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_SETTLED currency must equal the Books ledger functional currency across invoice, transaction and statement evidence.',
        422,
        'TREASURY_AP_SETTLEMENT_CURRENCY_MISMATCH',
        { expectedCurrency: ledgerCurrency, invoiceCurrency, txCurrency, evidenceCurrency, nonRetryable: true }
      );
    }

    if (invoiceAmountCents !== txAmountCents || Math.abs(signedAmountCents) !== invoiceAmountCents) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_SETTLED requires exact full-gross integer-cent equality across invoice, Treasury payment transaction and outgoing bank statement line.',
        422,
        'TREASURY_AP_SETTLEMENT_AMOUNT_MISMATCH',
        { invoiceAmountCents, txAmountCents, signedAmountCents, nonRetryable: true }
      );
    }

    if (txValueDate !== evidenceValueDate) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_SETTLED valueDate must match between Treasury transaction and bank statement line.',
        422,
        'TREASURY_AP_SETTLEMENT_VALUE_DATE_MISMATCH',
        { txValueDate, evidenceValueDate, nonRetryable: true }
      );
    }

    const provenance = db.prepare(
      `SELECT id, entity_id AS entityId, ledger_id AS ledgerId, source_module_guid AS sourceModuleGuid,
              invoice_id AS invoiceId, supplier_id AS supplierId, source_event_id AS sourceEventId,
              journal_entry_id AS journalEntryId, ap_control_account_id AS apControlAccountId,
              amount_cents AS amountCents, currency
       FROM payables_invoice_provenance
       WHERE entity_id = ? AND ledger_id = ? AND source_event_id = ?`
    ).get(String(entityId), Number(resolvedLedger.id), sourceInvoiceEventId);

    if (
      !provenance ||
      Number(provenance.journalEntryId) !== sourceInvoiceJournalEntryId ||
      Number(provenance.invoiceId) !== invoiceId ||
      Number(provenance.supplierId) !== supplierId ||
      Number(provenance.amountCents) !== invoiceAmountCents ||
      String(provenance.currency || '').toUpperCase() !== ledgerCurrency ||
      !String(provenance.sourceModuleGuid || '').trim()
    ) {
      throw new LedgerError(
        'Referenced Payables invoice provenance does not match an authoritative posted PAYABLES_INVOICE_POSTED record in this entity and ledger.',
        409,
        'AP_INVOICE_PROVENANCE_INVALID',
        { sourceInvoiceEventId, sourceInvoiceJournalEntryId, invoiceId, supplierId, nonRetryable: true }
      );
    }

    const sourceJournal = db.prepare(
      'SELECT id, source_module_key AS sourceModuleKey, source_module_guid AS sourceModuleGuid, voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ? AND ledger_id = ?'
    ).get(sourceInvoiceJournalEntryId, Number(resolvedLedger.id));
    if (
      !sourceJournal ||
      sourceJournal.sourceModuleKey !== 'entry.books.ap' ||
      String(sourceJournal.sourceModuleGuid || '') !== String(provenance.sourceModuleGuid) ||
      sourceJournal.voidedByEntryId
    ) {
      throw new LedgerError(
        'Source Payables invoice journal is missing provenance or has been voided.',
        409,
        'AP_INVOICE_SOURCE_JOURNAL_INVALID',
        { sourceInvoiceJournalEntryId, nonRetryable: true }
      );
    }

    const apCreditLine = db.prepare(
      'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? AND account_id = ?'
    ).get(sourceInvoiceJournalEntryId, Number(provenance.apControlAccountId));
    if (!apCreditLine || Number(apCreditLine.creditCents) !== invoiceAmountCents || Number(apCreditLine.debitCents) !== 0) {
      throw new LedgerError(
        'Source Payables invoice journal does not contain the exact AP control-account credit matching the settlement amount.',
        409,
        'AP_INVOICE_SOURCE_JOURNAL_INVALID',
        { sourceInvoiceJournalEntryId, apControlAccountId: Number(provenance.apControlAccountId), nonRetryable: true }
      );
    }

    const accounts = ledger.listAccounts(resolvedLedger.id);
    const apAccount = accounts.find((a) => Number(a.id) === Number(provenance.apControlAccountId));
    const apRole = apAccount ? resolveCanonicalTieOutRole(db, resolvedLedger.id, apAccount.id) : null;
    if (
      !apAccount || !apAccount.isActive || !apAccount.isControlAccount ||
      apAccount.type !== 'liability' || apAccount.isContra ||
      apAccount.ownerModuleKey !== 'entry.books.ap' ||
      !apAccount.ownerModuleGuid || String(apAccount.ownerModuleGuid) !== String(provenance.sourceModuleGuid) ||
      apRole !== 'ACCOUNTS_PAYABLE'
    ) {
      throw new LedgerError(
        'Accounts Payable control account must be an active Payables-owned liability control account with canonical role books.ap.accounts_payable_control and matching module GUID.',
        403,
        'AP_CONTROL_ACCOUNT_INVALID',
        { apControlAccountId: Number(provenance.apControlAccountId), nonRetryable: true }
      );
    }

    const bankAccount = accounts.find((a) => Number(a.id) === bankGlAccountId);
    const bankRole = bankAccount ? resolveCanonicalTieOutRole(db, resolvedLedger.id, bankAccount.id) : null;
    if (
      !bankAccount || !bankAccount.isActive || !bankAccount.isControlAccount ||
      bankAccount.type !== 'asset' || bankAccount.isContra ||
      bankAccount.ownerModuleKey !== 'entry.treasury' ||
      !bankAccount.ownerModuleGuid || String(bankAccount.ownerModuleGuid) !== String(sourceModuleGuid) ||
      bankRole !== 'TREASURY_CASH'
    ) {
      throw new LedgerError(
        'Treasury bank GL account must be an active Treasury-owned asset control account with canonical role treasury.cash_at_bank_control and matching module GUID.',
        403,
        'TREASURY_BANK_CONTROL_ACCOUNT_INVALID',
        { bankGlAccountId, nonRetryable: true }
      );
    }

    const prior = db.prepare(
      `SELECT id FROM treasury_ap_payment_settlements
       WHERE entity_id = ? AND ledger_id = ? AND (
         payables_payment_item_id = ?
         OR (treasury_module_guid = ? AND treasury_payment_id = ?)
         OR (treasury_module_guid = ? AND treasury_transaction_id = ?)
         OR (treasury_module_guid = ? AND statement_import_id = ? AND statement_line_id = ?)
       )`
    ).get(
      String(entityId), Number(resolvedLedger.id),
      paymentItemId,
      String(sourceModuleGuid), treasuryPaymentId,
      String(sourceModuleGuid), treasuryTransactionId,
      String(sourceModuleGuid), statementImportId, statementLineId
    );
    if (prior) {
      throw new LedgerError(
        'Payables payment item, Treasury payment, outgoing transaction or statement line has already been settled.',
        409,
        'TREASURY_AP_SETTLEMENT_ALREADY_EXISTS',
        { settlementRegisterId: Number(prior.id), nonRetryable: true }
      );
    }

    return {
      paymentBatchId,
      paymentItemId,
      invoiceId,
      supplierId,
      paymentItemIdempotencyKey,
      handoffEventId,
      handoffPayloadSha256,
      sourceInvoiceEventId,
      sourceInvoiceJournalEntryId,
      payablesModuleGuid: String(provenance.sourceModuleGuid),
      apControlAccountId: Number(provenance.apControlAccountId),
      treasuryPaymentId,
      treasuryAccountId,
      executionReference,
      executionRecordedAt,
      treasuryTransactionId,
      statementImportId,
      statementFileSha256,
      sourceFormat,
      parserVersion,
      statementLineId,
      lineNumber,
      parsedRecordSha256,
      bankGlAccountId,
      amountCents: invoiceAmountCents,
      currency: ledgerCurrency,
      valueDate: evidenceValueDate,
      lines: [
        { accountId: Number(provenance.apControlAccountId), debit: formatCentsToDecimal(invoiceAmountCents), credit: '0' },
        { accountId: bankGlAccountId, debit: '0', credit: formatCentsToDecimal(invoiceAmountCents) },
      ],
      settlementContract: {
        kind: 'TREASURY_AP_PAYMENT_SETTLEMENT',
        ledgerId: Number(resolvedLedger.id),
        apControlAccountId: Number(provenance.apControlAccountId),
        apModuleGuid: String(provenance.sourceModuleGuid),
        bankAccountId: bankGlAccountId,
        amountCents: invoiceAmountCents,
      },
    };
  }

  function buildTreasuryApPaymentReturn({ resolvedLedger, sourceModuleGuid, entityId, payload = {} } = {}) {
    if (Number(payload.contractVersion) !== 1) {
      throw new LedgerError('TREASURY_AP_PAYMENT_RETURNED requires contractVersion = 1.', 400, 'TREASURY_AP_RETURN_CONTRACT_VERSION_INVALID', { nonRetryable: true });
    }
    const orig = payload.originalSettlement || {};
    const ret = payload.returnEvidence || {};

    const originalTreasuryEventId = String(orig.treasuryEventId || '').trim();
    const booksSettlementRegisterId = Number(orig.booksSettlementRegisterId);
    const booksLedgerEventId = Number(orig.booksLedgerEventId);
    const booksJournalEntryId = Number(orig.booksJournalEntryId);
    const payablesPaymentBatchId = Number(orig.payablesPaymentBatchId);
    const payablesPaymentItemId = Number(orig.payablesPaymentItemId);
    const invoiceId = Number(orig.invoiceId);
    const supplierId = Number(orig.supplierId);
    const treasuryPaymentId = Number(orig.treasuryPaymentId);
    const outgoingTreasuryTransactionId = Number(orig.outgoingTreasuryTransactionId);
    const outgoingStatementImportId = Number(orig.outgoingStatementImportId);
    const outgoingStatementLineId = Number(orig.outgoingStatementLineId);

    const treasuryReturnTransactionId = Number(ret.treasuryReturnTransactionId);
    const statementImportId = Number(ret.statementImportId);
    const statementFileSha256 = String(ret.statementFileSha256 || '').trim().toLowerCase();
    const sourceFormat = String(ret.sourceFormat || 'CSV').trim().toUpperCase();
    const parserVersion = String(ret.parserVersion || '').trim();
    const statementLineId = Number(ret.statementLineId);
    const lineNumber = Number(ret.lineNumber);
    const parsedRecordSha256 = String(ret.parsedRecordSha256 || '').trim().toLowerCase();
    const signedAmountCents = Number(ret.signedAmountCents);
    const currency = String(ret.currency || '').trim().toUpperCase();
    const bankValueDate = String(ret.valueDate || '').trim();
    const matchDecisionId = String(ret.matchDecisionId || '').trim();
    const matchApprovedBy = String(ret.matchApprovedBy || '').trim();

    const requiredPositiveIds = [
      booksSettlementRegisterId, booksLedgerEventId, booksJournalEntryId,
      payablesPaymentBatchId, payablesPaymentItemId, invoiceId, supplierId,
      treasuryPaymentId, outgoingTreasuryTransactionId, outgoingStatementImportId, outgoingStatementLineId,
      treasuryReturnTransactionId, statementImportId, statementLineId, lineNumber, signedAmountCents,
    ];
    if (
      !sourceModuleGuid ||
      !originalTreasuryEventId || !parserVersion || !matchDecisionId || !matchApprovedBy ||
      requiredPositiveIds.some((v) => !isPositiveInt(v)) ||
      !isSha256Hex(statementFileSha256) || !isSha256Hex(parsedRecordSha256) ||
      !isIsoDateOnly(bankValueDate)
    ) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_RETURNED requires complete original settlement references, positive return bank credit evidence and independent match approval.',
        400,
        'TREASURY_AP_RETURN_PAYLOAD_INVALID',
        { nonRetryable: true }
      );
    }

    const originalRow = db.prepare(
      `SELECT * FROM treasury_ap_payment_settlements WHERE id = ? AND entity_id = ? AND ledger_id = ?`
    ).get(booksSettlementRegisterId, String(entityId), Number(resolvedLedger.id));

    if (
      !originalRow ||
      String(originalRow.treasury_module_guid) !== String(sourceModuleGuid) ||
      Number(originalRow.books_ledger_event_id) !== booksLedgerEventId ||
      Number(originalRow.journal_entry_id) !== booksJournalEntryId ||
      Number(originalRow.payables_payment_batch_id) !== payablesPaymentBatchId ||
      Number(originalRow.payables_payment_item_id) !== payablesPaymentItemId ||
      Number(originalRow.invoice_id) !== invoiceId ||
      Number(originalRow.supplier_id) !== supplierId ||
      Number(originalRow.treasury_payment_id) !== treasuryPaymentId ||
      Number(originalRow.treasury_transaction_id) !== outgoingTreasuryTransactionId ||
      Number(originalRow.statement_import_id) !== outgoingStatementImportId ||
      Number(originalRow.statement_line_id) !== outgoingStatementLineId
    ) {
      throw new LedgerError(
        'Original supplier-payment settlement record does not match all referenced identities in this entity and ledger.',
        409,
        'TREASURY_AP_RETURN_ORIGINAL_MISMATCH',
        { booksSettlementRegisterId, nonRetryable: true }
      );
    }

    const ledgerCurrency = String(resolvedLedger.currency || '').toUpperCase();
    if (currency !== ledgerCurrency || currency !== String(originalRow.currency || '').toUpperCase()) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_RETURNED currency must match the original settlement and ledger functional currency.',
        422,
        'TREASURY_AP_RETURN_CURRENCY_MISMATCH',
        { expectedCurrency: originalRow.currency, actualCurrency: currency, nonRetryable: true }
      );
    }

    if (signedAmountCents !== Number(originalRow.amount_cents)) {
      throw new LedgerError(
        'TREASURY_AP_PAYMENT_RETURNED v1 requires an exact full return equal to the original settled amount; partial or net-of-fee returns are held.',
        422,
        'TREASURY_AP_RETURN_AMOUNT_MISMATCH',
        { expectedAmountCents: Number(originalRow.amount_cents), actualAmountCents: signedAmountCents, nonRetryable: true }
      );
    }

    const priorReturn = db.prepare(
      `SELECT id FROM treasury_ap_payment_returns
       WHERE entity_id = ? AND ledger_id = ? AND (
         original_settlement_id = ?
         OR (treasury_module_guid = ? AND treasury_return_transaction_id = ?)
         OR (treasury_module_guid = ? AND statement_import_id = ? AND statement_line_id = ?)
       )`
    ).get(
      String(entityId), Number(resolvedLedger.id),
      booksSettlementRegisterId,
      String(sourceModuleGuid), treasuryReturnTransactionId,
      String(sourceModuleGuid), statementImportId, statementLineId
    );
    if (priorReturn) {
      throw new LedgerError(
        'Original supplier-payment settlement, return transaction or return statement line has already been returned.',
        409,
        'TREASURY_AP_RETURN_ALREADY_EXISTS',
        { returnRegisterId: Number(priorReturn.id), nonRetryable: true }
      );
    }

    const postingDate = resolveReturnPostingDate(resolvedLedger.id, bankValueDate);

    return {
      originalSettlementId: booksSettlementRegisterId,
      originalTreasuryEventId,
      originalBooksLedgerEventId: booksLedgerEventId,
      originalBooksJournalEntryId: booksJournalEntryId,
      payablesPaymentBatchId,
      payablesPaymentItemId,
      invoiceId,
      supplierId,
      treasuryReturnTransactionId,
      statementImportId,
      statementFileSha256,
      sourceFormat,
      parserVersion,
      statementLineId,
      lineNumber,
      parsedRecordSha256,
      bankGlAccountId: Number(originalRow.bank_gl_account_id),
      apControlAccountId: Number(originalRow.ap_control_account_id),
      payablesModuleGuid: String(originalRow.payables_module_guid),
      amountCents: signedAmountCents,
      currency,
      bankValueDate,
      postingDate,
      matchDecisionId,
      matchApprovedBy,
      lines: [
        { accountId: Number(originalRow.bank_gl_account_id), debit: formatCentsToDecimal(signedAmountCents), credit: '0' },
        { accountId: Number(originalRow.ap_control_account_id), debit: '0', credit: formatCentsToDecimal(signedAmountCents) },
      ],
      settlementContract: {
        kind: 'TREASURY_AP_PAYMENT_RETURN',
        ledgerId: Number(resolvedLedger.id),
        apControlAccountId: Number(originalRow.ap_control_account_id),
        apModuleGuid: String(originalRow.payables_module_guid),
        bankAccountId: Number(originalRow.bank_gl_account_id),
        amountCents: signedAmountCents,
      },
    };
  }

  function loanPostingError(message, code, details = {}) {
    return new LedgerError(message, 422, code, { ...details, nonRetryable: true });
  }

  function readLoanCents(value, label, { allowZero = true, allowNegative = false } = {}) {
    const amount = Number(value);
    if (!Number.isSafeInteger(amount)) {
      throw loanPostingError(`${label} must be an integer number of cents.`, 'LOAN_POSTING_PAYLOAD_INVALID', { field: label });
    }
    if (!allowNegative && amount < 0) {
      throw loanPostingError(`${label} must not be negative.`, 'LOAN_POSTING_PAYLOAD_INVALID', { field: label });
    }
    if (!allowZero && amount === 0) {
      throw loanPostingError(`${label} must be non-zero.`, 'LOAN_POSTING_PAYLOAD_INVALID', { field: label });
    }
    return amount;
  }

  function resolveLoanRoleAccount(ledgerId, roleId, context = {}) {
    const scopeKey = String(context.entityId || 'default').trim() || 'default';
    const asOfDate = String(context.effectiveDate || utcNowIso()).slice(0, 10);
    try {
      return resolvePostingControlAccount(db, {
        ledgerId,
        roleId,
        scopeKey,
        asOfDate,
        callerModuleKey: 'entry.loan',
      });
    } catch (err) {
      if (err instanceof ControlAccountRoleError) {
        throw new LedgerError(err.message, 422, err.code, { ...(err.details || {}), nonRetryable: true });
      }
      throw err;
    }
  }

  function buildLoanReclassificationLines(ledgerId, payload = {}, context = {}) {
    const carrying = readLoanCents(payload.totalCarryingCents, 'totalCarryingCents');
    const current = readLoanCents(payload.totalCurrentCents, 'totalCurrentCents', { allowZero: false });
    const nonCurrent = readLoanCents(payload.totalNonCurrentCents, 'totalNonCurrentCents');
    const amount = readLoanCents(payload.amountCents, 'amountCents', { allowZero: false });
    if (carrying !== current + nonCurrent) {
      throw loanPostingError('totalCarryingCents must equal totalCurrentCents plus totalNonCurrentCents.', 'LOAN_RECLASSIFICATION_TOTAL_MISMATCH', { carrying, current, nonCurrent });
    }
    if (amount !== current) {
      throw loanPostingError('amountCents must equal totalCurrentCents for a liability reclassification.', 'LOAN_RECLASSIFICATION_AMOUNT_MISMATCH', { amount, current });
    }
    const asOfDate = String(payload.asOfDate || '').slice(0, 10);
    const autoReverseDate = String(payload.autoReverseDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) || !/^\d{4}-\d{2}-\d{2}$/.test(autoReverseDate)) {
      throw loanPostingError('asOfDate and autoReverseDate must be YYYY-MM-DD dates.', 'LOAN_RECLASSIFICATION_DATE_INVALID');
    }
    if (Date.parse(autoReverseDate) <= Date.parse(asOfDate)) {
      throw loanPostingError('autoReverseDate must be after asOfDate.', 'LOAN_RECLASSIFICATION_REVERSAL_DATE_INVALID');
    }
    if (context.effectiveDate && asOfDate !== String(context.effectiveDate).slice(0, 10)) {
      throw loanPostingError('asOfDate must equal the ledger event effectiveDate.', 'LOAN_RECLASSIFICATION_EFFECTIVE_DATE_MISMATCH');
    }
    const nonCurrentAccount = resolveLoanRoleAccount(ledgerId, 'loan.borrowings_non_current', context);
    const currentAccount = resolveLoanRoleAccount(ledgerId, 'loan.borrowings_current', context);
    if (nonCurrentAccount.accountId === currentAccount.accountId) {
      throw loanPostingError('Current and non-current Loan borrowing roles must resolve to different accounts.', 'LOAN_RECLASSIFICATION_IDENTICAL_ACCOUNTS');
    }
    const amountDec = formatCentsToDecimal(current);
    return [
      { accountId: nonCurrentAccount.accountId, debit: amountDec, credit: '0' },
      { accountId: currentAccount.accountId, debit: '0', credit: amountDec },
    ];
  }

  function resolveLoanPostingAccount(ledgerId, preferredTypes, specificPattern, fallbackPattern, label) {
    const accounts = ledger.listAccounts(ledgerId).filter((a) => !a.isArchived && preferredTypes.includes(a.type));
    const specific = specificPattern
      ? accounts.find((a) => specificPattern.test(`${a.code} ${a.name}`))
      : null;
    if (specific) return specific;
    const fallback = fallbackPattern
      ? accounts.find((a) => fallbackPattern.test(`${a.code} ${a.name}`))
      : null;
    if (fallback) return fallback;
    if (accounts.length > 0) return accounts[0];
    throw loanPostingError(`No active account is available for ${label}.`, 'LOAN_POSTING_ACCOUNT_MISSING');
  }

  function buildLoanModificationLines(ledgerId, payload = {}, context = {}) {
    const version = Number(context.eventVersion || 1);
    if (version !== 2 && version !== 3) {
      throw loanPostingError('LOAN_MODIFIED_OR_EXTINGUISHED requires the explicit version 2 or version 3 business-facts contract.', 'LOAN_MODIFICATION_V2_REQUIRED');
    }
    const derecognised = readLoanCents(payload.liabilityDerecognisedCents, 'liabilityDerecognisedCents');
    const recognised = readLoanCents(payload.liabilityRecognisedCents, 'liabilityRecognisedCents');
    const settlement = readLoanCents(payload.settlementConsiderationCents, 'settlementConsiderationCents');
    const pnl = readLoanCents(payload.pnlGainLossCents, 'pnlGainLossCents', { allowNegative: true });
    const expectedPnl = derecognised - recognised - settlement;
    if (pnl !== expectedPnl) {
      throw loanPostingError('Modification facts do not reconcile to pnlGainLossCents.', 'LOAN_MODIFICATION_ACCOUNTING_MISMATCH', { expectedPnl, pnl });
    }
    if (derecognised + recognised + settlement === 0) {
      throw loanPostingError('Modification event has no accounting effect.', 'LOAN_MODIFICATION_NO_JOURNAL_IMPACT');
    }
    const currentRole = resolveLoanRoleAccount(ledgerId, 'loan.borrowings_current', context);
    const nonCurrentRole = version === 3
      ? resolveLoanRoleAccount(ledgerId, 'loan.borrowings_non_current', context)
      : null;
    if (nonCurrentRole && nonCurrentRole.accountId === currentRole.accountId) {
      throw loanPostingError('Current and non-current Loan borrowing roles must resolve to different accounts.', 'LOAN_MODIFICATION_IDENTICAL_ACCOUNTS');
    }
    const lines = [];
    if (version === 3) {
      const derecognisedCurrent = readLoanCents(payload.derecognisedCurrentCents, 'derecognisedCurrentCents');
      const derecognisedNonCurrent = readLoanCents(payload.derecognisedNonCurrentCents, 'derecognisedNonCurrentCents');
      const recognisedCurrent = readLoanCents(payload.recognisedCurrentCents, 'recognisedCurrentCents');
      const recognisedNonCurrent = readLoanCents(payload.recognisedNonCurrentCents, 'recognisedNonCurrentCents');
      if (derecognisedCurrent + derecognisedNonCurrent !== derecognised) {
        throw loanPostingError('Derecognised maturity amounts must equal liabilityDerecognisedCents.', 'LOAN_MODIFICATION_MATURITY_MISMATCH');
      }
      if (recognisedCurrent + recognisedNonCurrent !== recognised) {
        throw loanPostingError('Recognised maturity amounts must equal liabilityRecognisedCents.', 'LOAN_MODIFICATION_MATURITY_MISMATCH');
      }
      if (derecognisedCurrent > 0) lines.push({ accountId: currentRole.accountId, debit: formatCentsToDecimal(derecognisedCurrent), credit: '0' });
      if (derecognisedNonCurrent > 0) lines.push({ accountId: nonCurrentRole.accountId, debit: formatCentsToDecimal(derecognisedNonCurrent), credit: '0' });
      if (recognisedCurrent > 0) lines.push({ accountId: currentRole.accountId, debit: '0', credit: formatCentsToDecimal(recognisedCurrent) });
      if (recognisedNonCurrent > 0) lines.push({ accountId: nonCurrentRole.accountId, debit: '0', credit: formatCentsToDecimal(recognisedNonCurrent) });
    } else {
      if (derecognised > 0) {
        lines.push({ accountId: currentRole.accountId, debit: formatCentsToDecimal(derecognised), credit: '0' });
      }
      if (recognised > 0) {
        lines.push({ accountId: currentRole.accountId, debit: '0', credit: formatCentsToDecimal(recognised) });
      }
    }
    if (settlement > 0) {
      const cashAcc = resolveLoanPostingAccount(ledgerId, ['asset'], /operating cash|settlement cash|loan.*cash/i, /cash|bank|checking/i, 'Loan Settlement Cash');
      lines.push({ accountId: cashAcc.id, debit: '0', credit: formatCentsToDecimal(settlement) });
    }
    if (pnl < 0) {
      const lossAcc = resolveLoanPostingAccount(ledgerId, ['expense'], /loan.*(loss|fee)|extinguish|break/i, null, 'Loan Modification Loss');
      lines.push({ accountId: lossAcc.id, debit: formatCentsToDecimal(-pnl), credit: '0' });
    } else if (pnl > 0) {
      const gainAcc = resolveLoanPostingAccount(ledgerId, ['income'], /loan.*gain|extinguish.*gain/i, null, 'Loan Modification Gain');
      lines.push({ accountId: gainAcc.id, debit: '0', credit: formatCentsToDecimal(pnl) });
    }
    if (lines.length < 2) {
      throw loanPostingError('Modification event does not produce a balanced journal.', 'LOAN_MODIFICATION_UNBALANCED');
    }
    let debits = 0;
    let credits = 0;
    for (const line of lines) {
      debits += Math.round(Number(line.debit || 0) * 100);
      credits += Math.round(Number(line.credit || 0) * 100);
    }
    if (debits !== credits) {
      throw loanPostingError('Modification journal lines are not balanced.', 'LOAN_MODIFICATION_UNBALANCED', { debits, credits });
    }
    return lines;
  }

  function resolveProjectCostAllocationPosting(ledgerId, payload = {}) {
    const amountCents = payload.amountCents !== undefined
      ? parsePositiveCents(payload.amountCents, 'Event amount')
      : parsePositiveDecimalToCents(payload.amount, 'Event amount');
    const amountDec = formatCentsToDecimal(amountCents);
    const resolveOwnedProjectAccount = (preferredTypes, namePattern, label) => {
      const accounts = ledger.listAccounts(ledgerId).filter((account) => !account.isArchived);
      const owned = accounts.filter((account) =>
        preferredTypes.includes(account.type) &&
        account.isControlAccount &&
        String(account.ownerModuleKey || '').toLowerCase() === 'entry.projects' &&
        namePattern.test(`${account.code} ${account.name}`)
      );
      if (owned.length > 0) return owned[0];
      return resolveAccountByIdOrFallback(ledgerId, null, preferredTypes, namePattern, label);
    };

    const originalEventId = payload.originalEventId ? String(payload.originalEventId).trim() : '';
    const reversalRefText = `${payload.allocationIdentity || ''} ${payload.sourceRecordRef || ''}`;
    const isSupplierCostReversal = Boolean(originalEventId) && (
      (payload.sourceModuleKey === 'entry.books.ap' && /(^|:)ap_rev_/.test(reversalRefText)) ||
      (payload.sourceModuleKey === 'entry.stock' && /stock_return_/.test(reversalRefText))
    );
    if (isSupplierCostReversal) {
      const originalKey = originalEventId;
      let originalEvent = db.prepare(
        `SELECT id, ledger_id AS ledgerId, journal_entry_id AS journalEntryId,
                event_type AS eventType, idempotency_key AS idempotencyKey
         FROM ledger_events_inbox WHERE idempotency_key = ?`
      ).get(originalKey);
      if (!originalEvent && /^\d+$/.test(originalKey)) {
        originalEvent = db.prepare(
          `SELECT id, ledger_id AS ledgerId, journal_entry_id AS journalEntryId,
                  event_type AS eventType, idempotency_key AS idempotencyKey
           FROM ledger_events_inbox WHERE id = ?`
        ).get(Number(originalKey));
      }
      if (!originalEvent || Number(originalEvent.ledgerId) !== Number(ledgerId) || originalEvent.eventType !== 'PROJECT_COST_ALLOCATED') {
        throw new LedgerError('Project cost allocation reversal target was not found in this ledger.', 404, 'PROJECT_COST_ALLOCATION_ORIGINAL_NOT_FOUND', { originalEventId: originalKey, nonRetryable: true });
      }
      const originalLink = db.prepare(
        'SELECT * FROM project_cost_allocation_links WHERE project_cost_event_id = ? AND ledger_id = ?'
      ).get(Number(originalEvent.id), Number(ledgerId));
      if (!originalLink) {
        throw new LedgerError('Project cost allocation reversal target has no allocation link.', 404, 'PROJECT_COST_ALLOCATION_ORIGINAL_NOT_FOUND', { originalEventId: originalKey, nonRetryable: true });
      }
      if (originalLink.status !== 'ACTIVE') {
        throw new LedgerError('Project cost allocation was already reversed.', 409, 'PROJECT_COST_ALLOCATION_ALREADY_REVERSED', { originalEventId: originalKey, nonRetryable: true });
      }
      if (Number(originalLink.amount_cents) !== amountCents) {
        throw new LedgerError('Project cost allocation reversal amount does not match the original allocation.', 422, 'PROJECT_COST_ALLOCATION_REVERSAL_MISMATCH', { expectedAmountCents: Number(originalLink.amount_cents), actualAmountCents: amountCents, nonRetryable: true });
      }
      const originalLines = db.prepare(
        'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id ASC'
      ).all(Number(originalEvent.journalEntryId));
      if (originalLines.length < 2) {
        throw new LedgerError('Original project cost allocation journal is unavailable for reversal.', 409, 'PROJECT_COST_ALLOCATION_ORIGINAL_JOURNAL_MISSING', { nonRetryable: true });
      }
      return {
        lines: originalLines.map((line) => ({
          accountId: Number(line.accountId),
          debit: formatCentsToDecimal(Number(line.creditCents)),
          credit: formatCentsToDecimal(Number(line.debitCents)),
        })),
        allocationData: {
          action: 'REVERSE',
          originalLinkId: Number(originalLink.id),
          originalBooksEventId: Number(originalEvent.id),
          sourceBooksEventId: Number(originalLink.source_books_event_id),
          projectId: Number(originalLink.project_id),
          wbsElementId: Number(originalLink.wbs_element_id),
          amountCents,
          allocationIdentity: String(payload.allocationIdentity || ''),
        },
      };
    }

    const sourceId = Number(payload.sourceBooksEventId);
    if (!Number.isSafeInteger(sourceId) || sourceId <= 0) {
      throw new LedgerError('Project sourceBooksEventId must identify an accepted Books ledger event.', 422, 'PROJECT_SOURCE_POSTING_REQUIRED', { nonRetryable: true });
    }
    const sourceEvent = db.prepare(
      `SELECT id, ledger_id AS ledgerId, journal_entry_id AS journalEntryId, event_type AS eventType
       FROM ledger_events_inbox WHERE id = ? AND ledger_id = ?`
    ).get(sourceId, Number(ledgerId));
    if (!sourceEvent) {
      throw new LedgerError('Project source books event was not found in this ledger.', 409, 'PROJECT_SOURCE_POSTING_NOT_FOUND', { sourceBooksEventId: sourceId, nonRetryable: true });
    }
    const sourceLines = db.prepare(
      `SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents,
              a.code, a.name, a.type, a.is_active AS isActive
       FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
       WHERE jl.entry_id = ? ORDER BY jl.id ASC`
    ).all(Number(sourceEvent.journalEntryId));
    const debitLines = sourceLines.filter((line) => Number(line.debitCents) > 0);
    const isTaxLine = (line) => Number(line.type) !== undefined && /input\s+tax|gst\s+paid|tax\s+receivable|vat\s+receivable/i.test(`${line.code} ${line.name}`);
    let costDebitLines = debitLines.filter((line) => line.type === 'expense' && !isTaxLine(line));
    if (costDebitLines.length === 0) costDebitLines = debitLines.filter((line) => !isTaxLine(line));
    let sourceExpenseLine = costDebitLines.length === 1
      ? costDebitLines[0]
      : costDebitLines.find((line) => Number(line.debitCents) === amountCents);
    if (sourceEvent.eventType !== 'PAYABLES_INVOICE_POSTED' && !sourceExpenseLine) {
      sourceExpenseLine = costDebitLines[0] || null;
    }
    if (!sourceExpenseLine) {
      throw new LedgerError('Project source posting does not contain an identifiable source cost line.', 409, 'PROJECT_SOURCE_COST_LINE_NOT_FOUND', { sourceBooksEventId: sourceId, nonRetryable: true });
    }
    const sourceTaxLines = debitLines.filter((line) => Number(line.accountId) !== Number(sourceExpenseLine.accountId) && isTaxLine(line));
    const sourceTaxCents = sourceTaxLines.reduce((sum, line) => sum + Number(line.debitCents), 0);
    const sourceExpenseCents = Number(sourceExpenseLine.debitCents);
    const isPayablesProjectSource = sourceEvent.eventType === 'PAYABLES_INVOICE_POSTED';
    const isStockProjectSource = sourceEvent.eventType === 'STOCK_INVENTORY_SOLD';
    const sourceGrossCents = isPayablesProjectSource
      ? sourceExpenseCents + sourceTaxCents
      : sourceExpenseCents;
    if (!isPayablesProjectSource && !isStockProjectSource && amountCents !== sourceExpenseCents) {
      throw new LedgerError('Project allocation amount does not match the recognised source cost amount.', 422, 'PROJECT_SOURCE_AMOUNT_MISMATCH', { expectedAmountCents: sourceExpenseCents, actualAmountCents: amountCents, nonRetryable: true });
    }
    if (isStockProjectSource && amountCents !== sourceExpenseCents) {
      throw new LedgerError('Stock material project allocation must equal the recognised Stock COGS source amount.', 422, 'PROJECT_SOURCE_AMOUNT_MISMATCH', { expectedAmountCents: sourceExpenseCents, actualAmountCents: amountCents, nonRetryable: true });
    }
    const enforceCumulativeCap = isPayablesProjectSource || isStockProjectSource
      || payload.sourceModuleKey === 'entry.books.ap'
      || payload.sourceModuleKey === 'entry.stock';
    const priorRow = db.prepare(
      `SELECT COALESCE(SUM(signed_amount_cents), 0) AS allocatedCents
       FROM project_cost_allocation_links
       WHERE ledger_id = ? AND source_books_event_id = ?`
    ).get(Number(ledgerId), sourceId);
    const priorAllocated = Number(priorRow?.allocatedCents || 0);
    if (enforceCumulativeCap && priorAllocated + amountCents > sourceGrossCents) {
      throw new LedgerError(
        'Project cost allocations exceed the recognised source supplier cost.',
        422,
        'PROJECT_COST_ALLOCATION_EXCEEDS_SOURCE',
        { sourceBooksEventId: sourceId, sourceCostCents: sourceGrossCents, alreadyAllocatedCents: priorAllocated, requestedCents: amountCents, nonRetryable: true }
      );
    }
    if (payload.allocationIdentity) {
      const duplicateIdentity = db.prepare(
        `SELECT id FROM project_cost_allocation_links
         WHERE ledger_id = ? AND allocation_identity = ? AND is_reversal = 0 AND status = 'ACTIVE'`
      ).get(Number(ledgerId), String(payload.allocationIdentity));
      if (duplicateIdentity) {
        throw new LedgerError('A project cost allocation with this allocationIdentity already exists.', 409, 'PROJECT_COST_ALLOCATION_IDENTITY_CONFLICT', { allocationIdentity: String(payload.allocationIdentity), nonRetryable: true });
      }
    }
    let projectAccount;
    if (payload.effectiveTreatment === 'CAPITALIZE_TO_CIP') {
      projectAccount = resolveOwnedProjectAccount(['asset'], /project\s*(wip|cip)|work\s+in\s+progress|capital\s+work/i, 'Project CIP / WIP Asset Account');
    } else if (payload.effectiveTreatment === 'ACCUMULATE_CLIENT_WIP') {
      projectAccount = resolveOwnedProjectAccount(['asset'], /contract\s+asset|client\s+wip|work\s+in\s+progress|wip/i, 'Client Billable WIP / Contract Asset Account');
    } else {
      projectAccount = resolveAccountByIdOrFallback(ledgerId, null, ['expense'], /project\s+cost|job\s*cost|cost\s+of\s+sales/i, 'Project Cost Expense Account');
    }
    const start = enforceCumulativeCap ? Math.max(0, priorAllocated) : 0;
    const expenseCoveredBefore = Math.min(start, sourceExpenseCents);
    const expenseCoveredAfter = Math.min(start + amountCents, sourceExpenseCents);
    const creditExpenseCents = Math.max(0, expenseCoveredAfter - expenseCoveredBefore);
    const taxCoveredBefore = Math.min(Math.max(0, start - sourceExpenseCents), sourceTaxCents);
    const taxCoveredAfter = Math.min(Math.max(0, start + amountCents - sourceExpenseCents), sourceTaxCents);
    const creditTaxCents = Math.max(0, taxCoveredAfter - taxCoveredBefore);
    if (creditExpenseCents + creditTaxCents !== amountCents) {
      throw new LedgerError('Project allocation source split does not reconcile to the allocation amount.', 422, 'PROJECT_COST_ALLOCATION_SOURCE_SPLIT_MISMATCH', { nonRetryable: true });
    }
    const lines = [
      { accountId: Number(projectAccount.id), debit: amountDec, credit: '0' },
    ];
    if (creditExpenseCents > 0) {
      lines.push({ accountId: Number(sourceExpenseLine.accountId), debit: '0', credit: formatCentsToDecimal(creditExpenseCents) });
    }
    if (creditTaxCents > 0) {
      if (sourceTaxLines.length !== 1) {
        throw new LedgerError('Taxable supplier cost allocation requires one identifiable input-tax source line.', 409, 'PROJECT_SOURCE_TAX_LINE_NOT_FOUND', { nonRetryable: true });
      }
      lines.push({ accountId: Number(sourceTaxLines[0].accountId), debit: '0', credit: formatCentsToDecimal(creditTaxCents) });
    }
    return {
      lines,
      allocationData: {
        action: 'ALLOCATE',
        sourceBooksEventId: sourceId,
        projectId: Number(payload.projectId),
        wbsElementId: Number(payload.wbsElementId),
        amountCents,
        allocationIdentity: String(payload.allocationIdentity || ''),
      },
    };
  }

  function buildPostingLinesForEvent(ledgerId, eventType, payload = {}, context = {}) {
    if (eventType === 'LOAN_LIABILITY_RECLASSIFIED') {
      return buildLoanReclassificationLines(ledgerId, payload, context);
    }
    if (eventType === 'LOAN_MODIFIED_OR_EXTINGUISHED') {
      return buildLoanModificationLines(ledgerId, payload, context);
    }
    const amountCents = payload.amountCents !== undefined
      ? parsePositiveCents(payload.amountCents, 'Event amount')
      : parsePositiveDecimalToCents(payload.amount, 'Event amount');
    const amountDec = formatCentsToDecimal(amountCents);
    const role = String(payload.role || 'LESSEE').toUpperCase();

    const canonicalEventType = resolveCanonicalLedgerEventType(eventType);

    if (canonicalEventType === 'LEASE_ACCEPTED' || canonicalEventType === 'LEASE_COMMENCED') {
      if (role === 'LESSOR') {
        const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /receivable|lease/i, 'Lease Receivable Account');
        const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'income'], /equipment|asset|cash|revenue/i, 'Leased Asset / Clearing Account');
        return [
          { accountId: debitAcc.id, debit: amountDec, credit: '0' },
          { accountId: creditAcc.id, debit: '0', credit: amountDec },
        ];
      }
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /right|rou|lease|vehicle|equipment/i, 'ROU Asset Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['liability'], /lease|loan|payable/i, 'Lease Liability Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (canonicalEventType === 'LEASE_SCHEDULE_POSTED') {
      if (role === 'LESSOR') {
        const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|receivable/i, 'Cash / Receivable Account');
        const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['income'], /lease|rent|revenue|income/i, 'Lease Revenue Account');
        return [
          { accountId: debitAcc.id, debit: amountDec, credit: '0' },
          { accountId: creditAcc.id, debit: '0', credit: amountDec },
        ];
      }
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense', 'liability'], /lease|rent|vehicle|expense/i, 'Lease Expense / Liability Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'liability'], /cash|bank|payable/i, 'Cash / Payable Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (
      canonicalEventType === 'LEASE_MODIFIED' ||
      canonicalEventType === 'LEASE_RATE_ADJUSTED' ||
      canonicalEventType === 'LEASE_CASUALTY_SETTLED' ||
      canonicalEventType === 'LEASE_TERMINATED_EARLY' ||
      canonicalEventType === 'LEASE_EXPIRED' ||
      canonicalEventType === 'LEASE_ASSET_DISPOSED'
    ) {
      const debitAcc = resolveAccountByIdOrFallback(
        ledgerId,
        payload.debitAccountId,
        ['liability', 'asset', 'expense'],
        /lease|cash|bank|loss|expense/i,
        'Settlement Debit Account'
      );
      const creditAcc = resolveAccountByIdOrFallback(
        ledgerId,
        payload.creditAccountId,
        ['asset', 'liability', 'income', 'expense'],
        /cash|bank|lease|gain|asset|expense/i,
        'Settlement Credit Account'
      );
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (canonicalEventType === 'BOOKS_OPERATIONAL_REVENUE') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|receivable/i, 'Cash / AR Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['income'], /sales|revenue|income/i, 'Revenue Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'TREASURY_BANK_FEE_POSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /bank|fee|charge|expense/i, 'Bank Fees Expense Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /cash|bank|checking/i, 'Bank Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'TREASURY_INTEREST_EARNED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|checking|savings/i, 'Bank Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['income'], /interest|income|revenue/i, 'Interest Income Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'LOAN_INTEREST_ACCRUED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /interest|finance|expense/i, 'Interest Expense Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['liability'], /loan|mortgage|interest|payable/i, 'Loan Liability Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'LOAN_REPAYMENT_POSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['liability'], /loan|mortgage|payable/i, 'Loan Liability Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /cash|bank|checking/i, 'Bank Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (canonicalEventType === 'INVESTMENT_TRADE_BUY') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /investment|portfolio|securities|equities/i, 'Investment Holdings Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /cash|bank|checking/i, 'Cash / Bank Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (canonicalEventType === 'INVESTMENT_TRADE_SELL') {
      const cashAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|checking/i, 'Cash / Bank Account');
      const invAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /investment|portfolio|securities|equities/i, 'Investment Holdings Account');
      const costBasisCents = Number(payload.costBasisCents);
      const realizedGainCents = Number(payload.realizedGainCents || 0);
      const netSettlementCents =
        payload.netSettlementCents !== undefined ? Number(payload.netSettlementCents) : amountCents;
      if (Number.isSafeInteger(costBasisCents) && costBasisCents > 0 && Number.isSafeInteger(netSettlementCents) && netSettlementCents < 0) {
        // Negative net settlement (brokerage fee > gross proceeds): Cr Cash (-net), Cr Investment (costBasis), Dr Capital Loss (costBasis - net)
        const cashOutCents = -netSettlementCents;
        const lossCents = costBasisCents + cashOutCents;
        const lossAcc =
          ledger.listAccounts(ledgerId).find((a) => a.type === 'expense' && !a.isArchived && /capital\s+loss|realized\s+loss/i.test(a.name)) ||
          resolveAccountByIdOrFallback(ledgerId, null, ['expense'], /investment.*loss|other\s+expense|expense/i, 'Realized Capital Loss Account');
        return [
          { accountId: lossAcc.id, debit: (lossCents / 100).toFixed(2), credit: '0' },
          { accountId: invAcc.id, debit: '0', credit: (costBasisCents / 100).toFixed(2) },
          { accountId: cashAcc.id, debit: '0', credit: (cashOutCents / 100).toFixed(2) },
        ];
      }
      if (Number.isSafeInteger(costBasisCents) && costBasisCents > 0 && realizedGainCents !== 0 && costBasisCents + realizedGainCents === amountCents) {
        const lines = [
          { accountId: cashAcc.id, debit: amountDec, credit: '0' },
          { accountId: invAcc.id, debit: '0', credit: (costBasisCents / 100).toFixed(2) },
        ];
        if (realizedGainCents > 0) {
          const gainAcc =
            ledger.listAccounts(ledgerId).find((a) => a.type === 'income' && !a.isArchived && /capital\s+gain|realized\s+gain/i.test(a.name)) ||
            resolveAccountByIdOrFallback(ledgerId, null, ['income'], /investment.*income|other\s+income|income/i, 'Realized Capital Gain Account');
          lines.push({ accountId: gainAcc.id, debit: '0', credit: (realizedGainCents / 100).toFixed(2) });
        } else {
          const lossAcc =
            ledger.listAccounts(ledgerId).find((a) => a.type === 'expense' && !a.isArchived && /capital\s+loss|realized\s+loss/i.test(a.name)) ||
            resolveAccountByIdOrFallback(ledgerId, null, ['expense'], /investment.*loss|other\s+expense|expense/i, 'Realized Capital Loss Account');
          lines.push({ accountId: lossAcc.id, debit: (-realizedGainCents / 100).toFixed(2), credit: '0' });
        }
        return lines;
      }
      return [
        { accountId: cashAcc.id, debit: amountDec, credit: '0' },
        { accountId: invAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (typeof payload.reversalOfLedgerEventId === 'string' && ['ASSET_CAPITALIZED', 'ASSET_DEPRECIATION_POSTED', 'ASSET_IMPAIRED', 'ASSET_DISPOSED'].includes(eventType)) {
      const targetEventId = Number(payload.reversalOfLedgerEventId);
      if (!Number.isSafeInteger(targetEventId) || targetEventId <= 0) throw new LedgerError('Assets reversal requires a valid original Books ledger event identity.', 422, 'ASSET_REVERSAL_TARGET_REQUIRED', { nonRetryable: true });
      const targetEvent = db.prepare('SELECT id, journal_entry_id AS journalEntryId FROM ledger_events_inbox WHERE id = ? AND ledger_id = ?').get(targetEventId, Number(ledgerId));
      if (!targetEvent || !targetEvent.journalEntryId) throw new LedgerError('Assets reversal target posting was not found in this ledger.', 409, 'ASSET_REVERSAL_TARGET_NOT_FOUND', { targetEventId, nonRetryable: true });
      const targetLines = db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id ASC').all(Number(targetEvent.journalEntryId));
      if (targetLines.length === 0) throw new LedgerError('Assets reversal target has no journal lines.', 409, 'ASSET_REVERSAL_TARGET_INVALID', { nonRetryable: true });
      return targetLines.map((line) => ({
        accountId: Number(line.accountId),
        debit: formatCentsToDecimal(Number(line.creditCents || 0)),
        credit: formatCentsToDecimal(Number(line.debitCents || 0)),
      }));
    }

    const resolveAssetsOwnedControl = () => ledger.listAccounts(ledgerId).find((account) =>
      !account.isArchived && account.type === 'asset' && account.isControlAccount &&
      String(account.ownerModuleKey || '').toLowerCase() === 'entry.assets' &&
      /fixed\s+asset|property.*plant.*equipment|\bppe\b/i.test(`${account.code} ${account.name}`)
    ) || null;

    if (
      eventType === 'ASSET_CAPITALIZED' ||
      eventType === 'PROJECT_ASSET_CAPITALIZED'
    ) {
      const debitAcc = resolveAssetsOwnedControl() || resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /fixed|equipment|property|plant|asset/i, 'Fixed Asset Account');
      const projectCipAcc = eventType === 'PROJECT_ASSET_CAPITALIZED'
        ? ledger.listAccounts(ledgerId).find((account) =>
          !account.isArchived &&
          account.type === 'asset' &&
          account.isControlAccount &&
          String(account.ownerModuleKey || '').toLowerCase() === 'entry.projects' &&
          /project\s*(wip|cip)|work\s+in\s+progress|capital\s+work/i.test(`${account.code} ${account.name}`)
        )
        : null;
      const creditAcc = projectCipAcc || resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'liability'], /wip|work\s+in\s+progress|cash|bank|payable/i, 'WIP / Cash / Payable Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'ASSET_DEPRECIATION_POSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /depreciation|amortization|expense/i, 'Depreciation Expense Account');
      const creditAcc = resolveAssetsOwnedControl() || resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /accumulated|depreciation|fixed|asset/i, 'Accumulated Depreciation Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'ASSET_IMPAIRED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /impairment|asset.*write|other\s+expense|expense/i, 'Asset Impairment Expense Account');
      const creditAcc = resolveAssetsOwnedControl() || resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /accumulated|impairment|fixed|asset/i, 'Fixed Asset Accumulated Impairment Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'ASSET_DISPOSED') {
      // #228: Full multi-line fixed-asset disposal accounting when costCents is supplied
      if (payload.costCents !== undefined && payload.costCents !== null) {
        const costCents = Number(payload.costCents);
        const accumCents = Number(payload.accumulatedDepreciationCents ?? 0);
        const proceedsCents = Number(payload.proceedsCents ?? 0);
        const disposalCostsCents = Number(payload.disposalCostsCents ?? 0);
        if (
          !Number.isSafeInteger(costCents) || costCents <= 0 ||
          !Number.isSafeInteger(accumCents) || accumCents < 0 || accumCents > costCents ||
          !Number.isSafeInteger(proceedsCents) || proceedsCents < 0 ||
          !Number.isSafeInteger(disposalCostsCents) || disposalCostsCents < 0
        ) {
          throw new LedgerError('Invalid fixed-asset disposal amounts: integer cents required with 0 <= accum <= cost.', 400, 'INVALID_ASSET_DISPOSAL_AMOUNTS');
        }
        const suppliedNbv = Number(payload.netBookValueCents);
        const nbvCents = Number.isSafeInteger(suppliedNbv) && suppliedNbv >= 0 && suppliedNbv <= costCents ? suppliedNbv : costCents - accumCents;
        const gainLossCents = proceedsCents - disposalCostsCents - nbvCents;
        const lines = [];
        const ownedControl = resolveAssetsOwnedControl();

        if (ownedControl) {
          if (proceedsCents > 0) {
            const proceedsAcc = resolveAccountByIdOrFallback(ledgerId, payload.proceedsAccountId || payload.debitAccountId, ['asset'], /cash|bank|checking|receivable/i, 'Disposal Proceeds Account');
            lines.push({ accountId: proceedsAcc.id, debit: formatCentsToDecimal(proceedsCents), credit: '0' });
          }
          if (gainLossCents < 0) {
            const lossAcc = resolveAccountByIdOrFallback(ledgerId, payload.lossAccountId, ['expense'], /loss.*disposal|disposal.*loss|other\s+expense|expense/i, 'Loss on Asset Disposal Account');
            lines.push({ accountId: lossAcc.id, debit: formatCentsToDecimal(-gainLossCents), credit: '0' });
          }
          if (nbvCents > 0) lines.push({ accountId: ownedControl.id, debit: '0', credit: formatCentsToDecimal(nbvCents) });
          if (disposalCostsCents > 0) {
            const costsAcc = resolveAccountByIdOrFallback(ledgerId, payload.disposalCostsAccountId || payload.proceedsAccountId, ['asset', 'liability'], /cash|bank|checking|payable/i, 'Disposal Costs Settlement Account');
            lines.push({ accountId: costsAcc.id, debit: '0', credit: formatCentsToDecimal(disposalCostsCents) });
          }
          if (gainLossCents > 0) {
            const gainAcc = resolveAccountByIdOrFallback(ledgerId, payload.gainAccountId, ['income'], /gain.*disposal|disposal.*gain|other\s+income|income|revenue/i, 'Gain on Asset Disposal Account');
            lines.push({ accountId: gainAcc.id, debit: '0', credit: formatCentsToDecimal(gainLossCents) });
          }
          return lines;
        }

        if (proceedsCents > 0) {
          const proceedsAcc = resolveAccountByIdOrFallback(ledgerId, payload.proceedsAccountId || payload.debitAccountId, ['asset'], /cash|bank|checking|receivable/i, 'Disposal Proceeds Account');
          lines.push({ accountId: proceedsAcc.id, debit: formatCentsToDecimal(proceedsCents), credit: '0' });
        }
        if (accumCents > 0) {
          const accumAcc = resolveAccountByIdOrFallback(ledgerId, payload.accumulatedDepreciationAccountId, ['asset'], /accumulated\s+depreciation|accum.*depr/i, 'Accumulated Depreciation Account');
          lines.push({ accountId: accumAcc.id, debit: formatCentsToDecimal(accumCents), credit: '0' });
        }
        if (gainLossCents < 0) {
          const lossAcc = resolveAccountByIdOrFallback(ledgerId, payload.lossAccountId, ['expense'], /loss.*disposal|disposal.*loss|other\s+expense|expense/i, 'Loss on Asset Disposal Account');
          lines.push({ accountId: lossAcc.id, debit: formatCentsToDecimal(-gainLossCents), credit: '0' });
        }
        const assetAcc = resolveAccountByIdOrFallback(ledgerId, payload.assetAccountId || payload.creditAccountId, ['asset'], /fixed|equipment|plant|vehicle|property|asset/i, 'Fixed Asset Cost Account');
        lines.push({ accountId: assetAcc.id, debit: '0', credit: formatCentsToDecimal(costCents) });

        if (disposalCostsCents > 0) {
          const costsAcc = resolveAccountByIdOrFallback(ledgerId, payload.disposalCostsAccountId || payload.proceedsAccountId, ['asset', 'liability'], /cash|bank|checking|payable/i, 'Disposal Costs Settlement Account');
          lines.push({ accountId: costsAcc.id, debit: '0', credit: formatCentsToDecimal(disposalCostsCents) });
        }
        if (gainLossCents > 0) {
          const gainAcc = resolveAccountByIdOrFallback(ledgerId, payload.gainAccountId, ['income'], /gain.*disposal|disposal.*gain|other\s+income|income|revenue/i, 'Gain on Asset Disposal Account');
          lines.push({ accountId: gainAcc.id, debit: '0', credit: formatCentsToDecimal(gainLossCents) });
        }
        return lines;
      }

      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset', 'expense'], /cash|bank|disposal|loss|expense/i, 'Disposal Proceeds / Loss Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'income'], /fixed|equipment|asset|gain|income/i, 'Fixed Asset / Gain Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'PAYABLES_INVOICE_POSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense', 'asset'], /expense|purchases|cost|supplies/i, 'Expense / Purchases Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['liability'], /accounts\s+payable|payable|creditor/i, 'Accounts Payable Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'PAYABLES_PAYMENT_DISPATCHED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['liability'], /accounts\s+payable|payable|creditor/i, 'Accounts Payable Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /cash|bank|checking/i, 'Cash / Bank Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (['AR_INVOICE_POSTED', 'AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED'].includes(eventType)) {
      const subtotalCents = Number(payload.subtotalCents ?? amountCents);
      const taxCents = Number(payload.taxCents ?? 0);
      if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0 ||
          !Number.isSafeInteger(taxCents) || taxCents < 0 ||
          subtotalCents + taxCents !== amountCents) {
        throw new LedgerError('AR invoice subtotal and tax must be non-negative integer cents that sum to amountCents.', 400, 'INVALID_AR_EVENT_AMOUNTS');
      }
      const arAcc = resolveAccountByIdOrFallback(ledgerId, payload.arAccountId, ['asset'], /accounts?\s+receivable|trade\s+debtors/i, 'Accounts Receivable Control Account');
      const revenueAcc = resolveAccountByIdOrFallback(ledgerId, payload.revenueAccountId, ['income'], /sales|revenue|service\s+income/i, 'Sales Revenue Account');
      const lines = [
        { accountId: arAcc.id, debit: amountDec, credit: '0' },
        { accountId: revenueAcc.id, debit: '0', credit: formatCentsToDecimal(subtotalCents) },
      ];
      if (taxCents > 0) {
        const taxAcc = resolveAccountByIdOrFallback(ledgerId, payload.taxAccountId, ['liability'], /gst\s+collected|sales\s+tax|tax\s+payable/i, 'Sales Tax Payable Account');
        lines.push({ accountId: taxAcc.id, debit: '0', credit: formatCentsToDecimal(taxCents) });
      }
      return lines;
    }

    if (eventType === 'AR_CREDIT_MEMO_POSTED') {
      const subtotalCents = Number(payload.subtotalCents ?? amountCents);
      const taxCents = Number(payload.taxCents ?? 0);
      if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0 ||
          !Number.isSafeInteger(taxCents) || taxCents < 0 ||
          subtotalCents + taxCents !== amountCents) {
        throw new LedgerError('AR credit memo subtotal and tax must be non-negative integer cents that sum to amountCents.', 400, 'INVALID_AR_EVENT_AMOUNTS');
      }
      const arAcc = resolveAccountByIdOrFallback(ledgerId, payload.arAccountId, ['asset'], /accounts?\s+receivable|trade\s+debtors/i, 'Accounts Receivable Control Account');
      const returnsAcc = resolveAccountByIdOrFallback(ledgerId, payload.revenueAccountId, ['expense', 'income'], /sales\s+returns|returns\s+and\s+allowances|sales\s+allowance/i, 'Sales Returns and Allowances Account');
      const lines = [
        { accountId: returnsAcc.id, debit: formatCentsToDecimal(subtotalCents), credit: '0' },
        { accountId: arAcc.id, debit: '0', credit: amountDec },
      ];
      if (taxCents > 0) {
        const taxAcc = resolveAccountByIdOrFallback(ledgerId, payload.taxAccountId, ['liability'], /gst\s+collected|sales\s+tax|tax\s+payable/i, 'Sales Tax Payable Account');
        lines.push({ accountId: taxAcc.id, debit: formatCentsToDecimal(taxCents), credit: '0' });
      }
      return lines;
    }

    if (eventType === 'AR_CASH_RECEIVED') {
      // AR records receipt into a dedicated clearing asset and unapplied-cash
      // liability. Treasury alone records the actual bank-account movement.
      const accounts = ledger.listAccounts(ledgerId).filter((account) => !account.isArchived);
      const cashAcc = payload.cashClearingAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.cashClearingAccountId, ['asset'], null, 'AR Cash Clearing Account')
        : accounts.find((account) => account.type === 'asset' &&
            /ar cash clearing|unapplied cash clearing|undeposited funds/i.test(`${account.code} ${account.name}`));
      const unappliedAcc = payload.unappliedCashAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.unappliedCashAccountId, ['liability'], null, 'Unapplied Customer Cash Account')
        : accounts.find((account) => account.type === 'liability' &&
            /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${account.code} ${account.name}`));
      if (!cashAcc || !/ar cash clearing|unapplied cash clearing|undeposited funds/i.test(`${cashAcc.code} ${cashAcc.name}`) ||
          !unappliedAcc || !/unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${unappliedAcc.code} ${unappliedAcc.name}`)) {
        throw new LedgerError('Configure AR-owned cash-clearing and unapplied-customer-cash control accounts before recording receipts. Treasury remains the owner of bank accounts.', 422, 'AR_CASH_CLEARING_ACCOUNT_REQUIRED', { nonRetryable: true });
      }
      return [
        { accountId: cashAcc.id, debit: amountDec, credit: '0' },
        { accountId: unappliedAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'AR_CASH_APPLIED') {
      const unappliedAcc = payload.unappliedCashAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.unappliedCashAccountId, ['liability'], null, 'Unapplied Customer Cash Account')
        : ledger.listAccounts(ledgerId).find((account) =>
            !account.isArchived && account.type === 'liability' &&
            /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${account.code} ${account.name}`)
          );
      if (!unappliedAcc || !/unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${unappliedAcc.code} ${unappliedAcc.name}`)) {
        throw new LedgerError('Configure an Unapplied Customer Cash liability account before applying receipts.', 422, 'AR_UNAPPLIED_CASH_ACCOUNT_REQUIRED', { nonRetryable: true });
      }
      const arAcc = resolveAccountByIdOrFallback(ledgerId, payload.arAccountId, ['asset'], /accounts?\s+receivable|trade\s+debtors/i, 'Accounts Receivable Control Account');
      return [
        { accountId: unappliedAcc.id, debit: amountDec, credit: '0' },
        { accountId: arAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'AR_CASH_APPLICATION_REVERSED') {
      const unappliedAcc = payload.unappliedCashAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.unappliedCashAccountId, ['liability'], null, 'Unapplied Customer Cash Account')
        : ledger.listAccounts(ledgerId).find((account) =>
            !account.isArchived && account.type === 'liability' &&
            /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${account.code} ${account.name}`)
          );
      if (!unappliedAcc || !/unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${unappliedAcc.code} ${unappliedAcc.name}`)) {
        throw new LedgerError('Configure an Unapplied Customer Cash liability account before reversing receipt applications.', 422, 'AR_UNAPPLIED_CASH_ACCOUNT_REQUIRED', { nonRetryable: true });
      }
      const arAcc = resolveAccountByIdOrFallback(ledgerId, payload.arAccountId, ['asset'], /accounts?\s+receivable|trade\s+debtors/i, 'Accounts Receivable Control Account');
      return [
        { accountId: arAcc.id, debit: amountDec, credit: '0' },
        { accountId: unappliedAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'AR_CASH_RECEIPT_REVERSED') {
      const accounts = ledger.listAccounts(ledgerId).filter((account) => !account.isArchived);
      const cashAcc = payload.cashClearingAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.cashClearingAccountId, ['asset'], null, 'AR Cash Clearing Account')
        : accounts.find((account) => account.type === 'asset' &&
            /ar cash clearing|unapplied cash clearing|undeposited funds/i.test(`${account.code} ${account.name}`));
      const unappliedAcc = payload.unappliedCashAccountId
        ? resolveAccountByIdOrFallback(ledgerId, payload.unappliedCashAccountId, ['liability'], null, 'Unapplied Customer Cash Account')
        : accounts.find((account) => account.type === 'liability' &&
            /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${account.code} ${account.name}`));
      if (!cashAcc || !/ar cash clearing|unapplied cash clearing|undeposited funds/i.test(`${cashAcc.code} ${cashAcc.name}`) ||
          !unappliedAcc || !/unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(`${unappliedAcc.code} ${unappliedAcc.name}`)) {
        throw new LedgerError('Configure AR-owned cash-clearing and unapplied-customer-cash control accounts before reversing receipts.', 422, 'AR_CASH_CLEARING_ACCOUNT_REQUIRED', { nonRetryable: true });
      }
      return [
        { accountId: unappliedAcc.id, debit: amountDec, credit: '0' },
        { accountId: cashAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'AR_BAD_DEBT_PROVISION') {
      const expenseAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /bad\s+debt|doubtful\s+debt|impairment/i, 'Bad Debt Expense Account');
      const allowanceAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /allowance\s+for\s+doubtful|bad\s+debt\s+allowance/i, 'Allowance for Doubtful Accounts');
      return [
        { accountId: expenseAcc.id, debit: amountDec, credit: '0' },
        { accountId: allowanceAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'AR_WRITE_OFF') {
      const allowanceAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /allowance\s+for\s+doubtful|bad\s+debt\s+allowance/i, 'Allowance for Doubtful Accounts');
      const arAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /accounts?\s+receivable|trade\s+debtors/i, 'Accounts Receivable Control Account');
      return [
        { accountId: allowanceAcc.id, debit: amountDec, credit: '0' },
        { accountId: arAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'STOCK_CONSUMABLE_PURCHASED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset', 'expense'], /inventory|stock|consumable|supplies/i, 'Inventory Asset Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'liability'], /cash|bank|payable/i, 'Cash / Payable Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'STOCK_CONSUMABLE_CONSUMED' || eventType === 'STOCK_CONSUMABLE_ADJUSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense'], /cogs|cost\s+of|consumable|shrinkage|expense/i, 'COGS / Inventory Expense Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /inventory|stock|consumable|asset/i, 'Inventory Asset Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }


    if (eventType === 'STOCK_INVENTORY_PURCHASED') {
      requireStockEventId(payload.movementId, 'movement ID');
      requireStockEventId(payload.itemId, 'item ID');
      requireStockEventQuantity(payload.quantity);
      requireStockEventId(payload.unitCostCents, 'unit cost in cents');
      const inventory = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.inventoryAccountId, 'inventory'), ['asset'], /inventory|stock/i, 'Stock Inventory Asset Account');
      const offset = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.offsetAccountId, 'purchase offset'), ['asset', 'liability'], /cash|bank|payable/i, 'Stock Purchase Offset Account');
      return [
        { accountId: inventory.id, debit: amountDec, credit: '0' },
        { accountId: offset.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'STOCK_INVENTORY_SOLD') {
      requireStockEventId(payload.movementId, 'movement ID');
      requireStockEventId(payload.itemId, 'item ID');
      requireStockEventQuantity(payload.quantity);
      if (!['fifo', 'weighted_average'].includes(String(payload.costingMethod || '').trim().toLowerCase())) {
        throw new LedgerError('Stock sale event requires a supported costingMethod.', 400, 'STOCK_COSTING_METHOD_INVALID', { nonRetryable: true });
      }
      const cogs = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.cogsAccountId, 'COGS'), ['expense'], /cogs|cost\s+of|inventory/i, 'Stock COGS Expense Account');
      const inventory = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.inventoryAccountId, 'inventory'), ['asset'], /inventory|stock/i, 'Stock Inventory Asset Account');
      return [
        { accountId: cogs.id, debit: amountDec, credit: '0' },
        { accountId: inventory.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'STOCK_INVENTORY_COUNT_ADJUSTED') {
      requireStockEventId(payload.movementId, 'movement ID');
      requireStockEventId(payload.itemId, 'item ID');
      const quantityDelta = Number(payload.quantityDelta);
      if (!Number.isFinite(quantityDelta) || quantityDelta === 0) {
        throw new LedgerError('Stock count event requires a non-zero quantityDelta.', 400, 'STOCK_COUNT_DELTA_INVALID', { nonRetryable: true });
      }
      const direction = String(payload.adjustmentDirection || '').trim().toLowerCase();
      if (direction !== 'decrease' && direction !== 'increase') {
        throw new LedgerError('Stock count adjustment direction must be increase or decrease.', 400, 'STOCK_COUNT_DIRECTION_INVALID', { nonRetryable: true });
      }
      if ((direction === 'decrease' && quantityDelta >= 0) || (direction === 'increase' && quantityDelta <= 0)) {
        throw new LedgerError('Stock count adjustment direction does not match quantityDelta.', 400, 'STOCK_COUNT_DIRECTION_MISMATCH', { nonRetryable: true });
      }
      const expense = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.shrinkageAccountId, 'shrinkage'), ['expense'], /shrinkage|cogs|inventory|expense/i, 'Stock Shrinkage / COGS Expense Account');
      const inventory = resolveAccountByIdOrFallback(ledgerId, requireStockEventAccountId(payload.inventoryAccountId, 'inventory'), ['asset'], /inventory|stock/i, 'Stock Inventory Asset Account');
      return direction === 'decrease'
        ? [
            { accountId: expense.id, debit: amountDec, credit: '0' },
            { accountId: inventory.id, debit: '0', credit: amountDec },
          ]
        : [
            { accountId: inventory.id, debit: amountDec, credit: '0' },
            { accountId: expense.id, debit: '0', credit: amountDec },
          ];
    }

    if (eventType === 'PAYROLL_RUN_POSTED') {
      throw new LedgerError(
        'PAYROLL_RUN_POSTED is retired; Payroll posts through the durable payroll_posting_operations + Books journal.post_external command path.',
        422,
        'PAYROLL_EVENT_TYPE_RETIRED',
        { eventType, nonRetryable: true }
      );
    }

    if (eventType === 'PROJECT_WIP_RECOGNIZED') {
      throw new LedgerError(
        'PROJECT_WIP_RECOGNIZED is retired as an ambiguous umbrella event; use PROJECT_BILLABLE_WIP_ACCUMULATED, PROJECT_BILLABLE_WIP_RELEASED or PROJECT_POC_REVALUED.',
        422,
        'PROJECT_EVENT_TYPE_RETIRED',
        { eventType, nonRetryable: true }
      );
    }

    const resolveProjectSourceCostLine = (sourceBooksEventId, expectedAmountCents) => {
      const sourceId = Number(sourceBooksEventId);
      if (!Number.isSafeInteger(sourceId) || sourceId <= 0) {
        throw new LedgerError('Project sourceBooksEventId must identify an accepted Books ledger event.', 422, 'PROJECT_SOURCE_POSTING_REQUIRED', { nonRetryable: true });
      }
      const sourceEvent = db.prepare(
        'SELECT id, ledger_id AS ledgerId, journal_entry_id AS journalEntryId, event_type AS eventType FROM ledger_events_inbox WHERE id = ? AND ledger_id = ?'
      ).get(sourceId, Number(ledgerId));
      if (!sourceEvent) {
        throw new LedgerError('Project source books event was not found in this ledger.', 409, 'PROJECT_SOURCE_POSTING_NOT_FOUND', { sourceBooksEventId: sourceId, nonRetryable: true });
      }
      const sourceLines = db.prepare(
        `SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents,
                a.code, a.name, a.type, a.is_active AS isActive
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
         WHERE jl.entry_id = ? ORDER BY jl.id ASC`
      ).all(Number(sourceEvent.journalEntryId));
      const debitLines = sourceLines.filter((line) => Number(line.debitCents) > 0 && line.type === 'expense');
      const sourceLine = debitLines.length === 1 ? debitLines[0] : debitLines.find((line) => Number(line.debitCents) === Number(expectedAmountCents));
      if (!sourceLine) {
        throw new LedgerError('Project source posting does not contain an identifiable source cost line.', 409, 'PROJECT_SOURCE_COST_LINE_NOT_FOUND', { sourceBooksEventId: sourceId, nonRetryable: true });
      }
      if (Number(sourceLine.debitCents) !== Number(expectedAmountCents)) {
        throw new LedgerError('Project allocation amount does not match the recognised source cost amount.', 422, 'PROJECT_SOURCE_AMOUNT_MISMATCH', { expectedAmountCents: Number(sourceLine.debitCents), actualAmountCents: Number(expectedAmountCents), nonRetryable: true });
      }
      return {
        sourceEventId: sourceId,
        sourceAccount: sourceLines.find((line) => Number(line.accountId) === Number(sourceLine.accountId)),
      };
    };

    const resolveProjectOwnedAccount = (preferredTypes, namePattern, label) => {
      const owned = ledger.listAccounts(ledgerId).filter((account) =>
        !account.isArchived &&
        preferredTypes.includes(account.type) &&
        account.isControlAccount &&
        String(account.ownerModuleKey || '').toLowerCase() === 'entry.projects' &&
        namePattern.test(`${account.code} ${account.name}`)
      );
      if (owned.length > 0) return owned[0];
      return resolveAccountByIdOrFallback(ledgerId, null, preferredTypes, namePattern, label);
    };

    if (eventType === 'PROJECT_COST_ALLOCATED') {
      // v1 compatibility path: legacy producer without source identity.
      if (!payload.sourceBooksEventId) {
        const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset', 'expense'], /wip|work\s+in\s+progress|project|expense/i, 'Project WIP / Cost Account');
        const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'liability'], /cash|bank|payable|clearing/i, 'Cash / Payable Account');
        return [
          { accountId: debitAcc.id, debit: amountDec, credit: '0' },
          { accountId: creditAcc.id, debit: '0', credit: amountDec },
        ];
      }
      return resolveProjectCostAllocationPosting(ledgerId, payload).lines;
    }

    if (eventType === 'PROJECT_BILLABLE_WIP_ACCUMULATED') {
      const { sourceAccount } = resolveProjectSourceCostLine(payload.sourceBooksEventId, amountCents);
      const wipAcc = resolveProjectOwnedAccount(['asset'], /contract\s+asset|client\s+wip|work\s+in\s+progress|wip/i, 'Client Billable WIP / Contract Asset Account');
      return [
        { accountId: wipAcc.id, debit: amountDec, credit: '0' },
        { accountId: sourceAccount.accountId, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'PROJECT_BILLABLE_WIP_RELEASED') {
      const wipAcc = resolveProjectOwnedAccount(['asset'], /contract\s+asset|client\s+wip|work\s+in\s+progress|wip/i, 'Client Billable WIP / Contract Asset Account');
      const costAcc = resolveAccountByIdOrFallback(ledgerId, null, ['expense'], /cost\s+of\s+sales|contract\s+cost|project.*cost|expense/i, 'Cost of Sales / Contract Cost Account');
      return [
        { accountId: costAcc.id, debit: amountDec, credit: '0' },
        { accountId: wipAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'PROJECT_POC_REVALUED') {
      const contractAssetCents = Number(payload.contractAssetCents);
      const contractLiabilityCents = Number(payload.contractLiabilityCents);
      if (contractAssetCents > 0 && contractLiabilityCents > 0) {
        throw new LedgerError('PoC valuation cannot be both a contract asset and contract liability at the same time.', 422, 'INVALID_PROJECT_POC_POSITION', { nonRetryable: true });
      }
      if (!String(payload.valuationPeriod || '').startsWith(String(payload.asOfDate || '').slice(0, 7))) {
        throw new LedgerError('PoC valuationPeriod must match the asOfDate period.', 422, 'INVALID_PROJECT_POC_PERIOD', { nonRetryable: true });
      }
      const netPositionCents = contractAssetCents - contractLiabilityCents;
      if (netPositionCents === 0) {
        throw new LedgerError('PoC revaluation must change the contract asset/liability position.', 422, 'INVALID_PROJECT_POC_ZERO_POSITION', { nonRetryable: true });
      }
      const revenueAcc = resolveAccountByIdOrFallback(ledgerId, null, ['income'], /revenue|contract\s+income|sales/i, 'Project Contract Revenue Account');
      if (netPositionCents > 0) {
        const assetAcc = resolveProjectOwnedAccount(['asset'], /contract\s+asset|unbilled\s+revenue|wip/i, 'Contract Asset Account');
        return [
          { accountId: assetAcc.id, debit: formatCentsToDecimal(netPositionCents), credit: '0' },
          { accountId: revenueAcc.id, debit: '0', credit: formatCentsToDecimal(netPositionCents) },
        ];
      }
      const liabilityAcc = resolveProjectOwnedAccount(['liability'], /contract\s+liability|deferred\s+revenue|unearned/i, 'Contract Liability Account');
      return [
        { accountId: revenueAcc.id, debit: formatCentsToDecimal(-netPositionCents), credit: '0' },
        { accountId: liabilityAcc.id, debit: '0', credit: formatCentsToDecimal(-netPositionCents) },
      ];
    }

    if (
      eventType === 'TREASURY_OPENING_RECORDED' ||
      eventType === 'TREASURY_TRANSFER_SETTLED' ||
      eventType === 'TREASURY_DEPOSIT_PLACED' ||
      eventType === 'TREASURY_DEPOSIT_MATURED' ||
      canonicalEventType === 'BOOKS_OPERATIONAL_TRANSFER'
    ) {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|deposit|savings|checking/i, 'Destination Cash / Deposit Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'equity'], /cash|bank|checking|opening|equity/i, 'Source Cash / Equity Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'LOAN_OPENING_RECORDED' || eventType === 'LOAN_INTEREST_ADJUSTED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset', 'expense'], /cash|bank|interest|expense/i, 'Loan Debit Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['liability'], /loan|mortgage|payable/i, 'Loan Liability Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (canonicalEventType === 'INVESTMENT_DIVIDEND_RECEIVED' || canonicalEventType === 'INVESTMENT_REALIZED_GAIN') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /cash|bank|checking/i, 'Cash / Bank Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['income'], /dividend|capital\s+gain|investment|income/i, 'Investment Income Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (eventType === 'INVESTMENT_TRADE_SETTLED') {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['asset'], /investment|portfolio|cash|bank/i, 'Investment / Cash Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset'], /cash|bank|investment|portfolio/i, 'Cash / Investment Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    if (
      canonicalEventType.startsWith('LEASE_') ||
      canonicalEventType === 'BOOKS_OPERATIONAL_EXPENSE'
    ) {
      const debitAcc = resolveAccountByIdOrFallback(ledgerId, payload.debitAccountId, ['expense', 'asset', 'liability'], /lease|novated|expense|asset/i, 'Debit Account');
      const creditAcc = resolveAccountByIdOrFallback(ledgerId, payload.creditAccountId, ['asset', 'liability'], /cash|bank|lease|payable/i, 'Credit Account');
      return [
        { accountId: debitAcc.id, debit: amountDec, credit: '0' },
        { accountId: creditAcc.id, debit: '0', credit: amountDec },
      ];
    }

    throw new LedgerError(
      `No posting rule or built-in handler configured for ledger event "${eventType}". Configure a Posting Rule in Entry.Books Settings -> Posting Rules.`,
      422,
      POSTING_RULE_ERROR_CODES.UNMAPPED_EVENT_TYPE,
      { eventType, nonRetryable: true }
    );
  }

  function processLedgerEvent({
    idempotencyKey,
    eventType,
    sourceSystem = 'external',
    sourceModuleGuid = null,
    entityId = 'default',
    ledgerId = null,
    effectiveDate,
    externalRef = '',
    description = '',
    payload = {},
    eventVersion = 1,
    strictPostingRules = false,
    verifiedModuleProducer = false,
    verifiedProvenance = false,
    provenance = null,
    dispatcherActor = null,
    requestId = '',
    actor = null,
  } = {}) {
    const cleanKey = String(idempotencyKey || '').trim();
    if (!cleanKey) {
      throw new LedgerError('Idempotency-Key header is required for POST /api/v1/ledger-events.', 400);
    }
    // Preserve the original wire name. Registry identity is case-sensitive and
    // rejects surrounding whitespace; normalising here would alias unregistered names.
    const rawType = typeof eventType === 'string' ? eventType : '';
    const matchedSupported = SUPPORTED_LEDGER_EVENT_TYPES.find((type) => type === rawType);

    const resolvedLedger = ledger.resolveLedger(ledgerId);
    recordCurrentTraceEvent('ledger_event.received', { eventType: rawType, sourceSystem: String(sourceSystem || 'external').slice(0, 80), ledgerId: Number(resolvedLedger.id), requestId: String(requestId || '').slice(0, 128) });
    const validDate = validateDate(effectiveDate || utcNowIso().slice(0, 10)).slice(0, 10);
    const cleanSource = String(sourceSystem || 'external').trim().slice(0, 80);
    const cleanEntity = String(entityId || 'default').trim().slice(0, 80);
    const cleanRef = String(externalRef || '').trim().slice(0, 120);

    let inLedgerEventTransaction = false;
    const recordRejection = (err) => {
      if (inLedgerEventTransaction) return;
      recordCurrentTraceEvent('ledger_event.rejected', { eventType: rawType, sourceSystem: cleanSource, ledgerId: Number(resolvedLedger.id), code: err?.code || 'LEDGER_EVENT_REJECTED', status: Number(err?.status || 400) }, 'error');
      try {
        db.prepare(
          `INSERT INTO ledger_events_rejections (
             idempotency_key, event_type, source_system, entity_id, ledger_id,
             external_ref, request_id, error_code, error_message, http_status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          cleanKey,
          rawType,
          cleanSource,
          cleanEntity,
          resolvedLedger.id,
          cleanRef,
          String(requestId || ''),
          String(err?.code || `HTTP_${err?.status || 400}`),
          String(err?.message || err).slice(0, 500),
          Number(err?.status || 400),
          utcNowIso()
        );
      } catch {
        // best-effort durable rejection audit
      }
    };

    try {
      assertTrustedEventProducer({ sourceSystem: cleanSource, eventType: rawType, eventVersion, verifiedModuleProducer });
      assertNoArbitraryEventLines(rawType, payload);
      const schemaCheck = validateLiveLedgerEventContract({
        eventVersion,
        eventType: rawType,
        sourceSystem: cleanSource,
        idempotencyKey: cleanKey,
        ledgerId: Number(resolvedLedger.id),
        effectiveDate: validDate,
        payload,
      });
      if (!schemaCheck.valid) {
        throw new LedgerError(
          `Ledger event "${rawType}" failed schema validation: ${schemaCheck.errors.join('; ')}`,
          400,
          'EVENT_SCHEMA_VALIDATION_FAILED',
          { eventType: rawType, schemaId: schemaCheck.schemaId, validationErrors: schemaCheck.errors, nonRetryable: true }
        );
      }
      if (provenance !== null && provenance !== undefined && !verifiedProvenance) {
        throw new LedgerError(
          'Unverified initiating-principal provenance envelope rejected.',
          403,
          'UNTRUSTED_PROVENANCE_ENVELOPE',
          { nonRetryable: true }
        );
      }
    } catch (err) {
      recordRejection(err);
      throw err;
    }

    const normalizedProvenance = verifiedProvenance ? normalizeProvenanceEnvelope(provenance) : null;
    if (verifiedProvenance && !normalizedProvenance) {
      const err = new LedgerError(
        'Malformed initiating-principal provenance envelope rejected.',
        403,
        'UNTRUSTED_PROVENANCE_ENVELOPE',
        { nonRetryable: true }
      );
      recordRejection(err);
      throw err;
    }
    const provenanceDigest = normalizedProvenance ? computeProvenanceDigest(normalizedProvenance) : null;
    const effectiveDispatcherActor = dispatcherActor || actor || null;
    const dispatcherActorId = String(effectiveDispatcherActor?.id ?? effectiveDispatcherActor?.userId ?? effectiveDispatcherActor?.username ?? '').trim();
    let effectiveJournalActor = actor;
    if (normalizedProvenance) {
      const numericInitiatorId = Number(normalizedProvenance.initiatingActorId);
      const localInitiator = Number.isSafeInteger(numericInitiatorId) && numericInitiatorId > 0
        ? db.prepare('SELECT id, username FROM users WHERE id = ?').get(numericInitiatorId)
        : null;
      if (localInitiator) {
        effectiveJournalActor = {
          id: Number(localInitiator.id),
          username: normalizedProvenance.initiatingActorLabel || localInitiator.username,
          principalType: normalizedProvenance.initiatingActorType,
        };
      }
    }

    // Acquire the Books transaction before the idempotency lookup. At the outer
    // service boundary, withTransaction uses BEGIN IMMEDIATE to serialize independent
    // SQLite connections so a competing request sees the committed inbox result.
    inLedgerEventTransaction = true;
    try {
      return withTransaction(db, () => {
        const cleanType = matchedSupported || normalizeRuleEventType(rawType);
        const hash = stablePayloadHash({
          eventType: cleanType,
          sourceSystem: cleanSource,
          entityId: cleanEntity,
          ledgerId: resolvedLedger.id,
          effectiveDate: validDate,
          externalRef: cleanRef,
          payload,
          ...(provenanceDigest ? { provenanceDigest } : {}),
        });

        const existing = db
          .prepare(`
            SELECT id, payload_hash AS payloadHash, journal_entry_id AS journalEntryId,
                   event_type AS eventType, request_id AS requestId, created_at AS createdAt,
                   result_json AS resultJson,
                   initiating_actor_id AS initiatingActorId,
                   initiating_actor_type AS initiatingActorType,
                   initiating_actor_label AS initiatingActorLabel,
                   initiated_at AS initiatedAt,
                   source_action_ref AS sourceActionRef,
                   source_record_ref AS sourceRecordRef,
                   source_audit_ref AS sourceAuditRef,
                   source_event_ref AS sourceEventRef,
                   dispatcher_actor_id AS dispatcherActorId,
                   provenance_verified AS provenanceVerified
            FROM ledger_events_inbox
            WHERE idempotency_key = ?
          `)
          .get(cleanKey);

        if (existing) {
          if (existing.payloadHash !== hash) {
            recordCurrentTraceEvent('ledger_event.idempotency_conflict', { eventType: existing.eventType, eventId: Number(existing.id), ledgerId: Number(resolvedLedger.id) }, 'error');
            throw new LedgerError(
              `Idempotency-Key "${cleanKey}" was already used with a different event payload.`,
              409
            );
          }
          const parsedResult = (() => { try { return JSON.parse(existing.resultJson || '{}'); } catch { return {}; } })();
          recordCurrentTraceEvent('ledger_event.idempotency_replay', { eventType: existing.eventType, eventId: Number(existing.id), journalEntryId: Number(existing.journalEntryId), ledgerId: Number(resolvedLedger.id) });
          return {
            eventId: Number(existing.id),
            eventType: existing.eventType,
            journalEntryId: Number(existing.journalEntryId),
            postingRuleId: parsedResult.postingRuleId ?? null,
            status: 'posted',
            idempotentReplay: true,
            requestId: requestId || existing.requestId,
            createdAt: existing.createdAt,
            provenance: {
              verified: Boolean(existing.provenanceVerified),
              initiatingActorId: existing.initiatingActorId || '',
              initiatingActorType: existing.initiatingActorType || '',
              initiatingActorLabel: existing.initiatingActorLabel || '',
              initiatedAt: existing.initiatedAt || '',
              sourceActionRef: existing.sourceActionRef || '',
              sourceRecordRef: existing.sourceRecordRef || '',
              sourceAuditRef: existing.sourceAuditRef || '',
              sourceEventRef: existing.sourceEventRef || '',
              dispatcherActorId: existing.dispatcherActorId || '',
            },
            lineTaxAllocations: parsedResult.lineTaxAllocations || [],
            settlementId: parsedResult.settlementId || null,
            ...(parsedResult.settlementRegisterId ? { settlementRegisterId: parsedResult.settlementRegisterId } : {}),
            ...(parsedResult.returnRegisterId ? {
              returnRegisterId: parsedResult.returnRegisterId,
              postingDate: parsedResult.postingDate || null,
              bankValueDate: parsedResult.bankValueDate || null,
            } : {}),
          };
        }

        // Resolve configurable posting rule (Event Intent -> Journal)
        // Always resolve a configured Posting Rule first so payload.debitAccountId/creditAccountId
        // cannot bypass active Posting Rules (#76).
        const postingRulesSvc = createPostingRulesService(db, ledger);
        const matchedRule = postingRulesSvc.resolvePostingRule(resolvedLedger.id, {
          moduleKey: cleanSource,
          eventType: rawType,
          roleScope: payload?.role || '*',
          taxTreatment: payload?.taxTreatment || 'NONE',
        });
        recordCurrentTraceEvent('posting_rule.resolved', { matched: Boolean(matchedRule), postingRuleId: matchedRule ? Number(matchedRule.id) : null, ledgerId: Number(resolvedLedger.id), moduleKey: normalizeRuleModuleKey(cleanSource), eventType: normalizeRuleEventType(rawType) || rawType });

        const isPayablesInvoiceEvent = rawType === 'PAYABLES_INVOICE_POSTED';
        if (isPayablesInvoiceEvent) {
          if (cleanSource !== 'entry.books.ap' || !verifiedModuleProducer) {
            throw new LedgerError('PAYABLES_INVOICE_POSTED requires the signed Entry.Payables module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (!matchedRule) {
            throw new LedgerError('PAYABLES_INVOICE_POSTED requires an explicit Books posting rule; heuristic account fallback is forbidden.', 422, 'PAYABLES_POSTING_RULE_REQUIRED', { moduleKey: 'entry.books.ap', eventType: rawType, nonRetryable: true });
          }
          const subtotalCents = Number(payload.subtotalCents);
          const taxCents = Number(payload.taxCents);
          const amountCents = Number(payload.amountCents);
          const taxTreatment = String(payload.taxTreatment || '').trim().toUpperCase();
          if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0 ||
              !Number.isSafeInteger(taxCents) || taxCents < 0 ||
              !Number.isSafeInteger(amountCents) || amountCents <= 0 ||
              subtotalCents + taxCents !== amountCents) {
            throw new LedgerError('Payables invoice subtotal, tax and gross amount must be positive/ non-negative integer cents that reconcile exactly.', 422, 'INVALID_PAYABLES_INVOICE_AMOUNTS', { nonRetryable: true });
          }
          if (!['NONE', 'GST_FREE', 'TAX_EXCLUSIVE'].includes(taxTreatment) ||
              taxTreatment !== String(matchedRule.taxTreatment || 'NONE').toUpperCase()) {
            throw new LedgerError('Payables invoice tax treatment must match its explicit Books posting rule.', 422, 'PAYABLES_TAX_TREATMENT_MISMATCH', { postingRuleId: matchedRule.id, suppliedTaxTreatment: taxTreatment || null, ruleTaxTreatment: matchedRule.taxTreatment, nonRetryable: true });
          }
          const accounts = ledger.listAccounts(resolvedLedger.id).filter((account) => account.isActive);
          const byId = (id) => accounts.find((account) => Number(account.id) === Number(id));
          const debitAccount = byId(matchedRule.debitAccountId);
          const apAccount = byId(matchedRule.creditAccountId);
          if (!debitAccount || !['expense', 'asset'].includes(debitAccount.type) || debitAccount.isContra || debitAccount.isControlAccount) {
            throw new LedgerError('Payables invoice posting rule debit side must be an active, non-contra expense or non-control asset account.', 422, 'PAYABLES_EXPENSE_ACCOUNT_INVALID', { postingRuleId: matchedRule.id, accountId: Number(matchedRule.debitAccountId), nonRetryable: true });
          }
          if (!apAccount || apAccount.type !== 'liability' || apAccount.isContra ||
              !apAccount.isControlAccount || apAccount.ownerModuleKey !== 'entry.books.ap' ||
              apAccount.normalSide !== 'credit') {
            throw new LedgerError('Payables invoice posting rule credit side must be an active, credit-normal liability control account owned by entry.books.ap.', 422, 'PAYABLES_CONTROL_ACCOUNT_REQUIRED', { postingRuleId: matchedRule.id, accountId: Number(matchedRule.creditAccountId), expectedOwnerModuleKey: 'entry.books.ap', nonRetryable: true });
          }
          verifySubledgerAccountOwnership(apAccount, { moduleKey: 'entry.books.ap', moduleGuid: sourceModuleGuid || null }, LedgerError);

          if (taxCents > 0) {
            const rateBps = Number(matchedRule.taxRateBps || 0);
            const taxAccount = byId(matchedRule.taxAccountId);
            if (taxTreatment !== 'TAX_EXCLUSIVE' || !Number.isSafeInteger(rateBps) || rateBps <= 0 ||
                !taxAccount || taxAccount.type !== 'asset' || taxAccount.isContra ||
                taxAccount.isControlAccount || taxAccount.normalSide !== 'debit') {
              throw new LedgerError('Taxable Payables invoices require a TAX_EXCLUSIVE rule with a positive rate and an active, debit-normal, non-control input-tax asset account.', 422, 'PAYABLES_INPUT_TAX_ACCOUNT_REQUIRED', { postingRuleId: matchedRule.id, taxAccountId: matchedRule.taxAccountId || null, nonRetryable: true });
            }
            const expectedTaxCents = Number((BigInt(subtotalCents) * BigInt(rateBps) * 2n + 10000n) / 20000n);
            if (expectedTaxCents !== taxCents) {
              throw new LedgerError('Payables invoice tax amount does not match the Books-configured posting-rule rate.', 422, 'PAYABLES_TAX_AMOUNT_MISMATCH', { postingRuleId: matchedRule.id, expectedTaxCents, suppliedTaxCents: taxCents, nonRetryable: true });
            }
          } else if (taxTreatment === 'TAX_EXCLUSIVE' || Number(matchedRule.taxRateBps || 0) !== 0) {
            throw new LedgerError('A zero-tax Payables invoice requires a zero-rate NONE or GST_FREE posting rule.', 422, 'PAYABLES_ZERO_TAX_RULE_INVALID', { postingRuleId: matchedRule.id, nonRetryable: true });
          }
        }

        const arControlSideByEvent = {
          AR_INVOICE_POSTED: 'debitAccountId',
          AR_DEBIT_MEMO_POSTED: 'debitAccountId',
          AR_LATE_FEE_POSTED: 'debitAccountId',
          AR_CREDIT_MEMO_POSTED: 'creditAccountId',
          AR_CASH_APPLIED: 'creditAccountId',
          AR_WRITE_OFF: 'creditAccountId',
        };
        const arControlSide = arControlSideByEvent[rawType];
        if (matchedRule && rawType === 'AR_CASH_RECEIVED') {
          const accounts = ledger.listAccounts(resolvedLedger.id);
          const cashClearing = accounts.find((account) =>
            Number(account.id) === Number(matchedRule.debitAccountId)
          );
          const unappliedCash = accounts.find((account) =>
            Number(account.id) === Number(matchedRule.creditAccountId)
          );
          const cashClearingName = cashClearing ? `${cashClearing.code} ${cashClearing.name}` : '';
          const unappliedCashName = unappliedCash ? `${unappliedCash.code} ${unappliedCash.name}` : '';
          if (
            !cashClearing || !cashClearing.isActive || cashClearing.type !== 'asset' ||
            cashClearing.isContra || !cashClearing.isControlAccount ||
            cashClearing.ownerModuleKey !== 'entry.books.ar' ||
            !/ar cash clearing|unapplied cash clearing|undeposited funds/i.test(cashClearingName) ||
            !unappliedCash || !unappliedCash.isActive || unappliedCash.type !== 'liability' ||
            unappliedCash.isContra || !unappliedCash.isControlAccount ||
            unappliedCash.ownerModuleKey !== 'entry.books.ar' ||
            !/unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i.test(unappliedCashName)
          ) {
            const err = new LedgerError(
              'AR cash receipts must debit an AR-owned cash-clearing asset and credit an AR-owned unapplied-customer-cash liability. Treasury alone owns bank accounts.',
              422,
              'AR_CASH_CLEARING_ACCOUNT_REQUIRED',
              { postingRuleId: matchedRule.id, nonRetryable: true }
            );
            recordRejection(err);
            throw err;
          }
        }
        if (matchedRule && arControlSide) {
          const configuredArAccountId = Number(matchedRule[arControlSide]);
          const arControlAccount = ledger.listAccounts(resolvedLedger.id).find(
            (account) => Number(account.id) === configuredArAccountId
          );
          if (
            !arControlAccount ||
            !arControlAccount.isActive ||
            !arControlAccount.isControlAccount ||
            arControlAccount.type !== 'asset' ||
            arControlAccount.isContra ||
            arControlAccount.ownerModuleKey !== 'entry.books.ar'
          ) {
            const err = new LedgerError(
              `Posting rule #${matchedRule.id} must use an active Entry.Books Receivables-owned asset control account on its ${arControlSide === 'debitAccountId' ? 'debit' : 'credit'} side.`,
              422,
              'AR_CONTROL_ACCOUNT_REQUIRED',
              {
                postingRuleId: matchedRule.id,
                ledgerId: resolvedLedger.id,
                accountId: configuredArAccountId,
                accountFound: Boolean(arControlAccount),
                actualAccount: arControlAccount
                  ? {
                      ledgerId: arControlAccount.ledgerId,
                      isActive: arControlAccount.isActive,
                      isControlAccount: arControlAccount.isControlAccount,
                      type: arControlAccount.type,
                      ownerModuleKey: arControlAccount.ownerModuleKey,
                    }
                  : null,
                expectedOwnerModuleKey: 'entry.books.ar',
                nonRetryable: true,
              }
            );
            recordCurrentTraceEvent('posting_rule.control_account.rejected', { postingRuleId: Number(matchedRule.id), ledgerId: Number(resolvedLedger.id), accountId: configuredArAccountId, code: 'AR_CONTROL_ACCOUNT_REQUIRED' }, 'error');
            recordRejection(err);
            throw err;
          }
          recordCurrentTraceEvent('posting_rule.control_account.validated', { postingRuleId: Number(matchedRule.id), ledgerId: Number(resolvedLedger.id), accountId: configuredArAccountId, ownerModuleKey: arControlAccount.ownerModuleKey });
        }

        if (matchedRule && rawType.startsWith('AR_')) {
          const accounts = ledger.listAccounts(resolvedLedger.id).filter((account) => !account.isArchived);
          const byId = (id) => accounts.find((account) => Number(account.id) === Number(id));
          const roleFailure = (side, account, expectedRole) => {
            const err = new LedgerError(
              `Posting rule #${matchedRule.id} has an invalid Receivables ${side} account; expected ${expectedRole}.`,
              422,
              'AR_POSTING_ACCOUNT_ROLE_INVALID',
              {
                postingRuleId: Number(matchedRule.id),
                eventType: rawType,
                side,
                accountId: account ? Number(account.id) : Number(matchedRule[`${side}AccountId`]),
                expectedRole,
                actualAccount: account ? {
                  type: account.type,
                  subtype: account.subtype || null,
                  isContra: Boolean(account.isContra),
                  isControlAccount: Boolean(account.isControlAccount),
                  ownerModuleKey: account.ownerModuleKey || null,
                  isActive: Boolean(account.isActive),
                } : null,
                nonRetryable: true,
              }
            );
            recordCurrentTraceEvent('posting_rule.account_role.rejected', {
              postingRuleId: Number(matchedRule.id), eventType: rawType, side,
              accountId: account ? Number(account.id) : null, code: err.code,
            }, 'error');
            recordRejection(err);
            throw err;
          };
          const requireRole = (side, predicate, expectedRole) => {
            const account = byId(matchedRule[`${side}AccountId`]);
            if (!account || !account.isActive || !predicate(account)) roleFailure(side, account, expectedRole);
            return account;
          };
          const isUnappliedCash = (account) =>
            account.type === 'liability' && !account.isContra && account.isControlAccount &&
            account.ownerModuleKey === 'entry.books.ar' &&
            /unapplied customer cash|unapplied customer receipts|customer receipts unapplied|unapplied receipts/i
              .test(`${account.code} ${account.name}`);
          const isAllowance = (account) =>
            account.type === 'asset' && account.isContra && account.isControlAccount &&
            account.ownerModuleKey === 'entry.books.ar' &&
            /allowance for doubtful|bad debt allowance/i.test(`${account.code} ${account.name}`);

          switch (rawType) {
            case 'AR_INVOICE_POSTED':
            case 'AR_DEBIT_MEMO_POSTED':
            case 'AR_LATE_FEE_POSTED':
              requireRole('credit', (account) => account.type === 'income' && !account.isContra,
                'an active, non-contra income/revenue account');
              break;
            case 'AR_CREDIT_MEMO_POSTED':
              requireRole('debit', (account) =>
                account.type === 'expense' || (account.type === 'income' && account.isContra),
              'an active sales-returns/allowance expense or contra-income account');
              break;
            case 'AR_CASH_RECEIVED':
              // Both sides have the stricter ownership and control-account checks above.
              break;
            case 'AR_CASH_APPLIED':
              requireRole('debit', isUnappliedCash,
                'an active Entry.Books AR-owned unapplied-customer-cash liability control account');
              break;
            case 'AR_BAD_DEBT_PROVISION':
              requireRole('debit', (account) => account.type === 'expense' && !account.isContra,
                'an active, non-contra bad-debt expense account');
              requireRole('credit', isAllowance,
                'an active contra-asset allowance for doubtful accounts');
              break;
            case 'AR_WRITE_OFF':
              requireRole('debit', isAllowance,
                'an active contra-asset allowance for doubtful accounts');
              break;
            default:
              break;
          }

          if ((['AR_INVOICE_POSTED', 'AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED'].includes(rawType) || rawType === 'AR_CREDIT_MEMO_POSTED') &&
              matchedRule.taxAccountId) {
            requireRole('tax', (account) => account.type === 'liability' && !account.isContra,
              'an active, non-contra output-tax liability account');
          }
        }

        // AR events must never fall through to the legacy heuristic resolver:
        // that resolver can otherwise choose the first asset account when no
        // Receivables control account is configured.
        const isReceivablesEvent = rawType.startsWith('AR_');
        const hasFixedBooksPostingContract = [
          'LEASE_NOVATED_OPENING_RECORDED',
          'LEASE_NOVATED_OPENING_REVERSED',
          'LEASE_MODIFIED_OR_REMEASURED',
          'LEASE_LIABILITY_RECLASSIFIED',
          'LEASE_CASUALTY_OR_TERMINATED',
          'TREASURY_PROVIDER_PAYMENT_POSTED',
          'STOCK_INVENTORY_MOVEMENT_REVERSED',
          'STOCK_INVENTORY_COST_REVALUED',
        ].includes(String(rawType || '').toUpperCase());
        if (!matchedRule && (isReceivablesEvent || isPayablesInvoiceEvent || !matchedSupported || (strictPostingRules && !hasFixedBooksPostingContract))) {
          const err = new LedgerError(
            `No active posting rule configured for (${normalizeRuleModuleKey(cleanSource)}, ${normalizeRuleEventType(rawType) || rawType}). Configure a posting rule in Entry.Books Settings -> Posting Rules.`,
            422,
            POSTING_RULE_ERROR_CODES.UNMAPPED_EVENT_TYPE,
            {
              moduleKey: normalizeRuleModuleKey(cleanSource),
              eventType: normalizeRuleEventType(rawType) || rawType,
              nonRetryable: true,
            }
          );
          recordRejection(err);
          throw err;
        }

        let lines;
        let settlementData = null;
        let apSettlementData = null;
        let apReturnData = null;
        let providerPaymentData = null;
        let payablesInvoiceProvenanceData = null;
        let novatedOpeningData = null;
        let novatedOpeningReversalData = null;
        let stockMovementReversalData = null;
        let stockCostRevaluationData = null;
        let projectCipAssetData = null;
        let projectCostAllocationData = null;
        let ruleDesc = '';
        const taxLineMetadata = [];
        const lineTaxAllocations = [];
        if (cleanType === 'STOCK_INVENTORY_COST_REVALUED') {
          if (cleanSource !== 'entry.stock' || !verifiedModuleProducer) {
            throw new LedgerError('STOCK_INVENTORY_COST_REVALUED requires the signed Entry.Stock module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('STOCK_INVENTORY_COST_REVALUED has a fixed Books-owned compensation contract and cannot be overridden by a posting rule.', 422, 'STOCK_COST_REVALUATION_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          stockCostRevaluationData = buildStockCostRevaluationPosting({
            resolvedLedger,
            sourceModuleGuid,
            entityId: cleanEntity,
            effectiveDate: validDate,
            payload,
          });
          lines = stockCostRevaluationData.lines;
        } else if (cleanType === 'STOCK_INVENTORY_MOVEMENT_REVERSED') {
          if (cleanSource !== 'entry.stock' || !verifiedModuleProducer) {
            throw new LedgerError('STOCK_INVENTORY_MOVEMENT_REVERSED requires the signed Entry.Stock module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('STOCK_INVENTORY_MOVEMENT_REVERSED has a fixed Books-owned reversal contract and cannot be overridden by a posting rule.', 422, 'STOCK_MOVEMENT_REVERSAL_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          stockMovementReversalData = buildStockMovementReversal({ resolvedLedger, sourceModuleGuid, entityId: cleanEntity, effectiveDate: validDate, externalRef: cleanRef, provenance: normalizedProvenance, verifiedProvenance, payload });
          lines = [];
        } else         if (cleanType === 'LEASE_NOVATED_OPENING_RECORDED') {
          if (resolveCanonicalModuleId(cleanSource, { allowExternal: false }) !== 'entry.lease' || !verifiedModuleProducer) {
            throw new LedgerError('LEASE_NOVATED_OPENING_RECORDED requires the signed Entry.Lease module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('LEASE_NOVATED_OPENING_RECORDED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'NOVATED_OPENING_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          novatedOpeningData = buildNovatedOpeningBalancePosting({ resolvedLedger, sourceModuleGuid, payload });
          const existingOpening = db.prepare(
            'SELECT id FROM novated_opening_balance_postings WHERE entity_id = ? AND ledger_id = ? AND source_system = ? AND profile_id = ? AND opening_version = ?'
          ).get(cleanEntity, Number(resolvedLedger.id), cleanSource, novatedOpeningData.profileId, novatedOpeningData.openingVersion);
          if (existingOpening) {
            throw new LedgerError('This Novated profile opening version has already been posted. Reverse the prior version before posting a replacement.', 409, 'NOVATED_OPENING_VERSION_ALREADY_POSTED', {
              profileId: novatedOpeningData.profileId, openingVersion: novatedOpeningData.openingVersion, existingPostingId: Number(existingOpening.id), nonRetryable: true,
            });
          }
          lines = novatedOpeningData.lines;
        } else if (cleanType === 'LEASE_NOVATED_OPENING_REVERSED') {
          if (resolveCanonicalModuleId(cleanSource, { allowExternal: false }) !== 'entry.lease' || !verifiedModuleProducer) {
            throw new LedgerError('LEASE_NOVATED_OPENING_REVERSED requires the signed Entry.Lease module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('LEASE_NOVATED_OPENING_REVERSED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'NOVATED_OPENING_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          novatedOpeningReversalData = buildNovatedOpeningBalanceReversal({
            resolvedLedger, sourceModuleGuid, entityId: cleanEntity, payload,
          });
          lines = novatedOpeningReversalData.lines;
        } else if (cleanType === 'LEASE_MODIFIED_OR_REMEASURED') {
          if (resolveCanonicalModuleId(cleanSource, { allowExternal: false }) !== 'entry.lease' || !verifiedModuleProducer) {
            throw new LedgerError('LEASE_MODIFIED_OR_REMEASURED requires the signed Entry.Lease module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('LEASE_MODIFIED_OR_REMEASURED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'LEASE_REMEASUREMENT_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          const leaseRemeasurementData = buildLeaseRemeasurementPosting({
            resolvedLedger, sourceModuleGuid, payload,
          });
          lines = leaseRemeasurementData.lines;
        } else if (cleanType === 'LEASE_LIABILITY_RECLASSIFIED') {
          if (resolveCanonicalModuleId(cleanSource, { allowExternal: false }) !== 'entry.lease' || !verifiedModuleProducer) {
            throw new LedgerError('LEASE_LIABILITY_RECLASSIFIED requires the signed Entry.Lease module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('LEASE_LIABILITY_RECLASSIFIED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'LEASE_RECLASSIFICATION_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          const leaseReclassificationData = buildLeaseLiabilityReclassificationPosting({
            resolvedLedger, sourceModuleGuid, effectiveDate: validDate, payload,
          });
          lines = leaseReclassificationData.lines;
        } else if (cleanType === 'LEASE_CASUALTY_OR_TERMINATED') {
          if (resolveCanonicalModuleId(cleanSource, { allowExternal: false }) !== 'entry.lease' || !verifiedModuleProducer) {
            throw new LedgerError('LEASE_CASUALTY_OR_TERMINATED requires the signed Entry.Lease module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('LEASE_CASUALTY_OR_TERMINATED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'LEASE_TERMINATION_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          const leaseTerminationData = buildLeaseTerminationPosting({
            resolvedLedger, sourceModuleGuid, payload,
          });
          lines = leaseTerminationData.lines;
        } else if (cleanType === 'TREASURY_AR_RECEIPT_SETTLED') {
          if (cleanSource !== 'entry.treasury' || !verifiedModuleProducer || !sourceModuleGuid) {
            throw new LedgerError('TREASURY_AR_RECEIPT_SETTLED requires the signed Entry.Treasury module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('TREASURY_AR_RECEIPT_SETTLED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'TREASURY_AR_SETTLEMENT_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          settlementData = buildTreasuryArReceiptSettlement({
            resolvedLedger,
            sourceModuleGuid,
            entityId: cleanEntity,
            payload,
          });
          lines = settlementData.lines;
        } else if (cleanType === 'TREASURY_AP_PAYMENT_SETTLED') {
          if (cleanSource !== 'entry.treasury' || !verifiedModuleProducer || !sourceModuleGuid) {
            throw new LedgerError('TREASURY_AP_PAYMENT_SETTLED requires the signed Entry.Treasury module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('TREASURY_AP_PAYMENT_SETTLED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'TREASURY_AP_SETTLEMENT_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          apSettlementData = buildTreasuryApPaymentSettlement({
            resolvedLedger,
            sourceModuleGuid,
            entityId: cleanEntity,
            payload,
          });
          lines = apSettlementData.lines;
        } else if (cleanType === 'TREASURY_AP_PAYMENT_RETURNED') {
          if (cleanSource !== 'entry.treasury' || !verifiedModuleProducer || !sourceModuleGuid) {
            throw new LedgerError('TREASURY_AP_PAYMENT_RETURNED requires the signed Entry.Treasury module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          if (matchedRule) {
            throw new LedgerError('TREASURY_AP_PAYMENT_RETURNED has a fixed Books-owned posting contract and cannot be overridden by a configurable posting rule.', 422, 'TREASURY_AP_RETURN_POSTING_RULE_FORBIDDEN', { nonRetryable: true });
          }
          apReturnData = buildTreasuryApPaymentReturn({
            resolvedLedger,
            sourceModuleGuid,
            entityId: cleanEntity,
            payload,
          });
          lines = apReturnData.lines;
        } else if (cleanType === 'TREASURY_PROVIDER_PAYMENT_POSTED') {
          if (cleanSource !== 'entry.treasury' || !verifiedModuleProducer || !sourceModuleGuid) {
            throw new LedgerError('TREASURY_PROVIDER_PAYMENT_POSTED requires the signed Entry.Treasury module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          providerPaymentData = buildTreasuryProviderPaymentPosting({
            resolvedLedger,
            sourceModuleGuid,
            entityId: cleanEntity,
            matchedRule,
            payload,
          });
          lines = providerPaymentData.lines;
        } else if (cleanType === 'PAYABLES_INVOICE_POSTED') {
          const subtotalCents = Number(payload.subtotalCents);
          const taxAccount = Number(payload.taxCents) > 0
            ? ledger.listAccounts(resolvedLedger.id).find((account) => Number(account.id) === Number(matchedRule.taxAccountId))
            : null;
          lines = buildLinesFromPostingRule(matchedRule, subtotalCents, {
            taxAccountType: taxAccount?.type || null,
            taxAccountIsContra: taxAccount?.isContra ?? null,
            taxAccountNormalBalance: taxAccount?.normalSide || null,
          });
          if (isPositiveInt(payload.invoiceId) && isPositiveInt(payload.supplierId)) {
            payablesInvoiceProvenanceData = {
              invoiceId: Number(payload.invoiceId),
              supplierId: Number(payload.supplierId),
              apControlAccountId: Number(matchedRule.creditAccountId),
              amountCents: Number(payload.totalCents ?? payload.amountCents ?? (subtotalCents + Number(payload.taxCents || 0))),
              currency: String(payload.currency || resolvedLedger.currency || '').trim().toUpperCase(),
            };
          }
        } else if (matchedRule) {
          const amountCents = payload.amountCents !== undefined
            ? parsePositiveCents(payload.amountCents, 'Event amount')
            : parsePositiveDecimalToCents(payload.amount, 'Event amount');
          const costBasisCents = Number(payload?.costBasisCents);
          const realizedGainCents = Number(payload?.realizedGainCents || 0);
          if (['AR_INVOICE_POSTED', 'AR_CREDIT_MEMO_POSTED', 'AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED'].includes(cleanType)) {
            // Books independently validates the line classifications and derives
            // the taxable subtotal from its own configured tax-code records.
            const subtotalCents = Number(payload.subtotalCents ?? amountCents);
            const taxCents = Number(payload.taxCents ?? 0);
            if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0 ||
                !Number.isSafeInteger(taxCents) || taxCents < 0 || subtotalCents + taxCents !== amountCents) {
              throw new LedgerError('AR document subtotal and tax must be non-negative integer cents that sum to amountCents.', 400, 'INVALID_AR_EVENT_AMOUNTS', { nonRetryable: true });
            }
            if (!Array.isArray(payload.lines) || payload.lines.length === 0 || payload.lines.length > 500) {
              throw new LedgerError('AR invoice, credit memo and adjustment events require between 1 and 500 classified lines.', 400, 'INVALID_AR_TAX_LINES', { nonRetryable: true });
            }
            let lineSubtotalCents = 0;
            let taxableSubtotalCents = 0;
            const seenLineNumbers = new Set();
            const seenSourceLineIds = new Set();
            const isCreditMemo = cleanType === 'AR_CREDIT_MEMO_POSTED';
            const isAdjustment = cleanType === 'AR_DEBIT_MEMO_POSTED' || cleanType === 'AR_LATE_FEE_POSTED';
            const originalInvoiceId = Number(payload.originalInvoiceId || 0);
            const sourceInvoiceId = Number(payload.invoiceId || 0);
            const sourceGuid = String(sourceModuleGuid || cleanSource).trim();
            const relatedInvoiceId = Number(payload.relatedInvoiceId || 0);
            if (!sourceGuid || (isCreditMemo && (!Number.isSafeInteger(originalInvoiceId) || originalInvoiceId <= 0)) ||
                (!isCreditMemo && (!Number.isSafeInteger(sourceInvoiceId) || sourceInvoiceId <= 0)) ||
                (isAdjustment && (
                  !Number.isSafeInteger(relatedInvoiceId) || relatedInvoiceId <= 0 ||
                  relatedInvoiceId === sourceInvoiceId ||
                  payload.invoiceType !== (cleanType === 'AR_DEBIT_MEMO_POSTED' ? 'DEBIT_MEMO' : 'LATE_FEE')
                ))) {
              throw new LedgerError('Receivables tax events must identify their document and every adjustment must identify a distinct source invoice with a matching document type.', 400, 'AR_SOURCE_INVOICE_REQUIRED', { nonRetryable: true });
            }
            if (isAdjustment) {
              const sourceAllocation = db.prepare(`
                SELECT 1 AS found FROM ar_invoice_tax_allocations
                WHERE ledger_id = ? AND source_module_guid = ? AND invoice_id = ?
                LIMIT 1
              `).get(resolvedLedger.id, sourceGuid, relatedInvoiceId);
              if (!sourceAllocation) {
                throw new LedgerError('Debit memos and late fees can only adjust an invoice already posted in Books by this Receivables producer.', 409, 'AR_ADJUSTMENT_SOURCE_NOT_POSTED', { relatedInvoiceId, nonRetryable: true });
              }
            }
            const taxCodeGroupsById = new Map();
            for (const [index, line] of payload.lines.entries()) {
              const lineNumber = Number(line?.lineNumber);
              const lineAmountCents = Number(line?.amountCents);
              const sourceLineId = Number(line?.sourceLineId);
              const taxCode = String(line?.taxCode || '').trim();
              if (!Number.isSafeInteger(lineNumber) || lineNumber <= 0 || seenLineNumbers.has(lineNumber) ||
                  !Number.isSafeInteger(sourceLineId) || sourceLineId <= 0 || seenSourceLineIds.has(sourceLineId) ||
                  !Number.isSafeInteger(lineAmountCents) || lineAmountCents < 0 || !taxCode) {
                throw new LedgerError(`AR tax line ${index + 1} requires unique positive line and source IDs, a non-negative integer amount, and a tax code.`, 400, 'INVALID_AR_TAX_LINE', { nonRetryable: true });
              }
              seenLineNumbers.add(lineNumber);
              seenSourceLineIds.add(sourceLineId);
              lineSubtotalCents += lineAmountCents;
              if (!Number.isSafeInteger(lineSubtotalCents)) throw new LedgerError('AR line subtotal exceeds the supported integer-cent range.', 400, 'INVALID_AR_TAX_LINES', { nonRetryable: true });
              let configuredTaxCode;
              if (isCreditMemo) {
                const original = db.prepare(`
                  SELECT a.tax_code_id AS taxCodeId, a.tax_code_version_id AS versionId,
                         a.tax_rate_bps AS rateBps, a.applies_to AS appliesTo,
                         a.is_recoverable AS isRecoverable, a.report_category AS reportCategory,
                         tc.code
                  FROM ar_invoice_tax_allocations a
                  JOIN tax_codes tc ON tc.id = a.tax_code_id AND tc.ledger_id = a.ledger_id
                  WHERE a.ledger_id = ? AND a.source_module_guid = ? AND a.invoice_id = ? AND a.source_line_id = ?
                `).get(resolvedLedger.id, sourceGuid, originalInvoiceId, sourceLineId);
                if (!original) throw new LedgerError('Credit memo source line has no authoritative Books invoice tax allocation.', 409, 'AR_SOURCE_TAX_ALLOCATION_NOT_FOUND', { sourceLineId, originalInvoiceId, nonRetryable: true });
                if (String(original.code).toUpperCase() !== taxCode.toUpperCase() ||
                    (line.taxCodeId !== undefined && Number(line.taxCodeId) !== Number(original.taxCodeId)) ||
                    (line.taxRateBps !== undefined && Number(line.taxRateBps) !== Number(original.rateBps)) ||
                    (line.taxCodeVersionId !== undefined && Number(line.taxCodeVersionId || 0) !== Number(original.versionId || 0)) ||
                    (line.taxAppliesTo !== undefined && String(line.taxAppliesTo) !== String(original.appliesTo)) ||
                    (line.taxIsRecoverable !== undefined && Boolean(line.taxIsRecoverable) !== Boolean(original.isRecoverable)) ||
                    (line.taxReportCategory !== undefined && String(line.taxReportCategory) !== String(original.reportCategory))) {
                  throw new LedgerError('Credit memo tax provenance differs from the original posted invoice line.', 409, 'AR_SOURCE_TAX_PROVENANCE_MISMATCH', { sourceLineId, nonRetryable: true });
                }
                configuredTaxCode = {
                  id: Number(original.taxCodeId), code: original.code,
                  versionId: original.versionId === null ? null : Number(original.versionId),
                  rateBps: Number(original.rateBps), appliesTo: original.appliesTo,
                  isRecoverable: Number(original.isRecoverable), reportCategory: original.reportCategory,
                  isActive: 1,
                };
              } else {
                const knownTaxCode = db.prepare(
                  'SELECT id FROM tax_codes WHERE ledger_id = ? AND code = ? COLLATE NOCASE'
                ).get(resolvedLedger.id, taxCode);
                if (!knownTaxCode) {
                  throw new LedgerError(`Books tax code "${taxCode}" is not configured for this ledger.`, 422, 'AR_TAX_CODE_INVALID', { taxCode, nonRetryable: true });
                }
                const hasTaxSnapshot = Number.isSafeInteger(Number(line.taxCodeVersionId)) && Number(line.taxCodeVersionId) > 0;
                configuredTaxCode = hasTaxSnapshot
                  ? db.prepare(`
                    SELECT tc.id, tc.code, v.id AS versionId, v.rate_bps AS rateBps,
                           v.applies_to AS appliesTo, v.is_recoverable AS isRecoverable,
                           v.report_category AS reportCategory, v.is_active AS isActive
                    FROM tax_codes tc
                    JOIN tax_code_versions v ON v.tax_code_id = tc.id AND v.ledger_id = tc.ledger_id
                    WHERE tc.ledger_id = ? AND tc.code = ? COLLATE NOCASE
                      AND v.id = ? AND v.effective_from <= ?
                      AND v.id = (
                        SELECT latest.id FROM tax_code_versions latest
                        WHERE latest.ledger_id = tc.ledger_id AND latest.tax_code_id = tc.id
                          AND latest.effective_from <= ?
                        ORDER BY latest.effective_from DESC, latest.id DESC LIMIT 1
                      )
                  `).get(resolvedLedger.id, taxCode, Number(line.taxCodeVersionId), validDate, validDate)
                  : db.prepare(`
                    SELECT tc.id, tc.code, v.id AS versionId, v.rate_bps AS rateBps,
                           v.applies_to AS appliesTo, v.is_recoverable AS isRecoverable,
                           v.report_category AS reportCategory, v.is_active AS isActive
                    FROM tax_codes tc
                    JOIN tax_code_versions v ON v.tax_code_id = tc.id AND v.ledger_id = tc.ledger_id
                    WHERE tc.ledger_id = ? AND tc.code = ? COLLATE NOCASE AND v.effective_from <= ?
                    ORDER BY v.effective_from DESC, v.id DESC LIMIT 1
                  `).get(resolvedLedger.id, taxCode, validDate);
                if (!configuredTaxCode ||
                    (line.taxCodeId !== undefined && Number(configuredTaxCode.id) !== Number(line.taxCodeId)) ||
                    (line.taxRateBps !== undefined && Number(configuredTaxCode.rateBps) !== Number(line.taxRateBps)) ||
                    (line.taxAppliesTo !== undefined && String(configuredTaxCode.appliesTo) !== String(line.taxAppliesTo)) ||
                    (line.taxIsRecoverable !== undefined && Boolean(configuredTaxCode.isRecoverable) !== Boolean(line.taxIsRecoverable)) ||
                    (line.taxReportCategory !== undefined && String(configuredTaxCode.reportCategory) !== String(line.taxReportCategory)) ||
                    Number(configuredTaxCode.isActive) !== 1 ||
                    !['both', 'sales'].includes(String(configuredTaxCode.appliesTo || '').toLowerCase())) {
                  throw new LedgerError(`AR line ${index + 1} has no valid Books tax-code version for its invoice date.`, 422, 'AR_TAX_CODE_VERSION_INVALID', { taxCode, effectiveDate: validDate, nonRetryable: true });
                }
              }
              const rateBps = Number(configuredTaxCode.rateBps);
              const taxCodeId = Number(configuredTaxCode.id);
              if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10000 || !Number.isSafeInteger(taxCodeId) || taxCodeId <= 0) {
                throw new LedgerError(`Books tax code "${taxCode}" has invalid configuration.`, 422, 'AR_TAX_CODE_RATE_INVALID', { taxCode, nonRetryable: true });
              }
              if (rateBps > 0) {
                taxableSubtotalCents += lineAmountCents;
                if (!Number.isSafeInteger(taxableSubtotalCents)) throw new LedgerError('AR taxable subtotal exceeds the supported integer-cent range.', 400, 'INVALID_AR_TAX_LINES', { nonRetryable: true });
              }
              const group = taxCodeGroupsById.get(taxCodeId) || {
                taxCodeId, code: String(configuredTaxCode.code), versionId: configuredTaxCode.versionId,
                rateBps, appliesTo: configuredTaxCode.appliesTo,
                isRecoverable: Number(configuredTaxCode.isRecoverable || 0),
                reportCategory: configuredTaxCode.reportCategory || 'standard',
                netAmountCents: 0, taxAmountCents: 0, taxRemainder: 0n, lines: [],
              };
              if (group.rateBps !== rateBps || Number(group.versionId || 0) !== Number(configuredTaxCode.versionId || 0)) {
                throw new LedgerError('One invoice cannot apply multiple versions of the same tax code.', 422, 'AR_TAX_CODE_VERSION_CONFLICT', { taxCode, nonRetryable: true });
              }
              group.netAmountCents += lineAmountCents;
              if (!Number.isSafeInteger(group.netAmountCents)) throw new LedgerError('AR tax-code subtotal exceeds the supported integer-cent range.', 400, 'INVALID_AR_TAX_LINES', { nonRetryable: true });
              group.lines.push({ sourceLineId, lineNumber, amountCents: lineAmountCents, taxAmountCents: 0 });
              taxCodeGroupsById.set(taxCodeId, group);
            }
            if (lineSubtotalCents !== subtotalCents) throw new LedgerError('AR line amounts must sum exactly to subtotalCents.', 422, 'AR_TAX_LINE_SUBTOTAL_MISMATCH', { lineSubtotalCents, subtotalCents, nonRetryable: true });

            const taxTreatment = String(matchedRule.taxTreatment || 'NONE').toUpperCase();
            let postingTaxRateBps = 0;
            if (taxTreatment === 'TAX_EXCLUSIVE') {
              postingTaxRateBps = Number(matchedRule.taxRateBps || 0);
              if (!Number.isSafeInteger(postingTaxRateBps) || postingTaxRateBps <= 0) throw new LedgerError('Taxable AR posting rules require a positive integer tax rate.', 422, 'AR_TAX_RULE_INVALID', { postingRuleId: matchedRule.id, nonRetryable: true });
              for (const group of (isCreditMemo ? [] : taxCodeGroupsById.values())) {
                if (group.rateBps > 0 && group.rateBps !== postingTaxRateBps) throw new LedgerError(`AR tax code "${group.code}" does not match the configured posting-rule rate.`, 422, 'AR_TAX_CODE_RATE_MISMATCH', { taxCode: group.code, taxCodeRateBps: group.rateBps, postingTaxRateBps, nonRetryable: true });
              }
            } else if (taxCents > 0 || taxableSubtotalCents > 0) {
              throw new LedgerError('Taxable AR invoices, credit memos and source-invoice adjustments require a TAX_EXCLUSIVE Books posting rule.', 422, 'AR_TAX_RULE_REQUIRED', { postingRuleId: matchedRule.id, taxTreatment, taxableSubtotalCents, nonRetryable: true });
            }

            if (isCreditMemo) {
              const existingCreditMemo = db.prepare(`SELECT credit_memo_id FROM ar_credit_memo_tax_events WHERE ledger_id = ? AND source_module_guid = ? AND credit_memo_id = ?`).get(resolvedLedger.id, sourceGuid, sourceInvoiceId);
              if (existingCreditMemo) throw new LedgerError('This Receivables credit memo has already been posted with a different event identity.', 409, 'AR_CREDIT_MEMO_ALREADY_POSTED', { creditMemoId: sourceInvoiceId, nonRetryable: true });
              db.prepare(`INSERT INTO ar_credit_memo_tax_events (ledger_id, source_module_guid, credit_memo_id, original_invoice_id, idempotency_key) VALUES (?, ?, ?, ?, ?)`)
                .run(resolvedLedger.id, sourceGuid, sourceInvoiceId, originalInvoiceId, cleanKey);
            } else {
              const existingInvoice = db.prepare(`SELECT source_line_id FROM ar_invoice_tax_allocations WHERE ledger_id = ? AND source_module_guid = ? AND invoice_id = ? LIMIT 1`).get(resolvedLedger.id, sourceGuid, sourceInvoiceId);
              if (existingInvoice) throw new LedgerError('This Receivables invoice has already been posted with a different event identity.', 409, 'AR_INVOICE_ALREADY_POSTED', { invoiceId: sourceInvoiceId, nonRetryable: true });
            }

            let expectedTaxCents = 0;
            if (isCreditMemo) {
              for (const group of taxCodeGroupsById.values()) {
                for (const sourceLine of group.lines) {
                  const original = db.prepare(`
                    SELECT tax_code_id AS taxCodeId, tax_rate_bps AS taxRateBps, net_amount_cents AS netAmountCents,
                           tax_amount_cents AS taxAmountCents, credited_net_cents AS creditedNetCents, credited_tax_cents AS creditedTaxCents
                    FROM ar_invoice_tax_allocations
                    WHERE ledger_id = ? AND source_module_guid = ? AND invoice_id = ? AND source_line_id = ?
                  `).get(resolvedLedger.id, sourceGuid, originalInvoiceId, sourceLine.sourceLineId);
                  if (!original) throw new LedgerError('Credit memo source line has no authoritative Books invoice tax allocation.', 409, 'AR_SOURCE_TAX_ALLOCATION_NOT_FOUND', { sourceLineId: sourceLine.sourceLineId, originalInvoiceId, nonRetryable: true });
                  if (Number(original.taxCodeId) !== Number(group.taxCodeId) || Number(original.taxRateBps) !== Number(group.rateBps)) throw new LedgerError('Credit memo tax classification or rate differs from the original posted invoice line.', 409, 'AR_SOURCE_TAX_PROVENANCE_MISMATCH', { sourceLineId: sourceLine.sourceLineId, originalTaxCodeId: Number(original.taxCodeId), suppliedTaxCodeId: Number(group.taxCodeId), originalTaxRateBps: Number(original.taxRateBps), suppliedTaxRateBps: Number(group.rateBps), nonRetryable: true });
                  const originalNetCents = Number(original.netAmountCents);
                  const originalTaxCents = Number(original.taxAmountCents);
                  const creditedNetCents = Number(original.creditedNetCents);
                  const creditedTaxCents = Number(original.creditedTaxCents);
                  if (!Number.isSafeInteger(originalNetCents) || originalNetCents <= 0 || !Number.isSafeInteger(originalTaxCents) || originalTaxCents < 0 ||
                      !Number.isSafeInteger(creditedNetCents) || creditedNetCents < 0 || !Number.isSafeInteger(creditedTaxCents) || creditedTaxCents < 0 ||
                      sourceLine.amountCents > originalNetCents - creditedNetCents) throw new LedgerError('Credit memo source-line amount exceeds the remaining original invoice allocation.', 409, 'AR_SOURCE_LINE_CREDIT_EXCEEDED', { sourceLineId: sourceLine.sourceLineId, nonRetryable: true });
                  const nextCreditedNet = creditedNetCents + sourceLine.amountCents;
                  const cumulativeTax = Number((BigInt(originalTaxCents) * BigInt(nextCreditedNet) * 2n + BigInt(originalNetCents)) / (2n * BigInt(originalNetCents)));
                  const taxDelta = cumulativeTax - creditedTaxCents;
                  if (!Number.isSafeInteger(taxDelta) || taxDelta < 0 || cumulativeTax > originalTaxCents) throw new LedgerError('Cumulative credit memo tax reversal is inconsistent with the original invoice-line allocation.', 409, 'AR_SOURCE_TAX_REVERSAL_INVALID', { sourceLineId: sourceLine.sourceLineId, nonRetryable: true });
                  sourceLine.taxAmountCents = taxDelta;
                  group.taxAmountCents += taxDelta;
                  expectedTaxCents += taxDelta;
                  lineTaxAllocations.push({
                    sourceLineId: sourceLine.sourceLineId, taxCodeId: Number(group.taxCodeId),
                    taxCodeVersionId: group.versionId === null ? null : Number(group.versionId),
                    taxRateBps: Number(group.rateBps), appliesTo: group.appliesTo,
                    isRecoverable: Boolean(group.isRecoverable), reportCategory: group.reportCategory,
                    netAmountCents: sourceLine.amountCents, taxAmountCents: taxDelta,
                  });
                  db.prepare(`UPDATE ar_invoice_tax_allocations SET credited_net_cents = ?, credited_tax_cents = ? WHERE ledger_id = ? AND source_module_guid = ? AND invoice_id = ? AND source_line_id = ?`)
                    .run(nextCreditedNet, cumulativeTax, resolvedLedger.id, sourceGuid, originalInvoiceId, sourceLine.sourceLineId);
                }
              }
            } else {
              expectedTaxCents = Number((BigInt(taxableSubtotalCents) * BigInt(postingTaxRateBps) * 2n + 10000n) / 20000n);
            }
            if (expectedTaxCents !== taxCents) throw new LedgerError(isCreditMemo ? 'Credit memo tax cents must equal the cumulative tax reversal calculated from the original posted invoice lines.' : 'Receivables tax cents do not match the configured Books posting-rule tax rate applied to the taxable line subtotal.', 422, 'AR_TAX_AMOUNT_MISMATCH', { postingRuleId: matchedRule.id, expectedTaxCents, suppliedTaxCents: taxCents, nonRetryable: true });
            let taxAccount = null;
            if (taxCents > 0) {
              taxAccount = ledger.listAccounts(resolvedLedger.id).find(
                (account) => Number(account.id) === Number(matchedRule.taxAccountId)
              );
              if (!taxAccount || !taxAccount.isActive || taxAccount.type !== 'liability' ||
                  taxAccount.isContra || String(taxAccount.normalSide || '').toLowerCase() !== 'credit') {
                throw new LedgerError(
                  'Taxable AR invoices and credit memos require an active credit-normal liability tax account on the posting rule.',
                  422,
                  'AR_TAX_ACCOUNT_REQUIRED',
                  { postingRuleId: matchedRule.id, taxAccountId: matchedRule.taxAccountId || null, nonRetryable: true }
                );
              }
            }

            const taxCodeGroups = [...taxCodeGroupsById.values()].sort((left, right) => left.taxCodeId - right.taxCodeId);
            if (!isCreditMemo) {
              const positiveRateGroups = taxCodeGroups.filter((group) => group.rateBps > 0);
              let baseAllocatedTaxCents = 0;
              for (const group of positiveRateGroups) {
                const numerator = BigInt(group.netAmountCents) * BigInt(group.rateBps);
                group.taxAmountCents = Number(numerator / 10000n);
                group.taxRemainder = numerator % 10000n;
                baseAllocatedTaxCents += group.taxAmountCents;
              }
              const roundingCents = taxCents - baseAllocatedTaxCents;
              if (!Number.isSafeInteger(roundingCents) || roundingCents < 0 || roundingCents > positiveRateGroups.length) {
                throw new LedgerError('Tax-code allocation could not reconcile to the validated invoice tax amount.', 422, 'AR_TAX_ALLOCATION_INVALID', { nonRetryable: true });
              }
              const roundingOrder = [...positiveRateGroups].sort((left, right) => {
                if (left.taxRemainder === right.taxRemainder) return left.taxCodeId - right.taxCodeId;
                return left.taxRemainder > right.taxRemainder ? -1 : 1;
              });
              for (let index = 0; index < roundingCents; index += 1) {
                roundingOrder[index].taxAmountCents += 1;
              }
            }

            if (!isCreditMemo) {
              for (const group of taxCodeGroups) {
                let allocatedBaseCents = 0;
                const lineRemainders = [];
                for (const sourceLine of group.lines) {
                  const numerator = BigInt(sourceLine.amountCents) * BigInt(group.rateBps);
                  sourceLine.taxAmountCents = Number(numerator / 10000n);
                  sourceLine.taxRemainder = numerator % 10000n;
                  allocatedBaseCents += sourceLine.taxAmountCents;
                  lineRemainders.push(sourceLine);
                }
                const lineRoundingCents = group.taxAmountCents - allocatedBaseCents;
                if (!Number.isSafeInteger(lineRoundingCents) || lineRoundingCents < 0 || lineRoundingCents > lineRemainders.length) {
                  throw new LedgerError('Invoice-line tax allocation could not reconcile to its tax-code group.', 422, 'AR_TAX_LINE_ALLOCATION_INVALID', { taxCodeId: group.taxCodeId, nonRetryable: true });
                }
                lineRemainders.sort((left, right) => {
                  if (left.taxRemainder === right.taxRemainder) return left.lineNumber - right.lineNumber;
                  return left.taxRemainder > right.taxRemainder ? -1 : 1;
                });
                for (let index = 0; index < lineRoundingCents; index += 1) lineRemainders[index].taxAmountCents += 1;
                for (const sourceLine of group.lines) {
                  const allocation = {
                    sourceLineId: sourceLine.sourceLineId, taxCodeId: Number(group.taxCodeId),
                    taxCodeVersionId: group.versionId === null ? null : Number(group.versionId),
                    taxRateBps: Number(group.rateBps), appliesTo: group.appliesTo,
                    isRecoverable: Boolean(group.isRecoverable), reportCategory: group.reportCategory,
                    netAmountCents: sourceLine.amountCents, taxAmountCents: sourceLine.taxAmountCents,
                  };
                  lineTaxAllocations.push(allocation);
                  db.prepare(`
                    INSERT INTO ar_invoice_tax_allocations (
                      ledger_id, source_module_guid, invoice_id, source_line_id, line_number,
                      tax_code_id, tax_code_version_id, tax_rate_bps, applies_to,
                      is_recoverable, report_category, net_amount_cents, tax_amount_cents
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  `).run(resolvedLedger.id, sourceGuid, sourceInvoiceId, sourceLine.sourceLineId,
                    sourceLine.lineNumber, group.taxCodeId, group.versionId, group.rateBps,
                    group.appliesTo, group.isRecoverable, group.reportCategory,
                    sourceLine.amountCents, sourceLine.taxAmountCents);
                }
              }
            }

            lines = [];
            if (!isCreditMemo) {
              lines.push({
                accountId: matchedRule.debitAccountId,
                debit: formatCentsToDecimal(amountCents),
                credit: '0',
              });
            }
            const revenueAccountId = isCreditMemo ? matchedRule.debitAccountId : matchedRule.creditAccountId;
            const taxAccountId = taxAccount?.id ?? matchedRule.taxAccountId;
            for (const group of taxCodeGroups) {
              const taxMetadata = {
                taxCodeId: group.taxCodeId,
                taxCodeVersionId: group.versionId,
                taxRateBps: group.rateBps,
                taxAppliesTo: group.appliesTo,
                taxIsRecoverable: group.isRecoverable,
                taxReportCategory: group.reportCategory,
                netAmountCents: group.netAmountCents,
                taxAmountCents: group.taxAmountCents,
              };
              lines.push(isCreditMemo
                ? { accountId: revenueAccountId, debit: formatCentsToDecimal(group.netAmountCents), credit: '0' }
                : { accountId: revenueAccountId, debit: '0', credit: formatCentsToDecimal(group.netAmountCents) });
              taxLineMetadata.push({ lineIndex: lines.length - 1, ...taxMetadata });
              if (group.taxAmountCents > 0) {
                lines.push(isCreditMemo
                  ? { accountId: taxAccountId, debit: formatCentsToDecimal(group.taxAmountCents), credit: '0' }
                  : { accountId: taxAccountId, debit: '0', credit: formatCentsToDecimal(group.taxAmountCents) });
                taxLineMetadata.push({ lineIndex: lines.length - 1, ...taxMetadata });
              }
            }
            if (isCreditMemo) {
              lines.push({
                accountId: matchedRule.creditAccountId,
                debit: '0',
                credit: formatCentsToDecimal(amountCents),
              });
            }
          } else if (
            resolveCanonicalLedgerEventType(cleanType) === 'INVESTMENT_TRADE_SELL' &&
            Number.isSafeInteger(costBasisCents) &&
            costBasisCents > 0 &&
            realizedGainCents !== 0 &&
            costBasisCents + realizedGainCents === amountCents
          ) {
            lines = [
              { accountId: matchedRule.debitAccountId, debit: (amountCents / 100).toFixed(2), credit: '0' },
              { accountId: matchedRule.creditAccountId, debit: '0', credit: (costBasisCents / 100).toFixed(2) },
            ];
            if (realizedGainCents > 0) {
              const gainAcc =
                ledger.listAccounts(resolvedLedger.id).find((a) => a.type === 'income' && !a.isArchived && /capital\s+gain|realized\s+gain/i.test(a.name)) ||
                resolveAccountByIdOrFallback(resolvedLedger.id, null, ['income'], /investment.*income|other\s+income|income/i, 'Realized Capital Gain Account');
              lines.push({ accountId: gainAcc.id, debit: '0', credit: (realizedGainCents / 100).toFixed(2) });
            } else {
              const lossAcc =
                ledger.listAccounts(resolvedLedger.id).find((a) => a.type === 'expense' && !a.isArchived && /capital\s+loss|realized\s+loss/i.test(a.name)) ||
                resolveAccountByIdOrFallback(resolvedLedger.id, null, ['expense'], /investment.*loss|other\s+expense|expense/i, 'Realized Capital Loss Account');
              lines.push({ accountId: lossAcc.id, debit: (-realizedGainCents / 100).toFixed(2), credit: '0' });
            }
          } else {
            lines = buildLinesFromPostingRule(matchedRule, amountCents);
          }
          ruleDesc = postingRulesSvc.renderDescriptionTemplate(matchedRule.descriptionTemplate, {
            moduleKey: matchedRule.moduleKey,
            eventType: cleanType,
            externalRef: cleanRef,
            role: String(payload?.role || '*').toUpperCase(),
          });
        } else if (cleanType === 'PROJECT_COST_ALLOCATED' && payload.sourceBooksEventId) {
          const resolvedProjectCost = resolveProjectCostAllocationPosting(resolvedLedger.id, payload);
          lines = resolvedProjectCost.lines;
          projectCostAllocationData = resolvedProjectCost.allocationData;
        } else {
          lines = buildPostingLinesForEvent(resolvedLedger.id, cleanType, payload, { entityId: cleanEntity, effectiveDate: validDate, eventVersion });
        }

        if (cleanType === 'PROJECT_ASSET_CAPITALIZED') {
          if (cleanSource !== 'entry.projects' || !verifiedModuleProducer) {
            throw new LedgerError('PROJECT_ASSET_CAPITALIZED requires the signed Entry.Projects module producer identity.', 403, 'UNTRUSTED_EVENT_PRODUCER', { nonRetryable: true });
          }
          const expectedTransferCents = parsePositiveCents(payload.amountCents, 'Project CIP transfer amount');
          const debitLine = lines.find((line) => Number(line.debit || 0) > 0);
          const creditLine = lines.find((line) => Number(line.credit || 0) > 0);
          if (!debitLine || !creditLine || lines.length !== 2) {
            throw new LedgerError('PROJECT_ASSET_CAPITALIZED requires one fixed-asset debit line and one project CIP credit line.', 422, 'PROJECT_ASSET_CAPITALIZED_LINES_INVALID', { nonRetryable: true });
          }
          projectCipAssetData = {
            settlementContract: {
              kind: 'PROJECT_CIP_ASSET_TRANSFER',
              projectId: Number(payload.projectId),
              assetId: Number(payload.assetId),
              commissioningId: Number(payload.commissioningId),
              amountCents: expectedTransferCents,
              ledgerId: Number(resolvedLedger.id),
              debitAccountId: Number(debitLine.accountId),
              creditAccountId: Number(creditLine.accountId),
            },
          };
        }

        const cleanDesc =
          String(description || '').trim().slice(0, 200) ||
          ruleDesc ||
          `[${cleanSource}] ${cleanType}${cleanRef ? ` (${cleanRef})` : ''}`;

        recordCurrentTraceEvent('ledger.journal.creation.started', { eventType: cleanType, ledgerId: Number(resolvedLedger.id), postingRuleId: matchedRule ? Number(matchedRule.id) : null, lineCount: lines.length });
        const activeSettlementContract =
          settlementData?.settlementContract ||
          apSettlementData?.settlementContract ||
          apReturnData?.settlementContract ||
          providerPaymentData?.settlementContract ||
          projectCipAssetData?.settlementContract ||
          null;
        const effectiveEntryDate = apReturnData ? apReturnData.postingDate : validDate;
        let journalEntry;
        if (stockMovementReversalData) {
          const reversed = ledger.voidJournalEntry(
            stockMovementReversalData.originalJournalEntryId,
            { reason: stockMovementReversalData.reason, reversalDate: stockMovementReversalData.reversalDate },
            resolvedLedger.id,
            effectiveJournalActor,
            {
              trustedModuleReversal: true,
              channel: 'SUBLEDGER_API',
              moduleKey: 'entry.stock',
              moduleGuid: sourceModuleGuid,
              requestId: String(requestId || ''),
            }
          );
          journalEntry = reversed.reversalEntry;
        } else {
          journalEntry = ledger.createJournalEntry(
            {
              entryDate: effectiveEntryDate,
              description: cleanDesc,
              entryType: 'standard',
              autoReverse: cleanType === 'LOAN_LIABILITY_RECLASSIFIED',
              reverseDate: cleanType === 'LOAN_LIABILITY_RECLASSIFIED' ? payload.autoReverseDate : null,
              lines,
            },
            resolvedLedger.id,
            effectiveJournalActor,
            {
              trustedModuleProducer: Boolean(
                verifiedModuleProducer &&
                resolveEventNamespaceOwner(cleanType) &&
                resolveCanonicalModuleId(cleanSource, { allowExternal: false }) === resolveEventNamespaceOwner(cleanType)
              ),
              channel: activeSettlementContract ? 'CROSS_MODULE_SETTLEMENT' : (verifiedModuleProducer ? 'SUBLEDGER_API' : 'MANUAL_UI'),
              moduleKey: cleanSource,
              moduleGuid: sourceModuleGuid || null,
              settlementContract: activeSettlementContract,
              requestId: String(requestId || ''),
            }
          );
        }

        if (taxLineMetadata.length) {
          const journalLineColumns = new Set(
            db.prepare('PRAGMA table_info(journal_lines)').all().map((column) => column.name)
          );
          for (const requiredColumn of ['tax_code_id', 'tax_code_version_id', 'tax_rate_bps', 'tax_applies_to', 'tax_is_recoverable', 'tax_report_category', 'net_amount_cents', 'tax_amount_cents']) {
            if (!journalLineColumns.has(requiredColumn)) {
              throw new LedgerError('Books journal lines are missing required tax traceability columns.', 500, 'AR_TAX_TRACEABILITY_SCHEMA_REQUIRED', { nonRetryable: true });
            }
          }
          const insertedLines = db.prepare(
            'SELECT id FROM journal_lines WHERE entry_id = ? ORDER BY id'
          ).all(Number(journalEntry.id));
          const stampTaxLine = db.prepare(
            'UPDATE journal_lines SET tax_code_id = ?, tax_code_version_id = ?, tax_rate_bps = ?, tax_applies_to = ?, tax_is_recoverable = ?, tax_report_category = ?, net_amount_cents = ?, tax_amount_cents = ? WHERE id = ?'
          );
          for (const metadata of taxLineMetadata) {
            const inserted = insertedLines[metadata.lineIndex];
            if (!inserted) {
              throw new LedgerError('Books could not associate tax traceability metadata with its journal line.', 500, 'AR_TAX_TRACEABILITY_LINE_MISMATCH', { nonRetryable: true });
            }
            stampTaxLine.run(
              metadata.taxCodeId,
              metadata.taxCodeVersionId,
              metadata.taxRateBps,
              metadata.taxAppliesTo,
              metadata.taxIsRecoverable ? 1 : 0,
              metadata.taxReportCategory,
              metadata.netAmountCents,
              metadata.taxAmountCents,
              Number(inserted.id)
            );
          }
        }

        recordCurrentTraceEvent('ledger.journal.created', {
          eventType: cleanType,
          ledgerId: Number(resolvedLedger.id),
          journalEntryId: Number(journalEntry.id),
          postingRuleId: matchedRule ? Number(matchedRule.id) : null,
          lineCount: lines.length
        });
        
        const now = utcNowIso();
        let settlementId = null;
        if (settlementData) {
          const settlementInfo = db.prepare(
            'INSERT INTO treasury_ar_receipt_settlements (entity_id, ledger_id, source_ar_receipt_event_id, treasury_module_guid, treasury_transaction_id, treasury_account_id, statement_import_id, statement_file_sha256, statement_line_id, bank_gl_account_id, amount_cents, currency, idempotency_key, journal_entry_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(
            cleanEntity, Number(resolvedLedger.id), settlementData.sourceArReceiptEventId,
            String(sourceModuleGuid), settlementData.treasuryTransactionId,
            settlementData.treasuryAccountId, settlementData.statementImportId,
            settlementData.statementFileSha256, settlementData.statementLineId,
            settlementData.bankGlAccountId, settlementData.amountCents,
            settlementData.currency, cleanKey, Number(journalEntry.id), now
          );
          settlementId = Number(settlementInfo.lastInsertRowid);
        }
        const storedInitiatingActorId = normalizedProvenance?.initiatingActorId || dispatcherActorId;
        const storedInitiatingActorType = normalizedProvenance?.initiatingActorType || String(effectiveDispatcherActor?.principalType || (dispatcherActorId ? 'human' : ''));
        const storedInitiatingActorLabel = normalizedProvenance?.initiatingActorLabel || String(effectiveDispatcherActor?.username || effectiveDispatcherActor?.displayName || storedInitiatingActorId);
        const storedInitiatedAt = normalizedProvenance?.initiatedAt || now;
        const storedSourceActionRef = normalizedProvenance?.sourceActionRef || '';
        const storedSourceRecordRef = normalizedProvenance?.sourceRecordRef || '';
        const storedSourceAuditRef = normalizedProvenance?.sourceAuditRef || '';
        const storedSourceEventRef = normalizedProvenance?.sourceEventRef || '';

        const info = db
          .prepare(`
            INSERT INTO ledger_events_inbox (
              idempotency_key, event_type, source_system, entity_id, ledger_id,
              external_ref, request_id, payload_hash, journal_entry_id, created_at, result_json,
              initiating_actor_id, initiating_actor_type, initiating_actor_label, initiated_at,
              source_action_ref, source_record_ref, source_audit_ref, source_event_ref,
              dispatcher_actor_id, provenance_verified
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            cleanKey,
            cleanType,
            cleanSource,
            cleanEntity,
            resolvedLedger.id,
            cleanRef,
            String(requestId || ''),
            hash,
            Number(journalEntry.id),
            now,
            JSON.stringify({
              postingRuleId: matchedRule ? matchedRule.id : null,
              lineTaxAllocations,
              ...(settlementId ? { settlementId } : {}),
            }),
            storedInitiatingActorId,
            storedInitiatingActorType,
            storedInitiatingActorLabel,
            storedInitiatedAt,
            storedSourceActionRef,
            storedSourceRecordRef,
            storedSourceAuditRef,
            storedSourceEventRef,
            dispatcherActorId,
            normalizedProvenance ? 1 : 0
          );

        const booksEventId = Number(info.lastInsertRowid);
        if (projectCostAllocationData) {
          if (projectCostAllocationData.action === 'ALLOCATE') {
            db.prepare(`
              INSERT INTO project_cost_allocation_links (
                ledger_id, source_books_event_id, project_cost_event_id, allocation_identity,
                project_id, wbs_element_id, amount_cents, signed_amount_cents, is_reversal, status, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'ACTIVE', ?)
            `).run(
              Number(resolvedLedger.id),
              Number(projectCostAllocationData.sourceBooksEventId),
              booksEventId,
              projectCostAllocationData.allocationIdentity,
              Number(projectCostAllocationData.projectId),
              Number(projectCostAllocationData.wbsElementId),
              Number(projectCostAllocationData.amountCents),
              Number(projectCostAllocationData.amountCents),
              utcNowIso()
            );
          } else if (projectCostAllocationData.action === 'REVERSE') {
            db.prepare(`
              INSERT INTO project_cost_allocation_links (
                ledger_id, source_books_event_id, project_cost_event_id, original_books_event_id,
                allocation_identity, project_id, wbs_element_id, amount_cents, signed_amount_cents,
                is_reversal, status, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?)
            `).run(
              Number(resolvedLedger.id),
              Number(projectCostAllocationData.sourceBooksEventId),
              booksEventId,
              Number(projectCostAllocationData.originalBooksEventId),
              projectCostAllocationData.allocationIdentity,
              Number(projectCostAllocationData.projectId),
              Number(projectCostAllocationData.wbsElementId),
              Number(projectCostAllocationData.amountCents),
              -Number(projectCostAllocationData.amountCents),
              utcNowIso()
            );
            const updatedOriginal = db.prepare(`
              UPDATE project_cost_allocation_links
              SET status = 'REVERSED', reversed_by_books_event_id = ?
              WHERE id = ? AND status = 'ACTIVE'
            `).run(booksEventId, Number(projectCostAllocationData.originalLinkId));
            if (Number(updatedOriginal.changes) !== 1) {
              throw new LedgerError('Project cost allocation was already reversed by another event.', 409, 'PROJECT_COST_ALLOCATION_ALREADY_REVERSED', { nonRetryable: true });
            }
          }
        }
        if (stockMovementReversalData) {
          db.prepare(`
            INSERT INTO stock_inventory_event_reversals (
              entity_id, ledger_id, original_event_id, original_journal_entry_id,
              reversal_event_id, reversal_journal_entry_id, source_module_guid, reason, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            cleanEntity, Number(resolvedLedger.id),
            stockMovementReversalData.originalEventId, stockMovementReversalData.originalJournalEntryId,
            booksEventId, Number(journalEntry.id), stockMovementReversalData.sourceModuleGuid,
            stockMovementReversalData.reason, now
          );
        }
        if (stockCostRevaluationData) {
          db.prepare(`
            INSERT INTO stock_inventory_cost_revaluations (
              entity_id, ledger_id, source_module_guid,
              correction_id, replay_id, item_id,
              corrected_movement_id, affected_issue_movement_id,
              corrected_movement_books_event_id, corrected_movement_journal_entry_id,
              affected_issue_books_event_id, affected_issue_journal_entry_id,
              costing_method, recorded_cost_cents, recalculated_cost_cents, cost_delta_cents,
              compensation_event_id, compensation_journal_entry_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            cleanEntity, Number(resolvedLedger.id), stockCostRevaluationData.sourceModuleGuid,
            stockCostRevaluationData.correctionId, stockCostRevaluationData.replayId, stockCostRevaluationData.itemId,
            stockCostRevaluationData.correctedMovementId, stockCostRevaluationData.affectedIssueMovementId,
            stockCostRevaluationData.correctedEventId, stockCostRevaluationData.correctedJournalId,
            stockCostRevaluationData.affectedEventId, stockCostRevaluationData.affectedJournalId,
            stockCostRevaluationData.costingMethod, stockCostRevaluationData.recordedCostCents,
            stockCostRevaluationData.recalculatedCostCents, stockCostRevaluationData.costDeltaCents,
            booksEventId, Number(journalEntry.id), now
          );
        }
        let settlementRegisterId = null;
        let returnRegisterId = null;

        if (payablesInvoiceProvenanceData) {
          db.prepare(
            `INSERT INTO payables_invoice_provenance (
               entity_id, ledger_id, source_module_guid, invoice_id, supplier_id,
               source_event_id, journal_entry_id, ap_control_account_id, amount_cents, currency, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            cleanEntity, Number(resolvedLedger.id), String(sourceModuleGuid || ''),
            payablesInvoiceProvenanceData.invoiceId, payablesInvoiceProvenanceData.supplierId,
            booksEventId, Number(journalEntry.id), payablesInvoiceProvenanceData.apControlAccountId,
            payablesInvoiceProvenanceData.amountCents, payablesInvoiceProvenanceData.currency, now
          );
        }

        if (apSettlementData) {
          const apSetInfo = db.prepare(
            `INSERT INTO treasury_ap_payment_settlements (
               entity_id, ledger_id, payables_payment_batch_id, payables_payment_item_id,
               invoice_id, supplier_id, payment_item_idempotency_key, handoff_event_id, handoff_payload_sha256,
               source_invoice_event_id, source_invoice_journal_entry_id, payables_module_guid, ap_control_account_id,
               treasury_module_guid, treasury_payment_id, treasury_account_id, execution_reference, execution_recorded_at,
               treasury_transaction_id, statement_import_id, statement_file_sha256, source_format, parser_version,
               statement_line_id, line_number, parsed_record_sha256, bank_gl_account_id,
               amount_cents, currency, value_date, idempotency_key, books_ledger_event_id, journal_entry_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            cleanEntity, Number(resolvedLedger.id),
            apSettlementData.paymentBatchId, apSettlementData.paymentItemId,
            apSettlementData.invoiceId, apSettlementData.supplierId,
            apSettlementData.paymentItemIdempotencyKey, apSettlementData.handoffEventId, apSettlementData.handoffPayloadSha256,
            apSettlementData.sourceInvoiceEventId, apSettlementData.sourceInvoiceJournalEntryId,
            apSettlementData.payablesModuleGuid, apSettlementData.apControlAccountId,
            String(sourceModuleGuid), apSettlementData.treasuryPaymentId, apSettlementData.treasuryAccountId,
            apSettlementData.executionReference, apSettlementData.executionRecordedAt,
            apSettlementData.treasuryTransactionId, apSettlementData.statementImportId, apSettlementData.statementFileSha256,
            apSettlementData.sourceFormat, apSettlementData.parserVersion,
            apSettlementData.statementLineId, apSettlementData.lineNumber, apSettlementData.parsedRecordSha256,
            apSettlementData.bankGlAccountId, apSettlementData.amountCents, apSettlementData.currency,
            apSettlementData.valueDate, cleanKey, booksEventId, Number(journalEntry.id), now
          );
          settlementRegisterId = Number(apSetInfo.lastInsertRowid);
          db.prepare('UPDATE ledger_events_inbox SET result_json = ? WHERE id = ?').run(
            JSON.stringify({ postingRuleId: null, lineTaxAllocations, settlementRegisterId }),
            booksEventId
          );
        }

        if (apReturnData) {
          const apRetInfo = db.prepare(
            `INSERT INTO treasury_ap_payment_returns (
               entity_id, ledger_id, original_settlement_id, original_treasury_event_id,
               original_books_ledger_event_id, original_books_journal_entry_id,
               payables_payment_batch_id, payables_payment_item_id, invoice_id, supplier_id,
               treasury_module_guid, treasury_return_transaction_id,
               statement_import_id, statement_file_sha256, source_format, parser_version,
               statement_line_id, line_number, parsed_record_sha256,
               bank_gl_account_id, ap_control_account_id, amount_cents, currency,
               bank_value_date, posting_date, match_decision_id, match_approved_by,
               idempotency_key, books_ledger_event_id, journal_entry_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            cleanEntity, Number(resolvedLedger.id),
            apReturnData.originalSettlementId, apReturnData.originalTreasuryEventId,
            apReturnData.originalBooksLedgerEventId, apReturnData.originalBooksJournalEntryId,
            apReturnData.payablesPaymentBatchId, apReturnData.payablesPaymentItemId,
            apReturnData.invoiceId, apReturnData.supplierId,
            String(sourceModuleGuid), apReturnData.treasuryReturnTransactionId,
            apReturnData.statementImportId, apReturnData.statementFileSha256,
            apReturnData.sourceFormat, apReturnData.parserVersion,
            apReturnData.statementLineId, apReturnData.lineNumber, apReturnData.parsedRecordSha256,
            apReturnData.bankGlAccountId, apReturnData.apControlAccountId,
            apReturnData.amountCents, apReturnData.currency,
            apReturnData.bankValueDate, apReturnData.postingDate,
            apReturnData.matchDecisionId, apReturnData.matchApprovedBy,
            cleanKey, booksEventId, Number(journalEntry.id), now
          );
          returnRegisterId = Number(apRetInfo.lastInsertRowid);
          db.prepare('UPDATE ledger_events_inbox SET result_json = ? WHERE id = ?').run(
            JSON.stringify({
              postingRuleId: null,
              lineTaxAllocations,
              returnRegisterId,
              postingDate: apReturnData.postingDate,
              bankValueDate: apReturnData.bankValueDate,
            }),
            booksEventId
          );
        }

        let providerPaymentPostingId = null;
        if (providerPaymentData) {
          const postingInfo = db.prepare(
            `INSERT INTO treasury_provider_payment_postings
             (entity_id, ledger_id, treasury_module_guid, payment_id, source_account_id,
              bank_gl_account_id, debit_account_id, transaction_id, statement_import_id,
              statement_file_sha256, source_format, parser_version, statement_line_id,
              line_number, parsed_record_sha256, external_reference, amount_cents, currency,
              value_date, posted_date, idempotency_key, books_ledger_event_id,
              journal_entry_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            cleanEntity, Number(resolvedLedger.id), String(sourceModuleGuid),
            providerPaymentData.paymentId, providerPaymentData.sourceAccountId,
            providerPaymentData.bankGlAccountId, providerPaymentData.debitAccountId,
            providerPaymentData.transactionId, providerPaymentData.statementImportId,
            providerPaymentData.statementFileSha256, providerPaymentData.sourceFormat,
            providerPaymentData.parserVersion, providerPaymentData.statementLineId,
            providerPaymentData.lineNumber, providerPaymentData.parsedRecordSha256,
            providerPaymentData.externalReference, providerPaymentData.amountCents,
            providerPaymentData.currency, providerPaymentData.valueDate,
            providerPaymentData.postedDate, cleanKey, booksEventId,
            Number(journalEntry.id), now
          );
          providerPaymentPostingId = Number(postingInfo.lastInsertRowid);
          db.prepare('UPDATE ledger_events_inbox SET result_json = ? WHERE id = ?').run(
            JSON.stringify({
              postingRuleId: matchedRule ? matchedRule.id : null,
              lineTaxAllocations,
              providerPaymentPostingId,
            }),
            booksEventId
          );
        }

        if (novatedOpeningData) {
          db.prepare(
            'INSERT INTO novated_opening_balance_postings ' +
            '(entity_id, ledger_id, source_system, source_module_guid, profile_id, opening_version, source_event_id, idempotency_key, journal_entry_id, posting_lines_json, created_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(
            cleanEntity, Number(resolvedLedger.id), cleanSource, String(sourceModuleGuid || ''),
            novatedOpeningData.profileId, novatedOpeningData.openingVersion, Number(info.lastInsertRowid),
            cleanKey, Number(journalEntry.id), JSON.stringify(lines), now
          );
        }
        if (novatedOpeningReversalData) {
          const update = db.prepare(
            'UPDATE novated_opening_balance_postings SET reversed_by_event_id = ?, reversal_journal_entry_id = ?, reversal_reason = ? ' +
            'WHERE id = ? AND reversed_by_event_id IS NULL'
          ).run(
            Number(info.lastInsertRowid), Number(journalEntry.id), novatedOpeningReversalData.reason,
            novatedOpeningReversalData.postingId
          );
          if (Number(update.changes) !== 1) {
            throw new LedgerError('This Novated opening version was reversed by another event.', 409, 'NOVATED_OPENING_ALREADY_REVERSED', { nonRetryable: true });
          }
        }

        return {
          eventId: booksEventId,
          eventType: cleanType,
          journalEntryId: Number(journalEntry.id),
          postingRuleId: matchedRule ? matchedRule.id : null,
          status: 'posted',
          idempotentReplay: false,
          requestId: String(requestId || ''),
          createdAt: now,
          provenance: {
            verified: Boolean(normalizedProvenance),
            initiatingActorId: storedInitiatingActorId,
            initiatingActorType: storedInitiatingActorType,
            initiatingActorLabel: storedInitiatingActorLabel,
            initiatedAt: storedInitiatedAt,
            sourceActionRef: storedSourceActionRef,
            sourceRecordRef: storedSourceRecordRef,
            sourceAuditRef: storedSourceAuditRef,
            sourceEventRef: storedSourceEventRef,
            dispatcherActorId,
          },
          lineTaxAllocations,
          ...(settlementId ? { settlementId } : {}),
          ...(settlementRegisterId ? { settlementRegisterId } : {}),
          ...(providerPaymentPostingId ? { providerPaymentPostingId } : {}),
          ...(returnRegisterId ? {
            returnRegisterId,
            postingDate: apReturnData.postingDate,
            bankValueDate: apReturnData.bankValueDate,
          } : {}),
        };
      });
    } catch (err) {
      inLedgerEventTransaction = false;
      recordRejection(err);
      throw err;
    } finally {
      inLedgerEventTransaction = false;
    }
  }

  function listLedgerEventRejections({ ledgerId = null, sourceSystem = '', requestId = '', limit = 50 } = {}) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [resolvedLedger.id];
    if (sourceSystem) {
      clauses.push('source_system = ?');
      params.push(String(sourceSystem).trim());
    }
    if (requestId) {
      clauses.push('request_id = ?');
      params.push(String(requestId).trim());
    }
    const max = Math.min(200, Math.max(1, Number(limit || 50)));
    params.push(max);
    return db
      .prepare(`
        SELECT id AS rejectionId, idempotency_key AS idempotencyKey, event_type AS eventType,
               source_system AS sourceSystem, entity_id AS entityId, ledger_id AS ledgerId,
               external_ref AS externalRef, request_id AS requestId,
               error_code AS errorCode, error_message AS errorMessage,
               http_status AS httpStatus, created_at AS createdAt
        FROM ledger_events_rejections
        WHERE ${clauses.join(' AND ')}
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(...params);
  }

  function listLedgerEvents({ ledgerId = null, sourceSystem = '', requestId = '', limit = 50 } = {}) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [resolvedLedger.id];
    if (sourceSystem) {
      clauses.push('source_system = ?');
      params.push(String(sourceSystem).trim());
    }
    if (requestId) {
      clauses.push('request_id = ?');
      params.push(String(requestId).trim());
    }
    const max = Math.min(200, Math.max(1, Number(limit || 50)));
    params.push(max);
    return db
      .prepare(`
        SELECT id AS eventId, idempotency_key AS idempotencyKey, event_type AS eventType,
               source_system AS sourceSystem, entity_id AS entityId, ledger_id AS ledgerId,
               external_ref AS externalRef, request_id AS requestId,
               journal_entry_id AS journalEntryId, created_at AS createdAt,
               initiating_actor_id AS initiatingActorId,
               initiating_actor_type AS initiatingActorType,
               initiating_actor_label AS initiatingActorLabel,
               initiated_at AS initiatedAt,
               source_action_ref AS sourceActionRef,
               source_record_ref AS sourceRecordRef,
               source_audit_ref AS sourceAuditRef,
               source_event_ref AS sourceEventRef,
               dispatcher_actor_id AS dispatcherActorId,
               provenance_verified AS provenanceVerified
        FROM ledger_events_inbox
        WHERE ${clauses.join(' AND ')}
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(...params);
  }

  function getLedgerEventProvenanceTrace({
    ledgerId = null,
    journalEntryId = null,
    eventId = null,
    idempotencyKey = '',
    sourceEventRef = '',
    sourceRecordRef = '',
  } = {}) {
    const resolvedLedger = ledger.resolveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [resolvedLedger.id];
    if (journalEntryId !== null && journalEntryId !== undefined && String(journalEntryId).trim() !== '') {
      clauses.push('journal_entry_id = ?');
      params.push(Number(journalEntryId));
    }
    if (eventId !== null && eventId !== undefined && String(eventId).trim() !== '') {
      clauses.push('id = ?');
      params.push(Number(eventId));
    }
    if (String(idempotencyKey || '').trim()) {
      clauses.push('idempotency_key = ?');
      params.push(String(idempotencyKey).trim());
    }
    if (String(sourceEventRef || '').trim()) {
      clauses.push('source_event_ref = ?');
      params.push(String(sourceEventRef).trim());
    }
    if (String(sourceRecordRef || '').trim()) {
      clauses.push('source_record_ref = ?');
      params.push(String(sourceRecordRef).trim());
    }
    if (clauses.length === 1) {
      throw new LedgerError(
        'At least one lookup key (journalEntryId, eventId, idempotencyKey, sourceEventRef, or sourceRecordRef) is required.',
        400,
        'PROVENANCE_LOOKUP_KEY_REQUIRED'
      );
    }

    const event = db
      .prepare(`
        SELECT id AS eventId, idempotency_key AS idempotencyKey, event_type AS eventType,
               source_system AS sourceSystem, entity_id AS entityId, ledger_id AS ledgerId,
               external_ref AS externalRef, request_id AS requestId,
               journal_entry_id AS journalEntryId, created_at AS createdAt,
               initiating_actor_id AS initiatingActorId,
               initiating_actor_type AS initiatingActorType,
               initiating_actor_label AS initiatingActorLabel,
               initiated_at AS initiatedAt,
               source_action_ref AS sourceActionRef,
               source_record_ref AS sourceRecordRef,
               source_audit_ref AS sourceAuditRef,
               source_event_ref AS sourceEventRef,
               dispatcher_actor_id AS dispatcherActorId,
               provenance_verified AS provenanceVerified
        FROM ledger_events_inbox
        WHERE ${clauses.join(' AND ')}
        ORDER BY id DESC
        LIMIT 1
      `)
      .get(...params);

    if (!event) return null;

    const journalEntry = event.journalEntryId
      ? db
          .prepare(`
            SELECT id, ledger_id AS ledgerId, entry_date AS entryDate,
                   description, entry_type AS entryType, source_channel AS sourceChannel,
                   reverses_entry_id AS reversesEntryId, voided_by_entry_id AS voidedByEntryId,
                   created_at AS createdAt
            FROM journal_entries
            WHERE id = ? AND ledger_id = ?
          `)
          .get(Number(event.journalEntryId), resolvedLedger.id) || null
      : null;

    let auditLogs = [];
    try {
      auditLogs = db
        .prepare(`
          SELECT id, actor_user_id AS actorUserId, actor_username AS actorUsername,
                 actor_role AS actorRole, action, target_type AS targetType,
                 target_id AS targetId, target_label AS targetLabel,
                 details_json AS detailsJson, created_at AS createdAt
          FROM audit_logs
          WHERE (target_type = 'journal' AND target_id = ?)
             OR (target_type = 'ledger_event' AND target_id = ?)
          ORDER BY id ASC
        `)
        .all(String(event.journalEntryId || ''), String(event.eventId));
    } catch {
      auditLogs = [];
    }

    return {
      event,
      journalEntry,
      auditLogs,
      identities: {
        initiatingPrincipal: {
          id: event.initiatingActorId || null,
          type: event.initiatingActorType || null,
          label: event.initiatingActorLabel || null,
          initiatedAt: event.initiatedAt || null,
        },
        technicalProducer: event.sourceSystem,
        dispatcherActorId: event.dispatcherActorId || null,
        postingAuthority: 'entry.books.trusted_ledger_event',
      },
      links: {
        sourceActionRef: event.sourceActionRef || null,
        sourceRecordRef: event.sourceRecordRef || null,
        sourceAuditRef: event.sourceAuditRef || null,
        sourceEventRef: event.sourceEventRef || null,
        booksEventId: event.eventId,
        booksJournalEntryId: event.journalEntryId,
      },
    };
  }

  return {
    processLedgerEvent,
    listLedgerEvents,
    listLedgerEventRejections,
    getLedgerEventProvenanceTrace,
  };
}
