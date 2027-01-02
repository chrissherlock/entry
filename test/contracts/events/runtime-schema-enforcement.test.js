import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAccountingCommands } from '../../../src/models/accounting/commands.js';
import {
  createLedgerEventsService,
  resolveRegisteredCustomEventProducerOwner,
  SUPPORTED_LEDGER_EVENT_TYPES,
} from '../../../src/models/accounting/ledger-events.js';
import {
  booksLedgerEventSchemaPairKey,
  findBooksLedgerEventSchemaRegistration,
} from '../../../src/models/shared/books-ledger-event-schema-registry.js';
import {
  ACCOUNTING_COMMAND_RESPONSE_SCHEMA,
  buildLedgerEventPayloadSchema,
  validateAccountingCommandPayload,
  validateAgainstSchema,
  validateLiveLedgerEventContract,
} from '../../../src/models/shared/contract-schema-validator.js';
import { SUPPORTED_ACCOUNTING_COMMAND_VERSIONS } from '../../../src/models/shared/compatibility.js';
import {
  GOVERNANCE_AUDIT_SCHEMA_VERSION,
  GOVERNANCE_AUDIT_TARGET_KINDS,
  computeGovernanceEnvelopeHash,
  validateGovernanceAuditEnvelope,
} from '../../../src/models/shared/governance-audit-contract.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OPERATOR_ACTOR = { id: 1, username: 'admin', role: 'admin', permissions: ['journal.create', 'journal.void', 'ledger.view'] };

test('#1131 AC-03.1: Books accounting command boundary enforces canonical payload schema before mutation', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const commands = createAccountingCommands(db, {
      ledger,
      receivables: { createInvoice: () => { throw new Error('must not be called on schema failure'); } },
      payables: {},
      tax: null,
      audit: null,
      outbox: null,
    });

    // Contract discovery exposes machine-readable payloadSchema for every command
    const discovered = commands.listContracts();
    assert.equal(discovered.length, 6);
    for (const c of discovered) {
      assert.ok(c.payloadSchema && c.payloadSchema.$id, `command ${c.commandType} must publish payloadSchema`);
    }

    assert.deepEqual(SUPPORTED_ACCOUNTING_COMMAND_VERSIONS, [1]);
    assert.equal(validateAgainstSchema(ACCOUNTING_COMMAND_RESPONSE_SCHEMA, {
      commandId: 1, commandType: 'invoice.issue', commandVersion: 1, status: 'posted', ledgerId: 1,
      postedAt: '2026-07-01T00:00:00Z',
    }).valid, true);
    assert.equal(validateAgainstSchema(ACCOUNTING_COMMAND_RESPONSE_SCHEMA, {
      commandId: 1, commandType: 'invoice.issue', commandVersion: 2, status: 'posted', ledgerId: 1,
      postedAt: '2026-07-01T00:00:00Z',
    }).valid, false);

    // Unsupported commandVersion fails before schema/mutation and writes zero rows
    assert.throws(
      () => commands.executeCommand(
        { commandType: 'invoice.issue', commandVersion: 2, payload: {} },
        null,
        OPERATOR_ACTOR,
      ),
      (err) => err.status === 400 && err.code === 'UNSUPPORTED_COMMAND_VERSION',
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM accounting_command_log').get().cnt, 0);

    // Invalid invoice.issue payload (missing required fields + invalid date) fails closed BEFORE mutation
    assert.throws(
      () => commands.executeCommand(
        {
          commandType: 'invoice.issue',
          payload: { customerId: 0, invoiceDate: 'not-a-date', lines: [] },
        },
        null,
        OPERATOR_ACTOR,
      ),
      (err) => err.status === 400 && err.code === 'COMMAND_SCHEMA_VALIDATION_FAILED' && Array.isArray(err.details?.validationErrors),
    );

    const logCount = db.prepare('SELECT COUNT(*) AS cnt FROM accounting_command_log').get().cnt;
    assert.equal(logCount, 0, 'Rejected command must write zero rows to accounting_command_log');
  } finally {
    db.close();
  }
});

