import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTERACTION_CONTRACT_REGISTRY,
  INTERACTION_CONTRACT_REGISTRY_VERSION,
  validateInteractionContractInventory,
} from '../../../src/models/shared/interaction-contract-registry.js';
import { ACCOUNTING_COMMAND_CONTRACTS } from '../../../src/models/accounting/commands.js';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';

test('#1131 AC-02.1: interaction inventory maps every Books command and supported ledger event without claiming unverified schemas', () => {
  const result = validateInteractionContractInventory();
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(INTERACTION_CONTRACT_REGISTRY_VERSION, '0.1.0');
  assert.equal(result.counts.commands, Object.keys(ACCOUNTING_COMMAND_CONTRACTS).length);
  assert.equal(result.counts.events, SUPPORTED_LEDGER_EVENT_TYPES.length);
  assert.equal(result.counts.total, result.counts.commands + result.counts.events);
  assert.equal(result.counts.schemaDefined, 0);
  assert.equal(result.counts.schemaGaps, result.counts.total);
  const commands = INTERACTION_CONTRACT_REGISTRY.filter((c) => c.interactionType === 'command');
  const events = INTERACTION_CONTRACT_REGISTRY.filter((c) => c.interactionType === 'event');
  assert.ok(commands.every((c) => c.version === null && c.versionStatus.includes('unversioned')));
  assert.ok(events.every((c) => c.version === '1'));
  assert.deepEqual(events.map((c) => c.name), SUPPORTED_LEDGER_EVENT_TYPES);
});

test('#1131 AC-02.1: every inventory record identifies the live Books receiver boundary and existing schema disposition', () => {
  for (const contract of INTERACTION_CONTRACT_REGISTRY) {
    assert.equal(contract.receiver.owner, 'entry.books');
    assert.ok(contract.receiver.sourcePath);
    assert.ok(contract.receiver.boundary);
    assert.equal(contract.payloadSchema, null);
    assert.ok(['descriptive-only', 'domain-validation-only'].includes(contract.schemaStatus));
  }
});
