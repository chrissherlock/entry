import test from 'node:test';
import assert from 'node:assert/strict';
import { replayInventoryCosting } from '../../../../apps/stock/inventory-replay.js';
import { assertStockCostRevaluationConservationProof, createStockCostRevaluationFactsFingerprint, createStockCostRevaluationRequestFingerprint, deriveStockCostRevaluationFacts } from '../../../../apps/stock/inventory-revaluation-facts.js';
import { validateLiveLedgerEventContract } from '../../../../src/models/shared/contract-schema-validator.js';

const REPLAY_ID = '3b241101-e2bb-4255-8caf-4136c566a962';

function movement(movementId, movementType, quantityDelta, unitCostCents, totalCostCents, costingMethod, fifo = {}) {
  const sourceEventType = movementType === 'purchase'
    ? 'STOCK_INVENTORY_PURCHASED'
    : movementType === 'sale'
      ? 'STOCK_INVENTORY_SOLD'
      : 'STOCK_INVENTORY_COUNT_ADJUSTED';
  return {
    movementId,
    itemId: 31,
    ledgerId: 1,
    facts: {
      schemaVersion: 1,
      costingMethod,
      movementType,
      movementDate: '2026-12-30',
      quantityDelta,
      unitCostCents,
      totalCostCents,
      sourceActionRef: `stock.inventory.${movementType}`,
      sourceEventType,
      operationFacts: {},
      fifo,
    },
  };
}

function postedEvidence(row, index) {
  const eventType = row.facts.sourceEventType;
  const journalEntryId = 9000 + index;
  return {
    ...row,
    postingStatus: 'posted',
    journalEntryId,
    outboxStatus: 'posted',
    outboxEventType: eventType,
    outboxRowCount: 1,
    outboxEntityId: 'default',
    booksEventId: 8000 + index,
    outboxJournalEntryId: journalEntryId,
  };
}

function postingLineage(evidence, affectedIssueMovementIds, correctedMovementId = 1) {
  const byId = new Map(evidence.map((row) => [row.movementId, row]));
  const source = byId.get(correctedMovementId);
  return {
    itemId: 31,
    ledgerId: 1,
    correctedMovement: {
      movementId: correctedMovementId,
      booksEventId: source.booksEventId,
      journalEntryId: source.journalEntryId,
      eventType: source.facts.sourceEventType,
    },
    affectedIssues: affectedIssueMovementIds.map((movementId) => {
      const row = byId.get(movementId);
      return {
        movementId,
        booksEventId: row.booksEventId,
        journalEntryId: row.journalEntryId,
        eventType: row.facts.sourceEventType,
      };
    }),
  };
}

function fixture(costingMethod, correctedUnitCostCents) {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000, costingMethod, { receiptLayerId: 'layer-1' }),
    movement(2, 'sale', -1, 1000, 1000, costingMethod),
    movement(3, 'purchase', 2, 3000, 6000, costingMethod, { receiptLayerId: 'layer-3' }),
    movement(4, 'sale', -1, costingMethod === 'fifo' ? 1000 : 2333, costingMethod === 'fifo' ? 1000 : 2333, costingMethod),
  ];
  const baselineReplay = replayInventoryCosting({ costingMethod, movements });
  const correctedReplay = replayInventoryCosting({
    costingMethod,
    movements,
    correction: {
      movementId: 1,
      unitCostCents: correctedUnitCostCents,
      totalCostCents: 2 * correctedUnitCostCents,
    },
  });
  const evidence = movements.map((row, index) => postedEvidence(row, index + 1));
  const issueIds = correctedReplay.issueCosts
    .filter((issue) => issue.movementId > 1 && issue.costDeltaCents !== 0)
    .map((issue) => issue.movementId);
  return {
    movements,
    evidence,
    baselineReplay,
    correctedReplay,
    postingLineage: postingLineage(evidence, issueIds),
  };
}

