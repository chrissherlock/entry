import { normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError, parseAmountToCents, validateDate } from './ledger.js';
import { actorHasPermission } from './permissions.js';

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }
}

function startOfDayIso(dateStr) {
  const iso = validateDate(dateStr);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return `${iso.slice(0, 10)}T00:00:00.000Z`;
  }
  return iso;
}

function endOfDayIso(dateStr) {
  const iso = validateDate(dateStr);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return `${iso.slice(0, 10)}T23:59:59.999Z`;
  }
  return iso;
}

function monthsCoveredByRange(startIso, endIso, budgetYear) {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const months = [];
  for (let m = 1; m <= 12; m += 1) {
    const mStart = Date.UTC(budgetYear, m - 1, 1, 0, 0, 0, 0);
    const mEnd = Date.UTC(budgetYear, m, 0, 23, 59, 59, 999);
    if (mEnd >= start.getTime() && mStart <= end.getTime()) {
      months.push(m);
    }
  }
  return months;
}

export function createBudgets(db, ledger) {
  function selectBudgetRow(budgetId, ledgerId = null) {
    const id = Number(budgetId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid budget ID.');
    }
    const row = db
      .prepare(`
        SELECT
          id,
          ledger_id AS ledgerId,
          name,
          fiscal_year AS fiscalYear,
          notes,
          is_active AS isActive,
          created_by_user_id AS createdByUserId,
          created_by_username AS createdByUsername,
          created_at AS createdAt
        FROM budgets
        WHERE id = ?
      `)
      .get(id);
    if (!row) {
      throw new LedgerError('Budget not found.', 404);
    }
    if (ledgerId !== null && ledgerId !== undefined) {
      const activeLedger = ledger.resolveLedger(ledgerId);
      if (Number(row.ledgerId) !== activeLedger.id) {
        throw new LedgerError('Budget does not belong to the active bookkeeping system.', 404);
      }
    }
    return row;
  }

  function listBudgets(ledgerId = null) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          b.id,
          b.ledger_id AS ledgerId,
          b.name,
          b.fiscal_year AS fiscalYear,
          b.notes,
          b.is_active AS isActive,
          b.created_by_username AS createdByUsername,
          b.created_at AS createdAt,
          COALESCE(SUM(CASE WHEN a.type = 'income' THEN bl.amount_cents ELSE 0 END), 0) AS totalIncomeCents,
          COALESCE(SUM(CASE WHEN a.type = 'expense' THEN bl.amount_cents ELSE 0 END), 0) AS totalExpenseCents,
          COUNT(bl.id) AS lineCount
        FROM budgets b
        LEFT JOIN budget_lines bl ON bl.budget_id = b.id
        LEFT JOIN accounts a ON a.id = bl.account_id
        WHERE b.ledger_id = ?
        GROUP BY b.id
        ORDER BY b.fiscal_year DESC, b.is_active DESC, b.id DESC
      `)
      .all(activeLedger.id);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      name: r.name,
      fiscalYear: Number(r.fiscalYear),
      notes: r.notes || '',
      isActive: Boolean(r.isActive),
      createdByUsername: r.createdByUsername || 'system',
      createdAt: normalizeUtcTimestamp(r.createdAt),
      totalIncomeCents: Number(r.totalIncomeCents || 0),
      totalExpenseCents: Number(r.totalExpenseCents || 0),
      netBudgetCents: Number(r.totalIncomeCents || 0) - Number(r.totalExpenseCents || 0),
      lineCount: Number(r.lineCount || 0),
    }));
  }

  function getBudget(budgetId, ledgerId = null) {
    const row = selectBudgetRow(budgetId, ledgerId);
    const resolvedLedgerId = Number(row.ledgerId);
    const accounts = ledger
      .listAccounts(resolvedLedgerId)
      .filter((a) => !a.isSystem && (a.type === 'income' || a.type === 'expense'));

    const lineRows = db
      .prepare(
        'SELECT account_id AS accountId, period_month AS periodMonth, amount_cents AS amountCents FROM budget_lines WHERE budget_id = ?'
      )
      .all(row.id);

    const byAccMonth = new Map();
    for (const lr of lineRows) {
      const aId = Number(lr.accountId);
      if (!byAccMonth.has(aId)) byAccMonth.set(aId, {});
      byAccMonth.get(aId)[Number(lr.periodMonth)] = Number(lr.amountCents);
    }

    const rows = accounts
      .filter((a) => a.isActive !== false || byAccMonth.has(a.id))
      .map((acc) => {
        const directMonths = byAccMonth.get(acc.id) || {};
        const months = {};
        let annualTotalCents = 0;
        for (let m = 1; m <= 12; m += 1) {
          const val = Number(directMonths[m] || 0);
          months[m] = val;
          annualTotalCents += val;
        }
        return {
          accountId: acc.id,
          code: acc.code,
          name: acc.name,
          fullPath: acc.fullPath,
          type: acc.type,
          subtype: acc.subtype,
          depth: acc.depth,
          hasChildren: acc.hasChildren,
          descendantIds: acc.descendantIds,
          isActive: acc.isActive,
          months,
          annualTotalCents,
        };
      });

    return {
      budget: {
        id: Number(row.id),
        ledgerId: resolvedLedgerId,
        name: row.name,
        fiscalYear: Number(row.fiscalYear),
        notes: row.notes || '',
        isActive: Boolean(row.isActive),
        createdByUsername: row.createdByUsername || 'system',
        createdAt: normalizeUtcTimestamp(row.createdAt),
      },
      rows,
    };
  }

  function createBudget(
    { name, fiscalYear, notes = '', copyFromYear = null } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError('Permission "accounts.manage" is required to create budgets.', 403);
    }

    const cleanName = typeof name === 'string' ? name.trim() : '';
    const yr = Number(fiscalYear);
    const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 300) : '';

    if (!cleanName || cleanName.length > 100) {
      throw new LedgerError('Budget name is required (1–100 characters).');
    }
    if (!Number.isInteger(yr) || yr < 1990 || yr > 2099) {
      throw new LedgerError('Fiscal year must be a valid 4-digit year (1990–2099).');
    }

    try {
      const { newId, resolvedLedgerId } = runInTransaction(db, () => {
        const activeLedger = ledger.resolveLedger(ledgerId);
        const info = db
          .prepare(`
            INSERT INTO budgets (
              ledger_id, name, fiscal_year, notes, is_active, created_by_user_id, created_by_username, created_at
            ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
          `)
          .run(
            activeLedger.id,
            cleanName,
            yr,
            cleanNotes,
            actor?.id ?? null,
            actor?.username || 'system',
            utcNowIso()
          );
        const budgetId = Number(info.lastInsertRowid);

        // Optional: seed monthly lines from a prior year's actual posted P&L
        if (copyFromYear !== null && copyFromYear !== undefined && String(copyFromYear).trim() !== '') {
          const srcYear = Number(copyFromYear);
          if (!Number.isInteger(srcYear) || srcYear < 1990 || srcYear > 2099) {
            throw new LedgerError('Copy-from year must be a valid 4-digit year.');
          }
          const srcStart = `${srcYear}-01-01T00:00:00.000Z`;
          const srcEnd = `${srcYear}-12-31T23:59:59.999Z`;
          const actualRows = db
            .prepare(`
              SELECT
                jl.account_id AS accountId,
                a.type AS accountType,
                CAST(strftime('%m', je.entry_date) AS INTEGER) AS periodMonth,
                COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
                COALESCE(SUM(jl.credit_cents), 0) AS creditCents
              FROM journal_lines jl
              JOIN journal_entries je ON je.id = jl.entry_id
              JOIN accounts a ON a.id = jl.account_id
              WHERE je.ledger_id = ?
                AND je.entry_type != 'closing'
                AND je.entry_date >= ?
                AND je.entry_date <= ?
                AND a.type IN ('income', 'expense')
                AND a.is_system = 0
              GROUP BY jl.account_id, periodMonth
            `)
            .all(activeLedger.id, srcStart, srcEnd);

          const insertLine = db.prepare(
            'INSERT OR REPLACE INTO budget_lines (budget_id, account_id, period_month, amount_cents) VALUES (?, ?, ?, ?)'
          );
          for (const ar of actualRows) {
            const debit = Number(ar.debitCents);
            const credit = Number(ar.creditCents);
            const net = ar.accountType === 'income' ? credit - debit : debit - credit;
            if (net !== 0) {
              insertLine.run(budgetId, Number(ar.accountId), Number(ar.periodMonth), net);
            }
          }
        }

        return { newId: budgetId, resolvedLedgerId: activeLedger.id };
      });
      return getBudget(newId, resolvedLedgerId);
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`A budget named "${cleanName}" for ${yr} already exists.`, 409);
      }
      throw err;
    }
  }

  function updateBudget(
    budgetId,
    { name, notes, isActive, lines } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError('Permission "accounts.manage" is required to update budgets.', 403);
    }

    const existing = selectBudgetRow(budgetId, ledgerId);
    const resolvedLedgerId = Number(existing.ledgerId);

    const nextName =
      name !== undefined ? (typeof name === 'string' ? name.trim() : '') : existing.name;
    const nextNotes =
      notes !== undefined
        ? typeof notes === 'string'
          ? notes.trim().slice(0, 300)
          : ''
        : existing.notes;
    const nextActive = isActive !== undefined ? Boolean(isActive) : Boolean(existing.isActive);

    if (!nextName || nextName.length > 100) {
      throw new LedgerError('Budget name is required (1–100 characters).');
    }

    try {
      runInTransaction(db, () => {
        db.prepare(
          'UPDATE budgets SET name = ?, notes = ?, is_active = ? WHERE id = ?'
        ).run(nextName, nextNotes, nextActive ? 1 : 0, existing.id);

        if (Array.isArray(lines)) {
          const validAccountIds = new Set(
            ledger
              .listAccounts(resolvedLedgerId)
              .filter((a) => !a.isSystem && (a.type === 'income' || a.type === 'expense'))
              .map((a) => a.id)
          );

          const upsertStmt = db.prepare(`
            INSERT INTO budget_lines (budget_id, account_id, period_month, amount_cents)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(budget_id, account_id, period_month)
            DO UPDATE SET amount_cents = excluded.amount_cents
          `);
          const deleteStmt = db.prepare(
            'DELETE FROM budget_lines WHERE budget_id = ? AND account_id = ? AND period_month = ?'
          );

          for (const raw of lines) {
            const accId = Number(raw?.accountId);
            const month = Number(raw?.periodMonth);
            if (!validAccountIds.has(accId)) {
              throw new LedgerError(`Budget line references invalid P&L account ID ${accId}.`);
            }
            if (!Number.isInteger(month) || month < 1 || month > 12) {
              throw new LedgerError(`Budget line periodMonth must be between 1 and 12.`);
            }
            const cents =
              raw.amountCents !== undefined && raw.amountCents !== null && raw.amountCents !== ''
                ? Number(raw.amountCents)
                : parseAmountToCents(raw.amount ?? '0');

            if (!Number.isSafeInteger(cents)) {
              throw new LedgerError(`Invalid budget amount for account #${accId}, month ${month}.`);
            }
            if (cents === 0) {
              deleteStmt.run(existing.id, accId, month);
            } else {
              upsertStmt.run(existing.id, accId, month, cents);
            }
          }
        }
      });
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(
          `A budget named "${nextName}" for ${existing.fiscalYear} already exists.`,
          409
        );
      }
      throw err;
    }

    return getBudget(existing.id, resolvedLedgerId);
  }

  function deleteBudget(budgetId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError('Permission "accounts.manage" is required to delete budgets.', 403);
    }
    const existing = selectBudgetRow(budgetId, ledgerId);
    db.prepare('DELETE FROM budgets WHERE id = ?').run(existing.id);
    return { deletedId: Number(existing.id) };
  }

  /* ============================================================================
   * Budget vs. Actual Variance Report (with Hierarchical Sub-Account Roll-ups)
   * ============================================================================ */

  function getBudgetVariance(
    ledgerId = null,
    { budgetId = null, startDate = null, endDate = null, departmentId = null } = {}
  ) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const allBudgets = listBudgets(activeLedger.id);

    let targetBudget = null;
    if (budgetId !== null && budgetId !== undefined && String(budgetId).trim() !== '') {
      targetBudget = selectBudgetRow(budgetId, activeLedger.id);
    } else if (allBudgets.length > 0) {
      targetBudget = selectBudgetRow(allBudgets[0].id, activeLedger.id);
    }

    if (!targetBudget) {
      return {
        reportType: 'budget_variance',
        ledgerId: activeLedger.id,
        ledgerName: activeLedger.name,
        currency: activeLedger.currency,
        budget: null,
        budgets: [],
        startDate: startDate ? startOfDayIso(startDate) : null,
        endDate: endDate ? endOfDayIso(endDate) : null,
        monthsIncluded: [],
        incomeRows: [],
        expenseRows: [],
        totals: {
          budgetRevenueCents: 0,
          actualRevenueCents: 0,
          revenueVarianceCents: 0,
          budgetExpenseCents: 0,
          actualExpenseCents: 0,
          expenseVarianceCents: 0,
          budgetNetIncomeCents: 0,
          actualNetIncomeCents: 0,
          netIncomeVarianceCents: 0,
        },
      };
    }

    const fiscalYear = Number(targetBudget.fiscalYear);
    const startIso =
      startDate && String(startDate).trim()
        ? startOfDayIso(startDate)
        : `${fiscalYear}-01-01T00:00:00.000Z`;
    const endIso =
      endDate && String(endDate).trim()
        ? endOfDayIso(endDate)
        : `${fiscalYear}-12-31T23:59:59.999Z`;

    if (Date.parse(startIso) > Date.parse(endIso)) {
      throw new LedgerError('Start date must be on or before end date.');
    }

    const months = monthsCoveredByRange(startIso, endIso, fiscalYear);

    // Budgeted amounts per account across included months
    const budgetByAcc = new Map();
    if (months.length > 0) {
      const ph = months.map(() => '?').join(', ');
      const bRows = db
        .prepare(`
          SELECT account_id AS accountId, COALESCE(SUM(amount_cents), 0) AS budgetCents
          FROM budget_lines
          WHERE budget_id = ? AND period_month IN (${ph})
          GROUP BY account_id
        `)
        .all(targetBudget.id, ...months);
      for (const r of bRows) {
        budgetByAcc.set(Number(r.accountId), Number(r.budgetCents));
      }
    }

    // Actual posted P&L per account in [startIso, endIso] (excluding closing)
    const where = [
      'je.ledger_id = ?',
      "je.entry_type != 'closing'",
      'je.entry_date >= ?',
      'je.entry_date <= ?',
    ];
    const params = [activeLedger.id, startIso, endIso];
    if (departmentId !== null && departmentId !== undefined && String(departmentId).trim() !== '') {
      const dId = Number(departmentId);
      if (!Number.isInteger(dId) || dId <= 0) {
        throw new LedgerError('Invalid cost center / tag ID.');
      }
      where.push('jl.department_id = ?');
      params.push(dId);
    }

    const aRows = db
      .prepare(`
        SELECT
          jl.account_id AS accountId,
          a.type AS accountType,
          COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
          COALESCE(SUM(jl.credit_cents), 0) AS creditCents
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        JOIN accounts a ON a.id = jl.account_id
        WHERE ${where.join(' AND ')}
          AND a.type IN ('income', 'expense')
        GROUP BY jl.account_id
      `)
      .all(...params);

    const actualByAcc = new Map();
    for (const r of aRows) {
      const debit = Number(r.debitCents);
      const credit = Number(r.creditCents);
      const net = r.accountType === 'income' ? credit - debit : debit - credit;
      actualByAcc.set(Number(r.accountId), net);
    }

    const accounts = ledger
      .listAccounts(activeLedger.id)
      .filter((a) => !a.isSystem && (a.type === 'income' || a.type === 'expense'));

    const incomeRows = [];
    const expenseRows = [];
    let budgetRevenueCents = 0;
    let actualRevenueCents = 0;
    let budgetExpenseCents = 0;
    let actualExpenseCents = 0;

    for (const acc of accounts) {
      const directBudget = budgetByAcc.get(acc.id) || 0;
      const directActual = actualByAcc.get(acc.id) || 0;

      // Subtree rollup for parent rows (never double-counted in grand totals!)
      let rollupBudget = directBudget;
      let rollupActual = directActual;
      if (acc.hasChildren) {
        for (const descId of acc.descendantIds) {
          rollupBudget += budgetByAcc.get(descId) || 0;
          rollupActual += actualByAcc.get(descId) || 0;
        }
      }

      if (rollupBudget === 0 && rollupActual === 0) continue;

      const displayBudget = acc.hasChildren ? rollupBudget : directBudget;
      const displayActual = acc.hasChildren ? rollupActual : directActual;
      // Favorable variance: Income (Actual - Budget >= 0); Expense (Budget - Actual >= 0)
      const varianceCents =
        acc.type === 'income'
          ? displayActual - displayBudget
          : displayBudget - displayActual;
      const variancePercent =
        displayBudget !== 0
          ? Math.round((varianceCents / Math.abs(displayBudget)) * 1000) / 10
          : null;
      const utilizationPercent =
        displayBudget > 0
          ? Math.round((displayActual / displayBudget) * 1000) / 10
          : null;

      const rowObj = {
        accountId: acc.id,
        code: acc.code,
        name: acc.name,
        fullPath: acc.fullPath,
        type: acc.type,
        depth: acc.depth,
        hasChildren: acc.hasChildren,
        budgetCents: displayBudget,
        actualCents: displayActual,
        directBudgetCents: directBudget,
        directActualCents: directActual,
        varianceCents,
        variancePercent,
        utilizationPercent,
        isFavorable: varianceCents >= 0,
      };

      if (acc.type === 'income') {
        incomeRows.push(rowObj);
        budgetRevenueCents += directBudget;
        actualRevenueCents += directActual;
      } else {
        expenseRows.push(rowObj);
        budgetExpenseCents += directBudget;
        actualExpenseCents += directActual;
      }
    }

    const budgetNetIncomeCents = budgetRevenueCents - budgetExpenseCents;
    const actualNetIncomeCents = actualRevenueCents - actualExpenseCents;

    return {
      reportType: 'budget_variance',
      ledgerId: activeLedger.id,
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      budget: {
        id: Number(targetBudget.id),
        name: targetBudget.name,
        fiscalYear,
        notes: targetBudget.notes || '',
      },
      budgets: allBudgets,
      startDate: startIso,
      endDate: endIso,
      monthsIncluded: months,
      incomeRows,
      expenseRows,
      totals: {
        budgetRevenueCents,
        actualRevenueCents,
        revenueVarianceCents: actualRevenueCents - budgetRevenueCents,
        budgetExpenseCents,
        actualExpenseCents,
        expenseVarianceCents: budgetExpenseCents - actualExpenseCents,
        budgetNetIncomeCents,
        actualNetIncomeCents,
        netIncomeVarianceCents: actualNetIncomeCents - budgetNetIncomeCents,
      },
    };
  }

  return {
    listBudgets,
    getBudget,
    createBudget,
    updateBudget,
    deleteBudget,
    getBudgetVariance,
  };
}
