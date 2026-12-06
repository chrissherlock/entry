/**
 * Financial reporting engine generating unadjusted, adjusted, and post-closing
 * trial balances, classified balance sheets, multi-step or single-step income
 * statements, indirect cash flow statements, and equity roll-forward reports.
 */

import {
  ACCOUNT_SUBTYPE_LABELS,
  inferDefaultAccountTaxonomy,
  normalizeUtcTimestamp,
} from '../ledger/db.js';
import { LedgerError, validateDate } from '../ledger/ledger.js';

function isCategoryDebitNormal(type) {
  return type === 'asset' || type === 'expense';
}

function endOfDayIso(dateStr) {
  const iso = validateDate(dateStr);
  // If user passed YYYY-MM-DD (which validateDate normalizes to T00:00:00.000Z),
  // extend to end of that UTC day so intra-day timestamps on that date are included.
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return `${iso.slice(0, 10)}T23:59:59.999Z`;
  }
  return iso;
}

function startOfDayIso(dateStr) {
  const iso = validateDate(dateStr);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return `${iso.slice(0, 10)}T00:00:00.000Z`;
  }
  return iso;
}

function computePercentChange(currentCents, priorCents) {
  if (priorCents === null || priorCents === undefined || priorCents === 0) {
    return null;
  }
  return Math.round(((currentCents - priorCents) / Math.abs(priorCents)) * 1000) / 10;
}

function enrichAccountMeta(row) {
  const isContra = Boolean(row.isContra);
  const taxFallback =
    !row.subtype || !row.cashFlowBucket || !row.normalBalance
      ? inferDefaultAccountTaxonomy({
          type: row.type,
          name: row.name,
          code: row.code,
          subtype: row.subtype,
          isContra,
          cashFlowBucket: row.cashFlowBucket,
          isNonCash: Boolean(row.isNonCash),
        })
      : null;

  const subtype = row.subtype || taxFallback.subtype;
  const normalSide = row.normalBalance || taxFallback.normalBalance;
  const cashFlowBucket = row.cashFlowBucket || taxFallback.cashFlowBucket;
  const isNonCash = Boolean(row.isNonCash);

  return {
    id: Number(row.id),
    code: row.code,
    name: row.name,
    type: row.type,
    subtype,
    subtypeLabel: ACCOUNT_SUBTYPE_LABELS[subtype] || subtype,
    isContra,
    normalSide,
    cashFlowBucket,
    isNonCash,
    isActive: row.isActive === undefined ? true : Boolean(row.isActive),
    isSystem: Boolean(row.isSystem),
    parentAccountId:
      row.parentAccountId !== null && row.parentAccountId !== undefined
        ? Number(row.parentAccountId)
        : null,
  };
}

/**
 * Create the financial reporting engine (Phase 2).
 */
