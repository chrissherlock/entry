import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERACTION_CONTRACT_REGISTRY,
  INTERACTION_CONTRACT_REGISTRY_VERSION,
  VALID_INTERACTION_DISPOSITIONS,
  validateInteractionContractInventory,
} from '../../../src/models/shared/interaction-contract-registry.js';
import { ACCOUNTING_COMMAND_CONTRACTS } from '../../../src/models/accounting/commands.js';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import { CROSS_MODULE_CONTRACT_REGISTRY } from '../../../src/models/shared/cross-module-contracts.js';

test('#1197 & #1131: interaction registry traces every Books command, every supported ledger event, and distinct non-posting interactions with zero drift', () => {
  const result = validateInteractionContractInventory();
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(INTERACTION_CONTRACT_REGISTRY_VERSION, '2.4.0');
  assert.equal(result.counts.commands, Object.keys(ACCOUNTING_COMMAND_CONTRACTS).length);
  assert.equal(result.counts.events, SUPPORTED_LEDGER_EVENT_TYPES.length);
  assert.ok(result.counts.nonPosting >= 10, 'Expected distinct non-posting query/acknowledgement/handoff/governance interactions');
  assert.equal(result.counts.total, result.counts.commands + result.counts.events + result.counts.nonPosting);
  assert.equal(result.counts.sourceBackedProducers, 56); // Source-backed declarations include IMPLEMENTED and PARTIAL paths.
  assert.equal(result.counts.verifiedProducers, 45); // Only IMPLEMENTED event producers are production-verified.
  assert.equal(result.counts.partialProducers, 11); // Source exists, but production reachability/conformance is incomplete.
  assert.equal(result.counts.handlerOnlyEvents, 18);
  assert.equal(result.counts.schemaGaps, 0, 'Every registered interaction must have a machine-readable payloadSchema');
  assert.equal(result.counts.schemaDefined, result.counts.total);

  for (const eventName of ['TREASURY_AP_PAYMENT_SETTLED', 'TREASURY_AP_PAYMENT_RETURNED']) {
    const treasuryApEvent = INTERACTION_CONTRACT_REGISTRY.find((c) => c.name === eventName);
    assert.equal(treasuryApEvent?.disposition, 'PARTIAL');
    assert.equal(treasuryApEvent?.producer.sourcePath, 'apps/treasury/service.js');
    assert.equal(treasuryApEvent?.producer.outboxTable, null, `${eventName} is a direct service callback, not a Treasury outbox event`);
    assert.equal(treasuryApEvent?.producer.sourceStatus, 'source-backed-partial');
  }

  const retiredStockDirect = INTERACTION_CONTRACT_REGISTRY.find((c) => c.contractId === 'stock.direct.perpetual_inventory');
  assert.equal(retiredStockDirect?.disposition, 'RETIRED');
  assert.equal(retiredStockDirect?.producer.sourceStatus, 'retired-legacy-in-process-caller');

  const commandRecords = INTERACTION_CONTRACT_REGISTRY.filter((c) => c.contractId.startsWith('books.command.'));
  assert.equal(commandRecords.length, 6);
  for (const command of commandRecords) {
    assert.equal(command.version, '1', `${command.name} must record explicit command version 1`);
    assert.match(command.versionStatus, /commandVersion/i);
    assert.doesNotMatch(command.versionStatus, /unversioned/i);
  }
  const coreStockEvents = INTERACTION_CONTRACT_REGISTRY.filter((c) => (
    ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED', 'STOCK_INVENTORY_MOVEMENT_REVERSED'].includes(c.name)
  ));
  assert.equal(coreStockEvents.length, 4);
  const costRevaluation = INTERACTION_CONTRACT_REGISTRY.find((c) => c.name === 'STOCK_INVENTORY_COST_REVALUED');
  assert.equal(costRevaluation?.version, '1');
  assert.equal(costRevaluation?.disposition, 'DECLARED_ONLY');
  assert.equal(costRevaluation?.producer.owner, 'entry.stock');
  assert.equal(costRevaluation?.producer.sourcePath, null);
  assert.equal(costRevaluation?.producer.outboxTable, null);
  assert.equal(costRevaluation?.followUpIssue, '#1205');
  assert.equal(costRevaluation?.receiver.owner, 'entry.books');
  assert.equal(costRevaluation?.payloadSchema?.$id, 'entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1');
  assert.ok(!costRevaluation.payloadSchema.required.includes('currency'), 'Books derives functional currency from the authenticated ledger');
  assert.ok(!Object.hasOwn(costRevaluation.payloadSchema.properties, 'currency'), 'Stock cannot assert ledger currency in the event payload');
  for (const contract of coreStockEvents) {
    assert.equal(contract.producer.outboxTable, 'stock_inventory_outbox');
    assert.equal(contract.disposition, 'PARTIAL');
    assert.equal(contract.followUpIssue, contract.name === 'STOCK_INVENTORY_MOVEMENT_REVERSED' ? '#1202' : '#1110');
  }

  const events = INTERACTION_CONTRACT_REGISTRY.filter((c) => c.interactionType === 'event' && c.receiver.owner === 'entry.books');
  assert.deepEqual(events.map((c) => c.name), SUPPORTED_LEDGER_EVENT_TYPES);
  for (const event of events) {
    assert.ok(event.schemaRegistration, `${event.name} must reference its immutable registration`);
    assert.equal(event.contractId, event.schemaRegistration.contractId);
    assert.equal(event.schemaId, event.schemaRegistration.schemaId);
    assert.equal(event.schemaSha256, event.schemaRegistration.schemaSha256);
    assert.equal(event.payloadSchema, event.schemaRegistration.schema);
    assert.equal(event.schemaLifecycleStatus, 'ACTIVE');
    assert.match(event.currentValidation, /exact ACTIVE immutable \(eventType, eventVersion\) registration/);
  }
  assert.ok(INTERACTION_CONTRACT_REGISTRY.some((c) => c.contractId === 'books.governance_audit.v2' && c.version === '2'));
});

test('#1197 AC-03.2 & AC-04.2: every interaction has a valid disposition, accountable owner, receiver boundary, and follow-up issue when not IMPLEMENTED', () => {
  for (const contract of INTERACTION_CONTRACT_REGISTRY) {
    assert.ok(VALID_INTERACTION_DISPOSITIONS.includes(contract.disposition), `Invalid disposition on ${contract.contractId}`);
    assert.ok(contract.accountableOwner, `Missing accountableOwner on ${contract.contractId}`);
    assert.ok(contract.receiver.owner && contract.receiver.sourcePath && contract.receiver.boundary);
    if (contract.disposition !== 'IMPLEMENTED') {
      assert.ok(contract.followUpIssue, `Non-IMPLEMENTED ${contract.contractId} must specify followUpIssue`);
    }
  }

  // AC-01.1(c): coarse Stock metadata describes consumables; core inventory uses its own event-level outbox records above.
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.leases.outboxTable, 'outbox_events');
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.stock.outboxTable, 'stock_outbox');

  // AC-01.1(d) & (e): Tax read-only workpapers and operational acknowledgements are separate entries
  assert.ok(INTERACTION_CONTRACT_REGISTRY.some((c) => c.contractId === 'tax.query.books_workpapers' && c.interactionType === 'query'));
  assert.ok(INTERACTION_CONTRACT_REGISTRY.some((c) => c.contractId === 'payroll.ack.deduction_acknowledged' && c.interactionType === 'acknowledgement'));
  assert.ok(INTERACTION_CONTRACT_REGISTRY.some((c) => c.contractId === 'treasury.ack.provider_remittance' && c.interactionType === 'acknowledgement'));
});
