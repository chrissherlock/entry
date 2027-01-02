import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import { validateAgainstSchema } from '../../../src/models/shared/contract-schema-validator.js';
import {
  PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS as REGISTRATIONS,
} from '../../../src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js';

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

const producerPayloads = {
  PROJECT_COST_ALLOCATED: {
    projectId: 12, wbsElementId: 44, costEntryId: 91,
    costType: 'M', effectiveTreatment: 'CAPITALIZE_TO_CIP', amountCents: 12500,
  },
  PROJECT_BILLABLE_WIP_ACCUMULATED: {
    projectId: 12, wbsElementId: 44, costEntryId: 91, amountCents: 12500, currency: 'AUD',
    effectiveDate: '2026-12-31', sourceModuleKey: 'entry.books', sourceRecordRef: 'ledger:1',
    sourceBooksEventId: '1', operationIdentity: 'wip-op-1', operationRevision: 1,
  },
  PROJECT_BILLABLE_WIP_RELEASED: {
    projectId: 12, wbsElementId: 44, costEntryId: 91, accumulationReference: 'wip-op-1',
    amountCents: 12500, currency: 'AUD', effectiveDate: '2026-12-31', sourceModuleKey: 'entry.books',
    sourceRecordRef: 'ledger:1', sourceBooksEventId: '1', operationIdentity: 'wip-rel-1', operationRevision: 1,
  },
  PROJECT_POC_REVALUED: {
    projectId: 12, valuationPeriod: '2026-12', asOfDate: '2026-12-31', measurementMethod: 'COST_TO_COST',
    eligibleCostCents: 50000, estimatedTotalCostCents: 100000, transactionPriceCents: 200000,
    cumulativeEarnedRevenueCents: 100000, cumulativeBillingsCents: 60000,
    contractAssetCents: 40000, contractLiabilityCents: 0, currency: 'AUD',
    effectiveDate: '2026-12-31', valuationRevision: 1, operationIdentity: 'poc-op-1',
  },
  PROJECT_ASSET_CAPITALIZED: {
    projectId: 12, commissioningId: 5, assetId: 71, amountCents: 120000, costCents: 120000,
    currency: 'AUD', inServiceDate: '2026-12-31', assetClass: 'PPE', assetCode: 'CIP-26-L4',
    sourceProjectId: 12, sourceCostVersion: 91, sourceCostHash: 'a'.repeat(64),
    sourceCostEntryIds: [91], wbsElementIds: [44],
  },
  INVESTMENT_TRADE_BUY: {
    tradeId: 31, securityId: 7, side: 'BUY', amountCents: 10000, costBasisCents: 10000,
  },
  INVESTMENT_TRADE_SELL: {
    tradeId: 32, securityId: 7, side: 'SELL', amountCents: 9500,
    netSettlementCents: 9500, grossProceedsCents: 10000, feeCents: 500,
    costBasisCents: 8000, realizedGainCents: 1500,
  },
  'investment.trade_buy': {
    tradeId: 31, securityId: 7, side: 'BUY', amountCents: 10000, costBasisCents: 10000,
  },
  'investment.trade_sell': {
    tradeId: 32, securityId: 7, side: 'SELL', amountCents: 9500,
    netSettlementCents: 9500, grossProceedsCents: 10000, feeCents: 500,
    costBasisCents: 8000, realizedGainCents: 1500,
  },
  ASSET_CAPITALIZED: [
    { assetId: 71, sourceProjectId: null, amountCents: 250000 },
    {
      assetId: 72, amountCents: 175000, acquisitionRequestId: 19,
      sourceSystem: 'entry.payables', sourceInvoiceId: 811,
      sourceInvoiceLineId: 'line-2', invoiceNumber: 'INV-811',
    },
  ],
  ASSET_IMPAIRED: {
    assetId: 12, periodDate: '2026-12-31', amountCents: 12000,
    carryingAmountBeforeCents: 60000, carryingAmountAfterCents: 48000,
  },
  ASSET_DEPRECIATION_POSTED: {
    assetId: 71, periodDate: '2026-12-31', amountCents: 1250,
  },
  ASSET_DISPOSED: {
    assetId: 71, costCents: 250000, accumulatedDepreciationCents: 50000,
    proceedsCents: 220000, disposalCostsCents: 5000,
    netBookValueCents: 200000, gainLossCents: 15000, amountCents: 250000,
  },
};

const declaredOnly = [
  'PROJECT_WIP_RECOGNIZED',
  'INVESTMENT_TRADE_SETTLED',
  'INVESTMENT_DIVIDEND_RECEIVED',
  'INVESTMENT_REALIZED_GAIN',
  'investment.dividend_received',
  'investment.realized_gain',
  'BOOKS_OPERATIONAL_EXPENSE',
  'BOOKS_OPERATIONAL_REVENUE',
  'BOOKS_OPERATIONAL_TRANSFER',
  'operational.expense',
  'operational.revenue',
  'operational.transfer',
];