test('#1131 AC-03.1: Books ledger-events boundary enforces live eventVersion v1 & payload schema and records durable rejection', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);

    // Valid mixed-case v1 envelope passes validator
    const ok = validateLiveLedgerEventContract(
      {
        eventVersion: 1,
        eventType: 'lease.commenced',
        sourceSystem: 'entry.lease',
        idempotencyKey: 'lease:1:commenced',
        ledgerId: 1,
        effectiveDate: '2026-07-01',
        payload: { amountCents: 120000, currency: 'AUD' },
      },
      { supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES },
    );
    assert.equal(ok.valid, true, ok.errors.join('; '));

    // Caller-supplied trust-spoofing key or malformed currency inside payload fails closed before posting
    assert.throws(
      () => svc.processLedgerEvent({
        idempotencyKey: 'op:bad-schema:1',
        eventType: 'operational.expense',
        sourceSystem: 'external',
        ledgerId: 1,
        effectiveDate: '2026-07-01',
        payload: { currency: 'INVALID_CCY', trustedProducer: true },
        actor: OPERATOR_ACTOR,
      }),
      (err) => err.status === 400 && err.code === 'EVENT_SCHEMA_VALIDATION_FAILED' && err.details?.nonRetryable === true,
    );

    const rejections = svc.listLedgerEventRejections({ ledgerId: 1 });
    assert.equal(rejections.length, 1);
    assert.equal(rejections[0].errorCode, 'EVENT_SCHEMA_VALIDATION_FAILED');

    const inboxCount = db.prepare('SELECT COUNT(*) AS cnt FROM ledger_events_inbox').get().cnt;
    assert.equal(inboxCount, 0, 'Schema-rejected event must not enter ledger_events_inbox');
  } finally {
    db.close();
  }
});

test('#1265 AC-03.1: Books validates exact event-version pairs and rejects coercible versions before posting', () => {
  const base = {
    eventType: 'operational.expense',
    sourceSystem: 'external',
    idempotencyKey: 'lease:version-check:1',
    ledgerId: 1,
    effectiveDate: '2026-07-01',
    payload: { amountCents: 120000, currency: 'AUD' },
  };
  for (const eventVersion of [1, '1', true, 1.5, 0, -1, null, 2]) {
    const result = validateLiveLedgerEventContract(
      { ...base, eventVersion },
      { supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES },
    );
    if (eventVersion === 1) {
      assert.equal(result.valid, true, result.errors.join('; '));
      assert.equal(result.schemaId, 'entry://schemas/books/ledger-event/operational.expense/v1');
    } else {
      assert.equal(result.valid, false, `eventVersion ${JSON.stringify(eventVersion)} must fail closed`);
    }
  }

  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    assert.throws(() => svc.processLedgerEvent({
      ...base,
      eventVersion: 2,
      actor: OPERATOR_ACTOR,
    }), (error) => error.status === 400 && error.code === 'EVENT_SCHEMA_VALIDATION_FAILED');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_inbox').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_rejections').get().count, 1);
  } finally {
    db.close();
  }
});

test('#1269 AC-03.1: Books resolves schemas only for exact ACTIVE event-name/version registrations', () => {
  for (const eventType of SUPPORTED_LEDGER_EVENT_TYPES) {
    const schema = buildLedgerEventPayloadSchema(eventType, 1);
    assert.ok(schema, `missing exact v1 schema for ${eventType}`);
    assert.ok(schema.$id, `missing schema ID for ${eventType}`);
  }

  for (const [eventType, eventVersion] of [
    ['custom.entry.books.unregistered', 1],
    ['Operational.expense', 1],
    [' operational.expense', 1],
    ['operational.expense ', 1],
    ['operational.expense', 2],
    ['operational.expense', '1'],
    ['operational.expense', 0],
  ]) {
    assert.equal(
      buildLedgerEventPayloadSchema(eventType, eventVersion),
      null,
      `must not synthesize or alias ${JSON.stringify(eventType)}/${JSON.stringify(eventVersion)}`,
    );
    const result = validateLiveLedgerEventContract({
      eventVersion,
      eventType,
      sourceSystem: 'external',
      idempotencyKey: `exact-registration:${String(eventType)}:${String(eventVersion)}`,
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      payload: {},
    });
    assert.equal(result.valid, false, `must reject unregistered pair ${JSON.stringify(eventType)}/${JSON.stringify(eventVersion)}`);
    assert.equal(result.schemaId, null);
  }
});

