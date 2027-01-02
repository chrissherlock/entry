import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import {
  validateAgainstSchema,
} from '../../../src/models/shared/contract-schema-validator.js';
import {
  LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS,
} from '../../../src/models/shared/books-ledger-event-schemas/leasing.js';

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(schema) {
  return createHash('sha256').update(canonicalize(schema)).digest('hex');
}

const legacyEvents = [
  'lease.accepted',
  'lease.commenced',
  'lease.schedule_posted',
  'lease.modified',
  'lease.rate_adjusted',
  'lease.casualty_settled',
  'lease.terminated_early',
  'lease.expired',
  'lease.asset_disposed',
];

const canonicalMigratedEvents = [
  'LEASE_ACCEPTED',
  'LEASE_COMMENCED',
  'LEASE_SCHEDULE_POSTED',
  'LEASE_MODIFIED',
  'LEASE_RATE_ADJUSTED',
  'LEASE_CASUALTY_SETTLED',
  'LEASE_TERMINATED_EARLY',
  'LEASE_EXPIRED',
  'LEASE_ASSET_DISPOSED',
];

const declaredOnlyEvents = [
  'LEASE_RENT_BILLED',
  'LEASE_PERIOD_ACCRUAL',
  'LEASE_PAYMENT_SETTLED',
  'LEASE_RESIDUAL_DISPOSED',
  'LEASE_CREDIT_ADJUSTMENT',
];

const sourceBackedPayloads = {
  'LEASE_MODIFIED_OR_REMEASURED': [
    {
      contractId: 12,
      modificationType: 'RENEWAL',
      scheduleVersion: 3,
      amountCents: 1800,
      liabilityAdjustmentCents: 1500,
      rouAdjustmentCents: 1400,
      pnlGainLossCents: 100,
    },
    {
      accountingStandard: 'AASB16_IFRS16',
      remeasured: true,
      liabilityAdjustmentCents: 250,
      newLiabilityCents: 12500,
      newRouAssetCents: 13000,
      variableLeaseExpenseDeltaPerPeriodCents: 0,
    },
    {
      contractId: 12,
      aasb121FxRemeasurement: true,
      leaseCurrency: 'USD',
      functionalCurrency: 'AUD',
      historicalFxRate: 1.5,
      closingFxRate: 1.6,
      amountCents: 100,
      unrealizedFxGainLossCents: -100,
    },
  ],
  'LEASE_LIABILITY_RECLASSIFIED': {
    asOfDate: '2026-12-31',
    autoReverseDate: '2027-01-01',
    amountCents: 12000,
    totalCarryingCents: 95000,
    totalCurrentCents: 12000,
    totalNonCurrentCents: 83000,
    contractCount: 4,
    journalLinesSpec: [
      { role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: 12000 },
      { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: 12000 },
    ],
  },
  'LEASE_CASUALTY_OR_TERMINATED': {
    contractId: 12,
    modificationType: 'EARLY_TERMINATION',
    scheduleVersion: 4,
    amountCents: 25000,
    liabilityAdjustmentCents: -22000,
    rouAdjustmentCents: -21000,
    pnlGainLossCents: -1000,
  },
  'LEASE_NOVATED_OPENING_RECORDED': {
    profileId: 21,
    openingVersion: 1,
    openingPoolCents: 35000,
    poolAssetAccountId: 4100,
    openingBalanceEquityAccountId: 3000,
    deeds: [
      { deedId: 101, residualSavingsCents: 15000, residualAssetAccountId: 4110 },
      { deedId: 102, residualSavingsCents: 0, residualAssetAccountId: null },
    ],
  },
  'LEASE_NOVATED_OPENING_REVERSED': {
    profileId: 21,
    openingVersion: 1,
    originalEventId: 9001,
    reason: 'Correct source opening balance',
  },
};