function derive(costingMethod, correctedUnitCostCents) {
  const data = fixture(costingMethod, correctedUnitCostCents);
  return {
    ...data,
    result: deriveStockCostRevaluationFacts({
      correctionId: 71,
      replayId: REPLAY_ID,
      itemId: 31,
      correctedMovementId: 1,
      costingMethod,
      movements: data.evidence,
      baselineReplay: data.baselineReplay,
      correctedReplay: data.correctedReplay,
      postingLineage: data.postingLineage,
    }),
  };
}

for (const costingMethod of ['fifo', 'weighted_average']) {
  test(`${costingMethod} derives every non-zero posted downstream issue fact with canonical Books lineage`, () => {
    const { result, correctedReplay } = derive(costingMethod, 2000);
    assert.equal(result.facts.length, 2);
    assert.deepEqual(result.facts.map((fact) => fact.payload.affectedIssueMovementId), [2, 4]);
    for (const fact of result.facts) {
      const payload = fact.payload;
      assert.equal(fact.eventType, 'STOCK_INVENTORY_COST_REVALUED');
      assert.equal(fact.eventVersion, 1);
      assert.equal(payload.correctionId, 71);
      assert.equal(payload.replayId, REPLAY_ID);
      assert.equal(payload.itemId, 31);
      assert.equal(payload.correctedMovementId, 1);
      assert.equal(payload.correctedMovementBooksEventId, 8001);
      assert.equal(payload.correctedMovementJournalEntryId, 9001);
      assert.equal(payload.affectedIssueBooksEventId, 8000 + payload.affectedIssueMovementId);
      assert.equal(payload.affectedIssueJournalEntryId, 9000 + payload.affectedIssueMovementId);
      assert.equal(payload.correctedMovementEventType, 'STOCK_INVENTORY_PURCHASED');
      assert.equal(payload.affectedIssueEventType, 'STOCK_INVENTORY_SOLD');
      assert.equal(payload.costingMethod, costingMethod);
      assert.equal(payload.costDeltaCents, payload.recalculatedCostCents - payload.recordedCostCents);
      assert.notEqual(payload.costDeltaCents, 0);
      assert.equal(fact.idempotencyKey,
        `stock:cost-revalue:71:${REPLAY_ID}:${payload.affectedIssueMovementId}`);
      const validation = validateLiveLedgerEventContract({
        eventVersion: 1,
        eventType: fact.eventType,
        sourceSystem: 'entry.stock',
        idempotencyKey: fact.idempotencyKey,
        ledgerId: 1,
        effectiveDate: '2026-12-31',
        payload,
      });
      assert.equal(validation.valid, true, validation.errors.join('; '));
      assert.equal(Object.hasOwn(payload, 'currency'), false);
    }
    assert.equal(result.conservation.reconciles, true);
    assert.equal(result.conservation.downstreamIssueDeltaCents,
      correctedReplay.issueCosts.reduce((sum, issue) => issue.movementId > 1 ? sum + issue.costDeltaCents : sum, 0));
  });

  test(`${costingMethod} derives negative signed deltas and conserves a downward source correction`, () => {
    const { result } = derive(costingMethod, 500);
    assert.equal(result.facts.length, 2);
    assert.ok(result.facts.every((fact) => fact.payload.costDeltaCents < 0));
    assert.equal(result.conservation.reconciles, true);
    assert.equal(result.conservation.sourceContributionDeltaCents, -1000);
  });
}

