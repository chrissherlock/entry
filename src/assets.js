import { normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError, parseAmountToCents, validateDate } from './ledger.js';
import { actorHasPermission } from './permissions.js';

export const FIXED_ASSET_METHODS = ['straight_line'];
export const FIXED_ASSET_STATUSES = ['active', 'fully_depreciated', 'disposed'];
export const AMORTIZATION_SCHEDULE_TYPES = ['prepaid_expense', 'deferred_revenue'];

function parsePeriodMonth(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return utcNowIso().slice(0, 7);
  }
  const clean = String(raw).trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(clean)) {
    throw new LedgerError('Period month must be in YYYY-MM format (e.g. 2026-03).', 400);
  }
  return clean;
}

function monthEndYmd(periodMonth) {
  const [y, m] = periodMonth.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function parsePositiveCents(value, label) {
  const cents =
    typeof value === 'number' && Number.isInteger(value)
      ? value
      : parseAmountToCents(value);
  if (!Number.isInteger(cents) || cents <= 0) {
    throw new LedgerError(`${label} must be greater than zero.`, 400);
  }
  return cents;
}

function parseNonNegativeCents(value, label) {
  if (value === undefined || value === null || value === '') return 0;
  const cents =
    typeof value === 'number' && Number.isInteger(value)
      ? value
      : parseAmountToCents(value);
  if (!Number.isInteger(cents) || cents < 0) {
    throw new LedgerError(`${label} cannot be negative.`, 400);
  }
  return cents;
}

function formatCentsToDecimal(cents) {
  return (cents / 100).toFixed(2);
}

export function createAssets(db, ledger) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function findAccount(ledgerId, accountId, label) {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError(`Select a valid ${label}.`, 400);
    }
    const acc = db
      .prepare(`
        SELECT id, code, name, type, subtype, is_contra AS isContra,
               cash_flow_bucket AS cashFlowBucket, is_system AS isSystem, is_active AS isActive
        FROM accounts
        WHERE id = ? AND ledger_id = ?
      `)
      .get(id, ledgerId);
    if (!acc || acc.isSystem) {
      throw new LedgerError(`Selected ${label} does not exist in this system.`, 400);
    }
    if (!acc.isActive) {
      throw new LedgerError(`Selected ${label} "${acc.code} ${acc.name}" is archived.`, 400);
    }
    return acc;
  }

  function isCashAccount(acc) {
    return acc.cashFlowBucket === 'cash' || acc.subtype === 'cash_bank';
  }

  /* ---------------- Fixed Assets ---------------- */

  function mapFixedAssetRow(row) {
    const costCents = Number(row.costCents);
    const salvageValueCents = Number(row.salvageValueCents);
    const usefulLifeMonths = Number(row.usefulLifeMonths);
    const isLand = Boolean(row.isLand);
    const accumulatedDepreciationCents = Number(row.accumulatedDepreciationCents);
    const depreciableBaseCents = isLand ? 0 : Math.max(0, costCents - salvageValueCents);
    const remainingDepreciableCents = isLand
      ? 0
      : Math.max(0, depreciableBaseCents - accumulatedDepreciationCents);
    const bookValueCents = Math.max(0, costCents - accumulatedDepreciationCents);
    const monthlyDepreciationCents =
      isLand || usefulLifeMonths <= 0 || depreciableBaseCents <= 0
        ? 0
        : Math.round(depreciableBaseCents / usefulLifeMonths);

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      assetCode: row.assetCode || '',
      name: row.name,
      assetAccountId: Number(row.assetAccountId),
      assetAccountCode: row.assetAccountCode || '',
      assetAccountName: row.assetAccountName || '',
      accumDeprAccountId: row.accumDeprAccountId ? Number(row.accumDeprAccountId) : null,
      accumDeprAccountCode: row.accumDeprAccountCode || '',
      accumDeprAccountName: row.accumDeprAccountName || '',
      deprExpenseAccountId: row.deprExpenseAccountId ? Number(row.deprExpenseAccountId) : null,
      deprExpenseAccountCode: row.deprExpenseAccountCode || '',
      deprExpenseAccountName: row.deprExpenseAccountName || '',
      purchaseDate: row.purchaseDate,
      costCents,
      salvageValueCents,
      usefulLifeMonths,
      method: row.method,
      isLand,
      accumulatedDepreciationCents,
      depreciableBaseCents,
      remainingDepreciableCents,
      bookValueCents,
      monthlyDepreciationCents,
      lastDepreciatedMonth: row.lastDepreciatedMonth || '',
      status: row.status,
      disposalDate: row.disposalDate || null,
      disposalProceedsCents:
        row.disposalProceedsCents !== null && row.disposalProceedsCents !== undefined
          ? Number(row.disposalProceedsCents)
          : null,
      disposalEntryId: row.disposalEntryId ? Number(row.disposalEntryId) : null,
      disposalGainLossCents:
        row.disposalGainLossCents !== null && row.disposalGainLossCents !== undefined
          ? Number(row.disposalGainLossCents)
          : null,
      runCount: Number(row.runCount || 0),
      notes: row.notes || '',
      createdByUsername: row.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(row.createdAt),
    };
  }

  function listFixedAssets(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          fa.id,
          fa.ledger_id AS ledgerId,
          fa.asset_code AS assetCode,
          fa.name,
          fa.asset_account_id AS assetAccountId,
          aa.code AS assetAccountCode,
          aa.name AS assetAccountName,
          fa.accum_depr_account_id AS accumDeprAccountId,
          ad.code AS accumDeprAccountCode,
          ad.name AS accumDeprAccountName,
          fa.depr_expense_account_id AS deprExpenseAccountId,
          de.code AS deprExpenseAccountCode,
          de.name AS deprExpenseAccountName,
          fa.purchase_date AS purchaseDate,
          fa.cost_cents AS costCents,
          fa.salvage_value_cents AS salvageValueCents,
          fa.useful_life_months AS usefulLifeMonths,
          fa.method,
          fa.is_land AS isLand,
          fa.accumulated_depreciation_cents AS accumulatedDepreciationCents,
          fa.last_depreciated_month AS lastDepreciatedMonth,
          fa.status,
          fa.disposal_date AS disposalDate,
          fa.disposal_proceeds_cents AS disposalProceedsCents,
          fa.disposal_entry_id AS disposalEntryId,
          fa.disposal_gain_loss_cents AS disposalGainLossCents,
          fa.notes,
          fa.created_by_username AS createdByUsername,
          fa.created_at AS createdAt,
          (SELECT COUNT(*) FROM fixed_asset_depreciation_runs r WHERE r.asset_id = fa.id) AS runCount
        FROM fixed_assets fa
        JOIN accounts aa ON aa.id = fa.asset_account_id
        LEFT JOIN accounts ad ON ad.id = fa.accum_depr_account_id
        LEFT JOIN accounts de ON de.id = fa.depr_expense_account_id
        WHERE fa.ledger_id = ?
        ORDER BY
          CASE fa.status WHEN 'active' THEN 1 WHEN 'fully_depreciated' THEN 2 ELSE 3 END ASC,
          fa.purchase_date DESC,
          fa.id DESC
      `)
      .all(activeLedger.id);

    const assets = rows.map(mapFixedAssetRow);
    const activeAssets = assets.filter((a) => a.status !== 'disposed');
    const summary = {
      totalAssets: assets.length,
      activeCount: assets.filter((a) => a.status === 'active').length,
      totalCostCents: activeAssets.reduce((s, a) => s + a.costCents, 0),
      totalAccumulatedDepreciationCents: activeAssets.reduce(
        (s, a) => s + a.accumulatedDepreciationCents,
        0
      ),
      totalBookValueCents: activeAssets.reduce((s, a) => s + a.bookValueCents, 0),
    };

    return {
      ledgerId: activeLedger.id,
      summary,
      assets,
    };
  }

  function getFixedAsset(assetId, ledgerId = null) {
    const { assets } = listFixedAssets(ledgerId);
    const id = Number(assetId);
    const found = assets.find((a) => a.id === id);
    if (!found) {
      throw new LedgerError('Fixed asset not found.', 404);
    }
    return found;
  }

  function createFixedAsset(
    {
      assetCode = '',
      name,
      assetAccountId,
      accumDeprAccountId = null,
      deprExpenseAccountId = null,
      purchaseDate,
      cost,
      costCents,
      salvageValue = 0,
      salvageValueCents,
      usefulLifeMonths = 0,
      method = 'straight_line',
      isLand = false,
      notes = '',
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'journal.create') &&
      !actorHasPermission(actor, 'accounts.manage')
    ) {
      throw new LedgerError('Permission required to register fixed assets.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanName) {
      throw new LedgerError('Asset name is required.', 400);
    }

    const cleanCode = String(assetCode || '').trim().slice(0, 40);
    const validPurchaseYmd = validateDate(purchaseDate).slice(0, 10);
    const resolvedCostCents = parsePositiveCents(
      costCents !== undefined ? costCents : cost,
      'Asset cost'
    );

    const cleanMethod = String(method || 'straight_line').trim().toLowerCase();
    if (!FIXED_ASSET_METHODS.includes(cleanMethod)) {
      throw new LedgerError(`Unsupported depreciation method "${cleanMethod}".`, 400);
    }

    const assetAcc = findAccount(activeLedger.id, assetAccountId, 'Asset Account');
    if (assetAcc.type !== 'asset' || isCashAccount(assetAcc)) {
      throw new LedgerError('Asset Account must be a non-cash Asset account (e.g. PP&E / Equipment).', 400);
    }

    const landFlag = Boolean(isLand);
    let resolvedSalvageCents = 0;
    let resolvedLifeMonths = 0;
    let resolvedAccumId = null;
    let resolvedDeprExpId = null;

    if (landFlag) {
      // Land is NEVER depreciated under GAAP
      resolvedSalvageCents = resolvedCostCents;
      resolvedLifeMonths = 0;
      resolvedAccumId = null;
      resolvedDeprExpId = null;
    } else {
      resolvedSalvageCents = parseNonNegativeCents(
        salvageValueCents !== undefined ? salvageValueCents : salvageValue,
        'Salvage value'
      );
      if (resolvedSalvageCents > resolvedCostCents) {
        throw new LedgerError('Salvage value cannot exceed asset cost.', 400);
      }

      resolvedLifeMonths = Number(usefulLifeMonths);
      if (!Number.isInteger(resolvedLifeMonths) || resolvedLifeMonths < 1 || resolvedLifeMonths > 1200) {
        throw new LedgerError('Useful life must be an integer between 1 and 1200 months.', 400);
      }

      const accumAcc = findAccount(
        activeLedger.id,
        accumDeprAccountId,
        'Accumulated Depreciation Account'
      );
      if (accumAcc.type !== 'asset' || isCashAccount(accumAcc)) {
        throw new LedgerError(
          'Accumulated Depreciation Account must be a non-cash Asset (contra-asset) account.',
          400
        );
      }

      const deprExpAcc = findAccount(
        activeLedger.id,
        deprExpenseAccountId,
        'Depreciation Expense Account'
      );
      if (deprExpAcc.type !== 'expense') {
        throw new LedgerError('Depreciation Expense Account must be an Expense account.', 400);
      }

      resolvedAccumId = Number(accumAcc.id);
      resolvedDeprExpId = Number(deprExpAcc.id);
    }

    const nowIso = utcNowIso();
    const initialStatus =
      !landFlag && resolvedSalvageCents === resolvedCostCents ? 'fully_depreciated' : 'active';

    const info = db
      .prepare(`
        INSERT INTO fixed_assets (
          ledger_id, asset_code, name, asset_account_id, accum_depr_account_id,
          depr_expense_account_id, purchase_date, cost_cents, salvage_value_cents,
          useful_life_months, method, is_land, accumulated_depreciation_cents,
          status, notes, created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        cleanCode,
        cleanName,
        Number(assetAcc.id),
        resolvedAccumId,
        resolvedDeprExpId,
        validPurchaseYmd,
        resolvedCostCents,
        resolvedSalvageCents,
        resolvedLifeMonths,
        cleanMethod,
        landFlag ? 1 : 0,
        initialStatus,
        String(notes || '').trim().slice(0, 500),
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        nowIso
      );

    return getFixedAsset(Number(info.lastInsertRowid), activeLedger.id);
  }

  function deleteFixedAsset(assetId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError('Permission "accounts.manage" is required to delete fixed assets.', 403);
    }
    const asset = getFixedAsset(assetId, ledgerId);
    if (asset.runCount > 0 || asset.status === 'disposed') {
      throw new LedgerError(
        'Cannot delete a fixed asset that has depreciation history or has been disposed.',
        409
      );
    }
    db.prepare('DELETE FROM fixed_assets WHERE id = ? AND ledger_id = ?').run(
      asset.id,
      asset.ledgerId
    );
    return { deletedId: asset.id };
  }

  function postMonthlyDepreciation(
    ledgerId = null,
    { periodMonth = null, assetIds = null } = {},
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to post depreciation.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const targetMonth = parsePeriodMonth(periodMonth);
    const entryDate = monthEndYmd(targetMonth);
    const idFilter =
      Array.isArray(assetIds) && assetIds.length > 0 ? new Set(assetIds.map(Number)) : null;

    const { assets } = listFixedAssets(activeLedger.id);
    const posted = [];
    const skipped = [];

    const checkRun = db.prepare(
      'SELECT id FROM fixed_asset_depreciation_runs WHERE asset_id = ? AND period_month = ?'
    );
    const insertRun = db.prepare(`
      INSERT INTO fixed_asset_depreciation_runs (
        asset_id, ledger_id, period_month, entry_date, amount_cents, journal_entry_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const updateAsset = db.prepare(`
      UPDATE fixed_assets
      SET accumulated_depreciation_cents = ?, last_depreciated_month = ?, status = ?
      WHERE id = ? AND ledger_id = ?
    `);

    for (const asset of assets) {
      if (idFilter && !idFilter.has(asset.id)) continue;

      if (asset.isLand) {
        skipped.push({ assetId: asset.id, name: asset.name, reason: 'Land is never depreciated' });
        continue;
      }
      if (asset.status !== 'active') {
        skipped.push({ assetId: asset.id, name: asset.name, reason: `Asset is ${asset.status}` });
        continue;
      }
      if (asset.purchaseDate.slice(0, 7) > targetMonth) {
        skipped.push({ assetId: asset.id, name: asset.name, reason: 'Purchased after target month' });
        continue;
      }
      if (checkRun.get(asset.id, targetMonth)) {
        skipped.push({ assetId: asset.id, name: asset.name, reason: 'Already depreciated for month' });
        continue;
      }

      const remaining = asset.depreciableBaseCents - asset.accumulatedDepreciationCents;
      if (remaining <= 0) {
        updateAsset.run(
          asset.accumulatedDepreciationCents,
          asset.lastDepreciatedMonth,
          'fully_depreciated',
          asset.id,
          activeLedger.id
        );
        skipped.push({ assetId: asset.id, name: asset.name, reason: 'Fully depreciated' });
        continue;
      }

      // Straight-line monthly amount strictly capped at remaining depreciable base
      const rawMonthly = Math.round(asset.depreciableBaseCents / asset.usefulLifeMonths);
      const isFinalScheduledMonth = asset.runCount + 1 >= asset.usefulLifeMonths;
      const amountCents = isFinalScheduledMonth
        ? remaining
        : Math.min(Math.max(1, rawMonthly), remaining);

      const entry = ledger.createJournalEntry(
        {
          entryDate,
          description: `Monthly Depreciation (${targetMonth}): ${asset.name}`,
          entryType: 'adjusting',
          adjustingCategory: 'depreciation',
          lines: [
            {
              accountId: asset.deprExpenseAccountId,
              debit: formatCentsToDecimal(amountCents),
              credit: '0',
              memo: `${asset.name} (${targetMonth})`,
            },
            {
              accountId: asset.accumDeprAccountId,
              debit: '0',
              credit: formatCentsToDecimal(amountCents),
              memo: `${asset.name} (${targetMonth})`,
            },
          ],
        },
        activeLedger.id,
        actor
      );

      const nextAccum = asset.accumulatedDepreciationCents + amountCents;
      const nextStatus = nextAccum >= asset.depreciableBaseCents ? 'fully_depreciated' : 'active';

      insertRun.run(
        asset.id,
        activeLedger.id,
        targetMonth,
        entryDate,
        amountCents,
        entry.id,
        utcNowIso()
      );
      updateAsset.run(nextAccum, targetMonth, nextStatus, asset.id, activeLedger.id);

      posted.push({
        assetId: asset.id,
        name: asset.name,
        periodMonth: targetMonth,
        amountCents,
        journalEntryId: entry.id,
        newAccumulatedDepreciationCents: nextAccum,
        status: nextStatus,
      });
    }

    return {
      periodMonth: targetMonth,
      entryDate,
      postedCount: posted.length,
      totalAmountCents: posted.reduce((s, p) => s + p.amountCents, 0),
      posted,
      skipped,
    };
  }

  function disposeFixedAsset(
    assetId,
    {
      disposalDate,
      proceeds = 0,
      proceedsCents,
      proceedsAccountId = null,
      gainLossAccountId = null,
      notes = '',
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to dispose of fixed assets.', 403);
    }

    const asset = getFixedAsset(assetId, ledgerId);
    if (asset.status === 'disposed') {
      throw new LedgerError('This fixed asset has already been disposed.', 409);
    }

    const validDisposalYmd = validateDate(disposalDate).slice(0, 10);
    if (validDisposalYmd < asset.purchaseDate) {
      throw new LedgerError('Disposal date cannot be earlier than the asset purchase date.', 400);
    }

    const resolvedProceedsCents = parseNonNegativeCents(
      proceedsCents !== undefined ? proceedsCents : proceeds,
      'Disposal proceeds'
    );
    const bookValueCents = asset.costCents - asset.accumulatedDepreciationCents;
    const gainLossCents = resolvedProceedsCents - bookValueCents; // > 0 gain, < 0 loss

    const lines = [];

    if (resolvedProceedsCents > 0) {
      const procAcc = findAccount(asset.ledgerId, proceedsAccountId, 'Proceeds (Cash/Bank) Account');
      if (procAcc.type !== 'asset') {
        throw new LedgerError('Proceeds Account must be an Asset account (e.g. Checking/Cash).', 400);
      }
      lines.push({
        accountId: Number(procAcc.id),
        debit: formatCentsToDecimal(resolvedProceedsCents),
        credit: '0',
        memo: `Disposal proceeds: ${asset.name}`,
      });
    }

    if (asset.accumulatedDepreciationCents > 0) {
      lines.push({
        accountId: asset.accumDeprAccountId,
        debit: formatCentsToDecimal(asset.accumulatedDepreciationCents),
        credit: '0',
        memo: `Clear accumulated depreciation: ${asset.name}`,
      });
    }

    if (gainLossCents < 0) {
      const glAcc = findAccount(asset.ledgerId, gainLossAccountId, 'Loss on Disposal Account');
      if (glAcc.type !== 'expense' && glAcc.type !== 'income') {
        throw new LedgerError('Gain/Loss on Disposal Account must be an Income or Expense account.', 400);
      }
      lines.push({
        accountId: Number(glAcc.id),
        debit: formatCentsToDecimal(-gainLossCents),
        credit: '0',
        memo: `Loss on disposal of ${asset.name}`,
      });
    }

    // Credit original Asset account for full historical cost
    lines.push({
      accountId: asset.assetAccountId,
      debit: '0',
      credit: formatCentsToDecimal(asset.costCents),
      memo: `Remove historical cost: ${asset.name}`,
    });

    if (gainLossCents > 0) {
      const glAcc = findAccount(asset.ledgerId, gainLossAccountId, 'Gain on Disposal Account');
      if (glAcc.type !== 'income' && glAcc.type !== 'expense') {
        throw new LedgerError('Gain/Loss on Disposal Account must be an Income or Expense account.', 400);
      }
      lines.push({
        accountId: Number(glAcc.id),
        debit: '0',
        credit: formatCentsToDecimal(gainLossCents),
        memo: `Gain on disposal of ${asset.name}`,
      });
    }

    const disposalEntry = ledger.createJournalEntry(
      {
        entryDate: validDisposalYmd,
        description: `Asset Disposal: ${asset.name}`,
        entryType: 'standard',
        lines,
      },
      asset.ledgerId,
      actor
    );

    const nextNotes = notes ? `${asset.notes ? `${asset.notes}\n` : ''}${String(notes).trim()}`.slice(0, 500) : asset.notes;
    db.prepare(`
      UPDATE fixed_assets
      SET status = 'disposed',
          disposal_date = ?,
          disposal_proceeds_cents = ?,
          disposal_entry_id = ?,
          disposal_gain_loss_cents = ?,
          notes = ?
      WHERE id = ? AND ledger_id = ?
    `).run(
      validDisposalYmd,
      resolvedProceedsCents,
      disposalEntry.id,
      gainLossCents,
      nextNotes,
      asset.id,
      asset.ledgerId
    );

    return {
      asset: getFixedAsset(asset.id, asset.ledgerId),
      disposalEntry,
      bookValueCents,
      proceedsCents: resolvedProceedsCents,
      gainLossCents,
    };
  }

  /* ---------------- Prepaid & Deferred Amortization Schedules ---------------- */

  function mapScheduleRow(row) {
    const totalAmountCents = Number(row.totalAmountCents);
    const totalMonths = Number(row.totalMonths);
    const recognizedCents = Number(row.recognizedCents);
    const monthsRecognized = Number(row.monthsRecognized);
    const remainingCents = Math.max(0, totalAmountCents - recognizedCents);
    const remainingMonths = Math.max(0, totalMonths - monthsRecognized);
    const monthlyAmountCents = Math.round(totalAmountCents / totalMonths);

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      name: row.name,
      scheduleType: row.scheduleType,
      balanceSheetAccountId: Number(row.balanceSheetAccountId),
      balanceSheetAccountCode: row.bsCode || '',
      balanceSheetAccountName: row.bsName || '',
      incomeStatementAccountId: Number(row.incomeStatementAccountId),
      incomeStatementAccountCode: row.isCode || '',
      incomeStatementAccountName: row.isName || '',
      startDate: row.startDate,
      totalAmountCents,
      totalMonths,
      recognizedCents,
      monthsRecognized,
      remainingCents,
      remainingMonths,
      monthlyAmountCents,
      status: row.status,
      runCount: Number(row.runCount || 0),
      notes: row.notes || '',
      createdByUsername: row.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(row.createdAt),
    };
  }

  function listAmortizationSchedules(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          s.id,
          s.ledger_id AS ledgerId,
          s.name,
          s.schedule_type AS scheduleType,
          s.balance_sheet_account_id AS balanceSheetAccountId,
          bs.code AS bsCode,
          bs.name AS bsName,
          s.income_statement_account_id AS incomeStatementAccountId,
          inc.code AS isCode,
          inc.name AS isName,
          s.start_date AS startDate,
          s.total_amount_cents AS totalAmountCents,
          s.total_months AS totalMonths,
          s.recognized_cents AS recognizedCents,
          s.months_recognized AS monthsRecognized,
          s.status,
          s.notes,
          s.created_by_username AS createdByUsername,
          s.created_at AS createdAt,
          (SELECT COUNT(*) FROM amortization_runs r WHERE r.schedule_id = s.id) AS runCount
        FROM amortization_schedules s
        JOIN accounts bs ON bs.id = s.balance_sheet_account_id
        JOIN accounts inc ON inc.id = s.income_statement_account_id
        WHERE s.ledger_id = ?
        ORDER BY
          CASE s.status WHEN 'active' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END ASC,
          s.start_date DESC,
          s.id DESC
      `)
      .all(activeLedger.id);

    const schedules = rows.map(mapScheduleRow);
    return {
      ledgerId: activeLedger.id,
      schedules,
    };
  }

  function getAmortizationSchedule(scheduleId, ledgerId = null) {
    const { schedules } = listAmortizationSchedules(ledgerId);
    const id = Number(scheduleId);
    const found = schedules.find((s) => s.id === id);
    if (!found) {
      throw new LedgerError('Amortization schedule not found.', 404);
    }
    return found;
  }

  function createAmortizationSchedule(
    {
      name,
      scheduleType,
      balanceSheetAccountId,
      incomeStatementAccountId,
      startDate,
      totalAmount,
      totalAmountCents,
      totalMonths,
      notes = '',
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'journal.create') &&
      !actorHasPermission(actor, 'accounts.manage')
    ) {
      throw new LedgerError('Permission required to create amortization schedules.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanName) {
      throw new LedgerError('Schedule name is required.', 400);
    }

    const cleanType = String(scheduleType || '').trim().toLowerCase();
    if (!AMORTIZATION_SCHEDULE_TYPES.includes(cleanType)) {
      throw new LedgerError(
        `Schedule type must be one of: ${AMORTIZATION_SCHEDULE_TYPES.join(', ')}.`,
        400
      );
    }

    const validStartYmd = validateDate(startDate).slice(0, 10);
    const resolvedTotalCents = parsePositiveCents(
      totalAmountCents !== undefined ? totalAmountCents : totalAmount,
      'Total amount'
    );
    const months = Number(totalMonths);
    if (!Number.isInteger(months) || months < 1 || months > 600) {
      throw new LedgerError('Total months must be an integer between 1 and 600.', 400);
    }

    const bsAcc = findAccount(
      activeLedger.id,
      balanceSheetAccountId,
      cleanType === 'prepaid_expense' ? 'Prepaid Asset Account' : 'Deferred Revenue Account'
    );
    const isAcc = findAccount(
      activeLedger.id,
      incomeStatementAccountId,
      cleanType === 'prepaid_expense' ? 'Expense Account' : 'Revenue Account'
    );

    if (cleanType === 'prepaid_expense') {
      if (bsAcc.type !== 'asset' || isCashAccount(bsAcc)) {
        throw new LedgerError('Prepaid Expense schedules require a non-cash Asset account.', 400);
      }
      if (isAcc.type !== 'expense') {
        throw new LedgerError('Prepaid Expense schedules require an Expense account.', 400);
      }
    } else {
      if (bsAcc.type !== 'liability') {
        throw new LedgerError('Deferred Revenue schedules require a Liability account.', 400);
      }
      if (isAcc.type !== 'income') {
        throw new LedgerError('Deferred Revenue schedules require an Income/Revenue account.', 400);
      }
    }

    const info = db
      .prepare(`
        INSERT INTO amortization_schedules (
          ledger_id, name, schedule_type, balance_sheet_account_id,
          income_statement_account_id, start_date, total_amount_cents,
          total_months, recognized_cents, months_recognized, status,
          notes, created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'active', ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        cleanName,
        cleanType,
        Number(bsAcc.id),
        Number(isAcc.id),
        validStartYmd,
        resolvedTotalCents,
        months,
        String(notes || '').trim().slice(0, 500),
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    return getAmortizationSchedule(Number(info.lastInsertRowid), activeLedger.id);
  }

  function deleteAmortizationSchedule(scheduleId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError(
        'Permission "accounts.manage" is required to delete amortization schedules.',
        403
      );
    }
    const sched = getAmortizationSchedule(scheduleId, ledgerId);
    if (sched.monthsRecognized > 0 || sched.runCount > 0) {
      throw new LedgerError(
        'Cannot delete a schedule that already has posted amortization entries.',
        409
      );
    }
    db.prepare('DELETE FROM amortization_schedules WHERE id = ? AND ledger_id = ?').run(
      sched.id,
      sched.ledgerId
    );
    return { deletedId: sched.id };
  }

  function postMonthlyAmortization(
    ledgerId = null,
    { periodMonth = null, scheduleIds = null } = {},
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to post amortization.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const targetMonth = parsePeriodMonth(periodMonth);
    const entryDate = monthEndYmd(targetMonth);
    const idFilter =
      Array.isArray(scheduleIds) && scheduleIds.length > 0
        ? new Set(scheduleIds.map(Number))
        : null;

    const { schedules } = listAmortizationSchedules(activeLedger.id);
    const posted = [];
    const skipped = [];

    const checkRun = db.prepare(
      'SELECT id FROM amortization_runs WHERE schedule_id = ? AND period_month = ?'
    );
    const insertRun = db.prepare(`
      INSERT INTO amortization_runs (
        schedule_id, ledger_id, period_month, entry_date, amount_cents, journal_entry_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const updateSchedule = db.prepare(`
      UPDATE amortization_schedules
      SET recognized_cents = ?, months_recognized = ?, status = ?
      WHERE id = ? AND ledger_id = ?
    `);

    for (const sched of schedules) {
      if (idFilter && !idFilter.has(sched.id)) continue;

      if (sched.status !== 'active') {
        skipped.push({ scheduleId: sched.id, name: sched.name, reason: `Schedule is ${sched.status}` });
        continue;
      }
      if (sched.startDate.slice(0, 7) > targetMonth) {
        skipped.push({ scheduleId: sched.id, name: sched.name, reason: 'Starts after target month' });
        continue;
      }
      if (checkRun.get(sched.id, targetMonth)) {
        skipped.push({ scheduleId: sched.id, name: sched.name, reason: 'Already posted for month' });
        continue;
      }

      const remaining = sched.totalAmountCents - sched.recognizedCents;
      if (remaining <= 0) {
        updateSchedule.run(
          sched.recognizedCents,
          sched.monthsRecognized,
          'completed',
          sched.id,
          activeLedger.id
        );
        skipped.push({ scheduleId: sched.id, name: sched.name, reason: 'Fully recognized' });
        continue;
      }

      const nextMonthsCount = sched.monthsRecognized + 1;
      const isFinalMonth = nextMonthsCount >= sched.totalMonths;
      const amountCents = isFinalMonth
        ? remaining
        : Math.min(Math.max(1, Math.round(sched.totalAmountCents / sched.totalMonths)), remaining);

      const isPrepaid = sched.scheduleType === 'prepaid_expense';
      const debitAccountId = isPrepaid
        ? sched.incomeStatementAccountId
        : sched.balanceSheetAccountId;
      const creditAccountId = isPrepaid
        ? sched.balanceSheetAccountId
        : sched.incomeStatementAccountId;

      const entry = ledger.createJournalEntry(
        {
          entryDate,
          description: `${isPrepaid ? 'Prepaid Expense Amortization' : 'Deferred Revenue Recognition'} (${targetMonth}): ${sched.name}`,
          entryType: 'adjusting',
          adjustingCategory: isPrepaid ? 'deferred_expense' : 'deferred_revenue',
          lines: [
            {
              accountId: debitAccountId,
              debit: formatCentsToDecimal(amountCents),
              credit: '0',
              memo: `${sched.name} (${nextMonthsCount}/${sched.totalMonths})`,
            },
            {
              accountId: creditAccountId,
              debit: '0',
              credit: formatCentsToDecimal(amountCents),
              memo: `${sched.name} (${nextMonthsCount}/${sched.totalMonths})`,
            },
          ],
        },
        activeLedger.id,
        actor
      );

      const nextRecognized = sched.recognizedCents + amountCents;
      const nextStatus =
        nextRecognized >= sched.totalAmountCents || nextMonthsCount >= sched.totalMonths
          ? 'completed'
          : 'active';

      insertRun.run(
        sched.id,
        activeLedger.id,
        targetMonth,
        entryDate,
        amountCents,
        entry.id,
        utcNowIso()
      );
      updateSchedule.run(nextRecognized, nextMonthsCount, nextStatus, sched.id, activeLedger.id);

      posted.push({
        scheduleId: sched.id,
        name: sched.name,
        scheduleType: sched.scheduleType,
        periodMonth: targetMonth,
        amountCents,
        journalEntryId: entry.id,
        monthsRecognized: nextMonthsCount,
        status: nextStatus,
      });
    }

    return {
      periodMonth: targetMonth,
      entryDate,
      postedCount: posted.length,
      totalAmountCents: posted.reduce((s, p) => s + p.amountCents, 0),
      posted,
      skipped,
    };
  }

  return {
    listFixedAssets,
    getFixedAsset,
    createFixedAsset,
    deleteFixedAsset,
    postMonthlyDepreciation,
    disposeFixedAsset,
    listAmortizationSchedules,
    getAmortizationSchedule,
    createAmortizationSchedule,
    deleteAmortizationSchedule,
    postMonthlyAmortization,
  };
}