test('#1269 AC-03.1: registered custom event names resolve only to their exact ACTIVE producer owner', () => {
  const eventType = 'custom.entry.loan.commitment_fee_adjusted';
  const schema = Object.freeze({
    $id: 'entry://schemas/custom/entry.loan/commitment-fee-adjusted/v1',
    type: 'object',
    additionalProperties: false,
  });
  const registration = Object.freeze({
    eventType,
    eventVersion: 1,
    lifecycleStatus: 'ACTIVE',
    businessOwner: 'entry.loan',
    producers: Object.freeze([Object.freeze({ module: 'entry.loan' })]),
    schema,
  });
  const registry = Object.freeze({
    [booksLedgerEventSchemaPairKey(eventType, 1)]: registration,
  });

  assert.equal(findBooksLedgerEventSchemaRegistration(eventType, 1, registry), registration);
  assert.equal(findBooksLedgerEventSchemaRegistration(eventType, 2, registry), null);
  assert.equal(findBooksLedgerEventSchemaRegistration(`${eventType} `, 1, registry), null);
  assert.equal(resolveRegisteredCustomEventProducerOwner(eventType, 1, registry), 'entry.loan');
  assert.equal(resolveRegisteredCustomEventProducerOwner(`${eventType} `, 1, registry), null);
  assert.equal(resolveRegisteredCustomEventProducerOwner(eventType, 2, registry), null);
  assert.equal(resolveRegisteredCustomEventProducerOwner(eventType, 1, Object.freeze({
    [booksLedgerEventSchemaPairKey(eventType, 1)]: Object.freeze({
      ...registration,
      producers: Object.freeze([Object.freeze({ module: 'entry.treasury' })]),
    }),
  })), null);
  assert.equal(resolveRegisteredCustomEventProducerOwner(eventType, 1, Object.freeze({
    [booksLedgerEventSchemaPairKey(eventType, 1)]: Object.freeze({
      ...registration,
      producers: Object.freeze([]),
    }),
  })), null);
});

test('#1269 AC-03.2: unregistered pairs are durably rejected before inbox or journal side effects', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    const invalidPairs = [
      ['custom.entry.books.unregistered', 1],
      ['Operational.expense', 1],
      ['operational.expense ', 1],
      ['operational.expense', 2],
    ];

    for (const [index, [eventType, eventVersion]] of invalidPairs.entries()) {
      assert.throws(() => svc.processLedgerEvent({
        idempotencyKey: `unregistered-pair:${index}:${String(eventType)}`,
        eventType,
        eventVersion,
        sourceSystem: 'external',
        ledgerId: 1,
        effectiveDate: '2026-12-31',
        payload: { amountCents: 1200, currency: 'AUD' },
        actor: OPERATOR_ACTOR,
      }), (error) => error.status === 400
        && error.code === 'EVENT_SCHEMA_VALIDATION_FAILED'
        && error.details?.nonRetryable === true);
    }

    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_inbox').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_rejections').get().count, invalidPairs.length);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM ledger_events_rejections WHERE error_code = 'EVENT_SCHEMA_VALIDATION_FAILED'").get().count,
      invalidPairs.length,
    );
  } finally {
    db.close();
  }
});