test('revaluation derivation omits zero-delta issues and excludes unposted issues from Books facts but includes their replay delta in conservation', () => {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000, 'weighted_average', { receiptLayerId: 'layer-1' }),
    movement(2, 'sale', -2, 1000, 2000, 'weighted_average'),
    movement(3, 'purchase', 2, 3000, 6000, 'weighted_average', { receiptLayerId: 'layer-3' }),
    movement(4, 'sale', -1, 3000, 3000, 'weighted_average'),
  ];
  const baselineReplay = replayInventoryCosting({ costingMethod: 'weighted_average', movements });
  const correctedReplay = replayInventoryCosting({
    costingMethod: 'weighted_average',
    movements,
    correction: { movementId: 1, unitCostCents: 2000, totalCostCents: 4000 },
  });
  const evidence = movements.map((row, index) => postedEvidence(row, index + 1));
  evidence[3] = { ...evidence[3], postingStatus: 'pending', outboxStatus: 'pending', booksEventId: null, journalEntryId: null, outboxJournalEntryId: null };
  const result = deriveStockCostRevaluationFacts({
    correctionId: 72,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'weighted_average',
    movements: evidence,
    baselineReplay,
    correctedReplay,
    postingLineage: postingLineage(evidence, [2]),
  });
  assert.deepEqual(result.facts.map((fact) => fact.payload.affectedIssueMovementId), [2]);
  assert.equal(result.facts.length, 1);
  assert.equal(correctedReplay.issueCosts.find((issue) => issue.movementId === 4).costDeltaCents, 0);
  assert.equal(result.conservation.downstreamIssueDeltaCents, 2000);
  assert.equal(result.conservation.endingInventoryValueDeltaCents, 0);
});

test('revaluation derivation fails closed when a changed posted issue is missing its resolved original Books posting pair', () => {
  const data = fixture('fifo', 2000);
  const incompleteLineage = { ...data.postingLineage, affectedIssues: [] };
  assert.throws(() => deriveStockCostRevaluationFacts({
    correctionId: 73,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: incompleteLineage,
  }), (error) => error.code === 'STOCK_COST_REVALUATION_LINEAGE_INVALID');
});

for (const costingMethod of ['fifo', 'weighted_average']) {
  test(`${costingMethod} conserves a negative source issue quantity correction`, () => {
    const movements = [
      movement(1, 'purchase', 3, 1000, 3000, costingMethod, { receiptLayerId: 'source-layer' }),
      movement(2, 'sale', -1, 1000, 1000, costingMethod),
      movement(3, 'purchase', 2, 3000, 6000, costingMethod, { receiptLayerId: 'later-layer' }),
      movement(4, 'sale', -1, costingMethod === 'fifo' ? 1000 : 2000, costingMethod === 'fifo' ? 1000 : 2000, costingMethod),
    ];
    const baselineReplay = replayInventoryCosting({ costingMethod, movements });
    const correctedReplay = replayInventoryCosting({
      costingMethod,
      movements,
      correction: { movementId: 2, quantityDelta: -0.5 },
    });
    const evidence = movements.map((row, index) => postedEvidence(row, index + 1));
    const issueIds = correctedReplay.issueCosts
      .filter((issue) => issue.movementId > 2 && issue.costDeltaCents !== 0)
      .map((issue) => issue.movementId);
    const result = deriveStockCostRevaluationFacts({
      correctionId: 76,
      replayId: REPLAY_ID,
      itemId: 31,
      correctedMovementId: 2,
      costingMethod,
      movements: evidence,
      baselineReplay,
      correctedReplay,
      postingLineage: postingLineage(evidence, issueIds, 2),
    });
    assert.equal(result.conservation.sourceContributionDeltaCents, 500);
    assert.equal(result.conservation.reconciles, true);
    if (costingMethod === 'fifo') {
      assert.deepEqual(result.facts, []);
      assert.equal(result.conservation.downstreamIssueDeltaCents, 0);
      assert.equal(result.conservation.endingInventoryValueDeltaCents, 500);
    } else {
      assert.equal(result.facts.length, 1);
      assert.equal(result.facts[0].payload.correctedMovementEventType, 'STOCK_INVENTORY_SOLD');
      assert.equal(result.facts[0].payload.costDeltaCents, -111);
      assert.equal(result.conservation.downstreamIssueDeltaCents, -111);
      assert.equal(result.conservation.endingInventoryValueDeltaCents, 611);
    }
  });
}

