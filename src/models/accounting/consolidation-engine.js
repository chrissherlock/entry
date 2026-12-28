/**
 * Multi-Entity Consolidation & Intercompany Elimination Model (#929).
 *
 * Performs exact integer-cent trial-balance consolidation across entities and
 * produces balanced reciprocal intercompany elimination adjustments.
 */

export class ConsolidationError extends Error {
  constructor(message, status = 400, code = 'CONSOLIDATION_ERROR') {
    super(message);
    this.name = 'ConsolidationError';
    this.status = status;
    this.code = code;
  }
}

export function consolidateTrialBalances({ entities = [], intercompanyPairs = [], reportingCurrency = 'AUD' } = {}) {
  if (!Array.isArray(entities) || entities.length === 0) {
    throw new ConsolidationError('At least one entity trial balance is required.', 400, 'EMPTY_CONSOLIDATION_GROUP');
  }

  const aggregated = new Map();
  for (const entity of entities) {
    if (entity.currency && entity.currency !== reportingCurrency) {
      throw new ConsolidationError(
        `Entity "${entity.entityId}" currency "${entity.currency}" does not match reporting currency "${reportingCurrency}"; translate first.`,
        400,
        'UNTRANSLATED_ENTITY_CURRENCY'
      );
    }
    for (const line of entity.balances || []) {
      const dr = Number(line.debitCents || 0);
      const cr = Number(line.creditCents || 0);
      if (!Number.isSafeInteger(dr) || !Number.isSafeInteger(cr) || dr < 0 || cr < 0) {
        throw new ConsolidationError('Consolidation balances must be non-negative integer cents.', 400, 'INVALID_BALANCE');
      }
      const prev = aggregated.get(line.accountCode) || { accountCode: line.accountCode, name: line.name || line.accountCode, debitCents: 0, creditCents: 0 };
      prev.debitCents += dr;
      prev.creditCents += cr;
      aggregated.set(line.accountCode, prev);
    }
  }

  const eliminations = [];
  for (const pair of intercompanyPairs) {
    const amount = Number(pair.amountCents || 0);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new ConsolidationError('Intercompany elimination amountCents must be a positive integer.', 400, 'INVALID_ELIMINATION_AMOUNT');
    }
    if (!pair.receivableAccountCode || !pair.payableAccountCode) {
      throw new ConsolidationError('Intercompany elimination requires both receivableAccountCode and payableAccountCode.', 400, 'INVALID_ELIMINATION_PAIR');
    }
    // Eliminate reciprocal IC Payable (Dr) and IC Receivable (Cr)
    const payRow = aggregated.get(pair.payableAccountCode) || { accountCode: pair.payableAccountCode, name: pair.payableAccountCode, debitCents: 0, creditCents: 0 };
    const recRow = aggregated.get(pair.receivableAccountCode) || { accountCode: pair.receivableAccountCode, name: pair.receivableAccountCode, debitCents: 0, creditCents: 0 };
    payRow.debitCents += amount;
    recRow.creditCents += amount;
    aggregated.set(pair.payableAccountCode, payRow);
    aggregated.set(pair.receivableAccountCode, recRow);
    eliminations.push({
      pairId: pair.pairId || `${pair.fromEntityId}->${pair.toEntityId}`,
      debitAccountCode: pair.payableAccountCode,
      creditAccountCode: pair.receivableAccountCode,
      amountCents: amount,
    });
  }

  const rows = Array.from(aggregated.values()).map((r) => ({
    accountCode: r.accountCode,
    name: r.name,
    netDebitCents: Math.max(0, r.debitCents - r.creditCents),
    netCreditCents: Math.max(0, r.creditCents - r.debitCents),
  }));

  const totalDebitCents = rows.reduce((s, r) => s + r.netDebitCents, 0);
  const totalCreditCents = rows.reduce((s, r) => s + r.netCreditCents, 0);
  if (totalDebitCents !== totalCreditCents) {
    throw new ConsolidationError(
      `Consolidated trial balance is out of balance (dr=${totalDebitCents}, cr=${totalCreditCents}).`,
      400,
      'CONSOLIDATION_UNBALANCED'
    );
  }

  return {
    reportingCurrency,
    entityCount: entities.length,
    rows,
    eliminations,
    totalDebitCents,
    totalCreditCents,
    balanced: true,
  };
}