test('#1205 AC-03.1: Stock cost-revaluation v1 contract validates immutable lineage and signed cent deltas', () => {
  const basePayload = {
    correctionId: 7,
    replayId: '2f1c4a10-1f6d-4a10-8a11-123456789abc',
    itemId: 12,
    correctedMovementId: 31,
    affectedIssueMovementId: 42,
    correctedMovementBooksEventId: 401,
    affectedIssueBooksEventId: 501,
    correctedMovementJournalEntryId: 801,
    affectedIssueJournalEntryId: 901,
    correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
    affectedIssueEventType: 'STOCK_INVENTORY_SOLD',
    costingMethod: 'fifo',
    recordedCostCents: 12500,
    recalculatedCostCents: 13250,
    costDeltaCents: 750,
  };
  const envelope = (
    payload,
    eventVersion = 1,
    idempotencyKey = 'stock:cost-revalue:' + payload.correctionId + ':' + payload.replayId + ':' + payload.affectedIssueMovementId,
  ) => ({
    eventVersion,
    eventType: 'STOCK_INVENTORY_COST_REVALUED',
    sourceSystem: 'entry.stock',
    idempotencyKey,
    ledgerId: 3,
    effectiveDate: '2026-12-31',
    payload,
  });

  const valid = validateLiveLedgerEventContract(envelope(basePayload), {
    supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES,
  });
  assert.equal(valid.valid, true, valid.errors.join('; '));
  assert.equal(valid.schemaId, 'entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1');

  const validWeightedAverageDecrease = validateLiveLedgerEventContract(envelope({
    ...basePayload,
    affectedIssueEventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
    costingMethod: 'weighted_average',
    recordedCostCents: 13250,
    recalculatedCostCents: 12500,
    costDeltaCents: -750,
  }), { supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES });
  assert.equal(validWeightedAverageDecrease.valid, true, validWeightedAverageDecrease.errors.join('; '));

  const invalidPayloads = [
    { costDeltaCents: -750 }, // signed delta does not reconcile
    { costDeltaCents: 0 }, // zero deltas must not produce events
    { correctedMovementBooksEventId: 0 }, // invalid corrected movement Books event identity
    { correctedMovementJournalEntryId: null }, // missing corrected movement journal identity
    { affectedIssueBooksEventId: 0 }, // invalid affected issue Books event identity
    { affectedIssueJournalEntryId: null }, // missing affected issue journal identity
    { correctedMovementEventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED' }, // unsupported corrected movement type
    { costingMethod: 'last_in_first_out' }, // unsupported costing method
    { currency: 'AUD' }, // currency is derived from authenticated Books ledger, not caller payload
    { affectedIssueEventType: 'STOCK_INVENTORY_PURCHASED' }, // not an affected issue
    { replayId: 'not-a-uuid' }, // unstable replay identity
    { entityId: 'caller-selected-entity' }, // scope must come from authenticated context
    { journalLines: [{ accountId: 1, debit: 100 }] }, // caller-supplied posting instructions
  ];
  for (const override of invalidPayloads) {
    const result = validateLiveLedgerEventContract(envelope({ ...basePayload, ...override }), {
      supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES,
    });
    assert.equal(result.valid, false, `Expected rejection for ${JSON.stringify(override)}`);
  }

  assert.equal(validateLiveLedgerEventContract(envelope(basePayload, 1, 'stock:cost-revalue:wrong-key'), {
    supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES,
  }).valid, false, 'Idempotency identity must bind correction, replay and affected issue');

  assert.equal(validateLiveLedgerEventContract(envelope(basePayload, 2), {
    supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES,
  }).valid, false, 'Unsupported event versions must fail closed');
});

test('#1205 AC-03.1 & AC-03.5: Books fails closed when STOCK_INVENTORY_COST_REVALUED lacks valid original Books posting evidence', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const payload = {
      correctionId: 7,
      replayId: '2f1c4a10-1f6d-4a10-8a11-123456789abc',
      itemId: 12,
      correctedMovementId: 31,
      affectedIssueMovementId: 42,
      correctedMovementBooksEventId: 401,
      affectedIssueBooksEventId: 501,
      correctedMovementJournalEntryId: 801,
      affectedIssueJournalEntryId: 901,
      correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
      affectedIssueEventType: 'STOCK_INVENTORY_SOLD',
      costingMethod: 'fifo',
      recordedCostCents: 12500,
      recalculatedCostCents: 13250,
      costDeltaCents: 750,
    };
    const idempotencyKey = 'stock:cost-revalue:7:' + payload.replayId + ':42';
    assert.throws(() => events.processLedgerEvent({
      idempotencyKey,
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: 'mod-stock-guid-1',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      payload,
      verifiedModuleProducer: true,
    }), (error) => error.code === 'STOCK_COST_REVALUATION_ORIGIN_MISMATCH' && error.status === 409);

    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_inbox').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
  } finally {
    db.close();
  }
});

