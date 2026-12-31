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
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function requirePostingPair(movement, expectedEventTypes, label) {
  const movementId = positiveId(movement?.movementId, `${label} movement`);
  const facts = movement?.facts;
  const eventType = String(facts?.sourceEventType || '');
  const eventId = Number(movement?.booksEventId);
  const journalEntryId = Number(movement?.journalEntryId);
  const outboxJournalEntryId = Number(movement?.outboxJournalEntryId);
  if (movement.postingStatus !== 'posted' ||
      movement.outboxStatus !== 'posted' ||
      !expectedEventTypes.has(eventType) ||
      movement.outboxEventType !== eventType ||
      !Number.isSafeInteger(eventId) || eventId <= 0 ||
      !Number.isSafeInteger(journalEntryId) || journalEntryId <= 0 ||
      outboxJournalEntryId !== journalEntryId) {
    fail(
      `The original Books event/journal evidence for ${label} movement #${movementId} is missing, pending or inconsistent.`,
      'STOCK_COST_REVALUATION_LINEAGE_INVALID',
      {
        movementId,
        postingStatus: movement.postingStatus || 'missing',
        outboxStatus: movement.outboxStatus || 'missing',
        outboxEventType: movement.outboxEventType || null,
        sourceEventType: eventType || null,
      }
    );
  }
  return { movementId, eventType, eventId, journalEntryId };
}

/**
 * Derive canonical, read-only STOCK_INVENTORY_COST_REVALUED v1 facts.
 *
 * The replay outputs contain every active issue's signed cent delta. Reversed
 * issues are deliberately absent from issueCosts; they remain represented in
 * movementResults for audit/reconciliation only. All downstream issue deltas
 * participate in conservation, while only already-posted, non-zero issues
 * produce Books revaluation facts.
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
} = {}) {
  const resolvedCorrectionId = positiveId(correctionId, 'correction');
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

  const evidenceById = new Map();
  for (const movement of movements) {
    const movementId = positiveId(movement?.movementId, 'movement');
    if (evidenceById.has(movementId)) {
      fail('Stock replay contains duplicate movement evidence.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { movementId });
    }
    evidenceById.set(movementId, movement);
  }
  const correctedMovement = evidenceById.get(resolvedCorrectedMovementId);
  if (!correctedMovement || correctedMovement.facts?.costingMethod !== costingMethod ||
      Number(correctedMovement.facts?.quantityDelta) === 0) {
    fail('The corrected source movement is absent or does not match the immutable costing method.', 'STOCK_COST_REVALUATION_SOURCE_INVALID', { correctedMovementId: resolvedCorrectedMovementId });
  }
  const sourcePosting = requirePostingPair(correctedMovement, SOURCE_EVENT_TYPES, 'corrected source');
  const sourceResult = correctedReplay.movementResults.find((result) => Number(result.movementId) === resolvedCorrectedMovementId);
  if (!sourceResult || !Number.isSafeInteger(Number(sourceResult.costDeltaCents)) ||
      Number(sourceResult.costDeltaCents) !== Number(sourceResult.replayedCostCents) - Number(sourceResult.recordedCostCents)) {
    fail('The corrected source movement has no consistent exact-cent replay result.', 'STOCK_COST_REVALUATION_REPLAY_INVALID', { correctedMovementId: resolvedCorrectedMovementId });
  }

  let downstreamIssueDeltaCents = 0;
  const payloadFacts = [];
  const seenIssueMovementIds = new Set();
  for (const issue of correctedReplay.issueCosts) {
    const movementId = Number(issue.movementId);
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
    const issuePosting = requirePostingPair(movement, ISSUE_EVENT_TYPES, 'affected issue');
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
        correctedMovementBooksEventId: sourcePosting.eventId,
        correctedMovementJournalEntryId: sourcePosting.journalEntryId,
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

  const sourceQuantityDelta = Number(correctedMovement.facts.quantityDelta);
  const sourceCostDeltaCents = Number(sourceResult.costDeltaCents);
  const endingInventoryValueDeltaCents = Number(correctedReplay.totalValueCents) - Number(baselineReplay.totalValueCents);
  if (!Number.isSafeInteger(sourceCostDeltaCents) ||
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
