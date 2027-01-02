/**
 * Canonical Accounting Command & Posting Boundary (#18).
 *
 * All external business integrations and first-party modules submit business
 * events through this boundary rather than constructing arbitrary debit/credit
 * lines or duplicating posting rules. Entry validates entity/ledger ownership,
 * permissions, tax codes, period locks, and source-system traceability, then
 * posts atomically via the underlying domain services inside `runInTransaction`.
 */

import crypto from 'node:crypto';
import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';
import { actorHasPermission } from '../auth/permissions.js';
import { SUPPORTED_ACCOUNTING_COMMAND_VERSIONS } from '../shared/compatibility.js';
import {
  ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS,
  validateAccountingCommandPayload,
} from '../shared/contract-schema-validator.js';

const FORBIDDEN_POSTING_OVERRIDE_KEYS = [
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
];

export const ACCOUNTING_COMMAND_CONTRACTS = Object.freeze({
  'invoice.issue': {
    commandType: 'invoice.issue',
    description: 'Issue and post a customer invoice to Accounts Receivable and Revenue.',
    requiredPermission: 'journal.create',
    allowsArbitraryPostingLines: false,
    requiredFields: ['customerId', 'invoiceNumber', 'invoiceDate', 'dueDate', 'lines'],
  },
  'receipt.record': {
    commandType: 'receipt.record',
    description: 'Record a customer receipt and allocate it to open Accounts Receivable invoices.',
    requiredPermission: 'journal.create',
    allowsArbitraryPostingLines: false,
    requiredFields: ['paymentDate', 'depositAccountId', 'allocations'],
  },
  'bill.record': {
    commandType: 'bill.record',
    description: 'Record and post a supplier bill to Accounts Payable and Expense/Asset accounts.',
    requiredPermission: 'journal.create',
    allowsArbitraryPostingLines: false,
    requiredFields: ['vendorId', 'billNumber', 'billDate', 'dueDate', 'lines'],
  },
  'bill.pay': {
    commandType: 'bill.pay',
    description: 'Record a supplier payment and settle open Accounts Payable bills.',
    requiredPermission: 'journal.create',
    allowsArbitraryPostingLines: false,
    requiredFields: ['paymentDate', 'paymentAccountId', 'allocations'],
  },
  'journal.post_external': {
    commandType: 'journal.post_external',
    description: 'Submit an explicitly authorised balanced external journal entry.',
    requiredPermission: 'journal.create',
    allowsArbitraryPostingLines: true,
    requiredFields: ['date', 'description', 'lines'],
  },
  'journal.reverse': {
    commandType: 'journal.reverse',
    description: 'Explicitly reverse a posted journal entry without rewriting history.',
    requiredPermission: 'journal.void',
    allowsArbitraryPostingLines: false,
    requiredFields: ['entryId'],
  },
});

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function commandRequestHash(commandType, payload, commandVersion = undefined) {
  const body = commandVersion === undefined
    ? { commandType, payload }
    : { commandType, commandVersion, payload };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(body))).digest('hex');
}

function ensureCommandLogTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounting_command_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      command_type TEXT NOT NULL,
      correlation_id TEXT NOT NULL DEFAULT '',
      source_system TEXT NOT NULL DEFAULT '',
      external_reference TEXT NOT NULL DEFAULT '',
      resource_type TEXT NOT NULL DEFAULT '',
      resource_id INTEGER,
      journal_entry_id INTEGER,
      actor_username TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'posted',
      command_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_cmd_ledger_source
      ON accounting_command_log(ledger_id, source_system, external_reference);
  `);
  const cols = new Set(db.prepare('PRAGMA table_info(accounting_command_log)').all().map((c) => c.name));
  if (!cols.has('correlation_id')) {
    db.exec("ALTER TABLE accounting_command_log ADD COLUMN correlation_id TEXT NOT NULL DEFAULT '';");
  }
  if (!cols.has('request_hash')) db.exec('ALTER TABLE accounting_command_log ADD COLUMN request_hash TEXT;');
  if (!cols.has('response_json')) db.exec('ALTER TABLE accounting_command_log ADD COLUMN response_json TEXT;');
  if (!cols.has('command_version')) db.exec('ALTER TABLE accounting_command_log ADD COLUMN command_version INTEGER NOT NULL DEFAULT 1;');
}

function assertNoArbitraryPostingLines(commandType, payload) {
  for (const key of FORBIDDEN_POSTING_OVERRIDE_KEYS) {
    if (payload[key] !== undefined) {
      throw new LedgerError(
        `Command "${commandType}" does not accept arbitrary posting lines ("${key}"). Entry derives double-entry postings centrally.`,
        400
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
          `Command "${commandType}" does not allow raw debit/credit posting lines. Submit business quantities/amounts instead.`,
          400
        );
      }
    }
  }
}

const COMMAND_TO_EVENT_TYPE = Object.freeze({
  'invoice.issue': 'invoice.posted',
  'receipt.record': 'payment.received',
  'bill.record': 'bill.posted',
  'bill.pay': 'bill.paid',
  'journal.post_external': 'journal.posted',
  'journal.reverse': 'journal.reversed',
});

export function createAccountingCommands(
  db,
  { ledger, receivables, payables, tax, audit, outbox }
) {
  ensureCommandLogTable(db);

  function listContracts() {
    return Object.values(ACCOUNTING_COMMAND_CONTRACTS).map((contract) => ({
      ...contract,
      payloadSchema: ACCOUNTING_COMMAND_PAYLOAD_SCHEMAS[contract.commandType] || null,
    }));
  }

  function listCommands(ledgerId = null, { sourceSystem = '', externalReference = '', limit = 50 } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const clauses = ['ledger_id = ?'];
    const params = [activeLedger.id];
    if (sourceSystem) {
      clauses.push('source_system = ?');
      params.push(String(sourceSystem).trim());
    }
    if (externalReference) {
      clauses.push('external_reference = ?');
      params.push(String(externalReference).trim());
    }
    params.push(max);
    return db
      .prepare(
        `SELECT id, ledger_id AS ledgerId, command_type AS commandType,
                command_version AS commandVersion,
                source_system AS sourceSystem, external_reference AS externalReference,
                resource_type AS resourceType, resource_id AS resourceId,
                journal_entry_id AS journalEntryId, actor_username AS actorUsername,
                status, created_at AS postedAt
         FROM accounting_command_log
         WHERE ${clauses.join(' AND ')}
         ORDER BY id DESC LIMIT ?`
      )
      .all(...params)
      .map((r) => ({
        ...r,
        id: Number(r.id),
        ledgerId: Number(r.ledgerId),
        commandVersion: Number(r.commandVersion || 1),
        resourceId: r.resourceId !== null ? Number(r.resourceId) : null,
        journalEntryId: r.journalEntryId !== null ? Number(r.journalEntryId) : null,
      }));
  }

  function validateReferencedTaxCodes(ledgerId, payload) {
    if (!tax || typeof tax.listTaxCodes !== 'function') return;
    const taxCodesToCheck = new Set();
    if (payload.taxCode) taxCodesToCheck.add(String(payload.taxCode).trim().toUpperCase());
    if (Array.isArray(payload.lines)) {
      for (const line of payload.lines) {
        if (line?.taxCode) taxCodesToCheck.add(String(line.taxCode).trim().toUpperCase());
      }
    }
    if (taxCodesToCheck.size === 0) return;
    const activeCodes = new Set(
      tax
        .listTaxCodes(ledgerId)
        .filter((c) => c.isActive !== false)
        .map((c) => String(c.code || '').trim().toUpperCase())
    );
    for (const code of taxCodesToCheck) {
      if (!activeCodes.has(code)) {
        throw new LedgerError(`Unknown or inactive tax code "${code}" for ledger ${ledgerId}.`, 400);
      }
    }
  }

  function executeCommand(
    { commandType, commandVersion = undefined, payload = {}, sourceSystem = '', externalReference = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    const cleanVersion = commandVersion === undefined ? 1 : commandVersion;
    if (
      typeof cleanVersion !== 'number' ||
      !Number.isSafeInteger(cleanVersion) ||
      cleanVersion <= 0 ||
      !SUPPORTED_ACCOUNTING_COMMAND_VERSIONS.includes(cleanVersion)
    ) {
      throw new LedgerError(
        `Unsupported accounting commandVersion "${commandVersion}". Supported versions: ${SUPPORTED_ACCOUNTING_COMMAND_VERSIONS.join(', ')}.`,
        400,
        'UNSUPPORTED_COMMAND_VERSION'
      );
    }
    const cleanType = String(commandType || '').trim();
    const contract = ACCOUNTING_COMMAND_CONTRACTS[cleanType];
    if (!contract) {
      throw new LedgerError(
        `Unsupported accounting command "${cleanType}". Supported commands: ${Object.keys(ACCOUNTING_COMMAND_CONTRACTS).join(', ')}.`,
        400
      );
    }

    if (!actor) {
      throw new LedgerError('An authenticated actor is required to execute accounting commands.', 401);
    }
    if (!actorHasPermission(actor, contract.requiredPermission)) {
      throw new LedgerError(
        `Permission "${contract.requiredPermission}" is required for command "${cleanType}".`,
        403
      );
    }

    const activeLedger = ledger.resolveLedger(ledgerId);
    const cleanSource = String(sourceSystem || '').trim().slice(0, 80);
    const cleanExtRef = String(externalReference || '').trim().slice(0, 120);

    if (!contract.allowsArbitraryPostingLines) {
      assertNoArbitraryPostingLines(cleanType, payload);
    }

    const schemaCheck = validateAccountingCommandPayload(cleanType, payload);
    if (!schemaCheck.valid) {
      throw new LedgerError(
        `Accounting command "${cleanType}" failed schema validation: ${schemaCheck.errors.join('; ')}`,
        400,
        'COMMAND_SCHEMA_VALIDATION_FAILED',
        { commandType: cleanType, schemaId: schemaCheck.schemaId, validationErrors: schemaCheck.errors }
      );
    }

    const requestHash = cleanSource && cleanExtRef ? commandRequestHash(cleanType, payload, cleanVersion) : null;
    const legacyRequestHash = cleanSource && cleanExtRef && cleanVersion === 1
      ? commandRequestHash(cleanType, payload)
      : null;

    return runInTransaction(db, () => {
      if (cleanSource && cleanExtRef) {
        const dup = db.prepare(
          `SELECT id, command_type AS commandType, request_hash AS requestHash,
                  response_json AS responseJson
           FROM accounting_command_log
           WHERE ledger_id = ? AND source_system = ? AND external_reference = ?`
        ).get(activeLedger.id, cleanSource, cleanExtRef);
        if (dup) {
          if (
            dup.commandType === cleanType &&
            (dup.requestHash === requestHash || (legacyRequestHash && dup.requestHash === legacyRequestHash)) &&
            dup.responseJson
          ) {
            try {
              const replay = JSON.parse(dup.responseJson);
              return { ...replay, commandVersion: replay.commandVersion ?? cleanVersion };
            } catch {
              throw new LedgerError(`Stored result for accounting command #${dup.id} is unreadable; manual reconciliation is required.`, 500);
            }
          }
          throw new LedgerError(
            `Duplicate accounting command: external reference "${cleanExtRef}" from "${cleanSource}" was already used by command #${dup.id} with a different or unverifiable request.`,
            409
          );
        }
      }

      validateReferencedTaxCodes(activeLedger.id, payload);

      let resourceType = '';
      let resourceId = null;
      let journalEntryId = null;
      let result = null;

      if (cleanType === 'invoice.issue') {
        const created = receivables.createInvoice(payload, activeLedger.id, actor);
        resourceType = 'invoice';
        resourceId = Number(created?.id || 0) || null;
        journalEntryId = Number(created?.journalEntryId || created?.journalEntry?.id || 0) || null;
        result = created;
      } else if (cleanType === 'receipt.record') {
        const created = receivables.receivePayment(payload, activeLedger.id, actor);
        resourceType = 'customer_payment';
        resourceId = Number(created?.id || 0) || null;
        journalEntryId = Number(created?.journalEntryId || created?.journalEntry?.id || 0) || null;
        result = created;
      } else if (cleanType === 'bill.record') {
        const created = payables.createBill(payload, activeLedger.id, actor);
        resourceType = 'bill';
        resourceId = Number(created?.id || 0) || null;
        journalEntryId = Number(created?.journalEntryId || created?.journalEntry?.id || 0) || null;
        result = created;
      } else if (cleanType === 'bill.pay') {
        const created = payables.payBills(payload, activeLedger.id, actor);
        resourceType = 'bill_payment';
        resourceId = Number(created?.id || 0) || null;
        journalEntryId = Number(created?.journalEntryId || created?.journalEntry?.id || 0) || null;
        result = created;
      } else if (cleanType === 'journal.post_external') {
        const referenceTag = cleanSource && cleanExtRef ? `${cleanSource}:${cleanExtRef}` : payload.reference || '';
        const externalModuleKey = /^entry\.[a-z0-9_.-]+$/i.test(cleanSource) ? cleanSource : '';
        const created = ledger.createJournalEntry(
          {
            ...payload,
            entryDate: payload.entryDate || payload.date,
            reference: payload.reference || referenceTag,
          },
          activeLedger.id,
          actor,
          externalModuleKey
            ? { trustedModuleProducer: true, channel: 'SUBLEDGER_API', moduleKey: externalModuleKey }
            : undefined
        );
        resourceType = 'journal_entry';
        resourceId = Number(created?.id || 0) || null;
        journalEntryId = resourceId;
        result = created;
      } else if (cleanType === 'journal.reverse') {
        const reversed = ledger.voidJournalEntry(
          payload.entryId,
          {
            reason:
              payload.reason ||
              (cleanExtRef ? `Reversed via ${cleanSource || 'command'}:${cleanExtRef}` : 'Reversed via accounting command'),
            reversalDate: payload.reversalDate || undefined,
            controlOverride: payload.controlOverride || null,
          },
          activeLedger.id,
          actor
        );
        resourceType = 'journal_entry';
        resourceId = Number(reversed?.reversalEntry?.id || reversed?.reversal?.id || reversed?.id || payload.entryId || 0) || null;
        journalEntryId = resourceId;
        result = reversed;
      }

      const postedAt = utcNowIso();
      const info = db
        .prepare(
          `INSERT INTO accounting_command_log (
            ledger_id, command_type, correlation_id, source_system, external_reference,
            resource_type, resource_id, journal_entry_id, actor_username, status, created_at,
            request_hash, command_version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`
        )
        .run(
          activeLedger.id,
          cleanType,
          String(actor.requestId || '').slice(0, 80),
          cleanSource,
          cleanExtRef,
          resourceType,
          resourceId,
          journalEntryId,
          actor.username || 'system',
          postedAt,
          requestHash,
          cleanVersion
        );

      const commandId = Number(info.lastInsertRowid);
      const eventType = COMMAND_TO_EVENT_TYPE[cleanType];
      let outboxEvent = null;
      if (outbox && eventType) {
        outboxEvent = outbox.recordEvent({
          ledgerId: activeLedger.id,
          eventType,
          correlationId: actor.requestId || '',
          sourceSystem: cleanSource,
          externalReference: cleanExtRef,
          resourceType,
          resourceId,
          journalEntryId,
          payload: {
            commandId,
            commandType: cleanType,
            commandVersion: cleanVersion,
            resourceType,
            resourceId,
            journalEntryId,
            sourceSystem: cleanSource || null,
            externalReference: cleanExtRef || null,
            postedAt,
          },
        });
      }
      if (audit && typeof audit.record === 'function') {
        audit.record({
          actor,
          action: 'accounting.command',
          targetType: resourceType || 'journal',
          targetId: resourceId,
          targetLabel: `${cleanType}${cleanExtRef ? ` (${cleanExtRef})` : ''}`,
          details: {
            commandId,
            commandType: cleanType,
            commandVersion: cleanVersion,
            sourceSystem: cleanSource || null,
            externalReference: cleanExtRef || null,
            journalEntryId,
            principalType: actor.principalType || 'human',
            integrationId: actor.integrationId || null,
            integrationSlug: actor.integrationSlug || null,
            externalActor: actor.externalActor || null,
            correlationId: actor.requestId || null,
          },
        });
      }

      const response = {
        commandId,
        commandType: cleanType,
        commandVersion: cleanVersion,
        status: 'posted',
        ledgerId: activeLedger.id,
        sourceSystem: cleanSource || null,
        externalReference: cleanExtRef || null,
        resourceType,
        resourceId,
        journalEntryId,
        eventId: outboxEvent?.eventId || null,
        postedAt,
        result,
      };
      if (requestHash) {
        db.prepare('UPDATE accounting_command_log SET response_json = ? WHERE id = ?')
          .run(JSON.stringify(response), commandId);
      }
      return response;
    });
  }

  return {
    listContracts,
    listCommands,
    executeCommand,
  };
}
