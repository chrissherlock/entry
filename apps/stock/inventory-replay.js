/**
 * Deterministic, read-only replay of perpetual inventory costing evidence.
 *
 * Replays immutable movement IDs in recorded application order. Effective
 * movement dates are descriptive accounting facts and never reorder replay.
 * The result is a proposal only: callers must not rewrite posted movements,
 * FIFO allocation rows, Books events or journals.
 */

const EPSILON = 1e-9;

function fail(message, code, movementId) {
  const error = new Error(message);
  error.status = 409;
  error.code = code;
  error.details = { movementId: Number(movementId) };
  throw error;
}

function cents(value, label, movementId) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    fail(`Invalid ${label} in immutable Stock replay evidence.`, 'STOCK_REPLAY_EVIDENCE_INVALID', movementId);
  }
  return amount;
}

function quantity(value, label, movementId) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    fail(`Invalid ${label} in immutable Stock replay evidence.`, 'STOCK_REPLAY_EVIDENCE_INVALID', movementId);
  }
  return amount;
}

function roundPositive(value) {
  return Math.floor(value + 0.5);
}

/**
 * @param {{ costingMethod: 'fifo'|'weighted_average', movements: Array<object> }} input
 * @returns {object} Deterministic ending valuation and active, unreversed downstream issue costs. Reversals restore the original movement's recalculated replay result.
 */
