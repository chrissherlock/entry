/**
 * Interaction-level inventory for #1131.
 *
 * This is deliberately an inventory, not a claim that payload schemas are complete.
 * Existing Books domain validators remain authoritative until each interaction's
 * producer payload is traced and a versioned JSON Schema is added.
 */
import { ACCOUNTING_COMMAND_CONTRACTS } from '../accounting/commands.js';
import {
  SUPPORTED_LEDGER_EVENT_TYPES,
  resolveEventNamespaceOwner,
} from '../accounting/ledger-events.js';

export const INTERACTION_CONTRACT_REGISTRY_VERSION = '0.1.0';

const freeze = (value) => Object.freeze(value);

const commandRecords = Object.values(ACCOUNTING_COMMAND_CONTRACTS).map((contract) => freeze({
  contractId: `books.command.${contract.commandType}`,
  interactionType: 'command',
  name: contract.commandType,
  version: null,
  versionStatus: 'unversioned command request; no explicit command version field is accepted by the current route',
  producer: { owner: 'authenticated-caller', sourcePath: null, sourceStatus: 'variable-by-caller' },
  receiver: { owner: 'entry.books', sourcePath: 'src/controllers/accounting-commands.js', boundary: 'POST /api/v1/accounting/commands' },
  payloadSchema: null,
  schemaStatus: 'descriptive-only',
  currentValidation: 'command-specific domain validation; requiredFields metadata is not a JSON Schema',
  declaredRequiredFields: freeze([...contract.requiredFields]),
}));

const eventRecords = SUPPORTED_LEDGER_EVENT_TYPES.map((eventType, index) => {
  const producer = resolveEventNamespaceOwner(eventType);
  return freeze({
    contractId: `books.event.${String(index + 1).padStart(3, '0')}.${eventType.toLowerCase().replace(/[^a-z0-9]+/g, '.')}`,
    interactionType: 'event',
    name: eventType,
    version: '1',
    producer: {
      owner: producer || null,
      sourcePath: null,
      sourceStatus: producer ? 'namespace-resolved; concrete emitter requires tracing' : 'unresolved',
    },
    receiver: { owner: 'entry.books', sourcePath: 'src/controllers/ledger-events.js', boundary: 'POST /api/v1/ledger-events' },
    payloadSchema: null,
    schemaStatus: 'domain-validation-only',
    currentValidation: 'Books receiver/domain posting validation; no registered per-event payload schema',
  });
});

export const INTERACTION_CONTRACT_REGISTRY = freeze([
  ...commandRecords,
  ...eventRecords,
]);

export function validateInteractionContractInventory() {
  const errors = [];
  const ids = new Set();
  for (const contract of INTERACTION_CONTRACT_REGISTRY) {
    if (ids.has(contract.contractId)) errors.push(`Duplicate contract ID: ${contract.contractId}`);
    ids.add(contract.contractId);
    if (!contract.name || (!contract.version && !contract.versionStatus) || !contract.producer || !contract.receiver) {
      errors.push(`Incomplete interaction identity or boundary: ${contract.contractId}`);
    }
    if (contract.receiver.owner !== 'entry.books' || !contract.receiver.sourcePath || !contract.receiver.boundary) {
      errors.push(`Missing Books receiver boundary: ${contract.contractId}`);
    }
    if (contract.payloadSchema !== null && contract.schemaStatus !== 'schema-defined') {
      errors.push(`Schema status disagrees with payload schema: ${contract.contractId}`);
    }
  }
  const expectedCommands = Object.keys(ACCOUNTING_COMMAND_CONTRACTS).length;
  const actualCommands = commandRecords.length;
  if (actualCommands !== expectedCommands) errors.push('Command inventory does not match ACCOUNTING_COMMAND_CONTRACTS.');
  if (eventRecords.length !== SUPPORTED_LEDGER_EVENT_TYPES.length) errors.push('Event inventory does not match SUPPORTED_LEDGER_EVENT_TYPES.');
  return {
    valid: errors.length === 0,
    errors,
    counts: {
      commands: actualCommands,
      events: eventRecords.length,
      total: INTERACTION_CONTRACT_REGISTRY.length,
      schemaDefined: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.schemaStatus === 'schema-defined').length,
      schemaGaps: INTERACTION_CONTRACT_REGISTRY.filter((c) => c.payloadSchema === null).length,
      unresolvedProducers: eventRecords.filter((c) => !c.producer.owner).length,
    },
  };
}