test('revaluation derivation rejects a one-cent aggregate conservation discrepancy', () => {
  const data = fixture('fifo', 2000);
  const correctedReplay = { ...data.correctedReplay, totalValueCents: data.correctedReplay.totalValueCents + 1 };
  assert.throws(() => deriveStockCostRevaluationFacts({
    correctionId: 74,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay,
    postingLineage: data.postingLineage,
  }), (error) => error.code === 'STOCK_COST_REVALUATION_CONSERVATION_FAILED');
});

test('revaluation facts are deterministic and do not mutate replay inputs or movement evidence', () => {
  const data = fixture('weighted_average', 2000);
  const before = structuredClone(data);
  const input = {
    correctionId: 75,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'weighted_average',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: data.postingLineage,
  };
  const first = deriveStockCostRevaluationFacts(input);
  const second = deriveStockCostRevaluationFacts(input);
  assert.deepEqual(first, second);
  assert.deepEqual(data, before);
});

test('moving weighted-average revaluation derivation rejects a one-cent aggregate conservation discrepancy', () => {
  const data = fixture('weighted_average', 2000);
  const correctedReplay = { ...data.correctedReplay, totalValueCents: data.correctedReplay.totalValueCents + 1 };
  assert.throws(() => deriveStockCostRevaluationFacts({
    correctionId: 76,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'weighted_average',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay,
    postingLineage: data.postingLineage,
  }), (error) => error.code === 'STOCK_COST_REVALUATION_CONSERVATION_FAILED');
});


test('revaluation derivation requires a positive safe-integer numeric correction ID', () => {
  const data = fixture('fifo', 2000);
  const base = {
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: data.postingLineage,
  };
  for (const correctionId of [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '71', '']) {
    assert.throws(
      () => deriveStockCostRevaluationFacts({ ...base, correctionId }),
      (error) => error.code === 'STOCK_COST_REVALUATION_LINEAGE_INVALID',
      `correction ID ${String(correctionId)} must be rejected`
    );
  }
  assert.equal(deriveStockCostRevaluationFacts({ ...base, correctionId: 71 }).correctionId, 71);
});

test('revaluation derivation requires a canonical lowercase UUID replay ID', () => {
  const data = fixture('fifo', 2000);
  const base = {
    correctionId: 71,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: data.postingLineage,
  };
  for (const replayId of [
    undefined,
    null,
    '',
    '3B241101-E2BB-4255-8CAF-4136C566A962',
    '3b241101-e2bb-4255-8caf-4136c566a96z',
    '3b241101-e2bb-4255-8caf-4136c566a962-extra',
    '3b241101e2bb42558caf4136c566a962',
  ]) {
    assert.throws(
      () => deriveStockCostRevaluationFacts({ ...base, replayId }),
      (error) => error.code === 'STOCK_COST_REVALUATION_REPLAY_ID_INVALID',
      `replay ID ${String(replayId)} must be rejected`
    );
  }
  assert.equal(deriveStockCostRevaluationFacts({ ...base, replayId: REPLAY_ID }).replayId, REPLAY_ID);
});


test('revaluation derivation rejects unsupported or mismatched baseline and corrected costing methods', () => {
  const data = fixture('fifo', 2000);
  const base = {
    correctionId: 104,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: data.postingLineage,
  };
  assert.throws(
    () => deriveStockCostRevaluationFacts({ ...base, costingMethod: 'last_in_first_out' }),
    (error) => error.code === 'STOCK_COST_REVALUATION_REPLAY_INVALID'
  );
  assert.throws(
    () => deriveStockCostRevaluationFacts({
      ...base,
      baselineReplay: { ...data.baselineReplay, costingMethod: 'weighted_average' },
    }),
    (error) => error.code === 'STOCK_COST_REVALUATION_REPLAY_INVALID'
  );
  assert.throws(
    () => deriveStockCostRevaluationFacts({
      ...base,
      correctedReplay: { ...data.correctedReplay, costingMethod: 'weighted_average' },
    }),
    (error) => error.code === 'STOCK_COST_REVALUATION_REPLAY_INVALID'
  );
});


