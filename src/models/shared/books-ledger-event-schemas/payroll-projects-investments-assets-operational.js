/**
 * Immutable Books ledger-event payload schemas for Payroll, Projects,
 * Investments, Assets and Books operational event vocabulary.
 *
 * These registrations are composed into the canonical Books registry and
 * selected by the live receiver through exact ACTIVE event/version lookup.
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

function registration({ contractId, eventType, eventVersion = 1, exportKey = eventType, schemaId, schemaSha256, businessOwner, implementationStatus, producers, evidence, schema }) {
  return deepFreeze({
    contractId,
    eventType,
    eventVersion,
    schemaId,
    schemaArtifact: {
      path: ARTIFACT_PATH,
      exportName: `PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS[${JSON.stringify(exportKey)}].schema`,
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

function schema(eventType, properties = {}, required = [], additionalProperties = false, version = 1) {
  const slug = eventType.toLowerCase().replaceAll('_', '.').replace(/^investment\./, 'investments.');
  return {
    $id: `entry://schemas/books/ledger-event/${slug}/v${version}`,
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

  PROJECT_COST_ALLOCATED_V2: registration({
    contractId: 'books.event.projects.cost.allocated.v2',
    eventType: 'PROJECT_COST_ALLOCATED',
    eventVersion: 2,
    exportKey: 'PROJECT_COST_ALLOCATED_V2',
    schemaId: 'entry://schemas/books/ledger-event/project.cost.allocated/v2',
    schemaSha256: '0b3e1eebd57aefb64628313ac3d6e8213e2de930a0a7b528c594f21395f7ec7a',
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
      'src/models/accounting/ledger-events.js::createLedgerEventsService().buildPostingLinesForEvent()',
      'test/integration/cross-module/projects-books-ac03-production-boundary.test.js',
    ],
    schema: schema('PROJECT_COST_ALLOCATED', {
      projectId: { type: 'integer', minimum: 1 },
      wbsElementId: { type: 'integer', minimum: 1 },
      costEntryId: { type: 'integer', minimum: 1 },
      costType: { type: 'string', minLength: 1 },
      effectiveTreatment: { type: 'string', enum: ['CAPITALIZE_TO_CIP', 'EXPENSE_IMMEDIATE', 'ACCUMULATE_CLIENT_WIP'] },
      amountCents: { type: 'integer', minimum: 1 },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
      effectiveDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      sourceModuleKey: { type: 'string', minLength: 1 },
      sourceRecordRef: { type: 'string', minLength: 1 },
      sourceBooksEventId: { type: 'string', minLength: 1 },
      allocationIdentity: { type: 'string', minLength: 1 },
      allocationRevision: { type: 'integer', minimum: 1 },
      originalEventId: { type: 'string' },
      correctionSequence: { type: 'integer', minimum: 0 },
    }, ['projectId', 'wbsElementId', 'costEntryId', 'costType', 'effectiveTreatment', 'amountCents', 'currency', 'effectiveDate', 'sourceModuleKey', 'sourceRecordRef', 'sourceBooksEventId', 'allocationIdentity', 'allocationRevision'], false, 2),
  }),

  PROJECT_BILLABLE_WIP_ACCUMULATED: registration({
    contractId: 'books.event.projects.billable_wip.accumulated.v1',
    eventType: 'PROJECT_BILLABLE_WIP_ACCUMULATED',
    schemaId: 'entry://schemas/books/ledger-event/project.billable.wip.accumulated/v1',
    schemaSha256: '2c0e5bb2e4210eee69f890e28e0098a6ebb9f2d4f8aff649eaa81c40ac0245b2',
    businessOwner: 'entry.projects',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.projects',
      sourcePath: 'apps/projects/service.js',
      sourceActionRef: 'projects.billable_wip.accumulate',
      outboxTable: 'project_events_outbox',
    }],
    evidence: [
      'apps/projects/service.js::accumulateBillableWip()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().buildPostingLinesForEvent()',
      'test/integration/cross-module/projects-books-ac03-production-boundary.test.js',
    ],
    schema: schema('PROJECT_BILLABLE_WIP_ACCUMULATED', {
      projectId: { type: 'integer', minimum: 1 },
      wbsElementId: { type: 'integer', minimum: 1 },
      costEntryId: { type: 'integer', minimum: 1 },
      amountCents: { type: 'integer', minimum: 1 },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
      effectiveDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      sourceModuleKey: { type: 'string', minLength: 1 },
      sourceRecordRef: { type: 'string', minLength: 1 },
      sourceBooksEventId: { type: 'string', minLength: 1 },
      operationIdentity: { type: 'string', minLength: 1 },
      operationRevision: { type: 'integer', minimum: 1 },
      originalEventId: { type: 'string' },
      correctionSequence: { type: 'integer', minimum: 0 },
    }, ['projectId', 'wbsElementId', 'costEntryId', 'amountCents', 'currency', 'effectiveDate', 'sourceModuleKey', 'sourceRecordRef', 'sourceBooksEventId', 'operationIdentity', 'operationRevision']),
  }),

  PROJECT_BILLABLE_WIP_RELEASED: registration({
    contractId: 'books.event.projects.billable_wip.released.v1',
    eventType: 'PROJECT_BILLABLE_WIP_RELEASED',
    schemaId: 'entry://schemas/books/ledger-event/project.billable.wip.released/v1',
    schemaSha256: 'e7a6d030bc3624228b26c6678c70b0ac0c52e695336590f2536c31756b2ad141',
    businessOwner: 'entry.projects',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.projects',
      sourcePath: 'apps/projects/service.js',
      sourceActionRef: 'projects.billable_wip.release',
      outboxTable: 'project_events_outbox',
    }],
    evidence: [
      'apps/projects/service.js::releaseBillableWip()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().buildPostingLinesForEvent()',
      'test/integration/cross-module/projects-books-ac03-production-boundary.test.js',
    ],
    schema: schema('PROJECT_BILLABLE_WIP_RELEASED', {
      projectId: { type: 'integer', minimum: 1 },
      wbsElementId: { type: 'integer', minimum: 1 },
      costEntryId: { type: 'integer', minimum: 1 },
      accumulationReference: { type: 'string', minLength: 1 },
      amountCents: { type: 'integer', minimum: 1 },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
      effectiveDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      sourceModuleKey: { type: 'string', minLength: 1 },
      sourceRecordRef: { type: 'string', minLength: 1 },
      sourceBooksEventId: { type: 'string', minLength: 1 },
      operationIdentity: { type: 'string', minLength: 1 },
      operationRevision: { type: 'integer', minimum: 1 },
      originalEventId: { type: 'string' },
      correctionSequence: { type: 'integer', minimum: 0 },
    }, ['projectId', 'wbsElementId', 'costEntryId', 'accumulationReference', 'amountCents', 'currency', 'effectiveDate', 'sourceModuleKey', 'sourceRecordRef', 'sourceBooksEventId', 'operationIdentity', 'operationRevision']),
  }),

  PROJECT_POC_REVALUED: registration({
    contractId: 'books.event.projects.poc.revalued.v1',
    eventType: 'PROJECT_POC_REVALUED',
    schemaId: 'entry://schemas/books/ledger-event/project.poc.revalued/v1',
    schemaSha256: 'ecf30f07f4db950f6bdfe4ffbf7aaf73ab657286de35ca18d81607eb73c8a89d',
    businessOwner: 'entry.projects',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.projects',
      sourcePath: 'apps/projects/service.js',
      sourceActionRef: 'projects.poc.revalue',
      outboxTable: 'project_events_outbox',
    }],
    evidence: [
      'apps/projects/service.js::revaluePercentageOfCompletion()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().buildPostingLinesForEvent()',
      'test/integration/cross-module/projects-books-ac03-production-boundary.test.js',
    ],
    schema: schema('PROJECT_POC_REVALUED', {
      projectId: { type: 'integer', minimum: 1 },
      valuationPeriod: { type: 'string', pattern: '^\\d{4}-\\d{2}$' },
      asOfDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      measurementMethod: { type: 'string', enum: ['COST_TO_COST'] },
      eligibleCostCents: { type: 'integer', minimum: 0 },
      estimatedTotalCostCents: { type: 'integer', minimum: 1 },
      transactionPriceCents: { type: 'integer', minimum: 0 },
      cumulativeEarnedRevenueCents: { type: 'integer', minimum: 0 },
      cumulativeBillingsCents: { type: 'integer', minimum: 0 },
      contractAssetCents: { type: 'integer', minimum: 0 },
      contractLiabilityCents: { type: 'integer', minimum: 0 },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
      effectiveDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      amountCents: { type: 'integer', minimum: 1 },
      valuationRevision: { type: 'integer', minimum: 1 },
      operationIdentity: { type: 'string', minLength: 1 },
      originalEventId: { type: 'string' },
      correctionSequence: { type: 'integer', minimum: 0 },
    }, ['projectId', 'valuationPeriod', 'asOfDate', 'measurementMethod', 'eligibleCostCents', 'estimatedTotalCostCents', 'transactionPriceCents', 'cumulativeEarnedRevenueCents', 'cumulativeBillingsCents', 'contractAssetCents', 'contractLiabilityCents', 'currency', 'effectiveDate', 'valuationRevision', 'operationIdentity']),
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
    schemaSha256: 'b62d4a87182405c6d702c184fe4c6ddc89175759af4f138420391a7bcfcff4df',
    businessOwner: 'entry.projects',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.projects',
      sourcePath: 'apps/projects/service.js',
      sourceActionRef: 'projects.cip_commissioning.dispatch',
      outboxTable: 'project_events_outbox',
    }],
    evidence: [
      'apps/projects/service.js::dispatchCipCommissionings()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/cross-module/projects-assets-cip-commissioning.test.js',
    ],
    schema: schema('PROJECT_ASSET_CAPITALIZED', {
      projectId: { type: 'integer', minimum: 1 },
      commissioningId: { type: 'integer', minimum: 1 },
      assetId: { type: 'integer', minimum: 1 },
      amountCents: { type: 'integer', minimum: 1 },
      costCents: { type: 'integer', minimum: 1 },
      currency: { type: 'string', minLength: 3, maxLength: 3 },
      inServiceDate: { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      assetClass: { type: 'string', minLength: 1 },
      assetCode: { type: 'string', minLength: 1 },
      sourceProjectId: { type: 'integer', minimum: 1 },
      sourceCostVersion: { type: 'integer', minimum: 1 },
      sourceCostHash: { type: 'string', minLength: 1 },
      sourceCostEntryIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1 },
      wbsElementIds: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1 },
    }, [
      'projectId', 'commissioningId', 'assetId', 'amountCents', 'costCents', 'currency',
      'inServiceDate', 'assetClass', 'assetCode', 'sourceProjectId', 'sourceCostVersion',
      'sourceCostHash', 'sourceCostEntryIds', 'wbsElementIds',
    ]),
  }),

  INVESTMENT_TRADE_SETTLED: registration({
    contractId: 'books.event.investments.trade.settled.v1',
    eventType: 'INVESTMENT_TRADE_SETTLED',
    schemaId: 'entry://schemas/books/ledger-event/investments.trade.settled/v1',
    schemaSha256: '513de940bee5d9b1ef03e798f3b9b6b34ef0c5e27c952f819aefbbc2a1347eb6',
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
    schemaSha256: '9a8934a4176c0006ab4d431e01bb8ec67515c034b7154f6fee480b297ad401b0',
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
    schemaSha256: '6430d1646bf76821d270b194ce0a69810d9197392e38aefe96ea76fca5f61574',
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
    schemaSha256: '46f66b179605ba315966da494b242c2bb521a6f322da2d7de7e18be3b99fc2b5',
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
    schemaSha256: '4bfa35775786336dda4f8669c56ae47d527a20f67f87caf2d5c7f9eed251297b',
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
    schemaSha256: '263f4d3cf5a1837031b6e1372bc4a6d8f45e8c175f0afd78b925efba297589b6',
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
      originalEventId: { type: 'string', minLength: 1 },
      reversalOfLedgerEventId: { type: 'string', minLength: 1 },
      correctionSequence: { type: 'integer', minimum: 1 },
    }, ['assetId', 'amountCents']),
  }),

  ASSET_DEPRECIATION_POSTED: registration({
    contractId: 'books.event.assets.depreciation.posted.v1',
    eventType: 'ASSET_DEPRECIATION_POSTED',
    schemaId: 'entry://schemas/books/ledger-event/assets.depreciation.posted/v1',
    schemaSha256: '221a562b113a900cfa42ef0e89669cfafcd5b9e910b573d05f32957621a7f28c',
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
      originalEventId: { type: 'string', minLength: 1 },
      reversalOfLedgerEventId: { type: 'string', minLength: 1 },
      correctionSequence: { type: 'integer', minimum: 1 },
    }, ['assetId', 'periodDate', 'amountCents']),
  }),

  ASSET_DISPOSED: registration({
    contractId: 'books.event.assets.disposed.v1',
    eventType: 'ASSET_DISPOSED',
    schemaId: 'entry://schemas/books/ledger-event/assets.disposed/v1',
    schemaSha256: 'ddbfa2f7ff06249256071579b1a0e2527d1f57c90ef01e66b971ff8b5522a058',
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
      originalEventId: { type: 'string', minLength: 1 },
      reversalOfLedgerEventId: { type: 'string', minLength: 1 },
      correctionSequence: { type: 'integer', minimum: 1 },
    }, ['assetId', 'costCents', 'accumulatedDepreciationCents', 'proceedsCents', 'disposalCostsCents', 'netBookValueCents', 'gainLossCents', 'amountCents']),
  }),

  ASSET_IMPAIRED: registration({
    contractId: 'books.event.assets.impaired.v1',
    eventType: 'ASSET_IMPAIRED',
    schemaId: 'entry://schemas/books/ledger-event/assets.impaired/v1',
    schemaSha256: '6408913f6dca7071a9f7539ba2c9641de20168f707a65c838b660316c19fe347',
    businessOwner: 'entry.assets',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.assets',
      sourcePath: 'apps/assets/service.js',
      sourceActionRef: 'assets.asset.impair',
      outboxTable: 'asset_events_outbox',
    }],
    evidence: [
      'apps/assets/service.js::impairAsset()',
      'src/models/accounting/ledger-events.js::buildJournalLines()',
      'test/integration/cross-module/assets-books-lifecycle-boundary.test.js',
    ],
    schema: schema('ASSET_IMPAIRED', {
      assetId: { type: 'integer', minimum: 1 },
      periodDate: { type: 'string', format: 'date' },
      amountCents: { type: 'integer', minimum: 1 },
      carryingAmountBeforeCents: { type: 'integer', minimum: 0 },
      carryingAmountAfterCents: { type: 'integer', minimum: 0 },
      originalEventId: { type: 'string', minLength: 1 },
      reversalOfLedgerEventId: { type: 'string', minLength: 1 },
      correctionSequence: { type: 'integer', minimum: 1 },
    }, ['assetId', 'periodDate', 'amountCents', 'carryingAmountBeforeCents', 'carryingAmountAfterCents']),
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

  INVESTMENT_TRADE_BUY: registration({
    contractId: 'books.event.investments.canonical.trade_buy.v1',
    eventType: 'INVESTMENT_TRADE_BUY',
    schemaId: 'entry://schemas/books/ledger-event/investments/canonical/INVESTMENT_TRADE_BUY/v1',
    schemaSha256: 'e6e1e1221923f113818246820d4d337a499d5d31ddc25703f6315efdf47ab7c8',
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
      'Replaces deprecated alias investment.trade_buy (ADR-0043 / #1208)',
    ],
    schema: schema('INVESTMENT_TRADE_BUY', {
      tradeId: { type: 'integer', minimum: 1 },
      securityId: { type: 'integer', minimum: 1 },
      side: { type: 'string', enum: ['BUY'] },
      amountCents: { type: 'integer', minimum: 1 },
      costBasisCents: { type: 'integer', minimum: 1 },
    }, ['tradeId', 'securityId', 'side', 'amountCents', 'costBasisCents']),
  }),

  INVESTMENT_TRADE_SELL: registration({
    contractId: 'books.event.investments.canonical.trade_sell.v1',
    eventType: 'INVESTMENT_TRADE_SELL',
    schemaId: 'entry://schemas/books/ledger-event/investments/canonical/INVESTMENT_TRADE_SELL/v1',
    schemaSha256: '64ff21657f0d7a73ecc850bd684029fd72fa29bbc8c7b31327eabf554df9f71d',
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
      'Replaces deprecated alias investment.trade_sell (ADR-0043 / #1208)',
    ],
    schema: schema('INVESTMENT_TRADE_SELL', {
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

  INVESTMENT_DIVIDEND_RECEIVED: registration({
    contractId: 'books.event.investments.canonical.dividend_received.v1',
    eventType: 'INVESTMENT_DIVIDEND_RECEIVED',
    schemaId: 'entry://schemas/books/ledger-event/investments/canonical/INVESTMENT_DIVIDEND_RECEIVED/v1',
    schemaSha256: 'cd235ecef48fc6b5a89afc088749d2deae65e54cecbe34e9c8492d1c5e0e4f1f',
    businessOwner: 'entry.investments',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()', 'Replaces deprecated alias investment.dividend_received (ADR-0043 / #1208)'],
    schema: schema('INVESTMENT_DIVIDEND_RECEIVED', receiverAccountProperties, [], true),
  }),

  INVESTMENT_REALIZED_GAIN: registration({
    contractId: 'books.event.investments.canonical.realized_gain.v1',
    eventType: 'INVESTMENT_REALIZED_GAIN',
    schemaId: 'entry://schemas/books/ledger-event/investments/canonical/INVESTMENT_REALIZED_GAIN/v1',
    schemaSha256: '6ab05edf75b8bb743b6905d80f7ff47a523f466962e565b57f4a9506508a6ff2',
    businessOwner: 'entry.investments',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()', 'Replaces deprecated alias investment.realized_gain (ADR-0043 / #1208)'],
    schema: schema('INVESTMENT_REALIZED_GAIN', receiverAccountProperties, [], true),
  }),

  BOOKS_OPERATIONAL_EXPENSE: registration({
    contractId: 'books.event.books.canonical.operational_expense.v1',
    eventType: 'BOOKS_OPERATIONAL_EXPENSE',
    schemaId: 'entry://schemas/books/ledger-event/books/canonical/BOOKS_OPERATIONAL_EXPENSE/v1',
    schemaSha256: '00ed04b31aed66ad9693dc345c2cf278e6c15fcdd29fa213e33d6a324a67c384',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()', 'Replaces deprecated alias operational.expense (ADR-0043 / #1208)'],
    schema: schema('BOOKS_OPERATIONAL_EXPENSE', receiverAccountProperties, [], true),
  }),

  BOOKS_OPERATIONAL_REVENUE: registration({
    contractId: 'books.event.books.canonical.operational_revenue.v1',
    eventType: 'BOOKS_OPERATIONAL_REVENUE',
    schemaId: 'entry://schemas/books/ledger-event/books/canonical/BOOKS_OPERATIONAL_REVENUE/v1',
    schemaSha256: '8887c23d4cb1abbde0ba5553d518e38dc09ccb620d9d21021099f444d22d06b9',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()', 'Replaces deprecated alias operational.revenue (ADR-0043 / #1208)'],
    schema: schema('BOOKS_OPERATIONAL_REVENUE', receiverAccountProperties, [], true),
  }),

  BOOKS_OPERATIONAL_TRANSFER: registration({
    contractId: 'books.event.books.canonical.operational_transfer.v1',
    eventType: 'BOOKS_OPERATIONAL_TRANSFER',
    schemaId: 'entry://schemas/books/ledger-event/books/canonical/BOOKS_OPERATIONAL_TRANSFER/v1',
    schemaSha256: 'bd3e9a6e1672e46622730a18a2b910172e7faf7bf7e6adb2bbc7ceebc24ea79b',
    businessOwner: 'entry.books',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [...DECLARED_ONLY_EVIDENCE, 'src/models/accounting/ledger-events.js::buildJournalLines()', 'Replaces deprecated alias operational.transfer (ADR-0043 / #1208)'],
    schema: schema('BOOKS_OPERATIONAL_TRANSFER', receiverAccountProperties, [], true),
  }),

});