export function createReports(db, ledger) {
  function fetchAccountsForLedger(ledgerId) {
    const flat = db
      .prepare(`
        SELECT
          id,
          code,
          name,
          type,
          subtype,
          is_contra AS isContra,
          normal_balance AS normalBalance,
          cash_flow_bucket AS cashFlowBucket,
          is_non_cash AS isNonCash,
          is_active AS isActive,
          is_system AS isSystem,
          parent_account_id AS parentAccountId
        FROM accounts
        WHERE ledger_id = ?
        ORDER BY code ASC, id ASC
      `)
      .all(ledgerId)
      .map(enrichAccountMeta);

    // Build depth & fullPath tree ordering
    const byId = new Map(flat.map((a) => [a.id, a]));
    const childrenMap = new Map();
    for (const acc of flat) {
      const pKey = acc.parentAccountId && byId.has(acc.parentAccountId) ? acc.parentAccountId : null;
      if (!childrenMap.has(pKey)) childrenMap.set(pKey, []);
      childrenMap.get(pKey).push(acc);
    }
    for (const list of childrenMap.values()) {
      list.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }) || a.id - b.id);
    }

    const ordered = [];
    const visited = new Set();
    function walk(node, depth, prefix) {
      if (visited.has(node.id)) return [];
      visited.add(node.id);
      node.depth = depth;
      node.fullPath = prefix ? `${prefix} › ${node.name}` : node.name;
      const kids = childrenMap.get(node.id) || [];
      node.hasChildren = kids.length > 0;
      node.childCount = kids.length;
      ordered.push(node);
      const desc = [];
      for (const kid of kids) {
        desc.push(kid.id, ...walk(kid, depth + 1, node.fullPath));
      }
      node.descendantIds = desc;
      return desc;
    }

    for (const root of childrenMap.get(null) || []) {
      walk(root, 0, '');
    }
    for (const acc of flat) {
      if (!visited.has(acc.id)) walk(acc, 0, '');
    }
    return ordered;
  }

  function queryAggregatedByAccount(
    ledgerId,
    { startIso = null, endIso = null, exclusiveEndIso = null, excludeEntryTypes = [], departmentId = null } = {}
  ) {
    const where = ['je.ledger_id = ?'];
    const params = [ledgerId];

    if (startIso) {
      where.push('je.entry_date >= ?');
      params.push(startIso);
    }
    if (endIso) {
      where.push('je.entry_date <= ?');
      params.push(endIso);
    }
    if (exclusiveEndIso) {
      where.push('je.entry_date < ?');
      params.push(exclusiveEndIso);
    }
    if (excludeEntryTypes.length > 0) {
      const placeholders = excludeEntryTypes.map(() => '?').join(', ');
      where.push(`je.entry_type NOT IN (${placeholders})`);
      params.push(...excludeEntryTypes);
    }
    if (departmentId !== null && departmentId !== undefined && departmentId !== '') {
      const dId = Number(departmentId);
      if (!Number.isInteger(dId) || dId <= 0) {
        throw new LedgerError('Invalid cost center / tag filter ID.');
      }
      where.push('jl.department_id = ?');
      params.push(dId);
    }

    const rows = db
      .prepare(`
        SELECT
          jl.account_id AS accountId,
          COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
          COALESCE(SUM(jl.credit_cents), 0) AS creditCents
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE ${where.join(' AND ')}
        GROUP BY jl.account_id
      `)
      .all(...params);

    const map = new Map();
    for (const r of rows) {
      map.set(Number(r.accountId), {
        debitCents: Number(r.debitCents),
        creditCents: Number(r.creditCents),
      });
    }
    return map;
  }

  function resolveAsOf(asOf) {
    if (asOf && String(asOf).trim()) {
      return endOfDayIso(asOf);
    }
    return new Date().toISOString();
  }

  function resolveDateRange(activeLedger, startDate, endDate) {
    const startIso =
      startDate && String(startDate).trim()
        ? startOfDayIso(startDate)
        : normalizeUtcTimestamp(activeLedger.fiscalYearStart);
    const endIso =
      endDate && String(endDate).trim()
        ? endOfDayIso(endDate)
        : endOfDayIso(new Date().toISOString().slice(0, 10));

    if (Date.parse(startIso) > Date.parse(endIso)) {
      throw new LedgerError('Start date must be on or before end date.');
    }
    return { startIso, endIso };
  }

  /* ============================================================================
   * 1. As-Of Trial Balance (Unadjusted / Adjusted / Post-Closing)
   * ============================================================================ */

  function getTrialBalance(ledgerId, { asOf = null, mode = 'post_closing' } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const asOfIso = resolveAsOf(asOf);
    const cleanMode = ['unadjusted', 'adjusted', 'post_closing'].includes(mode)
      ? mode
      : 'post_closing';

    const accounts = fetchAccountsForLedger(activeLedger.id);

    // For adjusted / unadjusted modes, exclude closing entries posted in the active fiscal year up to asOf
    let totalsMap;
    if (cleanMode === 'post_closing') {
      totalsMap = queryAggregatedByAccount(activeLedger.id, { endIso: asOfIso });
    } else {
      const fyStartIso = normalizeUtcTimestamp(activeLedger.fiscalYearStart);
      const where = ['je.ledger_id = ?', 'je.entry_date <= ?'];
      const params = [activeLedger.id, asOfIso];
      // Exclude closing entries within the period ending at asOf (i.e. >= fyStart or on asOf)
      where.push("NOT (je.entry_type = 'closing' AND je.entry_date >= ?)");
      params.push(fyStartIso);
      if (cleanMode === 'unadjusted') {
        where.push("je.entry_type != 'adjusting'");
      }
      const rows = db
        .prepare(`
          SELECT
            jl.account_id AS accountId,
            COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
            COALESCE(SUM(jl.credit_cents), 0) AS creditCents
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE ${where.join(' AND ')}
          GROUP BY jl.account_id
        `)
        .all(...params);
      totalsMap = new Map(
        rows.map((r) => [
          Number(r.accountId),
          { debitCents: Number(r.debitCents), creditCents: Number(r.creditCents) },
        ])
      );
    }

    const rows = [];
    let totalDebitCents = 0;
    let totalCreditCents = 0;
    let totalNetDebitCents = 0;
    let totalNetCreditCents = 0;

    for (const acc of accounts) {
      const agg = totalsMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const debit = agg.debitCents;
      const credit = agg.creditCents;
      if (debit === 0 && credit === 0) continue;

      const netDebitCents = debit > credit ? debit - credit : 0;
      const netCreditCents = credit > debit ? credit - debit : 0;
      const balanceCents = acc.normalSide === 'debit' ? debit - credit : credit - debit;

      totalDebitCents += debit;
      totalCreditCents += credit;
      totalNetDebitCents += netDebitCents;
      totalNetCreditCents += netCreditCents;

      rows.push({
        accountId: acc.id,
        code: acc.code,
        name: acc.name,
        fullPath: acc.fullPath,
        type: acc.type,
        subtype: acc.subtype,
        subtypeLabel: acc.subtypeLabel,
        isContra: acc.isContra,
        normalSide: acc.normalSide,
        depth: acc.depth,
        debitCents: debit,
        creditCents: credit,
        netDebitCents,
        netCreditCents,
        balanceCents,
      });
    }

    return {
      reportType: 'trial_balance',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      asOf: asOfIso,
      mode: cleanMode,
      rows,
      totals: {
        totalDebitCents,
        totalCreditCents,
        totalNetDebitCents,
        totalNetCreditCents,
        isBalanced:
          totalDebitCents === totalCreditCents && totalNetDebitCents === totalNetCreditCents,
      },
    };
  }

  /* ============================================================================
   * 2. Classified Balance Sheet (Point-in-Time + Optional Comparative Column)
   * ============================================================================ */

  function buildBalanceSheetSnapshot(ledgerId, accounts, asOfIso) {
    const totalsMap = queryAggregatedByAccount(ledgerId, { endIso: asOfIso });

    const sectionDefs = {
      currentAssets: {
        key: 'currentAssets',
        label: 'Current Assets',
        subtypes: new Set(['cash_bank', 'short_term_investment', 'current_asset']),
        items: [],
        totalCents: 0,
      },
      longTermInvestments: {
        key: 'longTermInvestments',
        label: 'Long-Term Investments',
        subtypes: new Set(['long_term_investment']),
        items: [],
        totalCents: 0,
      },
      ppe: {
        key: 'ppe',
        label: 'Property, Plant & Equipment (Net)',
        subtypes: new Set(['ppe']),
        items: [],
        totalCents: 0,
      },
      intangibles: {
        key: 'intangibles',
        label: 'Intangible Assets',
        subtypes: new Set(['intangible']),
        items: [],
        totalCents: 0,
      },
      otherAssets: {
        key: 'otherAssets',
        label: 'Other Noncurrent Assets',
        subtypes: new Set(['other_asset']),
        items: [],
        totalCents: 0,
      },
      currentLiabilities: {
        key: 'currentLiabilities',
        label: 'Current Liabilities',
        subtypes: new Set(['current_liability', 'short_term_debt']),
        items: [],
        totalCents: 0,
      },
      noncurrentLiabilities: {
        key: 'noncurrentLiabilities',
        label: 'Noncurrent / Long-Term Liabilities',
        subtypes: new Set(['long_term_liability']),
        items: [],
        totalCents: 0,
      },
      equity: {
        key: 'equity',
        label: "Owner's / Stockholders' Equity",
        subtypes: new Set([
          'paid_in_capital',
          'retained_earnings',
          'aoci',
          'treasury_stock',
          'dividends_draws',
        ]),
        items: [],
        totalCents: 0,
      },
    };

    let unclosedIncomeCents = 0;
    let unclosedExpenseCents = 0;

    for (const acc of accounts) {
      const agg = totalsMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const catBalance = isCategoryDebitNormal(acc.type)
        ? agg.debitCents - agg.creditCents
        : agg.creditCents - agg.debitCents;

      if (acc.type === 'income') {
        unclosedIncomeCents += catBalance;
        continue;
      }
      if (acc.type === 'expense') {
        unclosedExpenseCents += catBalance;
        continue;
      }

      if (catBalance === 0) continue;

      const lineItem = {
        accountId: acc.id,
        code: acc.code,
        name: acc.name,
        fullPath: acc.fullPath,
        type: acc.type,
        subtype: acc.subtype,
        subtypeLabel: acc.subtypeLabel,
        isContra: acc.isContra,
        depth: acc.depth,
        amountCents: catBalance,
      };

      if (acc.type === 'asset') {
        if (sectionDefs.currentAssets.subtypes.has(acc.subtype)) {
          sectionDefs.currentAssets.items.push(lineItem);
          sectionDefs.currentAssets.totalCents += catBalance;
        } else if (sectionDefs.longTermInvestments.subtypes.has(acc.subtype)) {
          sectionDefs.longTermInvestments.items.push(lineItem);
          sectionDefs.longTermInvestments.totalCents += catBalance;
        } else if (sectionDefs.ppe.subtypes.has(acc.subtype)) {
          sectionDefs.ppe.items.push(lineItem);
          sectionDefs.ppe.totalCents += catBalance;
        } else if (sectionDefs.intangibles.subtypes.has(acc.subtype)) {
          sectionDefs.intangibles.items.push(lineItem);
          sectionDefs.intangibles.totalCents += catBalance;
        } else {
          sectionDefs.otherAssets.items.push(lineItem);
          sectionDefs.otherAssets.totalCents += catBalance;
        }
      } else if (acc.type === 'liability') {
        if (sectionDefs.noncurrentLiabilities.subtypes.has(acc.subtype)) {
          sectionDefs.noncurrentLiabilities.items.push(lineItem);
          sectionDefs.noncurrentLiabilities.totalCents += catBalance;
        } else {
          sectionDefs.currentLiabilities.items.push(lineItem);
          sectionDefs.currentLiabilities.totalCents += catBalance;
        }
      } else if (acc.type === 'equity') {
        sectionDefs.equity.items.push(lineItem);
        sectionDefs.equity.totalCents += catBalance;
      }
    }

    const unclosedNetIncomeCents = unclosedIncomeCents - unclosedExpenseCents;
    if (unclosedNetIncomeCents !== 0) {
      sectionDefs.equity.items.push({
        accountId: null,
        code: '—',
        name: 'Current Period Net Income (Unclosed)',
        fullPath: 'Current Period Net Income (Unclosed)',
        type: 'equity',
        subtype: 'retained_earnings',
        subtypeLabel: 'Unclosed Net Income',
        isContra: false,
        isVirtual: true,
        depth: 0,
        amountCents: unclosedNetIncomeCents,
      });
      sectionDefs.equity.totalCents += unclosedNetIncomeCents;
    }

    const currentAssetsCents = sectionDefs.currentAssets.totalCents;
    const noncurrentAssetsCents =
      sectionDefs.longTermInvestments.totalCents +
      sectionDefs.ppe.totalCents +
      sectionDefs.intangibles.totalCents +
      sectionDefs.otherAssets.totalCents;
    const totalAssetsCents = currentAssetsCents + noncurrentAssetsCents;

    const currentLiabilitiesCents = sectionDefs.currentLiabilities.totalCents;
    const noncurrentLiabilitiesCents = sectionDefs.noncurrentLiabilities.totalCents;
    const totalLiabilitiesCents = currentLiabilitiesCents + noncurrentLiabilitiesCents;

    const totalEquityCents = sectionDefs.equity.totalCents;
    const totalLiabilitiesAndEquityCents = totalLiabilitiesCents + totalEquityCents;
    const workingCapitalCents = currentAssetsCents - currentLiabilitiesCents;
    const currentRatio =
      currentLiabilitiesCents > 0
        ? Math.round((currentAssetsCents / currentLiabilitiesCents) * 100) / 100
        : null;

    return {
      asOf: asOfIso,
      sections: sectionDefs,
      unclosedNetIncomeCents,
      totals: {
        currentAssetsCents,
        noncurrentAssetsCents,
        totalAssetsCents,
        currentLiabilitiesCents,
        noncurrentLiabilitiesCents,
        totalLiabilitiesCents,
        totalEquityCents,
        totalLiabilitiesAndEquityCents,
        workingCapitalCents,
        currentRatio,
        isBalanced: totalAssetsCents === totalLiabilitiesAndEquityCents,
      },
    };
  }

  function mergeSectionComparison(primarySection, compareSection) {
    const compareMap = new Map();
    if (compareSection) {
      for (const item of compareSection.items) {
        const key = item.accountId !== null ? `acc:${item.accountId}` : `virt:${item.name}`;
        compareMap.set(key, item);
      }
    }

    const seenKeys = new Set();
    const mergedItems = [];
    for (const item of primarySection.items) {
      const key = item.accountId !== null ? `acc:${item.accountId}` : `virt:${item.name}`;
      seenKeys.add(key);
      const prior = compareMap.get(key);
      const compareAmountCents = prior ? prior.amountCents : 0;
      mergedItems.push({
        ...item,
        compareAmountCents: compareSection ? compareAmountCents : null,
        changeCents: compareSection ? item.amountCents - compareAmountCents : null,
        changePercent: compareSection ? computePercentChange(item.amountCents, compareAmountCents) : null,
      });
    }

    if (compareSection) {
      for (const prior of compareSection.items) {
        const key = prior.accountId !== null ? `acc:${prior.accountId}` : `virt:${prior.name}`;
        if (seenKeys.has(key)) continue;
        mergedItems.push({
          ...prior,
          amountCents: 0,
          compareAmountCents: prior.amountCents,
          changeCents: -prior.amountCents,
          changePercent: computePercentChange(0, prior.amountCents),
        });
      }
      mergedItems.sort((a, b) => {
        if (a.isVirtual !== b.isVirtual) return a.isVirtual ? 1 : -1;
        return String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
      });
    }

    const compareTotalCents = compareSection ? compareSection.totalCents : null;
    return {
      key: primarySection.key,
      label: primarySection.label,
      items: mergedItems,
      totalCents: primarySection.totalCents,
      compareTotalCents,
      changeCents: compareSection ? primarySection.totalCents - compareTotalCents : null,
      changePercent: compareSection
        ? computePercentChange(primarySection.totalCents, compareTotalCents)
        : null,
    };
  }

  function getBalanceSheet(ledgerId, { asOf = null, compareAsOf = null } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const asOfIso = resolveAsOf(asOf);
    const compareAsOfIso = compareAsOf && String(compareAsOf).trim() ? endOfDayIso(compareAsOf) : null;

    const accounts = fetchAccountsForLedger(activeLedger.id);
    const primary = buildBalanceSheetSnapshot(activeLedger.id, accounts, asOfIso);
    const compare = compareAsOfIso
      ? buildBalanceSheetSnapshot(activeLedger.id, accounts, compareAsOfIso)
      : null;

    const sections = {};
    for (const key of Object.keys(primary.sections)) {
      sections[key] = mergeSectionComparison(
        primary.sections[key],
        compare ? compare.sections[key] : null
      );
    }

    return {
      reportType: 'balance_sheet',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      asOf: asOfIso,
      compareAsOf: compareAsOfIso,
      sections,
      totals: primary.totals,
      compareTotals: compare ? compare.totals : null,
    };
  }

  /* ============================================================================
   * 3. Income Statement / P&L (Multi-Step & Single-Step + Comparative + Tag Filter)
   * ============================================================================ */

  function buildIncomeStatementPeriod(ledgerId, accounts, startIso, endIso, departmentId = null) {
    const totalsMap = queryAggregatedByAccount(ledgerId, {
      startIso,
      endIso,
      excludeEntryTypes: ['closing'],
      departmentId,
    });

    const buckets = {
      operatingRevenues: { key: 'operatingRevenues', label: 'Operating Revenues', items: [], totalCents: 0 },
      cogs: { key: 'cogs', label: 'Cost of Goods Sold (COGS)', items: [], totalCents: 0 },
      operatingExpenses: { key: 'operatingExpenses', label: 'Operating Expenses', items: [], totalCents: 0 },
      nonOperatingRevenues: {
        key: 'nonOperatingRevenues',
        label: 'Non-Operating Revenues & Gains',
        items: [],
        totalCents: 0,
      },
      nonOperatingExpenses: {
        key: 'nonOperatingExpenses',
        label: 'Non-Operating Expenses & Losses',
        items: [],
        totalCents: 0,
      },
    };

    for (const acc of accounts) {
      if (acc.type !== 'income' && acc.type !== 'expense') continue;
      const agg = totalsMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const amountCents = isCategoryDebitNormal(acc.type)
        ? agg.debitCents - agg.creditCents
        : agg.creditCents - agg.debitCents;

      // Also compute subtree rollup for display context without double-counting in section totals
      let rollupCents = amountCents;
      if (acc.hasChildren) {
        for (const descId of acc.descendantIds) {
          const dAgg = totalsMap.get(descId);
          if (!dAgg) continue;
          rollupCents += isCategoryDebitNormal(acc.type)
            ? dAgg.debitCents - dAgg.creditCents
            : dAgg.creditCents - dAgg.debitCents;
        }
      }

      if (amountCents === 0 && rollupCents === 0) continue;

      const lineItem = {
        accountId: acc.id,
        code: acc.code,
        name: acc.name,
        fullPath: acc.fullPath,
        type: acc.type,
        subtype: acc.subtype,
        subtypeLabel: acc.subtypeLabel,
        isContra: acc.isContra,
        depth: acc.depth,
        hasChildren: acc.hasChildren,
        amountCents,
        rollupCents,
      };

      let targetBucket;
      if (acc.type === 'income') {
        targetBucket =
          acc.subtype === 'non_operating_revenue'
            ? buckets.nonOperatingRevenues
            : buckets.operatingRevenues;
      } else {
        if (acc.subtype === 'cogs') {
          targetBucket = buckets.cogs;
        } else if (acc.subtype === 'non_operating_expense') {
          targetBucket = buckets.nonOperatingExpenses;
        } else {
          targetBucket = buckets.operatingExpenses;
        }
      }

      targetBucket.items.push(lineItem);
      // Only add direct amountCents so parent + child never double-count!
      targetBucket.totalCents += amountCents;
    }

    const totalOperatingRevenueCents = buckets.operatingRevenues.totalCents;
    const totalCogsCents = buckets.cogs.totalCents;
    const grossProfitCents = totalOperatingRevenueCents - totalCogsCents;
    const totalOperatingExpenseCents = buckets.operatingExpenses.totalCents;
    const operatingIncomeCents = grossProfitCents - totalOperatingExpenseCents;
    const totalNonOperatingRevenueCents = buckets.nonOperatingRevenues.totalCents;
    const totalNonOperatingExpenseCents = buckets.nonOperatingExpenses.totalCents;
    const netIncomeCents =
      operatingIncomeCents + totalNonOperatingRevenueCents - totalNonOperatingExpenseCents;

    const totalRevenueCents = totalOperatingRevenueCents + totalNonOperatingRevenueCents;
    const totalExpenseCents =
      totalCogsCents + totalOperatingExpenseCents + totalNonOperatingExpenseCents;

    return {
      startDate: startIso,
      endDate: endIso,
      sections: buckets,
      totals: {
        totalOperatingRevenueCents,
        totalCogsCents,
        grossProfitCents,
        grossMarginPercent:
          totalOperatingRevenueCents > 0
            ? Math.round((grossProfitCents / totalOperatingRevenueCents) * 1000) / 10
            : null,
        totalOperatingExpenseCents,
        operatingIncomeCents,
        totalNonOperatingRevenueCents,
        totalNonOperatingExpenseCents,
        totalRevenueCents,
        totalExpenseCents,
        netIncomeCents,
      },
    };
  }

  function getIncomeStatement(
    ledgerId,
    {
      startDate = null,
      endDate = null,
      format = 'multi',
      compareStartDate = null,
      compareEndDate = null,
      departmentId = null,
    } = {}
  ) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const { startIso, endIso } = resolveDateRange(activeLedger, startDate, endDate);
    const cleanFormat = format === 'single' ? 'single' : 'multi';

    let compareRange = null;
    if (compareStartDate && compareEndDate) {
      compareRange = resolveDateRange(activeLedger, compareStartDate, compareEndDate);
    }

    const accounts = fetchAccountsForLedger(activeLedger.id);
    const primary = buildIncomeStatementPeriod(
      activeLedger.id,
      accounts,
      startIso,
      endIso,
      departmentId
    );
    const compare = compareRange
      ? buildIncomeStatementPeriod(
          activeLedger.id,
          accounts,
          compareRange.startIso,
          compareRange.endIso,
          departmentId
        )
      : null;

    const sections = {};
    for (const key of Object.keys(primary.sections)) {
      sections[key] = mergeSectionComparison(
        primary.sections[key],
        compare ? compare.sections[key] : null
      );
    }

    let department = null;
    if (departmentId) {
      const dept = ledger.listDepartments(activeLedger.id).find((d) => d.id === Number(departmentId));
      if (dept) department = { id: dept.id, code: dept.code, name: dept.name };
    }

    return {
      reportType: 'income_statement',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      format: cleanFormat,
      startDate: startIso,
      endDate: endIso,
      compareStartDate: compareRange ? compareRange.startIso : null,
      compareEndDate: compareRange ? compareRange.endIso : null,
      department,
      sections,
      totals: primary.totals,
      compareTotals: compare ? compare.totals : null,
    };
  }

  /* ============================================================================
   * 4. Indirect Cash Flow Statement (Operating / Investing / Financing)
   * ============================================================================ */

  function getCashFlowStatement(ledgerId, { startDate = null, endDate = null } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const { startIso, endIso } = resolveDateRange(activeLedger, startDate, endDate);
    const accounts = fetchAccountsForLedger(activeLedger.id);
    const accountById = new Map(accounts.map((a) => [a.id, a]));

    // Beginning cash (< startIso) and Ending cash (<= endIso)
    const beforeMap = queryAggregatedByAccount(activeLedger.id, { exclusiveEndIso: startIso });
    const throughEndMap = queryAggregatedByAccount(activeLedger.id, { endIso });

    let beginningCashCents = 0;
    let endingCashCents = 0;
    const cashAccounts = [];

    for (const acc of accounts) {
      if (acc.cashFlowBucket !== 'cash') continue;
      const b = beforeMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const e = throughEndMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const begBal = b.debitCents - b.creditCents;
      const endBal = e.debitCents - e.creditCents;
      beginningCashCents += begBal;
      endingCashCents += endBal;
      cashAccounts.push({
        accountId: acc.id,
        code: acc.code,
        name: acc.name,
        beginningCents: begBal,
        endingCents: endBal,
        changeCents: endBal - begBal,
      });
    }

    // Fetch all period entries (excluding 'closing', which only zeros P&L into Retained Earnings)
    const periodLines = db
      .prepare(`
        SELECT
          je.id AS entryId,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          jl.account_id AS accountId,
          jl.debit_cents AS debitCents,
          jl.credit_cents AS creditCents
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.ledger_id = ?
          AND je.entry_date >= ?
          AND je.entry_date <= ?
          AND je.entry_type != 'closing'
        ORDER BY je.entry_date ASC, je.id ASC, jl.id ASC
      `)
      .all(activeLedger.id, startIso, endIso);

    // Group lines by entry so we can detect non-cash depreciation entries and non-cash investing/financing exchanges
    const entriesMap = new Map();
    for (const row of periodLines) {
      const eId = Number(row.entryId);
      if (!entriesMap.has(eId)) {
        entriesMap.set(eId, {
          entryId: eId,
          entryDate: normalizeUtcTimestamp(row.entryDate),
          description: row.description,
          entryType: row.entryType,
          lines: [],
        });
      }
      entriesMap.get(eId).lines.push({
        accountId: Number(row.accountId),
        debitCents: Number(row.debitCents),
        creditCents: Number(row.creditCents),
      });
    }

    let netIncomeCents = 0;
    const nonCashAdjustmentsMap = new Map(); // accountId -> cents
    const workingCapitalMap = new Map(); // accountId -> cashEffectCents
    const investingMap = new Map(); // accountId -> cashEffectCents
    const financingMap = new Map(); // accountId -> cashEffectCents
    const nonCashDisclosures = [];

    let supplementalInterestPaidCents = 0;
    let supplementalIncomeTaxesPaidCents = 0;

    function addToMap(map, accountId, delta) {
      if (delta === 0) return;
      map.set(accountId, (map.get(accountId) || 0) + delta);
    }

    for (const entry of entriesMap.values()) {
      let touchesCash = false;
      let touchesPL = false;
      let touchesNonCashExpense = false;
      let touchesInvesting = false;
      let touchesFinancing = false;
      let cashOutflowCents = 0;

      for (const line of entry.lines) {
        const acc = accountById.get(line.accountId);
        if (!acc) continue;
        if (acc.cashFlowBucket === 'cash') {
          touchesCash = true;
          cashOutflowCents += line.creditCents - line.debitCents;
        }
        if (acc.type === 'income' || acc.type === 'expense') touchesPL = true;
        if (acc.isNonCash) touchesNonCashExpense = true;
        if (acc.cashFlowBucket === 'investing') touchesInvesting = true;
        if (acc.cashFlowBucket === 'financing') touchesFinancing = true;
      }

      // 1. Detect pure non-cash Investing <-> Financing exchange (e.g. Equipment bought with Stock or Loan)
      if (!touchesCash && !touchesPL && touchesInvesting && touchesFinancing) {
        const totalEntryCents = entry.lines.reduce((s, l) => s + l.debitCents, 0);
        nonCashDisclosures.push({
          entryId: entry.entryId,
          entryDate: entry.entryDate,
          description: entry.description,
          amountCents: totalEntryCents,
        });
        continue;
      }

      // 2. Supplemental disclosures: cash paid for interest & income taxes
      if (touchesCash && cashOutflowCents > 0) {
        for (const line of entry.lines) {
          const acc = accountById.get(line.accountId);
          if (!acc || line.debitCents === 0) continue;
          const lower = acc.name.toLowerCase();
          if (/\binterest\s+(?:expense|payable)\b/.test(lower)) {
            supplementalInterestPaidCents += Math.min(line.debitCents, cashOutflowCents);
          } else if (/\bincome\s+tax(?:es)?\s+(?:expense|payable)\b/.test(lower)) {
            supplementalIncomeTaxesPaidCents += Math.min(line.debitCents, cashOutflowCents);
          }
        }
      }

      // 3. Allocate every line mathematically so CFO + CFI + CFF === ΔCash
      for (const line of entry.lines) {
        const acc = accountById.get(line.accountId);
        if (!acc) continue;
        if (acc.cashFlowBucket === 'cash') continue;

        if (acc.type === 'income') {
          netIncomeCents += line.creditCents - line.debitCents;
          continue;
        }
        if (acc.type === 'expense') {
          const expNet = line.debitCents - line.creditCents;
          netIncomeCents -= expNet;
          if (acc.isNonCash) {
            addToMap(nonCashAdjustmentsMap, acc.id, expNet);
          }
          continue;
        }

        // Balance sheet line: cash effect = (credit - debit) for ALL non-cash balance sheet accounts!
        // Proof:
        // - Asset increase (debit) -> negative cash effect (credit - debit < 0)
        // - Liability/Equity increase (credit) -> positive cash effect (credit - debit > 0)
        const cashEffect = line.creditCents - line.debitCents;

        // If this entry recorded non-cash depreciation/amortization against a contra-asset (e.g. Accumulated Depreciation),
        // that credit is already represented by the Non-Cash Expense Add-Back in Operating Activities!
        if (
          !touchesCash &&
          touchesNonCashExpense &&
          acc.type === 'asset' &&
          acc.isContra &&
          (acc.subtype === 'ppe' || acc.subtype === 'intangible')
        ) {
          continue;
        }

        if (acc.cashFlowBucket === 'investing') {
          addToMap(investingMap, acc.id, cashEffect);
        } else if (acc.cashFlowBucket === 'financing') {
          addToMap(financingMap, acc.id, cashEffect);
        } else {
          // 'operating' or direct BS adjustment ('none' like direct Retained Earnings/AOCI entry)
          addToMap(workingCapitalMap, acc.id, cashEffect);
        }
      }
    }

    function mapToRows(map, prefixLabel = '') {
      const items = [];
      let total = 0;
      for (const [accId, cents] of map.entries()) {
        if (cents === 0) continue;
        const acc = accountById.get(accId);
        if (!acc) continue;
        items.push({
          accountId: acc.id,
          code: acc.code,
          name: prefixLabel ? `${prefixLabel} ${acc.name}` : acc.name,
          accountName: acc.name,
          type: acc.type,
          subtype: acc.subtype,
          amountCents: cents,
        });
        total += cents;
      }
      items.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
      return { items, totalCents: total };
    }

    const nonCashAdjustments = mapToRows(nonCashAdjustmentsMap);
    const workingCapitalChanges = mapToRows(workingCapitalMap, 'Change in');
    const investing = mapToRows(investingMap);
    const financing = mapToRows(financingMap);

    const operatingCashFlowCents =
      netIncomeCents + nonCashAdjustments.totalCents + workingCapitalChanges.totalCents;
    const investingCashFlowCents = investing.totalCents;
    const financingCashFlowCents = financing.totalCents;
    const netChangeInCashCents =
      operatingCashFlowCents + investingCashFlowCents + financingCashFlowCents;
    const expectedCashChangeCents = endingCashCents - beginningCashCents;

    return {
      reportType: 'cash_flow',
      method: 'indirect',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      startDate: startIso,
      endDate: endIso,
      operating: {
        netIncomeCents,
        nonCashAdjustments: nonCashAdjustments.items,
        workingCapitalChanges: workingCapitalChanges.items,
        totalCents: operatingCashFlowCents,
      },
      investing: {
        items: investing.items,
        totalCents: investingCashFlowCents,
      },
      financing: {
        items: financing.items,
        totalCents: financingCashFlowCents,
      },
      cashAccounts,
      reconciliation: {
        beginningCashCents,
        netChangeInCashCents,
        endingCashCents,
        expectedCashChangeCents,
        isReconciled: netChangeInCashCents === expectedCashChangeCents,
      },
      supplemental: {
        cashPaidForInterestCents: supplementalInterestPaidCents,
        cashPaidForIncomeTaxesCents: supplementalIncomeTaxesPaidCents,
        nonCashInvestingFinancing: nonCashDisclosures,
      },
    };
  }

  /* ============================================================================
   * 5. Statement of Owner's / Stockholders' Equity (Roll-Forward Matrix)
   * ============================================================================ */

  function getEquityStatement(ledgerId, { startDate = null, endDate = null } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const { startIso, endIso } = resolveDateRange(activeLedger, startDate, endDate);
    const accounts = fetchAccountsForLedger(activeLedger.id);

    const beforeMap = queryAggregatedByAccount(activeLedger.id, { exclusiveEndIso: startIso });
    const periodMap = queryAggregatedByAccount(activeLedger.id, {
      startIso,
      endIso,
      excludeEntryTypes: ['closing'],
    });

    // Columns: logical equity buckets
    const columns = [
      { key: 'paidInCapital', label: 'Paid-In / Owner Capital' },
      { key: 'retainedEarnings', label: 'Retained Earnings' },
      { key: 'aoci', label: 'AOCI' },
      { key: 'treasuryStock', label: 'Treasury Stock' },
      { key: 'dividendsDraws', label: 'Dividends / Draws' },
    ];

    function columnKeyForEquityAccount(acc) {
      switch (acc.subtype) {
        case 'retained_earnings':
          return 'retainedEarnings';
        case 'aoci':
          return 'aoci';
        case 'treasury_stock':
          return 'treasuryStock';
        case 'dividends_draws':
          return 'dividendsDraws';
        default:
          return 'paidInCapital';
      }
    }

    function zeroRow() {
      return {
        paidInCapital: 0,
        retainedEarnings: 0,
        aoci: 0,
        treasuryStock: 0,
        dividendsDraws: 0,
        total: 0,
      };
    }

    const beginning = zeroRow();
    const netIncomeRow = zeroRow();
    const capitalContributions = zeroRow();
    const dividendsDrawsRow = zeroRow();
    const treasuryAociOther = zeroRow();

    let priorUnclosedIncome = 0;
    let priorUnclosedExpense = 0;
    let periodIncome = 0;
    let periodExpense = 0;

    for (const acc of accounts) {
      const b = beforeMap.get(acc.id) || { debitCents: 0, creditCents: 0 };
      const p = periodMap.get(acc.id) || { debitCents: 0, creditCents: 0 };

      if (acc.type === 'income') {
        priorUnclosedIncome += b.creditCents - b.debitCents;
        periodIncome += p.creditCents - p.debitCents;
        continue;
      }
      if (acc.type === 'expense') {
        priorUnclosedExpense += b.debitCents - b.creditCents;
        periodExpense += p.debitCents - p.creditCents;
        continue;
      }
      if (acc.type !== 'equity') continue;

      const colKey = columnKeyForEquityAccount(acc);
      const begEquityCents = b.creditCents - b.debitCents;
      const periodEquityCents = p.creditCents - p.debitCents;

      beginning[colKey] += begEquityCents;

      if (periodEquityCents !== 0) {
        if (colKey === 'paidInCapital') {
          capitalContributions[colKey] += periodEquityCents;
        } else if (colKey === 'dividendsDraws') {
          dividendsDrawsRow[colKey] += periodEquityCents;
        } else {
          treasuryAociOther[colKey] += periodEquityCents;
        }
      }
    }

    // Prior unclosed net income rolls into Beginning Retained Earnings
    beginning.retainedEarnings += priorUnclosedIncome - priorUnclosedExpense;

    // Period Net Income flows into Retained Earnings
    netIncomeRow.retainedEarnings = periodIncome - periodExpense;

    function finalizeRow(label, key, values) {
      let total = 0;
      for (const col of columns) {
        total += values[col.key];
      }
      return { key, label, ...values, total };
    }

    const ending = zeroRow();
    for (const col of columns) {
      ending[col.key] =
        beginning[col.key] +
        netIncomeRow[col.key] +
        capitalContributions[col.key] +
        dividendsDrawsRow[col.key] +
        treasuryAociOther[col.key];
    }

    const rows = [
      finalizeRow('Beginning Balance', 'beginning', beginning),
      finalizeRow('Net Income (Loss)', 'netIncome', netIncomeRow),
      finalizeRow('Owner Contributions / Stock Issued', 'contributions', capitalContributions),
      finalizeRow('Dividends / Owner Draws', 'dividendsDraws', dividendsDrawsRow),
      finalizeRow('Treasury Stock, AOCI & Other Adjustments', 'other', treasuryAociOther),
      finalizeRow('Ending Balance', 'ending', ending),
    ];

    // Only keep columns that have activity (always keep Paid-In Capital and Retained Earnings)
    const activeColumns = columns.filter(
      (col) =>
        col.key === 'paidInCapital' ||
        col.key === 'retainedEarnings' ||
        rows.some((r) => r[col.key] !== 0)
    );

    return {
      reportType: 'equity_statement',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      startDate: startIso,
      endDate: endIso,
      columns: activeColumns,
      rows,
      totals: {
        beginningEquityCents: rows[0].total,
        netIncomeCents: rows[1].total,
        endingEquityCents: rows[rows.length - 1].total,
      },
    };
  }

  return {
    getTrialBalance,
    getBalanceSheet,
    getIncomeStatement,
    getCashFlowStatement,
    getEquityStatement,
  };
}