test('#1278 AC-01: all twenty-six domain registrations have unique immutable event/schema identities', () => {
  const entries = Object.values(REGISTRATIONS);
  assert.equal(entries.length, 26);
  assert.deepEqual(entries.map((entry) => entry.eventType).sort(), [
    ...Object.keys(producerPayloads), ...declaredOnly, 'PROJECT_COST_ALLOCATED',
  ].sort());

  const pairs = new Set();
  const contractIds = new Set();
  const schemaIds = new Set();
  const entryKeys = new Map(Object.entries(REGISTRATIONS).map(([key, value]) => [value, key]));
  for (const entry of entries) {
    if (entry.eventType === 'PROJECT_COST_ALLOCATED' && entry.eventVersion === 2) {
      assert.equal(entry.eventVersion, 2);
    } else {
      assert.equal(entry.eventVersion, 1);
    }
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(entry.eventType), entry.eventType);
    assert.equal(entry.receiver.module, 'entry.books');
    assert.equal(entry.receiver.boundary, 'POST /api/v1/ledger-events');
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(['IMPLEMENTED', 'PARTIAL', 'DECLARED_ONLY'].includes(entry.implementationStatus));
    assert.equal(entry.schema.$id, entry.schemaId);
    assert.equal(entry.schemaArtifact.path, 'src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js');
    assert.equal(entry.schemaArtifact.exportName, `PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS[${JSON.stringify(entryKeys.get(entry))}].schema`);
    assert.equal(entry.schemaSha256, digest(entry.schema), `${entry.eventType} digest mismatch`);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.schema));
    const pair = `${entry.eventType}\\u0000${entry.eventVersion}`;
    assert.equal(pairs.has(pair), false, `duplicate pair ${entry.eventType}/${entry.eventVersion}`);
    assert.equal(contractIds.has(entry.contractId), false, `duplicate contractId ${entry.contractId}`);
    assert.equal(schemaIds.has(entry.schemaId), false, `duplicate schemaId ${entry.schemaId}`);
    pairs.add(pair);
    contractIds.add(entry.contractId);
    schemaIds.add(entry.schemaId);
  }
});

test('#1278 AC-01: every producer-backed payload variant validates and missing fields are rejected', () => {
  for (const [eventType, variants] of Object.entries(producerPayloads)) {
    const entry = REGISTRATIONS[eventType];
    for (const payload of (Array.isArray(variants) ? variants : [variants])) {
      const result = validateAgainstSchema(entry.schema, payload);
      assert.equal(result.valid, true, `${eventType}: ${result.errors.join('; ')}`);
      for (const field of entry.schema.required) {
        const missing = { ...payload };
        delete missing[field];
        assert.equal(validateAgainstSchema(entry.schema, missing).valid, false, `${eventType} must require ${field}`);
      }
      assert.equal(validateAgainstSchema(entry.schema, { ...payload, journalLines: [] }).valid, false, `${eventType} must reject caller-supplied journal lines`);
    }
  }
});

test('#1278 AC-01: producer-backed schemas reject wrong primitive types, enum substitutions and unknown fields', () => {
  const invalid = [
    ['PROJECT_COST_ALLOCATED', { ...producerPayloads.PROJECT_COST_ALLOCATED, amountCents: '12500' }],
    ['investment.trade_buy', { ...producerPayloads['investment.trade_buy'], side: 'SELL' }],
    ['investment.trade_sell', { ...producerPayloads['investment.trade_sell'], netSettlementCents: '9500' }],
    ['ASSET_CAPITALIZED', { ...producerPayloads.ASSET_CAPITALIZED[0], assetId: '71' }],
    ['ASSET_DEPRECIATION_POSTED', { ...producerPayloads.ASSET_DEPRECIATION_POSTED, periodDate: '31-12-2026' }],
    ['ASSET_DISPOSED', { ...producerPayloads.ASSET_DISPOSED, costCents: '250000' }],
  ];
  for (const [eventType, payload] of invalid) {
    assert.equal(validateAgainstSchema(REGISTRATIONS[eventType].schema, payload).valid, false, eventType);
  }
  for (const [eventType, variants] of Object.entries(producerPayloads)) {
    for (const payload of (Array.isArray(variants) ? variants : [variants])) {
      assert.equal(
        validateAgainstSchema(REGISTRATIONS[eventType].schema, { ...payload, unexpectedField: true }).valid,
        false,
        `${eventType} must reject unknown fields`,
      );
    }
  }
});

test('#1278 AC-01: handler-only and operational declarations have no invented producer fields', () => {
  for (const eventType of declaredOnly) {
    const entry = REGISTRATIONS[eventType];
    assert.equal(entry.implementationStatus, 'DECLARED_ONLY', eventType);
    assert.deepEqual(entry.producers, [], eventType);
    assert.deepEqual(entry.schema.required, [], eventType);
    assert.equal(validateAgainstSchema(entry.schema, {}).valid, true, eventType);
    assert.equal(validateAgainstSchema(entry.schema, { debitAccountId: 101, creditAccountId: 202 }).valid, true, eventType);
  }
});

test('#1278 AC-01: ASSET_CAPITALIZED retains both direct and Payables-acquisition producer variants', () => {
  const entry = REGISTRATIONS.ASSET_CAPITALIZED;
  assert.equal(entry.producers.length, 2);
  assert.deepEqual(
    entry.producers.map((producer) => producer.sourceActionRef).sort(),
    ['assets.acquisition_request.capitalize', 'assets.asset.capitalize'],
  );
  for (const payload of producerPayloads.ASSET_CAPITALIZED) {
    assert.equal(validateAgainstSchema(entry.schema, payload).valid, true);
  }
});