test('#1131 AC-03.1: shared outbox producer adapter rejects forbidden raw posting keys before HTTP dispatch', async () => {
  const db = openPayablesDatabase(':memory:');
  try {
    const svc = createPayablesService(db);
    db.prepare(`
      INSERT INTO payables_events_outbox
        (idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id, effective_date, external_ref, description, payload_json, status)
      VALUES ('ap:bad-payload:1', 'req_bad_1', 'PAYABLES_INVOICE_POSTED', 99, 'default', 1, '2026-07-15', 'INV-BAD', 'Bad raw lines', ?, 'pending')
    `).run(JSON.stringify({ journalLines: [{ accountId: 1, debit: 100 }] }));

    let fetchCalled = false;
    const result = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('fetchImpl must not be called when producer schema validation fails');
      },
    });

    assert.equal(fetchCalled, false, 'Malformed producer payload must fail closed before HTTP dispatch');
    assert.equal(result.deadLettered, 1);
    const row = db.prepare("SELECT status, last_error FROM payables_events_outbox WHERE idempotency_key = 'ap:bad-payload:1'").get();
    assert.equal(row.status, 'dead_letter');
    assert.match(row.last_error, /EVENT_SCHEMA_VALIDATION_FAILED|journalLines/);
  } finally {
    db.close();
  }
});

test('#1131 AC-03.2: Books producer modules do not import from ERP governance-audit-receiver.js and share governance-audit-contract.js', () => {
  const booksDirs = ['src/models/ledger', 'src/models/accounting'];
  for (const relDir of booksDirs) {
    const absDir = path.join(REPO_ROOT, relDir);
    for (const entry of fs.readdirSync(absDir)) {
      if (!entry.endsWith('.js')) continue;
      const content = fs.readFileSync(path.join(absDir, entry), 'utf8');
      assert.equal(
        /from\s+['"][^'"]*governance-audit-receiver(?:\.js)?['"]/.test(content),
        false,
        `${relDir}/${entry} must import governance audit contract from src/models/shared/governance-audit-contract.js, not ERP receiver`,
      );
    }
  }

  assert.equal(GOVERNANCE_AUDIT_SCHEMA_VERSION, 2);
  const base = {
    schemaVersion: 2,
    targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.ACCOUNT_CONTROL_CONFIGURATION,
    eventType: 'books.control_account.configured',
    sourceEventId: 'gov_shared_contract_1',
    scope: { ledgerRef: 'ldg_1', entityRef: 'ae_1', ownershipAssignmentRef: 'own_1', ownershipVersion: 1 },
    target: { type: 'account', id: '1200' },
    actor: { id: 1, username: 'admin' },
    activeDuty: 'admin',
    reason: 'Verify shared contract validation',
    occurredAt: '2026-12-30T00:00:00.000Z',
    requestId: 'req_gov_1',
    correlationId: 'corr_gov_1',
    before: { isControlAccount: false, ownerModuleKey: null, ownerModuleGuid: null, allowManualOverride: true },
    after: { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: false },
  };
  const envelope = { ...base, payloadHash: computeGovernanceEnvelopeHash(base) };
  const verified = validateGovernanceAuditEnvelope(envelope);
  assert.equal(verified.sourceEventId, 'gov_shared_contract_1');
});

test('#1131 AC-04.2: drift detection rejects unknown commands and incompatible envelope versions fail-closed', () => {
  const unknownCmd = validateAccountingCommandPayload('unknown.command', {});
  assert.equal(unknownCmd.valid, false);

  const badVersion = validateLiveLedgerEventContract({
    eventVersion: 99,
    eventType: 'AR_INVOICE_POSTED',
    sourceSystem: 'entry.books.ar',
    idempotencyKey: 'ar:1',
    ledgerId: 1,
    effectiveDate: '2026-07-01',
    payload: {},
  });
  assert.equal(badVersion.valid, false);
  assert.ok(badVersion.errors.some((e) => e.includes('eventVersion')));
});
