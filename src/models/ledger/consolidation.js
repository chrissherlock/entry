/**
 * Multi-Entity Consolidation & Intercompany Elimination Rollup
 * (`src/models/ledger/consolidation.js`).
 *
 * Rolls up Balance Sheet and Income Statement totals across multiple isolated
 * Entry.ERP entities (e.g., trading company + trust + personal books) and applies
 * balanced intercompany due-to/due-from and revenue/expense eliminations.
 */

import { LedgerError } from './ledger.js';

export function consolidateEntityReports({
  asOfDate = new Date().toISOString().slice(0, 10),
  entities = [],
  eliminations = [],
} = {}) {
  if (!Array.isArray(entities) || entities.length === 0) {
    throw new LedgerError('At least one entity report is required for consolidation.', 400);
  }

  let preAssets = 0;
  let preLiabilities = 0;
  let preEquity = 0;
  let preRevenue = 0;
  let preExpense = 0;

  const entitySummaries = entities.map((e) => {
    const assetsCents = Math.round(Number(e.assetsCents || 0));
    const liabilitiesCents = Math.round(Number(e.liabilitiesCents || 0));
    const equityCents = Math.round(Number(e.equityCents || 0));
    const revenueCents = Math.round(Number(e.revenueCents || 0));
    const expenseCents = Math.round(Number(e.expenseCents || 0));
    preAssets += assetsCents;
    preLiabilities += liabilitiesCents;
    preEquity += equityCents;
    preRevenue += revenueCents;
    preExpense += expenseCents;
    return {
      entityId: String(e.entityId || e.name || 'entity'),
      name: String(e.name || e.entityId || 'Entity'),
      assetsCents,
      liabilitiesCents,
      equityCents,
      revenueCents,
      expenseCents,
      netIncomeCents: revenueCents - expenseCents,
    };
  });

  let elimAssets = 0;
  let elimLiabilities = 0;
  let elimEquity = 0;
  let elimRevenue = 0;
  let elimExpense = 0;

  for (const el of eliminations) {
    const da = Math.round(Number(el.assetsDeltaCents || 0));
    const dl = Math.round(Number(el.liabilitiesDeltaCents || 0));
    const deq = Math.round(Number(el.equityDeltaCents || 0));
    const drev = Math.round(Number(el.revenueDeltaCents || 0));
    const dexp = Math.round(Number(el.expenseDeltaCents || 0));

    // Balance sheet elimination check: Assets Delta must equal Liabilities Delta + Equity Delta + (Rev Delta - Exp Delta)
    const netIncomeDelta = drev - dexp;
    if (da !== dl + deq + netIncomeDelta) {
      throw new LedgerError(
        `Unbalanced intercompany elimination "${el.description || 'unnamed'}": assetsDelta (${da}) != liabilitiesDelta + equityDelta + netIncomeDelta (${dl + deq + netIncomeDelta}).`,
        400
      );
    }

    elimAssets += da;
    elimLiabilities += dl;
    elimEquity += deq;
    elimRevenue += drev;
    elimExpense += dexp;
  }

  const consolidatedAssetsCents = preAssets + elimAssets;
  const consolidatedLiabilitiesCents = preLiabilities + elimLiabilities;
  const consolidatedEquityCents = preEquity + elimEquity;
  const consolidatedRevenueCents = preRevenue + elimRevenue;
  const consolidatedExpenseCents = preExpense + elimExpense;
  const consolidatedNetIncomeCents = consolidatedRevenueCents - consolidatedExpenseCents;

  return {
    asOfDate: String(asOfDate).slice(0, 10),
    entityCount: entitySummaries.length,
    eliminationCount: eliminations.length,
    entities: entitySummaries,
    preElimination: {
      assetsCents: preAssets,
      liabilitiesCents: preLiabilities,
      equityCents: preEquity,
      revenueCents: preRevenue,
      expenseCents: preExpense,
      netIncomeCents: preRevenue - preExpense,
    },
    eliminationsApplied: {
      assetsDeltaCents: elimAssets,
      liabilitiesDeltaCents: elimLiabilities,
      equityDeltaCents: elimEquity,
      revenueDeltaCents: elimRevenue,
      expenseDeltaCents: elimExpense,
    },
    consolidated: {
      assetsCents: consolidatedAssetsCents,
      liabilitiesCents: consolidatedLiabilitiesCents,
      equityCents: consolidatedEquityCents,
      revenueCents: consolidatedRevenueCents,
      expenseCents: consolidatedExpenseCents,
      netIncomeCents: consolidatedNetIncomeCents,
      balanceSheetBalanced:
        consolidatedAssetsCents === consolidatedLiabilitiesCents + consolidatedEquityCents,
    },
  };
}
