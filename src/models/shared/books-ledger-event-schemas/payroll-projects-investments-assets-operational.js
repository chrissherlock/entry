/**
 * Immutable Books ledger-event payload schemas for Payroll, Projects,
 * Investments, Assets and Books operational event vocabulary.
 *
 * These registrations are source-controlled artifacts only. #1269 AC-03.1
 * owns exact-pair runtime integration and generic-fallback removal.
 * Producerless declarations intentionally keep an open payload boundary and
 * only describe fields read by the current Books handler.
 */
const ARTIFACT_PATH = 'src/models/shared/books-ledger-event-schemas/payroll-projects-investments-assets-operational.js';
const FORBIDDEN_PAYLOAD_PROPERTIES = Object.freeze([
  'journalLines', 'postingLines', 'glLines', 'debits', 'credits',
  'trustedProducer', 'verifiedSignature', 'bypassAuth',
]);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function registration({ contractId, eventType, schemaId, schemaSha256, businessOwner, implementationStatus, producers, evidence, schema }) {
  return deepFreeze({
    contractId,
    eventType,
    eventVersion: 1,
    schemaId,
    schemaArtifact: {
      path: ARTIFACT_PATH,
      exportName: `PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS[${JSON.stringify(eventType)}].schema`,
    },
    schemaSha256,
    businessOwner,
    producers,
    receiver: {
      module: 'entry.books',
      boundary: 'POST /api/v1/ledger-events',
      source: 'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
    },
    lifecycleStatus: 'ACTIVE',
    implementationStatus,
    evidence,
    replacement: null,
    schema: {
      ...schema,
      $id: schemaId,
      forbiddenProperties: FORBIDDEN_PAYLOAD_PROPERTIES,
    },
  });
}

function schema(eventType, properties = {}, required = [], additionalProperties = false) {
  const slug = eventType.toLowerCase().replaceAll('_', '.').replace(/^investment\./, 'investments.');
  return {
    $id: `entry://schemas/books/ledger-event/${slug}/v1`,
    type: 'object',
    additionalProperties,
    required,
    properties,
  };
}

const receiverAccountProperties = {
  debitAccountId: { type: 'integer', minimum: 1 },
  creditAccountId: { type: 'integer', minimum: 1 },
};

const DECLARED_ONLY_EVIDENCE = [
  'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
  'src/models/shared/interaction-contract-registry.js::EVENT_PRODUCER_TRACE',
];

