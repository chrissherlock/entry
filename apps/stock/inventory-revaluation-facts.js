import { HttpError } from '../../packages/shared-runtime/index.js';

const SOURCE_EVENT_TYPES = new Set([
  'STOCK_INVENTORY_PURCHASED',
  'STOCK_INVENTORY_SOLD',
  'STOCK_INVENTORY_COUNT_ADJUSTED',
]);
const ISSUE_EVENT_TYPES = new Set([
  'STOCK_INVENTORY_SOLD',
  'STOCK_INVENTORY_COUNT_ADJUSTED',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fail(message, code, details = {}) {
  throw new HttpError(message, 409, code, details);
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    fail(`A positive immutable ${label} ID is required for Stock cost revaluation.`, 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { label });
  }
  return id;
}

/**
 * Validate that a derived revaluation result carries a successful, exact-cent
 * conservation proof for the expected Stock correction scope. This is the
 * fail-closed precondition the persistence boundary must call before writing
 * a batch manifest or any event intent.
 */
export function assertStockCostRevaluationConservationProof(
  result,
  { correctionId, replayId, itemId, correctedMovementId, costingMethod } = {}
) {
  if (!result ||
      result.correctionId !== correctionId ||
      result.replayId !== replayId ||
      result.itemId !== itemId ||
      result.correctedMovementId !== correctedMovementId ||
      result.costingMethod !== costingMethod ||
      !['fifo', 'weighted_average'].includes(costingMethod)) {
    fail(
      'Stock revaluation conservation proof does not match the expected correction scope.',
      'STOCK_COST_REVALUATION_CONSERVATION_FAILED'
    );
  }
  const proof = result.conservation;
  const fields = [
    proof?.downstreamIssueDeltaCents,
    proof?.endingInventoryValueDeltaCents,
    proof?.sourceContributionDeltaCents,
    proof?.reconciledDeltaCents,
  ];
  if (proof?.reconciles !== true || fields.some((value) => !Number.isSafeInteger(value))) {
    fail(
      'Stock revaluation requires a successful conservation proof with exact integer-cent values.',
      'STOCK_COST_REVALUATION_CONSERVATION_FAILED'
    );
  }
  const independentlyReconciled = proof.downstreamIssueDeltaCents + proof.endingInventoryValueDeltaCents;
  if (!Number.isSafeInteger(independentlyReconciled) ||
      independentlyReconciled !== proof.reconciledDeltaCents ||
      proof.reconciledDeltaCents !== proof.sourceContributionDeltaCents) {
    fail(
      'Stock revaluation conservation proof does not reconcile its exact integer-cent components.',
      'STOCK_COST_REVALUATION_CONSERVATION_FAILED'
    );
  }
  return proof;
}

/**
 * Derive canonical, read-only STOCK_INVENTORY_COST_REVALUED v1 facts.
 *
 * Posting lineage is resolved by the Stock service's canonical lineage
 * resolver. This function combines that verified lineage with deterministic
 * replay output, computes exact signed-cent deltas and proves conservation.
 */
export function deriveStockCostRevaluationFacts({
  correctionId,
  replayId,
  itemId,
  correctedMovementId,
  costingMethod,
  movements,
  baselineReplay,
  correctedReplay,
  postingLineage,
} = {}) {
  if (!Number.isSafeInteger(correctionId) || correctionId <= 0) {
    fail('A positive safe-integer correction ID is required for Stock cost revaluation.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { label: 'correction' });
  }
  const resolvedCorrectionId = correctionId;
  const resolvedItemId = positiveId(itemId, 'item');
  const resolvedCorrectedMovementId = positiveId(correctedMovementId, 'corrected movement');
  if (typeof replayId !== 'string' || !UUID_PATTERN.test(replayId)) {
    fail('A canonical UUID replay ID is required for Stock cost revaluation.', 'STOCK_COST_REVALUATION_REPLAY_ID_INVALID');
  }
  if (!['fifo', 'weighted_average'].includes(costingMethod) ||
      baselineReplay?.costingMethod !== costingMethod ||
      correctedReplay?.costingMethod !== costingMethod ||
      !Array.isArray(movements) ||
      !Array.isArray(correctedReplay?.issueCosts) ||
      !Array.isArray(correctedReplay?.movementResults)) {
    fail('Stock cost revaluation inputs do not form a complete same-method replay.', 'STOCK_COST_REVALUATION_REPLAY_INVALID');
  }
  if (Number(postingLineage?.itemId) !== resolvedItemId ||
      !Number.isSafeInteger(Number(postingLineage?.ledgerId)) ||
      !postingLineage?.correctedMovement ||
      !Array.isArray(postingLineage?.affectedIssues)) {
    fail('Canonical Stock posting lineage is missing or belongs to a different item/ledger.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID');
  }

  const evidenceById = new Map();
  for (const movement of movements) {
    const movementId = positiveId(movement?.movementId, 'movement');
    if (evidenceById.has(movementId)) {
      fail('Stock replay contains duplicate movement evidence.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId });
    }
    if (Number(movement.itemId) !== resolvedItemId || Number(movement.ledgerId) !== Number(postingLineage.ledgerId)) {
      fail('Stock replay movement evidence crosses item or ledger scope.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId });
    }
    evidenceById.set(movementId, movement);
  }

  const correctedMovement = evidenceById.get(resolvedCorrectedMovementId);
  const sourcePosting = postingLineage.correctedMovement;
  if (!correctedMovement || correctedMovement.facts?.costingMethod !== costingMethod ||
      Number(correctedMovement.facts?.quantityDelta) === 0 ||
      Number(sourcePosting.movementId) !== resolvedCorrectedMovementId ||
      !SOURCE_EVENT_TYPES.has(sourcePosting.eventType) ||
      sourcePosting.eventType !== correctedMovement.facts.sourceEventType) {
    fail('The corrected source movement or its resolved posting lineage is invalid.', 'STOCK_COST_REVALUATION_SOURCE_INVALID', { correctedMovementId: resolvedCorrectedMovementId });
  }
  const sourceBooksEventId = positiveId(sourcePosting.booksEventId, 'corrected source Books event');
  const sourceJournalEntryId = positiveId(sourcePosting.journalEntryId, 'corrected source Books journal');
  const sourceResult = correctedReplay.movementResults.find((result) => Number(result.movementId) === resolvedCorrectedMovementId);
  if (!sourceResult || !Number.isSafeInteger(Number(sourceResult.costDeltaCents)) ||
      Number(sourceResult.costDeltaCents) !== Number(sourceResult.replayedCostCents) - Number(sourceResult.recordedCostCents)) {
    fail('The corrected source movement has no consistent exact-cent replay result.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { correctedMovementId: resolvedCorrectedMovementId });
  }

  const lineageByIssueId = new Map();
  for (const issuePosting of postingLineage.affectedIssues) {
    const movementId = positiveId(issuePosting?.movementId, 'affected issue movement');
    if (lineageByIssueId.has(movementId) || !ISSUE_EVENT_TYPES.has(issuePosting.eventType)) {
      fail('Resolved Books issue lineage is duplicated or has an unsupported event type.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { movementId });
    }
    lineageByIssueId.set(movementId, {
      movementId,
      eventId: positiveId(issuePosting.booksEventId, 'affected issue Books event'),
      journalEntryId: positiveId(issuePosting.journalEntryId, 'affected issue Books journal'),
      eventType: issuePosting.eventType,
    });
  }

  let downstreamIssueDeltaCents = 0;
  const payloadFacts = [];
  const usedLineageIds = new Set();
  const seenIssueMovementIds = new Set();
  for (const issue of correctedReplay.issueCosts) {
    const movementId = positiveId(issue?.movementId, 'affected issue movement');
    if (seenIssueMovementIds.has(movementId)) {
      fail('Stock replay returned duplicate issue-cost results.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId });
    }
    seenIssueMovementIds.add(movementId);
    if (movementId <= resolvedCorrectedMovementId) continue;
    const movement = evidenceById.get(movementId);
    if (!movement || Number(movement.facts?.quantityDelta) >= 0 ||
        movement.facts?.reversalOfMovementId != null ||
        movement.facts?.costingMethod !== costingMethod) {
      fail('A replayed downstream issue does not resolve to an active, unreversed immutable Stock issue.', 'STOCK_COST_REVALUATION_ISSUE_INVALID', { movementId });
    }
    const recordedCostCents = Number(issue.recordedCostCents);
    const recalculatedCostCents = Number(issue.replayedCostCents);
    const costDeltaCents = Number(issue.costDeltaCents);
    if (!Number.isSafeInteger(recordedCostCents) || recordedCostCents < 0 ||
        !Number.isSafeInteger(recalculatedCostCents) || recalculatedCostCents < 0 ||
        !Number.isSafeInteger(costDeltaCents) ||
        costDeltaCents !== recalculatedCostCents - recordedCostCents) {
      fail('A downstream issue replay result is not an exact signed integer-cent delta.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId });
    }
    downstreamIssueDeltaCents += costDeltaCents;
    if (!Number.isSafeInteger(downstreamIssueDeltaCents)) {
      fail('The aggregate downstream issue delta exceeds safe integer-cent precision.', 'STOCK_COST_REVALUATION_CONSERVATION_FAILED');
    }
    if (costDeltaCents === 0) continue;

    if (movement.postingStatus !== 'posted') {
      if (movement.outboxStatus === 'posted' || movement.booksEventId != null || movement.journalEntryId != null) {
        fail('Stock movement and Books acknowledgement disagree about whether a downstream issue is posted.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { movementId });
      }
      continue;
    }

    const issuePosting = lineageByIssueId.get(movementId);
    if (!issuePosting || issuePosting.eventType !== movement.facts.sourceEventType) {
      fail('A changed posted issue is missing its independently resolved original Books posting pair.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { movementId });
    }
    usedLineageIds.add(movementId);
    payloadFacts.push(Object.freeze({
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      eventVersion: 1,
      idempotencyKey: `stock:cost-revalue:${resolvedCorrectionId}:${replayId}:${movementId}`,
      payload: Object.freeze({
        correctionId: resolvedCorrectionId,
        replayId,
        itemId: resolvedItemId,
        correctedMovementId: sourcePosting.movementId,
        affectedIssueMovementId: issuePosting.movementId,
        correctedMovementBooksEventId: sourceBooksEventId,
        correctedMovementJournalEntryId: sourceJournalEntryId,
        affectedIssueBooksEventId: issuePosting.eventId,
        affectedIssueJournalEntryId: issuePosting.journalEntryId,
        correctedMovementEventType: sourcePosting.eventType,
        affectedIssueEventType: issuePosting.eventType,
        costingMethod,
        recordedCostCents,
        recalculatedCostCents,
        costDeltaCents,
      }),
    }));
  }

  if (usedLineageIds.size !== lineageByIssueId.size) {
    const unused = [...lineageByIssueId.keys()].filter((movementId) => !usedLineageIds.has(movementId));
    fail('Resolved Books lineage includes an issue that is not a changed downstream replay candidate.', 'STOCK_COST_REVALUATION_LINEAGE_INVALID', { movementIds: unused });
  }

  const sourceQuantityDelta = Number(correctedMovement.facts.quantityDelta);
  const sourceCostDeltaCents = Number(sourceResult.costDeltaCents);
  const endingInventoryValueDeltaCents = Number(correctedReplay.totalValueCents) - Number(baselineReplay.totalValueCents);
  if (!Number.isFinite(sourceQuantityDelta) || sourceQuantityDelta === 0 ||
      !Number.isSafeInteger(sourceCostDeltaCents) ||
      !Number.isSafeInteger(Number(correctedReplay.totalValueCents)) ||
      !Number.isSafeInteger(Number(baselineReplay.totalValueCents)) ||
      !Number.isSafeInteger(endingInventoryValueDeltaCents)) {
    fail('Stock replay conservation inputs must be exact integer cents.', 'STOCK_COST_REVALUATION_CONSERVATION_FAILED');
  }
  const sourceContributionDeltaCents = Math.sign(sourceQuantityDelta) * sourceCostDeltaCents;
  const reconciledDeltaCents = downstreamIssueDeltaCents + endingInventoryValueDeltaCents;
  if (!Number.isSafeInteger(reconciledDeltaCents) || reconciledDeltaCents !== sourceContributionDeltaCents) {
    fail(
      'Downstream issue deltas and ending inventory value do not conserve the corrected source movement contribution.',
      'STOCK_COST_REVALUATION_CONSERVATION_FAILED',
      {
        costingMethod,
        downstreamIssueDeltaCents,
        endingInventoryValueDeltaCents,
        sourceContributionDeltaCents,
        reconciledDeltaCents,
      }
    );
  }

  return Object.freeze({
    eventType: 'STOCK_INVENTORY_COST_REVALUED',
    eventVersion: 1,
    correctionId: resolvedCorrectionId,
    replayId,
    itemId: resolvedItemId,
    correctedMovementId: resolvedCorrectedMovementId,
    costingMethod,
    facts: Object.freeze(payloadFacts),
    conservation: Object.freeze({
      downstreamIssueDeltaCents,
      endingInventoryValueDeltaCents,
      sourceContributionDeltaCents,
      reconciledDeltaCents,
      reconciles: true,
    }),
    readOnly: true,
  });
}