export function replayInventoryCosting({ costingMethod, movements, correction = null } = {}) {
  if (!['fifo', 'weighted_average'].includes(costingMethod)) {
    throw new TypeError('A supported Stock costing method is required.');
  }
  if (!Array.isArray(movements)) throw new TypeError('Stock replay movements must be an array.');

  let quantityOnHand = 0;
  let totalValueCents = 0;
  const layers = new Map();
  const layerOrder = [];
  const issueCosts = [];
  const movementResults = [];
  const movementResultsById = new Map();
  const reversedMovementIds = new Set();
  let previousId = 0;
  let correctionApplied = correction == null;
  if (correction != null && (!Number.isSafeInteger(Number(correction.movementId)) || Number(correction.movementId) <= 0)) {
    throw new TypeError('A correction must identify a positive immutable movement ID.');
  }

  function addLayer(layerId, qty, unitCostCents, movementId) {
    if (!layerId || layers.has(layerId) || !(qty > EPSILON) || !(unitCostCents > 0)) {
      fail('FIFO receipt-layer identity or facts are invalid or duplicated.', 'STOCK_FIFO_LAYER_EVIDENCE_INVALID', movementId);
    }
    const layer = { layerId, quantity: qty, unitCostCents: cents(unitCostCents, 'FIFO unit cost', movementId) };
    layers.set(layerId, layer);
    layerOrder.push(layerId);
  }

  function consumeFifo(qty, movementId) {
    let remaining = qty;
    let carryingAmountCents = 0;
    const allocations = [];
    const active = layerOrder.map((id) => layers.get(id)).filter(Boolean);
    for (const layer of active) {
      if (remaining <= EPSILON) break;
      const take = Math.min(layer.quantity, remaining);
      if (take <= EPSILON) continue;
      const amount = roundPositive(take * layer.unitCostCents);
      allocations.push({ layerId: layer.layerId, quantity: take, carryingAmountCents: amount });
      carryingAmountCents += amount;
      layer.quantity -= take;
      remaining -= take;
    }
    if (remaining > EPSILON) {
      fail('FIFO replay makes a downstream issue unfulfillable; no historical facts were changed.', 'STOCK_REPLAY_INSUFFICIENT_FIFO_STOCK', movementId);
    }
    if (Math.abs(qty - quantityOnHand) <= EPSILON && allocations.length) {
      const difference = totalValueCents - carryingAmountCents;
      const last = allocations[allocations.length - 1];
      const adjusted = last.carryingAmountCents + difference;
      if (!Number.isSafeInteger(adjusted) || adjusted < 0) {
        fail('FIFO final-layer rounding cannot be reconciled safely.', 'STOCK_FIFO_ALLOCATION_ROUNDING_UNSAFE', movementId);
      }
      last.carryingAmountCents = adjusted;
      carryingAmountCents = totalValueCents;
    }
    return { carryingAmountCents, allocations };
  }

  for (const movement of movements) {
    const movementId = Number(movement?.movementId);
    const originalFactsForMovement = movement?.facts;
    if (!Number.isSafeInteger(movementId) || movementId <= previousId || !originalFactsForMovement || originalFactsForMovement.schemaVersion !== 1) {
      fail('Stock replay sequence or versioned movement facts are invalid.', 'STOCK_REPLAY_EVIDENCE_INVALID', movementId || 0);
    }
    previousId = movementId;
    let facts = originalFactsForMovement;
    const isCorrectionTarget = correction != null && Number(correction.movementId) === movementId;
    if (isCorrectionTarget) {
      if (facts.reversalOfMovementId != null) {
        fail('A compensating movement cannot itself be the historical costing correction target.', 'STOCK_REPLAY_CORRECTION_TARGET_INVALID', movementId);
      }
      const correctedDelta = correction.quantityDelta == null ? Number(facts.quantityDelta) : Number(correction.quantityDelta);
      const correctedUnitCost = correction.unitCostCents == null ? Number(facts.unitCostCents) : Number(correction.unitCostCents);
      const correctedCost = correction.totalCostCents == null
        ? (correctedDelta > 0 && (correction.quantityDelta != null || correction.unitCostCents != null)
          ? roundPositive(Math.abs(correctedDelta) * correctedUnitCost)
          : Number(facts.totalCostCents))
        : Number(correction.totalCostCents);
      if (!Number.isFinite(correctedDelta) || Math.abs(correctedDelta) <= EPSILON || Math.sign(correctedDelta) !== Math.sign(Number(facts.quantityDelta)) ||
          !Number.isSafeInteger(correctedCost) || correctedCost < 0 || !Number.isSafeInteger(correctedUnitCost) || correctedUnitCost < 0 || (correctedDelta > 0 && correctedUnitCost <= 0)) {
        fail('Historical correction must preserve movement direction and supply non-negative cent-exact costs.', 'STOCK_REPLAY_CORRECTION_INVALID', movementId);
      }
      if (correctedDelta > 0 && roundPositive(correctedDelta * correctedUnitCost) !== correctedCost) {
        fail('Corrected receipt quantity, unit cost and total carrying amount do not reconcile to integer cents.', 'STOCK_REPLAY_CORRECTION_COST_MISMATCH', movementId);
      }
      facts = { ...facts, quantityDelta: correctedDelta, totalCostCents: correctedCost, unitCostCents: correctedUnitCost };
      correctionApplied = true;
    }
    if (facts.costingMethod !== costingMethod) {
      fail('Costing method changed within the immutable movement sequence.', 'STOCK_REPLAY_COSTING_METHOD_MISMATCH', movementId);
    }
    const delta = Number(facts.quantityDelta);
    if (!Number.isFinite(delta) || Math.abs(delta) <= EPSILON) {
      fail('A replay movement has an invalid zero or non-finite quantity delta.', 'STOCK_REPLAY_EVIDENCE_INVALID', movementId);
    }
    const absoluteQty = Math.abs(delta);
    const recordedCostCents = cents(originalFactsForMovement.totalCostCents, 'movement total cost', movementId);
    const appliedCostCents = cents(facts.totalCostCents, 'movement total cost', movementId);
    let replayedCostCents = appliedCostCents;
    let allocations = [];
    const originalFacts = facts.reversalOfMovementId == null ? null : facts.operationFacts?.originalReplayFacts;

    if (facts.reversalOfMovementId != null) {
      if (!originalFacts || originalFacts.schemaVersion !== 1 || originalFacts.costingMethod !== costingMethod) {
        fail('A reversal is missing its original versioned costing facts.', 'STOCK_REPLAY_REVERSAL_LINEAGE_INVALID', movementId);
      }
      const originalMovementId = Number(facts.reversalOfMovementId);
      const originalQty = Math.abs(Number(originalFacts.quantityDelta));
      const originalResult = movementResultsById.get(originalMovementId);
      if (!originalResult || Math.abs(originalQty - absoluteQty) > EPSILON) {
        fail('A reversal must reference an earlier replayed movement with the exact inverse quantity.', 'STOCK_REPLAY_REVERSAL_LINEAGE_INVALID', movementId);
      }
      // A reversal cancels the original movement as it was recalculated in this
      // replay, not at its immutable pre-correction cost. Otherwise a corrected
      // historical receipt can leave phantom value behind when a later issue
      // and its already-posted reversal are replayed together.
      const originalCost = cents(originalResult.replayedCostCents, 'replayed original reversal cost', movementId);
      if (costingMethod === 'fifo') {
        if (Number(originalFacts.quantityDelta) > 0) {
          const layerId = originalFacts.fifo?.receiptLayerId;
          const layer = layers.get(layerId);
          if (!layer || layer.quantity + EPSILON < originalQty) {
            fail('A reversed FIFO receipt has already been consumed by later issues.', 'STOCK_REPLAY_INSUFFICIENT_FIFO_STOCK', movementId);
          }
          layer.quantity -= originalQty;
          if (layer.quantity <= EPSILON) layers.delete(layerId);
          totalValueCents -= originalCost;
        } else {
          const replayedAllocations = originalResult.fifoAllocations;
          if (!Array.isArray(replayedAllocations) || !replayedAllocations.length) {
            fail('A reversed FIFO issue lacks its replayed source-layer allocations.', 'STOCK_FIFO_ALLOCATION_EVIDENCE_UNAVAILABLE', movementId);
          }
          for (const allocation of replayedAllocations) {
            const layer = layers.get(allocation.layerId);
            const restoredQty = quantity(allocation.quantity, 'reversal allocation quantity', movementId);
            if (!layer || restoredQty <= EPSILON) {
              fail('A reversed FIFO issue references an unavailable source layer.', 'STOCK_FIFO_LAYER_EVIDENCE_MISMATCH', movementId);
            }
            layer.quantity += restoredQty;
            allocations.push({
              layerId: allocation.layerId,
              quantity: restoredQty,
              carryingAmountCents: cents(allocation.carryingAmountCents, 'replayed reversal allocation carrying amount', movementId),
            });
          }
          totalValueCents += originalCost;
        }
      } else if (Number(originalFacts.quantityDelta) > 0) {
        if (quantityOnHand + EPSILON < originalQty || totalValueCents < originalCost) {
          fail('A reversed weighted-average receipt would make inventory negative.', 'STOCK_REPLAY_NEGATIVE_INVENTORY', movementId);
        }
        totalValueCents -= originalCost;
      } else {
        totalValueCents += originalCost;
      }
      replayedCostCents = originalCost;
      reversedMovementIds.add(originalMovementId);
    } else if (delta > 0) {
      if (costingMethod === 'fifo') {
        const layerId = facts.fifo?.receiptLayerId;
        addLayer(layerId, absoluteQty, facts.unitCostCents, movementId);
      }
      totalValueCents += appliedCostCents;
    } else if (costingMethod === 'fifo') {
      const consumed = consumeFifo(absoluteQty, movementId);
      replayedCostCents = consumed.carryingAmountCents;
      allocations = consumed.allocations;
      totalValueCents -= replayedCostCents;
      if (totalValueCents < 0) fail('FIFO replay produced a negative inventory value.', 'STOCK_REPLAY_NEGATIVE_INVENTORY', movementId);
    } else {
      if (absoluteQty > quantityOnHand + EPSILON) {
        fail('Moving-average replay makes a downstream issue unfulfillable.', 'STOCK_REPLAY_INSUFFICIENT_STOCK', movementId);
      }
      replayedCostCents = Math.abs(absoluteQty - quantityOnHand) <= EPSILON
        ? totalValueCents
        : roundPositive(absoluteQty * (totalValueCents / quantityOnHand));
      totalValueCents -= replayedCostCents;
    }

    quantityOnHand += delta;
    if (quantityOnHand < -EPSILON || totalValueCents < 0) {
      fail('Replay would produce negative inventory quantity or carrying value.', 'STOCK_REPLAY_NEGATIVE_INVENTORY', movementId);
    }
    if (Math.abs(quantityOnHand) <= EPSILON) {
      if (totalValueCents !== 0 && costingMethod === 'fifo') {
        fail('FIFO layers and carrying value do not reconcile at zero quantity.', 'STOCK_REPLAY_VALUE_MISMATCH', movementId);
      }
      quantityOnHand = 0;
      totalValueCents = 0;
      // Keep zero-balance source layers in the replay state. A later immutable
      // compensating reversal may need to restore an earlier issue allocation.
      // remainingLayers filters them from the ending projection.
    }

    const unitCostCents = quantityOnHand > EPSILON ? roundPositive(totalValueCents / quantityOnHand) : 0;
    const result = {
      movementId,
      quantityOnHand,
      totalValueCents,
      unitCostCents,
      recordedCostCents,
      replayedCostCents,
      costDeltaCents: replayedCostCents - recordedCostCents,
      fifoAllocations: allocations,
    };
    movementResults.push(result);
    movementResultsById.set(movementId, result);
    if (delta < -EPSILON && facts.reversalOfMovementId == null) {
      issueCosts.push({
        movementId,
        movementType: facts.movementType,
        recordedCostCents,
        replayedCostCents,
        costDeltaCents: replayedCostCents - recordedCostCents,
        fifoAllocations: allocations,
      });
    }
  }

  if (!correctionApplied) {
    fail('Historical correction target was not found in the supplied movement sequence.', 'STOCK_REPLAY_CORRECTION_TARGET_NOT_FOUND', correction.movementId);
  }

  const remainingLayers = costingMethod === 'fifo'
    ? layerOrder.map((id) => layers.get(id)).filter((layer) => layer && layer.quantity > EPSILON)
      .map((layer) => ({ layerId: layer.layerId, quantity: layer.quantity, unitCostCents: layer.unitCostCents }))
    : [];
  if (costingMethod === 'fifo') {
    const layerQuantity = remainingLayers.reduce((sum, layer) => sum + layer.quantity, 0);
    if (Math.abs(layerQuantity - quantityOnHand) > EPSILON) {
      fail('Replayed FIFO layer quantity does not reconcile to on-hand quantity.', 'STOCK_REPLAY_FIFO_QUANTITY_MISMATCH', previousId);
    }
  }
  return {
    costingMethod,
    correction: correction == null ? null : { ...correction },
    movementCount: movementResults.length,
    quantityOnHand,
    totalValueCents,
    unitCostCents: quantityOnHand > EPSILON ? roundPositive(totalValueCents / quantityOnHand) : 0,
    remainingLayers,
    issueCosts: issueCosts.filter((issue) => !reversedMovementIds.has(issue.movementId)),
    movementResults,
  };
}
