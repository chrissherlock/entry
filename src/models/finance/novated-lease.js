/**
 * Backend service model for Salary-Packaged Novated Leases & Tax Savings.
 * Manages packaging accounts, multi-vehicle leases (including write-off &
 * early-termination settlements), effective-dated deduction schedules,
 * pay-cycle/provider ledger events, live ledger balance lookups for linked
 * residual/pool accounts, and Australian FY/FBT tax & GST savings reports.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';
import {
  calculateLeaseTaxAndGstSavings,
  computePoolReconciliation,
  normalizeIsoDate,
  parseConfirmationReportText,
  resolveActiveSchedulesForDate,
  resolvePeriodWindow,
  round2,
  VALID_COMPONENT_TYPES,
  VALID_EVENT_TYPES,
  VALID_FBT_TREATMENTS,
  VALID_LEASE_STATUSES,
  VALID_PAY_FREQUENCIES,
  VALID_TAX_TYPES,
} from '../../../apps/leasing/novated-lease-engine.js';

import {
  estimateAtoMinimumResidual,
  exGstToIncGstCents,
} from '../../../apps/leasing/ato-residual.js';

export function createNovatedLease(db, ledger) {
  // Ensure mid-term onboarding columns exist on both legacy books.db and isolated apps/leases DB
  try {
    const nlCols = new Set(db.prepare('PRAGMA table_info(novated_leases)').all().map((c) => c.name));
    if (nlCols.size > 0) {
      const additions = [
        ['residual_is_estimated', 'INTEGER NOT NULL DEFAULT 0'],
        ['ato_minimum_residual_bps', 'INTEGER DEFAULT NULL'],
        ['midterm_as_of_date', 'TEXT DEFAULT NULL'],
        ['opening_residual_savings_cents', 'INTEGER NOT NULL DEFAULT 0'],
        ['opening_packaging_pool_cents', 'INTEGER NOT NULL DEFAULT 0'],
        ['opening_journal_entry_id', 'INTEGER DEFAULT NULL'],
        ['latest_payout_quote_cents', 'INTEGER DEFAULT NULL'],
        ['latest_payout_quote_date', 'TEXT DEFAULT NULL'],
      ];
      for (const [col, def] of additions) {
        if (!nlCols.has(col)) db.exec(`ALTER TABLE novated_leases ADD COLUMN ${col} ${def};`);
      }
    }
  } catch {
    // ignore if table not yet created
  }
  function getAccountLiveBalance(ledgerId, accountId) {
    if (!accountId) return null;
    if (typeof ledger?.getAccountLiveBalance === 'function') {
      return ledger.getAccountLiveBalance(ledgerId, accountId);
    }
    if (typeof ledger?.getAccountLedger === 'function') {
      try {
        const reg = ledger.getAccountLedger(Number(accountId), {}, ledgerId);
        if (reg?.account) {
          const bal =
            reg.closingBalanceCents !== undefined
              ? Number(reg.closingBalanceCents) / 100
              : Number(reg.closingBalance ?? 0);
          return {
            id: Number(reg.account.id),
            code: reg.account.code,
            name: reg.account.name,
            type: reg.account.type,
            normalBalance: reg.account.normalBalance,
            balance: round2(bal),
          };
        }
      } catch {
        // fall through
      }
    }
    const acc = db
      .prepare('SELECT id, code, name, type, normal_balance AS normalBalance FROM accounts WHERE id = ? AND ledger_id = ?')
      .get(Number(accountId), Number(ledgerId));
    if (!acc) return null;
    const totals = db
      .prepare(`
        SELECT COALESCE(SUM(jl.debit_cents), 0) AS dr, COALESCE(SUM(jl.credit_cents), 0) AS cr
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.ledger_id = ? AND jl.account_id = ?
      `)
      .get(Number(ledgerId), Number(accountId));
    const cents = acc.normalBalance === 'credit'
      ? Number(totals.cr || 0) - Number(totals.dr || 0)
      : Number(totals.dr || 0) - Number(totals.cr || 0);
    return {
      accountId: Number(acc.id),
      code: acc.code,
      name: acc.name,
      type: acc.type,
      balance: round2(cents / 100),
    };
  }

  function mapAccount(row) {
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      employeeName: row.employeeName,
      employerName: row.employerName || '',
      providerName: row.providerName,
      accountRef: row.accountRef || '',
      payFrequency: row.payFrequency,
      accountAdminFeePretax: Number(row.accountAdminFeePretax || 0),
      notes: row.notes || '',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function mapLease(row, ledgerId) {
    const residualAccount = row.residualAssetAccountId
      ? getAccountLiveBalance(ledgerId, row.residualAssetAccountId)
      : null;
    const poolAccount = row.poolLiabilityAccountId
      ? getAccountLiveBalance(ledgerId, row.poolLiabilityAccountId)
      : null;
    const residualTarget = Number(row.residualValueIncGst || 0);
    const residualSaved = residualAccount ? residualAccount.balance : 0;
    const residualProgressPct =
      residualTarget > 0 ? Math.min(100, round2((residualSaved / residualTarget) * 100)) : 0;

    return {
      id: Number(row.id),
      packagingAccountId: Number(row.packagingAccountId),
      vehicleLabel: row.vehicleLabel,
      financierName: row.financierName || '',
      contractRef: row.contractRef || '',
      status: row.status,
      leaseStartDate: row.leaseStartDate,
      leaseEndDate: row.leaseEndDate,
      terminationDate: row.terminationDate || null,
      fbtBaseCost: Number(row.fbtBaseCost || 0),
      fbtTreatment: row.fbtTreatment,
      statutoryRate: Number(row.statutoryRate ?? 0.2),
      annualEcmTarget: Number(row.annualEcmTarget || 0),
      monthlyLeaseNet: Number(row.monthlyLeaseNet || 0),
      monthlyLeaseGst: Number(row.monthlyLeaseGst || 0),
      residualValueExGst: Number(row.residualValueExGst || 0),
      residualValueIncGst: residualTarget,
      residualIsEstimated: Boolean(row.residualIsEstimated),
      atoMinimumResidualBps:
        row.atoMinimumResidualBps !== null && row.atoMinimumResidualBps !== undefined
          ? Number(row.atoMinimumResidualBps)
          : null,
      midtermAsOfDate: row.midtermAsOfDate || null,
      openingResidualSavings: Number((Number(row.openingResidualSavingsCents || 0) / 100).toFixed(2)),
      openingPackagingPool: Number((Number(row.openingPackagingPoolCents || 0) / 100).toFixed(2)),
      openingJournalEntryId: row.openingJournalEntryId ? Number(row.openingJournalEntryId) : null,
      latestPayoutQuote:
        row.latestPayoutQuoteCents !== null && row.latestPayoutQuoteCents !== undefined
          ? Number((Number(row.latestPayoutQuoteCents) / 100).toFixed(2))
          : null,
      latestPayoutQuoteDate: row.latestPayoutQuoteDate || null,
      residualAssetAccountId: row.residualAssetAccountId ? Number(row.residualAssetAccountId) : null,
      poolLiabilityAccountId: row.poolLiabilityAccountId ? Number(row.poolLiabilityAccountId) : null,
      residualAccount,
      poolAccount,
      residualProgressPct,
      settlementInsurerPayout:
        row.settlementInsurerPayout !== null && row.settlementInsurerPayout !== undefined
          ? Number(row.settlementInsurerPayout)
          : null,
      settlementContractPayout:
        row.settlementContractPayout !== null && row.settlementContractPayout !== undefined
          ? Number(row.settlementContractPayout)
          : null,
      settlementPoolRefund:
        row.settlementPoolRefund !== null && row.settlementPoolRefund !== undefined
          ? Number(row.settlementPoolRefund)
          : null,
      settlementNotes: row.settlementNotes || '',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function mapSchedule(row) {
    return {
      id: Number(row.id),
      packagingAccountId: Number(row.packagingAccountId),
      novatedLeaseId: row.novatedLeaseId ? Number(row.novatedLeaseId) : null,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo || null,
      componentType: row.componentType,
      taxType: row.taxType,
      amountPerPay: Number(row.amountPerPay || 0),
    };
  }

  function mapEvent(row) {
    return {
      id: Number(row.id),
      packagingAccountId: Number(row.packagingAccountId),
      novatedLeaseId: row.novatedLeaseId ? Number(row.novatedLeaseId) : null,
      journalEntryId: row.journalEntryId ? Number(row.journalEntryId) : null,
      eventDate: row.eventDate,
      eventType: row.eventType,
      preTaxAmount: Number(row.preTaxAmount || 0),
      postTaxAmount: Number(row.postTaxAmount || 0),
      gstCreditAmount: Number(row.gstCreditAmount || 0),
      memo: row.memo || '',
      createdAt: row.createdAt,
    };
  }

  function listLeases(packagingAccountId, ledgerId) {
    return db
      .prepare(`
        SELECT
          id, packaging_account_id AS packagingAccountId, vehicle_label AS vehicleLabel,
          financier_name AS financierName, contract_ref AS contractRef, status,
          lease_start_date AS leaseStartDate, lease_end_date AS leaseEndDate,
          termination_date AS terminationDate, fbt_base_cost AS fbtBaseCost,
          fbt_treatment AS fbtTreatment, statutory_rate AS statutoryRate,
          annual_ecm_target AS annualEcmTarget, monthly_lease_net AS monthlyLeaseNet,
          monthly_lease_gst AS monthlyLeaseGst, residual_value_ex_gst AS residualValueExGst,
          residual_value_inc_gst AS residualValueIncGst,
          residual_is_estimated AS residualIsEstimated,
          ato_minimum_residual_bps AS atoMinimumResidualBps,
          midterm_as_of_date AS midtermAsOfDate,
          opening_residual_savings_cents AS openingResidualSavingsCents,
          opening_packaging_pool_cents AS openingPackagingPoolCents,
          opening_journal_entry_id AS openingJournalEntryId,
          latest_payout_quote_cents AS latestPayoutQuoteCents,
          latest_payout_quote_date AS latestPayoutQuoteDate,
          residual_asset_account_id AS residualAssetAccountId,
          pool_liability_account_id AS poolLiabilityAccountId,
          settlement_insurer_payout AS settlementInsurerPayout,
          settlement_contract_payout AS settlementContractPayout,
          settlement_pool_refund AS settlementPoolRefund,
          settlement_notes AS settlementNotes,
          created_at AS createdAt, updated_at AS updatedAt
        FROM novated_leases
        WHERE packaging_account_id = ?
        ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'terminating' THEN 1 WHEN 'quoted' THEN 2 ELSE 3 END, id ASC
      `)
      .all(Number(packagingAccountId))
      .map((r) => mapLease(r, ledgerId));
  }

  function listSchedules(packagingAccountId) {
    return db
      .prepare(`
        SELECT
          id, packaging_account_id AS packagingAccountId, novated_lease_id AS novatedLeaseId,
          effective_from AS effectiveFrom, effective_to AS effectiveTo,
          component_type AS componentType, tax_type AS taxType, amount_per_pay AS amountPerPay
        FROM lease_deduction_schedules
        WHERE packaging_account_id = ?
        ORDER BY effective_from DESC, id ASC
      `)
      .all(Number(packagingAccountId))
      .map(mapSchedule);
  }

  function listEvents(packagingAccountId) {
    return db
      .prepare(`
        SELECT
          id, packaging_account_id AS packagingAccountId, novated_lease_id AS novatedLeaseId,
          journal_entry_id AS journalEntryId, event_date AS eventDate, event_type AS eventType,
          pre_tax_amount AS preTaxAmount, post_tax_amount AS postTaxAmount,
          gst_credit_amount AS gstCreditAmount, memo, created_at AS createdAt
        FROM lease_ledger_events
        WHERE packaging_account_id = ?
        ORDER BY event_date DESC, id DESC
      `)
      .all(Number(packagingAccountId))
      .map(mapEvent);
  }

  function hydrateAccount(row, asOfDate = null) {
    const account = mapAccount(row);
    const leases = listLeases(account.id, account.ledgerId);
    const schedules = listSchedules(account.id);
    const events = listEvents(account.id);
    const activeDeductions = resolveActiveSchedulesForDate({
      schedules,
      leases,
      payFrequency: account.payFrequency,
      asOfDate: asOfDate || new Date().toISOString().slice(0, 10),
    });
    const poolReconciliation = computePoolReconciliation({ events });

    return {
      ...account,
      leases,
      schedules,
      events,
      activeDeductions,
      poolReconciliation,
    };
  }

  function getPackagingAccount(ledgerId, accountId, asOfDate = null) {
    const row = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, employee_name AS employeeName,
          employer_name AS employerName, provider_name AS providerName,
          account_ref AS accountRef, pay_frequency AS payFrequency,
          account_admin_fee_pretax AS accountAdminFeePretax, notes,
          created_at AS createdAt, updated_at AS updatedAt
        FROM packaging_accounts
        WHERE id = ? AND ledger_id = ?
      `)
      .get(Number(accountId), Number(ledgerId));
    if (!row) {
      throw new LedgerError(`Packaging account #${accountId} was not found.`, 404);
    }
    return hydrateAccount(row, asOfDate);
  }

  function listPackagingAccounts(ledgerId, asOfDate = null) {
    const resolved = ledger.resolveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, employee_name AS employeeName,
          employer_name AS employerName, provider_name AS providerName,
          account_ref AS accountRef, pay_frequency AS payFrequency,
          account_admin_fee_pretax AS accountAdminFeePretax, notes,
          created_at AS createdAt, updated_at AS updatedAt
        FROM packaging_accounts
        WHERE ledger_id = ?
        ORDER BY id ASC
      `)
      .all(resolved.id);
    return rows.map((r) => hydrateAccount(r, asOfDate));
  }

  function createPackagingAccount(ledgerId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const employeeName = String(body.employeeName || '').trim();
    const providerName = String(body.providerName || '').trim();
    if (!employeeName) throw new LedgerError('Employee name is required.', 400);
    if (!providerName) throw new LedgerError('Provider name (e.g. SmartSalary, Maxxia) is required.', 400);
    const payFrequency = String(body.payFrequency || 'fortnightly').toLowerCase();
    if (!VALID_PAY_FREQUENCIES.has(payFrequency)) {
      throw new LedgerError('Pay frequency must be weekly, fortnightly, or monthly.', 400);
    }
    const now = utcNowIso();
    const info = db
      .prepare(`
        INSERT INTO packaging_accounts (
          ledger_id, employee_name, employer_name, provider_name, account_ref,
          pay_frequency, account_admin_fee_pretax, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        resolved.id,
        employeeName.slice(0, 120),
        String(body.employerName || '').trim().slice(0, 120),
        providerName.slice(0, 120),
        String(body.accountRef || '').trim().slice(0, 80),
        payFrequency,
        round2(Number(body.accountAdminFeePretax || 0)),
        String(body.notes || '').trim().slice(0, 500),
        now,
        now
      );
    return getPackagingAccount(resolved.id, Number(info.lastInsertRowid));
  }

  function deletePackagingAccount(ledgerId, accountId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const existing = getPackagingAccount(resolved.id, accountId);
    db.prepare('DELETE FROM packaging_accounts WHERE id = ? AND ledger_id = ?').run(
      existing.id,
      resolved.id
    );
    return { deletedId: existing.id, employeeName: existing.employeeName };
  }

  function createLease(ledgerId, packagingAccountId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const vehicleLabel = String(body.vehicleLabel || '').trim();
    if (!vehicleLabel) throw new LedgerError('Vehicle label is required.', 400);

    const status = String(body.status || 'active').toLowerCase();
    if (!VALID_LEASE_STATUSES.has(status)) {
      throw new LedgerError('Invalid lease status.', 400);
    }
    const leaseStartDate = normalizeIsoDate(body.leaseStartDate);
    const leaseEndDate = normalizeIsoDate(body.leaseEndDate);
    if (!leaseStartDate || !leaseEndDate || leaseStartDate > leaseEndDate) {
      throw new LedgerError('Valid leaseStartDate and leaseEndDate (YYYY-MM-DD) are required.', 400);
    }
    const terminationDate = body.terminationDate ? normalizeIsoDate(body.terminationDate) : null;
    const fbtTreatment = String(body.fbtTreatment || 'statutory_fraction').toLowerCase();
    if (!VALID_FBT_TREATMENTS.has(fbtTreatment)) {
      throw new LedgerError('Invalid FBT treatment.', 400);
    }

    const fbtBaseCost = round2(Number(body.fbtBaseCost || 0));
    const statutoryRate =
      body.statutoryRate !== undefined && body.statutoryRate !== ''
        ? Number(body.statutoryRate)
        : fbtTreatment === 'ev_exempt'
          ? 0.0
          : 0.2;
    const annualEcmTarget =
      body.annualEcmTarget !== undefined && body.annualEcmTarget !== ''
        ? round2(Number(body.annualEcmTarget))
        : fbtTreatment === 'ev_exempt'
          ? 0
          : round2(fbtBaseCost * statutoryRate);
    const residualEx = round2(Number(body.residualValueExGst || 0));
    const residualInc =
      body.residualValueIncGst !== undefined && body.residualValueIncGst !== ''
        ? round2(Number(body.residualValueIncGst))
        : Number((exGstToIncGstCents(Math.round(residualEx * 100)) / 100).toFixed(2));
    const residualIsEstimated = body.residualIsEstimated ? 1 : 0;
    const atoMinimumResidualBps =
      body.atoMinimumResidualBps !== undefined && body.atoMinimumResidualBps !== null && body.atoMinimumResidualBps !== ''
        ? Math.round(Number(body.atoMinimumResidualBps))
        : null;
    const midtermAsOfDate = body.midtermAsOfDate ? normalizeIsoDate(body.midtermAsOfDate) : null;
    const openingResCents = Math.max(0, Math.round(Number(body.openingResidualSavings || 0) * 100));
    const openingPoolCents = Math.max(0, Math.round(Number(body.openingPackagingPool || 0) * 100));
    const latestQuoteCents =
      body.latestPayoutQuote !== undefined && body.latestPayoutQuote !== null && body.latestPayoutQuote !== ''
        ? Math.max(0, Math.round(Number(body.latestPayoutQuote) * 100))
        : null;
    const latestQuoteDate = body.latestPayoutQuoteDate ? normalizeIsoDate(body.latestPayoutQuoteDate) : null;
    const resAccId = body.residualAssetAccountId ? Number(body.residualAssetAccountId) : null;
    const poolAccId = body.poolLiabilityAccountId ? Number(body.poolLiabilityAccountId) : null;

    let openingJournalEntryId = null;
    if (body.postOpeningBalancesToBooks && (openingResCents > 0 || openingPoolCents > 0)) {
      const openingLines = [];
      let totalDrCents = 0;
      if (openingResCents > 0 && resAccId) {
        openingLines.push({ accountId: resAccId, debit: (openingResCents / 100).toFixed(2), credit: '0' });
        totalDrCents += openingResCents;
      }
      if (openingPoolCents > 0 && poolAccId) {
        openingLines.push({ accountId: poolAccId, debit: (openingPoolCents / 100).toFixed(2), credit: '0' });
        totalDrCents += openingPoolCents;
      }
      if (totalDrCents > 0 && ledger && typeof ledger.createJournalEntry === 'function') {
        const accountsList = ledger.listAccounts(resolved.id).filter((a) => !a.isArchived);
        const equityAcc =
          accountsList.find((a) => a.type === 'equity' && /opening|retained|equity/i.test(a.name)) ||
          accountsList.find((a) => a.type === 'equity');
        if (equityAcc) {
          openingLines.push({ accountId: equityAcc.id, debit: '0', credit: (totalDrCents / 100).toFixed(2) });
          const je = ledger.createJournalEntry(
            {
              entryDate: midtermAsOfDate || utcNowIso().slice(0, 10),
              description: `Mid-term novated lease opening balances — ${vehicleLabel.slice(0, 80)}`,
              entryType: 'opening',
              lines: openingLines,
            },
            resolved.id
          );
          openingJournalEntryId = Number(je.id);
        }
      }
    }

    const now = utcNowIso();
    const info = db
      .prepare(`
        INSERT INTO novated_leases (
          packaging_account_id, vehicle_label, financier_name, contract_ref, status,
          lease_start_date, lease_end_date, termination_date,
          fbt_base_cost, fbt_treatment, statutory_rate, annual_ecm_target,
          monthly_lease_net, monthly_lease_gst, residual_value_ex_gst, residual_value_inc_gst,
          residual_is_estimated, ato_minimum_residual_bps, midterm_as_of_date,
          opening_residual_savings_cents, opening_packaging_pool_cents, opening_journal_entry_id,
          latest_payout_quote_cents, latest_payout_quote_date,
          residual_asset_account_id, pool_liability_account_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        pkg.id,
        vehicleLabel.slice(0, 120),
        String(body.financierName || '').trim().slice(0, 120),
        String(body.contractRef || '').trim().slice(0, 80),
        status,
        leaseStartDate,
        leaseEndDate,
        terminationDate,
        fbtBaseCost,
        fbtTreatment,
        statutoryRate,
        annualEcmTarget,
        round2(Number(body.monthlyLeaseNet || 0)),
        round2(Number(body.monthlyLeaseGst || 0)),
        residualEx,
        residualInc,
        residualIsEstimated,
        atoMinimumResidualBps,
        midtermAsOfDate,
        openingResCents,
        openingPoolCents,
        openingJournalEntryId,
        latestQuoteCents,
        latestQuoteDate,
        resAccId,
        poolAccId,
        now,
        now
      );

    return {
      leaseId: Number(info.lastInsertRowid),
      openingJournalEntryId,
      account: getPackagingAccount(resolved.id, pkg.id),
    };
  }

  function updateLease(ledgerId, packagingAccountId, leaseId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const existing = pkg.leases.find((l) => l.id === Number(leaseId));
    if (!existing) throw new LedgerError(`Novated lease #${leaseId} not found.`, 404);

    const status = body.status !== undefined ? String(body.status).toLowerCase() : existing.status;
    if (!VALID_LEASE_STATUSES.has(status)) {
      throw new LedgerError('Invalid lease status.', 400);
    }
    const terminationDate =
      body.terminationDate !== undefined
        ? body.terminationDate
          ? normalizeIsoDate(body.terminationDate)
          : null
        : existing.terminationDate;

    const leaseStartDate =
      body.leaseStartDate !== undefined
        ? normalizeIsoDate(body.leaseStartDate) || existing.leaseStartDate
        : existing.leaseStartDate;
    const leaseEndDate =
      body.leaseEndDate !== undefined
        ? normalizeIsoDate(body.leaseEndDate) || existing.leaseEndDate
        : existing.leaseEndDate;
    const fbtBaseCost = round2(Number(body.fbtBaseCost ?? existing.fbtBaseCost));
    const fbtTreatment =
      body.fbtTreatment !== undefined && VALID_FBT_TREATMENTS.has(String(body.fbtTreatment).toLowerCase())
        ? String(body.fbtTreatment).toLowerCase()
        : existing.fbtTreatment;
    const statutoryRate =
      body.statutoryRate !== undefined
        ? Number(body.statutoryRate)
        : fbtTreatment === 'ev_exempt'
          ? 0
          : existing.statutoryRate || 0.2;
    const annualEcmTarget =
      body.annualEcmTarget !== undefined
        ? round2(Number(body.annualEcmTarget))
        : round2(fbtBaseCost * statutoryRate);

    const nextValues = {
      vehicleLabel: String(body.vehicleLabel ?? existing.vehicleLabel).trim(),
      financierName: String(body.financierName ?? existing.financierName).trim(),
      contractRef: String(body.contractRef ?? existing.contractRef).trim(),
      status,
      leaseStartDate,
      leaseEndDate,
      terminationDate,
      fbtBaseCost,
      fbtTreatment,
      statutoryRate,
      annualEcmTarget,
      monthlyLeaseNet: round2(Number(body.monthlyLeaseNet ?? existing.monthlyLeaseNet)),
      monthlyLeaseGst: round2(Number(body.monthlyLeaseGst ?? existing.monthlyLeaseGst)),
      residualValueExGst: round2(Number(body.residualValueExGst ?? existing.residualValueExGst)),
      residualValueIncGst: round2(Number(body.residualValueIncGst ?? existing.residualValueIncGst)),
      residualIsEstimated:
        body.residualIsEstimated !== undefined ? Boolean(body.residualIsEstimated) : Boolean(existing.residualIsEstimated),
      atoMinimumResidualBps:
        body.atoMinimumResidualBps !== undefined
          ? body.atoMinimumResidualBps === null || body.atoMinimumResidualBps === ''
            ? null
            : Math.round(Number(body.atoMinimumResidualBps))
          : existing.atoMinimumResidualBps,
      midtermAsOfDate:
        body.midtermAsOfDate !== undefined
          ? body.midtermAsOfDate
            ? normalizeIsoDate(body.midtermAsOfDate)
            : null
          : existing.midtermAsOfDate,
      openingResidualSavings:
        body.openingResidualSavings !== undefined
          ? round2(Math.max(0, Number(body.openingResidualSavings || 0)))
          : Number(existing.openingResidualSavings || 0),
      openingPackagingPool:
        body.openingPackagingPool !== undefined
          ? round2(Math.max(0, Number(body.openingPackagingPool || 0)))
          : Number(existing.openingPackagingPool || 0),
      latestPayoutQuote:
        body.latestPayoutQuote !== undefined
          ? body.latestPayoutQuote === null || body.latestPayoutQuote === ''
            ? null
            : round2(Math.max(0, Number(body.latestPayoutQuote)))
          : existing.latestPayoutQuote,
      latestPayoutQuoteDate:
        body.latestPayoutQuoteDate !== undefined
          ? body.latestPayoutQuoteDate
            ? normalizeIsoDate(body.latestPayoutQuoteDate)
            : null
          : existing.latestPayoutQuoteDate,
      residualAssetAccountId:
        body.residualAssetAccountId !== undefined
          ? body.residualAssetAccountId
            ? Number(body.residualAssetAccountId)
            : null
          : existing.residualAssetAccountId,
      poolLiabilityAccountId:
        body.poolLiabilityAccountId !== undefined
          ? body.poolLiabilityAccountId
            ? Number(body.poolLiabilityAccountId)
            : null
          : existing.poolLiabilityAccountId,
    };

    let nextOpeningJournalEntryId = existing.openingJournalEntryId || null;
    const openResCents = Math.round(nextValues.openingResidualSavings * 100);
    const openPoolCents = Math.round(nextValues.openingPackagingPool * 100);
    if (body.postOpeningBalancesToBooks && (openResCents > 0 || openPoolCents > 0)) {
      if (nextOpeningJournalEntryId && ledger && typeof ledger.voidJournalEntry === 'function') {
        try {
          ledger.voidJournalEntry(
            nextOpeningJournalEntryId,
            'Superseded by updated mid-term opening balances',
            resolved.id
          );
        } catch {
          // ignore if already voided
        }
      }
      const openingLines = [];
      let totalDrCents = 0;
      if (openResCents > 0 && nextValues.residualAssetAccountId) {
        openingLines.push({ accountId: nextValues.residualAssetAccountId, debit: (openResCents / 100).toFixed(2), credit: '0' });
        totalDrCents += openResCents;
      }
      if (openPoolCents > 0 && nextValues.poolLiabilityAccountId) {
        openingLines.push({ accountId: nextValues.poolLiabilityAccountId, debit: (openPoolCents / 100).toFixed(2), credit: '0' });
        totalDrCents += openPoolCents;
      }
      if (totalDrCents > 0 && ledger && typeof ledger.createJournalEntry === 'function') {
        const accountsList = ledger.listAccounts(resolved.id).filter((a) => !a.isArchived);
        const equityAcc =
          accountsList.find((a) => a.type === 'equity' && /opening|retained|equity/i.test(a.name)) ||
          accountsList.find((a) => a.type === 'equity');
        if (equityAcc) {
          openingLines.push({ accountId: equityAcc.id, debit: '0', credit: (totalDrCents / 100).toFixed(2) });
          const je = ledger.createJournalEntry(
            {
              entryDate: nextValues.midtermAsOfDate || utcNowIso().slice(0, 10),
              description: `Mid-term novated lease opening balances — ${nextValues.vehicleLabel.slice(0, 80)}`,
              entryType: 'opening',
              lines: openingLines,
            },
            resolved.id
          );
          nextOpeningJournalEntryId = Number(je.id);
        }
      }
    }

    const changes = {};
    for (const [key, nextVal] of Object.entries(nextValues)) {
      const prevVal = existing[key] ?? null;
      const normNext = nextVal ?? null;
      if (prevVal !== normNext) {
        changes[key] = { from: prevVal, to: normNext };
      }
    }

    db.prepare(`
      UPDATE novated_leases
      SET vehicle_label = ?, financier_name = ?, contract_ref = ?, status = ?,
          lease_start_date = ?, lease_end_date = ?, termination_date = ?,
          fbt_base_cost = ?, fbt_treatment = ?, statutory_rate = ?, annual_ecm_target = ?,
          monthly_lease_net = ?, monthly_lease_gst = ?,
          residual_value_ex_gst = ?, residual_value_inc_gst = ?,
          residual_is_estimated = ?, ato_minimum_residual_bps = ?, midterm_as_of_date = ?,
          opening_residual_savings_cents = ?, opening_packaging_pool_cents = ?, opening_journal_entry_id = ?,
          latest_payout_quote_cents = ?, latest_payout_quote_date = ?,
          residual_asset_account_id = ?, pool_liability_account_id = ?, updated_at = ?
      WHERE id = ? AND packaging_account_id = ?
    `).run(
      nextValues.vehicleLabel,
      nextValues.financierName,
      nextValues.contractRef,
      nextValues.status,
      nextValues.leaseStartDate,
      nextValues.leaseEndDate,
      nextValues.terminationDate,
      nextValues.fbtBaseCost,
      nextValues.fbtTreatment,
      nextValues.statutoryRate,
      nextValues.annualEcmTarget,
      nextValues.monthlyLeaseNet,
      nextValues.monthlyLeaseGst,
      nextValues.residualValueExGst,
      nextValues.residualValueIncGst,
      nextValues.residualIsEstimated ? 1 : 0,
      nextValues.atoMinimumResidualBps,
      nextValues.midtermAsOfDate,
      openResCents,
      openPoolCents,
      nextOpeningJournalEntryId,
      nextValues.latestPayoutQuote !== null ? Math.round(nextValues.latestPayoutQuote * 100) : null,
      nextValues.latestPayoutQuoteDate,
      nextValues.residualAssetAccountId,
      nextValues.poolLiabilityAccountId,
      utcNowIso(),
      existing.id,
      pkg.id
    );

    const updatedAccount = getPackagingAccount(resolved.id, pkg.id);
    const updatedLease = updatedAccount.leases.find((l) => l.id === existing.id) || null;
    return { account: updatedAccount, lease: updatedLease, changes };
  }

  function recordTerminationSettlement(ledgerId, packagingAccountId, leaseId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const existing = pkg.leases.find((l) => l.id === Number(leaseId));
    if (!existing) throw new LedgerError(`Novated lease #${leaseId} not found.`, 404);

    const status = String(body.status || 'written_off').toLowerCase();
    if (status !== 'written_off' && status !== 'closed') {
      throw new LedgerError('Settlement status must be written_off or closed.', 400);
    }
    const terminationDate = normalizeIsoDate(body.terminationDate);
    if (!terminationDate) {
      throw new LedgerError('Valid terminationDate (YYYY-MM-DD) is required.', 400);
    }

    const insurerPayout = round2(Number(body.insurerPayout || 0));
    const contractPayout = round2(Number(body.contractPayout || 0));
    const poolRefund = round2(Number(body.poolRefund || 0));
    const notes = String(body.notes || '').trim().slice(0, 500);

    runInTransaction(db, () => {
      db.prepare(`
        UPDATE novated_leases
        SET status = ?, termination_date = ?,
            settlement_insurer_payout = ?, settlement_contract_payout = ?,
            settlement_pool_refund = ?, settlement_notes = ?, updated_at = ?
        WHERE id = ? AND packaging_account_id = ?
      `).run(
        status,
        terminationDate,
        insurerPayout,
        contractPayout,
        poolRefund,
        notes,
        utcNowIso(),
        existing.id,
        pkg.id
      );

      // Automatically cap any open-ended deduction schedules for this vehicle at terminationDate
      db.prepare(`
        UPDATE lease_deduction_schedules
        SET effective_to = ?
        WHERE packaging_account_id = ? AND novated_lease_id = ?
          AND (effective_to IS NULL OR effective_to = '' OR effective_to > ?)
      `).run(terminationDate, pkg.id, existing.id, terminationDate);

      // Record settlement ledger event for pool & savings traceability
      const netSurplusOrShortfall = round2(insurerPayout + poolRefund - contractPayout);
      db.prepare(`
        INSERT INTO lease_ledger_events (
          packaging_account_id, novated_lease_id, event_date, event_type,
          pre_tax_amount, post_tax_amount, gst_credit_amount, memo, created_at
        ) VALUES (?, ?, ?, 'write_off_settlement', 0, ?, 0, ?, ?)
      `).run(
        pkg.id,
        existing.id,
        terminationDate,
        netSurplusOrShortfall,
        notes ||
          `${status === 'written_off' ? 'Write-off' : 'Early termination'} settlement: insurer $${insurerPayout.toFixed(2)}, payout $${contractPayout.toFixed(2)}, pool refund $${poolRefund.toFixed(2)}`,
        utcNowIso()
      );
    });

    return {
      settlement: {
        leaseId: existing.id,
        status,
        terminationDate,
        insurerPayout,
        contractPayout,
        poolRefund,
        netShortfallOrSurplus: round2(insurerPayout + poolRefund - contractPayout),
      },
      account: getPackagingAccount(resolved.id, pkg.id),
    };
  }

  function deleteLease(ledgerId, packagingAccountId, leaseId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const info = db
      .prepare('DELETE FROM novated_leases WHERE id = ? AND packaging_account_id = ?')
      .run(Number(leaseId), pkg.id);
    if (!info.changes) throw new LedgerError(`Novated lease #${leaseId} not found.`, 404);
    return { deletedId: Number(leaseId), account: getPackagingAccount(resolved.id, pkg.id) };
  }

  function addScheduleItem(ledgerId, packagingAccountId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const items = Array.isArray(body.items) ? body.items : [body];
    if (items.length === 0) throw new LedgerError('At least one schedule item is required.', 400);

    const ins = db.prepare(`
      INSERT INTO lease_deduction_schedules (
        packaging_account_id, novated_lease_id, effective_from, effective_to,
        component_type, tax_type, amount_per_pay
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const createdItems = [];
    runInTransaction(db, () => {
      for (const item of items) {
        const effectiveFrom = normalizeIsoDate(item.effectiveFrom || body.effectiveFrom);
        if (!effectiveFrom) throw new LedgerError('effectiveFrom (YYYY-MM-DD) is required.', 400);
        const rawTo = item.effectiveTo ?? body.effectiveTo ?? null;
        const effectiveTo = rawTo ? normalizeIsoDate(rawTo) : null;
        if (rawTo && !effectiveTo) {
          throw new LedgerError('effectiveTo must be a valid YYYY-MM-DD date.', 400);
        }
        if (effectiveTo && effectiveTo < effectiveFrom) {
          throw new LedgerError('effectiveTo must be on or after effectiveFrom.', 400);
        }
        const componentType = String(item.componentType || 'other').toLowerCase();
        if (!VALID_COMPONENT_TYPES.has(componentType)) {
          throw new LedgerError(`Invalid componentType "${componentType}".`, 400);
        }
        const taxType = String(item.taxType || 'pre_tax').toLowerCase();
        if (!VALID_TAX_TYPES.has(taxType)) {
          throw new LedgerError('taxType must be pre_tax or post_tax.', 400);
        }
        const rawAmt = item.amountPerPay;
        const amountPerPay =
          rawAmt === '' || rawAmt === null || rawAmt === undefined ? NaN : round2(Number(rawAmt));
        if (!Number.isFinite(amountPerPay) || amountPerPay <= 0) {
          throw new LedgerError('Amount / Pay must be greater than $0.00.', 400);
        }
        const leaseId = item.novatedLeaseId ?? body.novatedLeaseId ?? null;
        const cleanLeaseId = leaseId ? Number(leaseId) : null;
        const info = ins.run(
          pkg.id,
          cleanLeaseId,
          effectiveFrom,
          effectiveTo,
          componentType,
          taxType,
          amountPerPay
        );
        createdItems.push({
          id: Number(info.lastInsertRowid),
          packagingAccountId: pkg.id,
          vehicleId: cleanLeaseId,
          component: componentType,
          taxType,
          amountCents: Math.round(amountPerPay * 100),
          amountPerPay,
          effectiveFrom,
          effectiveTo,
        });
      }
    });

    return {
      createdItems,
      schedule: createdItems[0] || null,
      account: getPackagingAccount(resolved.id, pkg.id),
    };
  }

  function updateScheduleItem(ledgerId, packagingAccountId, scheduleId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const id = Number(scheduleId);
    const existing = db
      .prepare(
        `SELECT id, packaging_account_id AS packagingAccountId, novated_lease_id AS novatedLeaseId,
                effective_from AS effectiveFrom, effective_to AS effectiveTo,
                component_type AS componentType, tax_type AS taxType, amount_per_pay AS amountPerPay
         FROM lease_deduction_schedules
         WHERE id = ? AND packaging_account_id = ?`
      )
      .get(id, pkg.id);
    if (!existing) throw new LedgerError(`Schedule item #${scheduleId} not found.`, 404);

    const nextEffectiveFrom =
      body.effectiveFrom !== undefined ? normalizeIsoDate(body.effectiveFrom) : existing.effectiveFrom;
    if (!nextEffectiveFrom) throw new LedgerError('effectiveFrom (YYYY-MM-DD) is required.', 400);

    let nextEffectiveTo = existing.effectiveTo || null;
    if (body.effectiveTo !== undefined) {
      if (body.effectiveTo === null || body.effectiveTo === '') {
        nextEffectiveTo = null;
      } else {
        nextEffectiveTo = normalizeIsoDate(body.effectiveTo);
        if (!nextEffectiveTo) throw new LedgerError('effectiveTo must be a valid YYYY-MM-DD date.', 400);
      }
    }
    if (nextEffectiveTo && nextEffectiveTo < nextEffectiveFrom) {
      throw new LedgerError('effectiveTo must be on or after effectiveFrom.', 400);
    }

    const nextComponent =
      body.componentType !== undefined
        ? String(body.componentType || '').toLowerCase()
        : existing.componentType;
    if (!VALID_COMPONENT_TYPES.has(nextComponent)) {
      throw new LedgerError(`Invalid componentType "${nextComponent}".`, 400);
    }

    const nextTaxType =
      body.taxType !== undefined ? String(body.taxType || '').toLowerCase() : existing.taxType;
    if (!VALID_TAX_TYPES.has(nextTaxType)) {
      throw new LedgerError('taxType must be pre_tax or post_tax.', 400);
    }

    const rawAmt = body.amountPerPay !== undefined ? body.amountPerPay : existing.amountPerPay;
    const nextAmount =
      rawAmt === '' || rawAmt === null || rawAmt === undefined ? NaN : round2(Number(rawAmt));
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      throw new LedgerError('Amount / Pay must be greater than $0.00.', 400);
    }

    const nextLeaseId =
      body.novatedLeaseId !== undefined
        ? body.novatedLeaseId
          ? Number(body.novatedLeaseId)
          : null
        : existing.novatedLeaseId
          ? Number(existing.novatedLeaseId)
          : null;

    const before = {
      vehicleId: existing.novatedLeaseId ? Number(existing.novatedLeaseId) : null,
      component: existing.componentType,
      taxType: existing.taxType,
      amountCents: Math.round(Number(existing.amountPerPay || 0) * 100),
      effectiveFrom: existing.effectiveFrom,
      effectiveTo: existing.effectiveTo || null,
    };
    const after = {
      vehicleId: nextLeaseId,
      component: nextComponent,
      taxType: nextTaxType,
      amountCents: Math.round(nextAmount * 100),
      effectiveFrom: nextEffectiveFrom,
      effectiveTo: nextEffectiveTo,
    };
    const changes = {};
    for (const k of Object.keys(after)) {
      if (before[k] !== after[k]) {
        changes[k] = { from: before[k], to: after[k] };
      }
    }

    db.prepare(
      `UPDATE lease_deduction_schedules
       SET novated_lease_id = ?, effective_from = ?, effective_to = ?,
           component_type = ?, tax_type = ?, amount_per_pay = ?
       WHERE id = ? AND packaging_account_id = ?`
    ).run(
      nextLeaseId,
      nextEffectiveFrom,
      nextEffectiveTo,
      nextComponent,
      nextTaxType,
      nextAmount,
      id,
      pkg.id
    );

    return {
      schedule: { id, packagingAccountId: pkg.id, ...after, amountPerPay: nextAmount },
      before,
      after,
      changes,
      account: getPackagingAccount(resolved.id, pkg.id),
    };
  }

  function deleteScheduleItem(ledgerId, packagingAccountId, scheduleId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const id = Number(scheduleId);
    const existing = db
      .prepare(
        `SELECT id, novated_lease_id AS novatedLeaseId, effective_from AS effectiveFrom,
                effective_to AS effectiveTo, component_type AS componentType,
                tax_type AS taxType, amount_per_pay AS amountPerPay
         FROM lease_deduction_schedules
         WHERE id = ? AND packaging_account_id = ?`
      )
      .get(id, pkg.id);
    if (!existing) throw new LedgerError(`Schedule item #${scheduleId} not found.`, 404);
    db.prepare('DELETE FROM lease_deduction_schedules WHERE id = ? AND packaging_account_id = ?').run(
      id,
      pkg.id
    );
    const deletedItem = {
      id,
      packagingAccountId: pkg.id,
      vehicleId: existing.novatedLeaseId ? Number(existing.novatedLeaseId) : null,
      component: existing.componentType,
      taxType: existing.taxType,
      amountCents: Math.round(Number(existing.amountPerPay || 0) * 100),
      effectiveFrom: existing.effectiveFrom,
      effectiveTo: existing.effectiveTo || null,
    };
    return { deletedId: id, deletedItem, account: getPackagingAccount(resolved.id, pkg.id) };
  }

  function addEvent(ledgerId, packagingAccountId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const eventDate = normalizeIsoDate(body.eventDate);
    if (!eventDate) throw new LedgerError('eventDate (YYYY-MM-DD) is required.', 400);
    const eventType = String(body.eventType || 'payroll_deduction').toLowerCase();
    if (!VALID_EVENT_TYPES.has(eventType)) {
      throw new LedgerError(`Invalid eventType "${eventType}".`, 400);
    }

    db.prepare(`
      INSERT INTO lease_ledger_events (
        packaging_account_id, novated_lease_id, journal_entry_id,
        event_date, event_type, pre_tax_amount, post_tax_amount,
        gst_credit_amount, memo, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      pkg.id,
      body.novatedLeaseId ? Number(body.novatedLeaseId) : null,
      body.journalEntryId ? Number(body.journalEntryId) : null,
      eventDate,
      eventType,
      round2(Number(body.preTaxAmount || 0)),
      round2(Number(body.postTaxAmount || 0)),
      round2(Number(body.gstCreditAmount || 0)),
      String(body.memo || '').trim().slice(0, 500),
      utcNowIso()
    );

    return { account: getPackagingAccount(resolved.id, pkg.id) };
  }

  function deleteEvent(ledgerId, packagingAccountId, eventId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const info = db
      .prepare('DELETE FROM lease_ledger_events WHERE id = ? AND packaging_account_id = ?')
      .run(Number(eventId), pkg.id);
    if (!info.changes) throw new LedgerError(`Event #${eventId} not found.`, 404);
    return { deletedId: Number(eventId), account: getPackagingAccount(resolved.id, pkg.id) };
  }

  function getTaxSavingsReport(ledgerId, packagingAccountId, query = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const pkg = getPackagingAccount(resolved.id, packagingAccountId);
    const window = resolvePeriodWindow({
      periodType: query.periodType || 'au_fy',
      year: query.year ? Number(query.year) : null,
      startDate: query.startDate || '',
      endDate: query.endDate || '',
    });

    const report = calculateLeaseTaxAndGstSavings({
      events: pkg.events,
      leases: pkg.leases,
      schedules: pkg.schedules,
      payFrequency: pkg.payFrequency,
      periodStart: window.startDate,
      periodEnd: window.endDate,
      grossAnnualIncome: query.grossAnnualIncome !== undefined && query.grossAnnualIncome !== ''
        ? Number(query.grossAnnualIncome)
        : 110000,
      includeMedicareLevy: query.includeMedicareLevy !== 'false' && query.includeMedicareLevy !== false,
      marginalRateOverride:
        query.marginalRateOverride !== undefined && query.marginalRateOverride !== ''
          ? Number(query.marginalRateOverride)
          : null,
    });

    return {
      period: window,
      account: {
        id: pkg.id,
        employeeName: pkg.employeeName,
        providerName: pkg.providerName,
        payFrequency: pkg.payFrequency,
      },
      report,
    };
  }

  return {
    listPackagingAccounts,
    getPackagingAccount,
    createPackagingAccount,
    deletePackagingAccount,
    createLease,
    updateLease,
    recordTerminationSettlement,
    deleteLease,
    addScheduleItem,
    updateScheduleItem,
    deleteScheduleItem,
    addEvent,
    deleteEvent,
    getTaxSavingsReport,
    parseConfirmationReportText,
  };
}