test('#1274 AC-01: Leasing publishes one immutable v1 schema registration for each of its twenty-eight Books event names', () => {
  const registrations = Object.values(LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS);
  assert.equal(registrations.length, 28);
  assert.deepEqual(
    registrations.map((entry) => entry.eventType).sort(),
    [
      ...legacyEvents,
      ...canonicalMigratedEvents,
      ...declaredOnlyEvents,
      'LEASE_MODIFIED_OR_REMEASURED',
      'LEASE_LIABILITY_RECLASSIFIED',
      'LEASE_CASUALTY_OR_TERMINATED',
      'LEASE_NOVATED_OPENING_RECORDED',
      'LEASE_NOVATED_OPENING_REVERSED',
    ].sort(),
  );

  const contractIds = new Set();
  const schemaIds = new Set();
  const pairs = new Set();
  for (const entry of registrations) {
    assert.equal(entry.eventVersion, 1);
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(entry.eventType), `${entry.eventType} remains in the supported Books vocabulary`);
    assert.equal(entry.businessOwner, 'entry.lease');
    assert.equal(entry.receiver.module, 'entry.books');
    assert.equal(entry.receiver.boundary, 'POST /api/v1/ledger-events');
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(['IMPLEMENTED', 'PARTIAL', 'DECLARED_ONLY'].includes(entry.implementationStatus));
    assert.equal(entry.schemaArtifact.path, 'src/models/shared/books-ledger-event-schemas/leasing.js');
    assert.equal(entry.schemaArtifact.exportName, `LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS[${JSON.stringify(entry.eventType)}].schema`);
    assert.equal(entry.schema.$id, entry.schemaId);
    assert.equal(entry.schemaSha256, digest(entry.schema), `${entry.eventType} schema digest mismatch`);
    assert.ok(Array.isArray(entry.producers));
    assert.ok(Array.isArray(entry.evidence) && entry.evidence.length > 0);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.schema));

    const pair = `${entry.eventType}\\u0000${entry.eventVersion}`;
    assert.equal(pairs.has(pair), false, `duplicate event/version pair ${entry.eventType}/${entry.eventVersion}`);
    assert.equal(contractIds.has(entry.contractId), false, `duplicate contractId ${entry.contractId}`);
    assert.equal(schemaIds.has(entry.schemaId), false, `duplicate schemaId ${entry.schemaId}`);
    pairs.add(pair);
    contractIds.add(entry.contractId);
    schemaIds.add(entry.schemaId);

    if (entry.implementationStatus === 'DECLARED_ONLY') {
      assert.deepEqual(entry.producers, [], `${entry.eventType} must not claim an unverified producer`);
    } else {
      assert.ok(entry.producers.length > 0, `${entry.eventType} requires a verified producer reference`);
    }
  }
});

test('#1274 AC-01: Legacy lease.* event schemas preserve the shared route payload and extension behaviour', () => {
  for (const eventType of legacyEvents) {
    const entry = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS[eventType];
    assert.equal(entry.implementationStatus, 'IMPLEMENTED');
    assert.equal(entry.schema.additionalProperties, true);
    const payload = {
      amountCents: 12500,
      role: 'LESSEE',
      leaseType: 'FINANCE',
      contractId: 12,
      contractNumber: 'LEASE-0012',
      debitAccountId: 1400,
      creditAccountId: 2200,
      taxTreatment: 'GST_CREDITABLE',
      producerExtension: { sourceReference: 'lease-ui-01' },
    };
    const result = validateAgainstSchema(entry.schema, payload);
    assert.equal(result.valid, true, `${eventType}: ${result.errors.join('; ')}`);

    const missingAmount = { ...payload };
    delete missingAmount.amountCents;
    assert.equal(validateAgainstSchema(entry.schema, missingAmount).valid, false, `${eventType} requires the positive amountCents supplied by transitionAndEmitEvent()`);

    assert.equal(validateAgainstSchema(entry.schema, { ...payload, amountCents: '12500' }).valid, false);
    assert.equal(validateAgainstSchema(entry.schema, { ...payload, journalLines: [] }).valid, false);
    assert.equal(validateAgainstSchema(entry.schema, { ...payload, trustedProducer: true }).valid, false);
  }
});

test('#1274 AC-01: Receiver-only Leasing vocabulary is explicit and does not fabricate producers or payload fields', () => {
  for (const eventType of declaredOnlyEvents) {
    const entry = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS[eventType];
    assert.equal(entry.implementationStatus, 'DECLARED_ONLY');
    assert.deepEqual(entry.producers, []);
    assert.equal(validateAgainstSchema(entry.schema, {}).valid, true);
    assert.equal(validateAgainstSchema(entry.schema, { amountCents: 1000, currency: 'AUD' }).valid, true);
    assert.equal(validateAgainstSchema(entry.schema, { journalLines: [] }).valid, false);
  }
});