test('conservation proof validator requires successful exact-cent evidence for the exact correction scope', () => {
  const data = fixture('fifo', 2000);
  const result = deriveStockCostRevaluationFacts({
    correctionId: 106,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: data.evidence,
    baselineReplay: data.baselineReplay,
    correctedReplay: data.correctedReplay,
    postingLineage: data.postingLineage,
  });
  const expected = {
    correctionId: 106,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
  };
  assert.deepEqual(
    assertStockCostRevaluationConservationProof(result, expected),
    result.conservation
  );
  const invalidResults = [
    { ...result, conservation: null },
    { ...result, conservation: { ...result.conservation, reconciles: false } },
    { ...result, conservation: { ...result.conservation, downstreamIssueDeltaCents: 1.5 } },
    { ...result, conservation: { ...result.conservation, endingInventoryValueDeltaCents: Number.MAX_SAFE_INTEGER + 1 } },
    { ...result, conservation: { ...result.conservation, reconciledDeltaCents: result.conservation.reconciledDeltaCents + 1 } },
    { ...result, conservation: { ...result.conservation, sourceContributionDeltaCents: result.conservation.sourceContributionDeltaCents + 1 } },
    { ...result, correctedMovementId: 2 },
    { ...result, itemId: 32 },
    { ...result, costingMethod: 'weighted_average' },
    { ...result, correctionId: 107 },
    { ...result, replayId: '3b241101-e2bb-4255-8caf-4136c566a963' },
  ];
  for (const invalid of invalidResults) {
    assert.throws(
      () => assertStockCostRevaluationConservationProof(invalid, expected),
      (error) => error.code === 'STOCK_COST_REVALUATION_CONSERVATION_FAILED'
    );
  }
});


