import crypto from 'node:crypto';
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

function canonicalizeStockRevaluationValue(value, ancestors = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      fail('Stock revaluation request fingerprint cannot contain non-finite numbers.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      fail('Stock revaluation request fingerprint cannot contain circular values.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
    }
    ancestors.add(value);
    const result = value.map((entry) => canonicalizeStockRevaluationValue(entry, ancestors));
    ancestors.delete(value);
    return result;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if ((prototype !== Object.prototype && prototype !== null) || ancestors.has(value) ||
        Object.getOwnPropertySymbols(value).length > 0) {
      fail('Stock revaluation request fingerprint accepts only acyclic plain JSON objects.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
    }
    ancestors.add(value);
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) {
        fail('Stock revaluation request fingerprint cannot contain undefined values.', 'STOCK_COST_REVALUATION_REQUEST_INVALID', { key });
      }
      result[key] = canonicalizeStockRevaluationValue(value[key], ancestors);
    }
    ancestors.delete(value);
    return result;
  }
  fail('Stock revaluation request fingerprint contains an unsupported value.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
}

/**
 * Create the versioned canonical fingerprint for one Stock correction/replay request.
 * Durable manifest insertion is performed later in the same transaction as its
 * other immutable manifest and event fields.
 */
export function createStockCostRevaluationRequestFingerprint({
  correctionId,
  replayId,
  itemId,
  correctedMovementId,
  ledgerId,
  entityId,
  costingMethod,
  correction = {},
} = {}) {
  for (const [label, value] of [
    ['correction', correctionId],
    ['item', itemId],
    ['corrected movement', correctedMovementId],
    ['ledger', ledgerId],
  ]) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail(`A positive safe-integer ${label} ID is required for the Stock revaluation request fingerprint.`, 'STOCK_COST_REVALUATION_REQUEST_INVALID', { label });
    }
  }
  if (typeof replayId !== 'string' || !UUID_PATTERN.test(replayId) ||
      typeof entityId !== 'string' || !entityId.trim() ||
      !['fifo', 'weighted_average'].includes(costingMethod)) {
    fail('Stock revaluation request fingerprint identity, entity or costing method is invalid.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
  }
  if (!correction || typeof correction !== 'object' || Array.isArray(correction) ||
      (Object.getPrototypeOf(correction) !== Object.prototype && Object.getPrototypeOf(correction) !== null)) {
    fail('Stock revaluation correction inputs must be a plain object.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
  }
  const allowedCorrectionKeys = new Set(['quantityDelta', 'unitCostCents', 'totalCostCents']);
  for (const key of Object.keys(correction)) {
    if (!allowedCorrectionKeys.has(key)) {
      fail('Stock revaluation request contains an unsupported correction input.', 'STOCK_COST_REVALUATION_REQUEST_INVALID', { key });
    }
  }
  if (correction.quantityDelta != null &&
      (typeof correction.quantityDelta !== 'number' || !Number.isFinite(correction.quantityDelta))) {
    fail('Corrected movement quantity must be a finite numeric value.', 'STOCK_COST_REVALUATION_REQUEST_INVALID');
  }
  for (const [key, value] of [
    ['unitCostCents', correction.unitCostCents],
    ['totalCostCents', correction.totalCostCents],
  ]) {
    if (value != null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      fail(`Corrected ${key} must be a non-negative safe-integer number.`, 'STOCK_COST_REVALUATION_REQUEST_INVALID');
    }
  }
  const request = {
    schemaVersion: 1,
    correctionId,
    replayId,
    ledgerId,
    entityId,
    itemId,
    correctedMovementId,
    costingMethod,
    correction: {
      quantityDelta: correction.quantityDelta ?? null,
      unitCostCents: correction.unitCostCents ?? null,
      totalCostCents: correction.totalCostCents ?? null,
    },
  };
  const canonicalJson = JSON.stringify(canonicalizeStockRevaluationValue(request));
  return Object.freeze({
    version: 1,
    algorithm: 'sha256',
    fingerprint: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
  });
}

/**
 * Create the versioned fingerprint of the exact canonical revaluation fact set.
 * Fact order is normalized by affected issue movement ID; all fact fields and
 * the correction scope remain part of the digest.
 */
export function createStockCostRevaluationFactsFingerprint(result) {
  if (!result ||
      !Number.isSafeInteger(result.correctionId) || result.correctionId <= 0 ||
      typeof result.replayId !== 'string' || !UUID_PATTERN.test(result.replayId) ||
      !Number.isSafeInteger(result.itemId) || result.itemId <= 0 ||
      !Number.isSafeInteger(result.correctedMovementId) || result.correctedMovementId <= 0 ||
      !['fifo', 'weighted_average'].includes(result.costingMethod) ||
      !Array.isArray(result.facts)) {
    fail('Stock revaluation facts are missing a valid correction scope or fact array.', 'STOCK_COST_REVALUATION_FACTS_INVALID');
  }
  assertStockCostRevaluationConservationProof(result, {
    correctionId: result.correctionId,
    replayId: result.replayId,
    itemId: result.itemId,
    correctedMovementId: result.correctedMovementId,
    costingMethod: result.costingMethod,
  });
  const normalizedFacts = result.facts.map((fact) => {
    const payload = fact?.payload;
    const issueMovementId = payload?.affectedIssueMovementId;
    if (!fact || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
        fact.eventType !== 'STOCK_INVENTORY_COST_REVALUED' ||
        fact.eventVersion !== 1 ||
        typeof fact.idempotencyKey !== 'string' ||
        !Number.isSafeInteger(issueMovementId) || issueMovementId <= result.correctedMovementId ||
        fact.idempotencyKey !== `stock:cost-revalue:${result.correctionId}:${result.replayId}:${issueMovementId}` ||
        payload.correctionId !== result.correctionId ||
        payload.replayId !== result.replayId ||
        payload.itemId !== result.itemId ||
        payload.correctedMovementId !== result.correctedMovementId ||
        payload.costingMethod !== result.costingMethod) {
      fail('Stock revaluation fact identity or payload scope is invalid.', 'STOCK_COST_REVALUATION_FACTS_INVALID', { issueMovementId });
    }
    return { issueMovementId, fact };
  }).sort((a, b) => a.issueMovementId - b.issueMovementId);
  for (let index = 1; index < normalizedFacts.length; index += 1) {
    if (normalizedFacts[index - 1].issueMovementId === normalizedFacts[index].issueMovementId) {
      fail('Stock revaluation facts contain a duplicate affected issue identity.', 'STOCK_COST_REVALUATION_FACTS_INVALID', {
        issueMovementId: normalizedFacts[index].issueMovementId,
      });
    }
  }
  const canonicalFacts = {
    schemaVersion: 1,
    correctionId: result.correctionId,
    replayId: result.replayId,
    itemId: result.itemId,
    correctedMovementId: result.correctedMovementId,
    costingMethod: result.costingMethod,
    facts: normalizedFacts.map(({ fact }) => fact),
  };
  const canonicalJson = JSON.stringify(canonicalizeStockRevaluationValue(canonicalFacts));
  return Object.freeze({
    version: 1,
    algorithm: 'sha256',
    fingerprint: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
  });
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