export const PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS = deepFreeze({
  PAYROLL_RUN_POSTED: registration({
    contractId: 'books.event.payroll.run.posted.v1',
    eventType: 'PAYROLL_RUN_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/payroll.run.posted/v1',
    schemaSha256: '584b6ea4c16e39d909875dccc84218c21a8fed669daefb18c1b56075b99b9e1a',
    businessOwner: 'entry.pay',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'apps/payroll/payroll-service.js::journal.post_external'],
    schema: schema('PAYROLL_RUN_POSTED', receiverAccountProperties, [], true),
  }),

  PROJECT_COST_ALLOCATED: registration({
    contractId: 'books.event.projects.cost.allocated.v1',
    eventType: 'PROJECT_COST_ALLOCATED',
    schemaId: 'entry://schemas/books/ledger-event/project.cost.allocated/v1',
    schemaSha256: '52d5978ef0f9eb1888b1a21b09b681b6f9b4aa7170557fa68ed2c5a572871b40',
    businessOwner: 'entry.projects',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.projects',
      sourcePath: 'apps/projects/service.js',
      sourceActionRef: 'projects.cost_entry.record',
      outboxTable: 'project_events_outbox',
    }],
    evidence: [
      'apps/projects/service.js::recordCostEntry()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/cross-module/layer4-projects-investments-assets-integration.test.js',
    ],
    schema: schema('PROJECT_COST_ALLOCATED', {
      projectId: { type: 'integer', minimum: 1 },
      wbsElementId: { type: 'integer', minimum: 1 },
      costEntryId: { type: 'integer', minimum: 1 },
      costType: { type: 'string', minLength: 1 },
      effectiveTreatment: { type: 'string', minLength: 1 },
      amountCents: { type: 'integer', minimum: 1 },
    }, ['projectId', 'wbsElementId', 'costEntryId', 'costType', 'effectiveTreatment', 'amountCents']),
  }),

  PROJECT_WIP_RECOGNIZED: registration({
    contractId: 'books.event.projects.wip.recognized.v1',
    eventType: 'PROJECT_WIP_RECOGNIZED',
    schemaId: 'entry://schemas/books/ledger-event/projects.wip.recognized/v1',
    schemaSha256: 'de27db0f7c23d7ef38002228fc69f6e452c43aa7a6756df42f17ee98f2df2ba6',
    businessOwner: 'entry.projects',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('PROJECT_WIP_RECOGNIZED', receiverAccountProperties, [], true),
  }),

  PROJECT_ASSET_CAPITALIZED: registration({
    contractId: 'books.event.projects.asset.capitalized.v1',
    eventType: 'PROJECT_ASSET_CAPITALIZED',
    schemaId: 'entry://schemas/books/ledger-event/projects.asset.capitalized/v1',
    schemaSha256: 'ba8df6320e2d6b4bf280b70c1c6165d3ccf93bac26a12e271e21899d382994c7',
    businessOwner: 'entry.projects',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('PROJECT_ASSET_CAPITALIZED', receiverAccountProperties, [], true),
  }),

  INVESTMENT_TRADE_SETTLED: registration({
    contractId: 'books.event.investments.trade.settled.v1',
    eventType: 'INVESTMENT_TRADE_SETTLED',
    schemaId: 'entry://schemas/books/ledger-event/investments.trade.settled/v1',
    schemaSha256: '47ce1255482039871bd8ad8e83405416c6c0be4b5dae045fd337831486aaad55',
    businessOwner: 'entry.investments',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('INVESTMENT_TRADE_SETTLED', receiverAccountProperties, [], true),
  }),

  'investment.trade_buy': registration({
    contractId: 'books.event.investments.trade.buy.v1',
    eventType: 'investment.trade_buy',
    schemaId: 'entry://schemas/books/ledger-event/investments.trade.buy/v1',
    schemaSha256: '2c09a3c63c3eee6fe840a71c69a314e629d523840f86e40a21ad94385ef349aa',
    businessOwner: 'entry.investments',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.investments',
      sourcePath: 'apps/investments/service.js',
      sourceActionRef: 'investments.trade.buy',
      outboxTable: 'investment_events_outbox',
    }],
    evidence: [
      'apps/investments/service.js::recordBuyTrade()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/cross-module/tieout-and-investments-accounting.test.js',
    ],
    schema: schema('investment.trade_buy', {
      tradeId: { type: 'integer', minimum: 1 },
      securityId: { type: 'integer', minimum: 1 },
      side: { type: 'string', enum: ['BUY'] },
      amountCents: { type: 'integer', minimum: 1 },
      costBasisCents: { type: 'integer', minimum: 1 },
    }, ['tradeId', 'securityId', 'side', 'amountCents', 'costBasisCents']),
  }),

  'investment.trade_sell': registration({
    contractId: 'books.event.investments.trade.sell.v1',
    eventType: 'investment.trade_sell',
    schemaId: 'entry://schemas/books/ledger-event/investments.trade.sell/v1',
    schemaSha256: '8b3fb95a9173f586c7c4daf2221078c578bd3ccb5ce3c18940ec1a8538405001',
    businessOwner: 'entry.investments',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.investments',
      sourcePath: 'apps/investments/service.js',
      sourceActionRef: 'investments.trade.sell',
      outboxTable: 'investment_events_outbox',
    }],
    evidence: [
      'apps/investments/service.js::recordSellTrade()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/modules/investments/investment-trades.test.js',
    ],
    schema: schema('investment.trade_sell', {
      tradeId: { type: 'integer', minimum: 1 },
      securityId: { type: 'integer', minimum: 1 },
      side: { type: 'string', enum: ['SELL'] },
      amountCents: { type: 'integer', minimum: 1 },
      netSettlementCents: { type: 'integer' },
      grossProceedsCents: { type: 'integer', minimum: 0 },
      feeCents: { type: 'integer', minimum: 0 },
      costBasisCents: { type: 'integer', minimum: 0 },
      realizedGainCents: { type: 'integer' },
    }, ['tradeId', 'securityId', 'side', 'amountCents', 'netSettlementCents', 'grossProceedsCents', 'feeCents', 'costBasisCents', 'realizedGainCents']),
  }),

  'investment.dividend_received': registration({
    contractId: 'books.event.investments.dividend.received.v1',
    eventType: 'investment.dividend_received',
    schemaId: 'entry://schemas/books/ledger-event/investments.dividend.received/v1',
    schemaSha256: '141f4041809c1544a6ed5031dfa69e10b3a3f34f67ab428f1a62ef46e834cfea',
    businessOwner: 'entry.investments',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('investment.dividend_received', receiverAccountProperties, [], true),
  }),

  'investment.realized_gain': registration({
    contractId: 'books.event.investments.realized.gain.v1',
    eventType: 'investment.realized_gain',
    schemaId: 'entry://schemas/books/ledger-event/investments.realized.gain/v1',
    schemaSha256: 'b26c716593975fcf818c8b3d5f1dca835cb4e6a91a69b5db7c8c04090e06a6d2',
    businessOwner: 'entry.investments',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('investment.realized_gain', receiverAccountProperties, [], true),
  }),

  ASSET_CAPITALIZED: registration({
    contractId: 'books.event.assets.capitalized.v1',
    eventType: 'ASSET_CAPITALIZED',
    schemaId: 'entry://schemas/books/ledger-event/assets.capitalized/v1',
    schemaSha256: '5c1a53691ee579bbc20013b313479115e9f686d053f17f956328f96640d4d9ff',
    businessOwner: 'entry.assets',
    implementationStatus: 'IMPLEMENTED',
    producers: [
      {
        module: 'entry.assets',
        sourcePath: 'apps/assets/service.js',
        sourceActionRef: 'assets.asset.capitalize',
        outboxTable: 'asset_events_outbox',
      },
      {
        module: 'entry.assets',
        sourcePath: 'apps/assets/service.js',
        sourceActionRef: 'assets.acquisition_request.capitalize',
        outboxTable: 'asset_events_outbox',
      },
    ],
    evidence: [
      'apps/assets/service.js::capitalizeAsset()',
      'apps/assets/service.js::capitalizeAcquisitionRequest()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/cross-module/payables-assets-capital-purchase.test.js',
    ],
    schema: schema('ASSET_CAPITALIZED', {
      assetId: { type: 'integer', minimum: 1 },
      amountCents: { type: 'integer', minimum: 1 },
      sourceProjectId: { type: ['integer', 'null'], minimum: 1 },
      acquisitionRequestId: { type: 'integer', minimum: 1 },
      sourceSystem: { type: 'string', minLength: 1 },
      sourceInvoiceId: { type: 'integer', minimum: 1 },
      sourceInvoiceLineId: { type: 'string', minLength: 1 },
      invoiceNumber: { type: 'string', minLength: 1 },
    }, ['assetId', 'amountCents']),
  }),

  ASSET_DEPRECIATION_POSTED: registration({
    contractId: 'books.event.assets.depreciation.posted.v1',
    eventType: 'ASSET_DEPRECIATION_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/assets.depreciation.posted/v1',
    schemaSha256: 'f35158aa2a2e4a8aec473e57e72bfaa8278aa5e93ef6532aa3bdd5d3c14f4f3c',
    businessOwner: 'entry.assets',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.assets',
      sourcePath: 'apps/assets/service.js',
      sourceActionRef: 'assets.depreciation.run',
      outboxTable: 'asset_events_outbox',
    }],
    evidence: [
      'apps/assets/service.js::runMonthlyDepreciation()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/cross-module/wave3-assets-stock-lifecycle.test.js',
    ],
    schema: schema('ASSET_DEPRECIATION_POSTED', {
      assetId: { type: 'integer', minimum: 1 },
      periodDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer', minimum: 1 },
    }, ['assetId', 'periodDate', 'amountCents']),
  }),

  ASSET_DISPOSED: registration({
    contractId: 'books.event.assets.disposed.v1',
    eventType: 'ASSET_DISPOSED',
    schemaId: 'entry://schemas/books/ledger-event/assets.disposed/v1',
    schemaSha256: 'c3aef399dbe7cfd3a7b3fedc7fd057fb96063fc3fb5392ecb61bd89ef384b75d',
    businessOwner: 'entry.assets',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.assets',
      sourcePath: 'apps/assets/service.js',
      sourceActionRef: 'assets.asset.dispose',
      outboxTable: 'asset_events_outbox',
    }],
    evidence: [
      'apps/assets/service.js::disposeAsset()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/cross-module/wave3-assets-stock-lifecycle.test.js',
    ],
    schema: schema('ASSET_DISPOSED', {
      assetId: { type: 'integer', minimum: 1 },
      costCents: { type: 'integer', minimum: 1 },
      accumulatedDepreciationCents: { type: 'integer', minimum: 0 },
      proceedsCents: { type: 'integer', minimum: 0 },
      disposalCostsCents: { type: 'integer', minimum: 0 },
      netBookValueCents: { type: 'integer', minimum: 0 },
      gainLossCents: { type: 'integer' },
      amountCents: { type: 'integer', minimum: 1 },
    }, ['assetId', 'costCents', 'accumulatedDepreciationCents', 'proceedsCents', 'disposalCostsCents', 'netBookValueCents', 'gainLossCents', 'amountCents']),
  }),

  'operational.expense': registration({
    contractId: 'books.event.operational.expense.v1',
    eventType: 'operational.expense',
    schemaId: 'entry://schemas/books/ledger-event/operational.expense/v1',
    schemaSha256: '4a615f13f0affbecd1dfaef873bc95407046c2a5908cbe2fe29f8b0231bed7a1',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('operational.expense', receiverAccountProperties, [], true),
  }),

  'operational.revenue': registration({
    contractId: 'books.event.operational.revenue.v1',
    eventType: 'operational.revenue',
    schemaId: 'entry://schemas/books/ledger-event/operational.revenue/v1',
    schemaSha256: '2319eb7b149f76911057b63cebb9bd323cd6ef348285f79d93fad12c5aa0cfce',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('operational.revenue', receiverAccountProperties, [], true),
  }),

  'operational.transfer': registration({
    contractId: 'books.event.operational.transfer.v1',
    eventType: 'operational.transfer',
    schemaId: 'entry://schemas/books/ledger-event/operational.transfer/v1',
    schemaSha256: '1d3514374bfba277274cf44daa79de0621e85e79eeca60beed6262248025b049',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()'],
    schema: schema('operational.transfer', receiverAccountProperties, [], true),
  }),
});