test('request fingerprint is stable across object property order and changes with every replay-determining input', () => {
  const base = {
    correctionId: 107,
    replayId: REPLAY_ID,
    ledgerId: 1,
    entityId: 'default',
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    correction: { quantityDelta: 2, unitCostCents: 2000, totalCostCents: 4000 },
  };
  const first = createStockCostRevaluationRequestFingerprint(base);
  const reordered = createStockCostRevaluationRequestFingerprint({
    ...base,
    correction: { totalCostCents: 4000, unitCostCents: 2000, quantityDelta: 2 },
  });
  assert.deepEqual(first, reordered);
  assert.match(first.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(first.version, 1);
  assert.equal(first.algorithm, 'sha256');

  const changedInputs = [
    { correctionId: 108 },
    { replayId: '3b241101-e2bb-4255-8caf-4136c566a963' },
    { ledgerId: 2 },
    { entityId: 'another-entity' },
    { itemId: 32 },
    { correctedMovementId: 2 },
    { costingMethod: 'weighted_average' },
    { correction: { quantityDelta: 3, unitCostCents: 2000, totalCostCents: 4000 } },
    { correction: { quantityDelta: 2, unitCostCents: 2100, totalCostCents: 4000 } },
    { correction: { quantityDelta: 2, unitCostCents: 2000, totalCostCents: 4200 } },
  ];
  for (const change of changedInputs) {
    const changed = createStockCostRevaluationRequestFingerprint({ ...base, ...change });
    assert.notEqual(changed.fingerprint, first.fingerprint);
  }
});

test('request fingerprint rejects unsupported and non-canonical correction values', () => {
  const base = {
    correctionId: 109,
    replayId: REPLAY_ID,
    ledgerId: 1,
    entityId: 'default',
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
  };
  const circular = {};
  circular.self = circular;
  for (const correction of [
    { quantityDelta: Number.NaN },
    { quantityDelta: Number.POSITIVE_INFINITY },
    { quantityDelta: '2' },
    { unitCostCents: '2000' },
    { totalCostCents: Number.MAX_SAFE_INTEGER + 1 },
    { unexpected: 1 },
    { extra: undefined },
    { quantityDelta: circular },
  ]) {
    assert.throws(
      () => createStockCostRevaluationRequestFingerprint({ ...base, correction }),
      (error) => error.code === 'STOCK_COST_REVALUATION_REQUEST_INVALID'
    );
  }
});


for (const costingMethod of ['fifo', 'weighted_average']) {
  test(`${costingMethod} derived-facts fingerprint is stable across fact/property order and changes with fact content or membership`, () => {
    const data = fixture(costingMethod, 2000);
    const result = deriveStockCostRevaluationFacts({
      correctionId: 111,
      replayId: REPLAY_ID,
      itemId: 31,
      correctedMovementId: 1,
      costingMethod,
      movements: data.evidence,
      baselineReplay: data.baselineReplay,
      correctedReplay: data.correctedReplay,
      postingLineage: data.postingLineage,
    });
    const first = createStockCostRevaluationFactsFingerprint(result);
    const reordered = {
      ...result,
      facts: [...result.facts].reverse().map((fact) => ({
        payload: Object.fromEntries(Object.entries(fact.payload).reverse()),
        idempotencyKey: fact.idempotencyKey,
        eventVersion: fact.eventVersion,
        eventType: fact.eventType,
      })),
    };
    assert.deepEqual(createStockCostRevaluationFactsFingerprint(reordered), first);
    assert.match(first.fingerprint, /^[0-9a-f]{64}$/);
    const changedContent = structuredClone(result);
    changedContent.facts[0].payload.costDeltaCents += 1;
    assert.notEqual(createStockCostRevaluationFactsFingerprint(changedContent).fingerprint, first.fingerprint);
    const changedMembership = { ...result, facts: result.facts.slice(0, 1) };
    assert.notEqual(createStockCostRevaluationFactsFingerprint(changedMembership).fingerprint, first.fingerprint);
    assert.throws(
      () => createStockCostRevaluationFactsFingerprint({ ...result, facts: [...result.facts, result.facts[0]] }),
      (error) => error.code === 'STOCK_COST_REVALUATION_FACTS_INVALID'
    );
    assert.throws(
      () => createStockCostRevaluationFactsFingerprint({ ...result, facts: [{ ...result.facts[0], payload: null }] }),
      (error) => error.code === 'STOCK_COST_REVALUATION_FACTS_INVALID'
    );
  });
}

test('zero-event Stock revaluation facts still produce a deterministic derived-facts fingerprint', () => {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000, 'fifo', { receiptLayerId: 'layer-1' }),
  ];
  const baselineReplay = replayInventoryCosting({ costingMethod: 'fifo', movements });
  const correctedReplay = replayInventoryCosting({
    costingMethod: 'fifo',
    movements,
    correction: { movementId: 1, unitCostCents: 2000, totalCostCents: 4000 },
  });
  const evidence = movements.map((row, index) => postedEvidence(row, index + 1));
  const result = deriveStockCostRevaluationFacts({
    correctionId: 112,
    replayId: REPLAY_ID,
    itemId: 31,
    correctedMovementId: 1,
    costingMethod: 'fifo',
    movements: evidence,
    baselineReplay,
    correctedReplay,
    postingLineage: postingLineage(evidence, []),
  });
  assert.deepEqual(result.facts, []);
  const first = createStockCostRevaluationFactsFingerprint(result);
  const second = createStockCostRevaluationFactsFingerprint(result);
  assert.deepEqual(first, second);
  assert.match(first.fingerprint, /^[0-9a-f]{64}$/);
});