test('#1274 AC-01: LEASE_MODIFIED_OR_REMEASURED validates each distinct CPI, modification and FX producer variant', () => {
  const schema = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS.LEASE_MODIFIED_OR_REMEASURED.schema;
  for (const payload of sourceBackedPayloads.LEASE_MODIFIED_OR_REMEASURED) {
    const result = validateAgainstSchema(schema, payload);
    assert.equal(result.valid, true, result.errors.join('; '));
  }
  assert.equal(validateAgainstSchema(schema, { remeasured: true, accountingStandard: 'AASB16_IFRS16' }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...sourceBackedPayloads.LEASE_MODIFIED_OR_REMEASURED[0], unverifiedField: true }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...sourceBackedPayloads.LEASE_MODIFIED_OR_REMEASURED[1], remeasured: false }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...sourceBackedPayloads.LEASE_MODIFIED_OR_REMEASURED[2], aasb121FxRemeasurement: false }).valid, false);
});

test('#1274 AC-01: Reclassification preserves the exact two role/side/amount journalLinesSpec descriptors', () => {
  const schema = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS.LEASE_LIABILITY_RECLASSIFIED.schema;
  const payload = sourceBackedPayloads.LEASE_LIABILITY_RECLASSIFIED;
  assert.equal(validateAgainstSchema(schema, payload).valid, true);
  assert.equal(validateAgainstSchema(schema, { ...payload, journalLinesSpec: [{ ...payload.journalLinesSpec[0], side: 'POST' }, payload.journalLinesSpec[1]] }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...payload, journalLinesSpec: [{ ...payload.journalLinesSpec[0], role: 'UNOWNED_ACCOUNT' }, payload.journalLinesSpec[1]] }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...payload, journalLinesSpec: [{ ...payload.journalLinesSpec[0], debit: '120.00' }, payload.journalLinesSpec[1]] }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...payload, journalLinesSpec: [payload.journalLinesSpec[0]] }).valid, false);
});

test('#1274 AC-01: Casualty/termination is constrained to the current EARLY_TERMINATION producer shape', () => {
  const schema = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS.LEASE_CASUALTY_OR_TERMINATED.schema;
  assert.equal(validateAgainstSchema(schema, sourceBackedPayloads.LEASE_CASUALTY_OR_TERMINATED).valid, true);
  assert.equal(validateAgainstSchema(schema, { ...sourceBackedPayloads.LEASE_CASUALTY_OR_TERMINATED, modificationType: 'CPI_INDEX_ESCALATION' }).valid, false);
  assert.equal(validateAgainstSchema(schema, { ...sourceBackedPayloads.LEASE_CASUALTY_OR_TERMINATED, rawPostingLines: [] }).valid, false);
});

test('#1274 AC-01: Novated opening and reversal schemas match the dedicated Books-owned handlers', () => {
  const opening = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS.LEASE_NOVATED_OPENING_RECORDED.schema;
  const reversal = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS.LEASE_NOVATED_OPENING_REVERSED.schema;
  const openingResult = validateAgainstSchema(opening, sourceBackedPayloads.LEASE_NOVATED_OPENING_RECORDED);
  assert.equal(openingResult.valid, true, openingResult.errors.join('; '));
  assert.equal(validateAgainstSchema(opening, { ...sourceBackedPayloads.LEASE_NOVATED_OPENING_RECORDED, openingPoolCents: 0, poolAssetAccountId: null }).valid, true);
  const reversalResult = validateAgainstSchema(reversal, sourceBackedPayloads.LEASE_NOVATED_OPENING_REVERSED);
  assert.equal(reversalResult.valid, true, reversalResult.errors.join('; '));

  const missingDeeds = { ...sourceBackedPayloads.LEASE_NOVATED_OPENING_RECORDED };
  delete missingDeeds.deeds;
  assert.equal(validateAgainstSchema(opening, missingDeeds).valid, false);
  assert.equal(validateAgainstSchema(opening, { ...sourceBackedPayloads.LEASE_NOVATED_OPENING_RECORDED, deeds: [{ deedId: 0, residualSavingsCents: 0, residualAssetAccountId: null }] }).valid, false);
  assert.equal(validateAgainstSchema(reversal, { ...sourceBackedPayloads.LEASE_NOVATED_OPENING_REVERSED, reason: 'no' }).valid, false);
  assert.equal(validateAgainstSchema(reversal, { ...sourceBackedPayloads.LEASE_NOVATED_OPENING_REVERSED, postingLines: [] }).valid, false);
});
