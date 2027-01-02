/**
 * Backend service model for the Home Loan & Offset Daily Interest Audit module.
 * Manages loan facilities, rate periods, offset account links, bank statements,
 * persisted daily shadow schedules, statement reconciliation, and what-if
 * assumption comparisons — strictly read-only against the authoritative ledger.
 */

import { HttpError, runInTransaction, utcNowIso  } from '../../packages/shared-runtime/index.js';
import {
  generateLoanSchedule,
  normalizeIsoDate,
  reconcileStatementPeriod,
  roundHalfUpCent,
  VALID_CAPITALIZATION_MODES,
  VALID_CUTOFF_MODES,
  VALID_DAY_COUNT_BASES,
  VALID_INTEREST_METHODS,
  VALID_OFFSET_CAP_MODES,
  VALID_RATE_TYPES,
  VALID_ROUNDING_MODES,
} from './loan-audit-engine.js';

export function createLoanAudit(
  db,
  ledger,
  { accounts = [], journalEntries = [] } = {}
) {
  const accountById = new Map(
    (Array.isArray(accounts) ? accounts : []).map((a) => [Number(a.id), a])
  );
  const hasEntityColumn = db
    .prepare('PRAGMA table_info(loan_facilities)')
    .all()
    .some((column) => column.name === 'entity_id');

  function lookupAccountMeta(accountId) {
    if (!accountId) return { code: '', name: '' };
    const row = accountById.get(Number(accountId));
    return row ? { code: row.code || '', name: row.name || '' } : { code: '', name: '' };
  }

  function requireAccountInLedger(ledgerId, accountId, label = 'Account') {
    const id = Number(accountId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new HttpError(`${label} is required.`, 400);
    }
    const row = accountById.get(id);
    if (!row || (row.ledgerId !== undefined && row.ledgerId !== null && Number(row.ledgerId) !== Number(ledgerId))) {
      throw new HttpError(`${label} (#${id}) does not exist in this bookkeeping system.`, 404);
    }
    return row;
  }

  function mapFacility(row) {
    if (!row) return null;
    const loanMeta = row.loanAccountCode ? { code: row.loanAccountCode, name: row.loanAccountName } : lookupAccountMeta(row.loanAccountId);
    const ieMeta = row.interestExpenseAccountCode ? { code: row.interestExpenseAccountCode, name: row.interestExpenseAccountName } : lookupAccountMeta(row.interestExpenseAccountId);
    const alMeta = row.accrualLiabilityAccountId
      ? (row.accrualLiabilityAccountCode ? { code: row.accrualLiabilityAccountCode, name: row.accrualLiabilityAccountName } : lookupAccountMeta(row.accrualLiabilityAccountId))
      : { code: '', name: '' };
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      entityId: row.entityId || 'default',
      name: row.name,
      loanAccountId: Number(row.loanAccountId),
      loanAccountCode: loanMeta.code || '',
      loanAccountName: loanMeta.name || '',
      interestExpenseAccountId: Number(row.interestExpenseAccountId),
      interestExpenseAccountCode: ieMeta.code || '',
      interestExpenseAccountName: ieMeta.name || '',
      accrualLiabilityAccountId: row.accrualLiabilityAccountId ? Number(row.accrualLiabilityAccountId) : null,
      accrualLiabilityAccountCode: alMeta.code || '',
      accrualLiabilityAccountName: alMeta.name || '',
      interestMethod: row.interestMethod,
      capitalizationMode: row.capitalizationMode,
      dayCountBasis: row.dayCountBasis,
      offsetCapMode: row.offsetCapMode,
      cutoffMode: row.cutoffMode,
      roundingMode: row.roundingMode,
      varianceToleranceCents: Number(row.varianceToleranceCents ?? 2),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function mapRatePeriod(row) {
    return {
      id: Number(row.id),
      facilityId: Number(row.facilityId),
      effectiveDate: row.effectiveDate,
      annualRatePct: Number(row.annualRatePct),
      rateType: row.rateType,
      notes: row.notes || '',
    };
  }

  function mapOffsetLink(row) {
    return {
      id: Number(row.id),
      facilityId: Number(row.facilityId),
      offsetAccountId: Number(row.offsetAccountId),
      offsetAccountCode: row.offsetAccountCode || '',
      offsetAccountName: row.offsetAccountName || '',
      offsetRatio: Number(row.offsetRatio),
      activeFrom: row.activeFrom || null,
      activeTo: row.activeTo || null,
      isPrimary: Boolean(row.isPrimary),
      notes: row.notes || '',
    };
  }

  function mapStatement(row) {
    return {
      id: Number(row.id),
      facilityId: Number(row.facilityId),
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      statementDate: row.statementDate,
      actualInterestCharged: Number(row.actualInterestCharged),
      actualFeesCharged: Number(row.actualFeesCharged || 0),
      actualRepaymentsTotal: Number(row.actualRepaymentsTotal || 0),
      closingLoanBalance: row.closingLoanBalance !== null && row.closingLoanBalance !== undefined ? Number(row.closingLoanBalance) : null,
      closingOffsetBalance: row.closingOffsetBalance !== null && row.closingOffsetBalance !== undefined ? Number(row.closingOffsetBalance) : null,
      expectedInterestTotal: row.expectedInterestTotal !== null && row.expectedInterestTotal !== undefined ? Number(row.expectedInterestTotal) : null,
      varianceAmount: row.varianceAmount !== null && row.varianceAmount !== undefined ? Number(row.varianceAmount) : null,
      status: row.status,
      notes: row.notes || '',
    };
  }

  const selectFacilitySql = `
    SELECT
      f.id,
      f.ledger_id AS ledgerId,
      ${hasEntityColumn ? 'f.entity_id' : "'default'"} AS entityId,
      f.name,
      f.loan_account_id AS loanAccountId,
      f.interest_expense_account_id AS interestExpenseAccountId,
      f.accrual_liability_account_id AS accrualLiabilityAccountId,
      f.interest_method AS interestMethod,
      f.capitalization_mode AS capitalizationMode,
      f.day_count_basis AS dayCountBasis,
      f.offset_cap_mode AS offsetCapMode,
      f.cutoff_mode AS cutoffMode,
      f.rounding_mode AS roundingMode,
      f.variance_tolerance_cents AS varianceToleranceCents,
      f.created_at AS createdAt,
      f.updated_at AS updatedAt
    FROM loan_facilities f
  `;

  function listRatePeriods(facilityId) {
    return db
      .prepare(`
        SELECT id, facility_id AS facilityId, effective_date AS effectiveDate,
               annual_rate_pct AS annualRatePct, rate_type AS rateType, notes
        FROM loan_rate_periods
        WHERE facility_id = ?
        ORDER BY effective_date DESC, id DESC
      `)
      .all(Number(facilityId))
      .map(mapRatePeriod);
  }

  function listOffsetLinks(facilityId) {
    return db
      .prepare(`
        SELECT l.id, l.facility_id AS facilityId, l.offset_account_id AS offsetAccountId,
               l.offset_ratio AS offsetRatio, l.active_from AS activeFrom,
               l.active_to AS activeTo, l.is_primary AS isPrimary, l.notes
        FROM loan_offset_links l
        WHERE l.facility_id = ?
        ORDER BY l.is_primary DESC, l.id ASC
      `)
      .all(Number(facilityId))
      .map((row) => {
        const meta = lookupAccountMeta(row.offsetAccountId);
        return mapOffsetLink({
          ...row,
          offsetAccountCode: meta.code,
          offsetAccountName: meta.name,
        });
      });
  }

  function listStatements(facilityId) {
    return db
      .prepare(`
        SELECT id, facility_id AS facilityId, period_start AS periodStart,
               period_end AS periodEnd, statement_date AS statementDate,
               actual_interest_charged AS actualInterestCharged,
               actual_fees_charged AS actualFeesCharged,
               actual_repayments_total AS actualRepaymentsTotal,
               closing_loan_balance AS closingLoanBalance,
               closing_offset_balance AS closingOffsetBalance,
               expected_interest_total AS expectedInterestTotal,
               variance_amount AS varianceAmount, status, notes
        FROM loan_statements
        WHERE facility_id = ?
        ORDER BY period_end DESC, id DESC
      `)
      .all(Number(facilityId))
      .map(mapStatement);
  }

  function getFacility(ledgerId, facilityId) {
    const row = db
      .prepare(`${selectFacilitySql} WHERE f.id = ? AND f.ledger_id = ?`)
      .get(Number(facilityId), Number(ledgerId));
    if (!row) {
      throw new HttpError(`Loan facility #${facilityId} was not found.`, 404);
    }
    const facility = mapFacility(row);
    return {
      ...facility,
      ratePeriods: listRatePeriods(facility.id),
      offsetLinks: listOffsetLinks(facility.id),
      statements: listStatements(facility.id),
    };
  }

  function listFacilities(ledgerId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const rows = db
      .prepare(`${selectFacilitySql} WHERE f.ledger_id = ? ORDER BY f.id ASC`)
      .all(resolved.id);
    return rows.map((r) => {
      const f = mapFacility(r);
      return {
        ...f,
        ratePeriods: listRatePeriods(f.id),
        offsetLinks: listOffsetLinks(f.id),
        statements: listStatements(f.id),
      };
    });
  }

  function invalidateCachedSchedule(facilityId) {
    db.prepare('DELETE FROM loan_daily_schedules WHERE facility_id = ?').run(Number(facilityId));
  }

  function validateFacilityFields(ledgerId, body = {}, existing = null) {
    const name = String(body.name ?? existing?.name ?? '').trim();
    if (!name || name.length > 120) {
      throw new HttpError('Facility name is required (1–120 characters).', 400);
    }

    const loanAccountId = Number(body.loanAccountId ?? existing?.loanAccountId);
    requireAccountInLedger(ledgerId, loanAccountId, 'Loan account');

    const interestExpenseAccountId = Number(
      body.interestExpenseAccountId ?? existing?.interestExpenseAccountId
    );
    requireAccountInLedger(ledgerId, interestExpenseAccountId, 'Interest expense account');

    let accrualLiabilityAccountId =
      body.accrualLiabilityAccountId !== undefined
        ? body.accrualLiabilityAccountId
          ? Number(body.accrualLiabilityAccountId)
          : null
        : existing?.accrualLiabilityAccountId ?? null;
    if (accrualLiabilityAccountId) {
      requireAccountInLedger(ledgerId, accrualLiabilityAccountId, 'Accrual liability account');
    }

    const interestMethod = String(body.interestMethod ?? existing?.interestMethod ?? 'daily_reducing');
    if (!VALID_INTEREST_METHODS.has(interestMethod)) {
      throw new HttpError('Invalid interest method.', 400);
    }
    const capitalizationMode = String(
      body.capitalizationMode ?? existing?.capitalizationMode ?? 'monthly_statement'
    );
    if (!VALID_CAPITALIZATION_MODES.has(capitalizationMode)) {
      throw new HttpError('Invalid capitalization mode.', 400);
    }
    const dayCountBasis = String(body.dayCountBasis ?? existing?.dayCountBasis ?? '365');
    if (!VALID_DAY_COUNT_BASES.has(dayCountBasis)) {
      throw new HttpError('Day count basis must be 365, 366, or actual_365_366.', 400);
    }
    const offsetCapMode = String(body.offsetCapMode ?? existing?.offsetCapMode ?? 'cap_at_loan');
    if (!VALID_OFFSET_CAP_MODES.has(offsetCapMode)) {
      throw new HttpError('Offset cap mode must be cap_at_loan or allow_negative_net.', 400);
    }
    const cutoffMode = String(body.cutoffMode ?? existing?.cutoffMode ?? 'same_day');
    if (!VALID_CUTOFF_MODES.has(cutoffMode)) {
      throw new HttpError('Cutoff mode must be same_day or next_business_day.', 400);
    }
    const roundingMode = String(body.roundingMode ?? existing?.roundingMode ?? 'half_up_cent');
    if (!VALID_ROUNDING_MODES.has(roundingMode)) {
      throw new HttpError('Rounding mode must be half_up_cent or unrounded_sum.', 400);
    }
    const varianceToleranceCents =
      body.varianceToleranceCents !== undefined
        ? Number(body.varianceToleranceCents)
        : existing?.varianceToleranceCents ?? 2;
    if (!Number.isInteger(varianceToleranceCents) || varianceToleranceCents < 0) {
      throw new HttpError('Variance tolerance (cents) must be a non-negative integer.', 400);
    }

    return {
      name,
      loanAccountId,
      interestExpenseAccountId,
      accrualLiabilityAccountId,
      interestMethod,
      capitalizationMode,
      dayCountBasis,
      offsetCapMode,
      cutoffMode,
      roundingMode,
      varianceToleranceCents,
    };
  }

  function createFacility(ledgerId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const data = validateFacilityFields(resolved.id, body);
    const now = utcNowIso();

    const info = hasEntityColumn
      ? db
          .prepare(`
            INSERT INTO loan_facilities (
              ledger_id, entity_id, name, loan_account_id, interest_expense_account_id, accrual_liability_account_id,
              interest_method, capitalization_mode, day_count_basis, offset_cap_mode,
              cutoff_mode, rounding_mode, variance_tolerance_cents, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            resolved.id,
            String(body.entityId || 'default').trim() || 'default',
            data.name,
            data.loanAccountId,
            data.interestExpenseAccountId,
            data.accrualLiabilityAccountId,
            data.interestMethod,
            data.capitalizationMode,
            data.dayCountBasis,
            data.offsetCapMode,
            data.cutoffMode,
            data.roundingMode,
            data.varianceToleranceCents,
            now,
            now
          )
      : db
          .prepare(`
            INSERT INTO loan_facilities (
              ledger_id, name, loan_account_id, interest_expense_account_id, accrual_liability_account_id,
              interest_method, capitalization_mode, day_count_basis, offset_cap_mode,
              cutoff_mode, rounding_mode, variance_tolerance_cents, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            resolved.id,
            data.name,
            data.loanAccountId,
            data.interestExpenseAccountId,
            data.accrualLiabilityAccountId,
            data.interestMethod,
            data.capitalizationMode,
            data.dayCountBasis,
            data.offsetCapMode,
            data.cutoffMode,
            data.roundingMode,
            data.varianceToleranceCents,
            now,
            now
          );

    const facilityId = Number(info.lastInsertRowid);

    // Optional initial rate period & offset link in one convenient call
    if (body.initialRatePct !== undefined && body.initialRatePct !== null && body.initialRatePct !== '') {
      addRatePeriod(resolved.id, facilityId, {
        effectiveDate: body.initialRateEffectiveDate || resolved.fiscalYearStart || now.slice(0, 10),
        annualRatePct: Number(body.initialRatePct),
        rateType: body.initialRateType || 'variable',
        notes: 'Initial rate',
      });
    }
    if (body.initialOffsetAccountId) {
      addOffsetLink(resolved.id, facilityId, {
        offsetAccountId: Number(body.initialOffsetAccountId),
        offsetRatio: body.initialOffsetRatio !== undefined ? Number(body.initialOffsetRatio) : 1.0,
        isPrimary: true,
        notes: 'Primary offset account',
      });
    }

    return getFacility(resolved.id, facilityId);
  }

  function updateFacility(ledgerId, facilityId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const existing = getFacility(resolved.id, facilityId);
    const data = validateFacilityFields(resolved.id, body, existing);

    db.prepare(`
      UPDATE loan_facilities
      SET name = ?, loan_account_id = ?, interest_expense_account_id = ?, accrual_liability_account_id = ?,
          interest_method = ?, capitalization_mode = ?, day_count_basis = ?, offset_cap_mode = ?,
          cutoff_mode = ?, rounding_mode = ?, variance_tolerance_cents = ?, updated_at = ?
      WHERE id = ? AND ledger_id = ?
    `).run(
      data.name,
      data.loanAccountId,
      data.interestExpenseAccountId,
      data.accrualLiabilityAccountId,
      data.interestMethod,
      data.capitalizationMode,
      data.dayCountBasis,
      data.offsetCapMode,
      data.cutoffMode,
      data.roundingMode,
      data.varianceToleranceCents,
      utcNowIso(),
      existing.id,
      resolved.id
    );

    invalidateCachedSchedule(existing.id);
    return getFacility(resolved.id, existing.id);
  }

  function deleteFacility(ledgerId, facilityId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const existing = getFacility(resolved.id, facilityId);
    db.prepare('DELETE FROM loan_facilities WHERE id = ? AND ledger_id = ?').run(
      existing.id,
      resolved.id
    );
    return { deletedId: existing.id, name: existing.name };
  }

  function addRatePeriod(ledgerId, facilityId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const effectiveDate = normalizeIsoDate(body.effectiveDate);
    if (!effectiveDate) {
      throw new HttpError('Effective date (YYYY-MM-DD) is required.', 400);
    }
    const annualRatePct = Number(body.annualRatePct);
    if (!Number.isFinite(annualRatePct) || annualRatePct < 0 || annualRatePct > 100) {
      throw new HttpError('Annual rate (%) must be between 0 and 100.', 400);
    }
    const rateType = String(body.rateType || 'variable');
    if (!VALID_RATE_TYPES.has(rateType)) {
      throw new HttpError('Rate type must be variable, fixed, or split.', 400);
    }
    const notes = String(body.notes || '').trim().slice(0, 300);

    const info = db
      .prepare(`
        INSERT INTO loan_rate_periods (facility_id, effective_date, annual_rate_pct, rate_type, notes)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(facility.id, effectiveDate, annualRatePct, rateType, notes);

    invalidateCachedSchedule(facility.id);
    return {
      ratePeriod: mapRatePeriod(
        db
          .prepare(`
            SELECT id, facility_id AS facilityId, effective_date AS effectiveDate,
                   annual_rate_pct AS annualRatePct, rate_type AS rateType, notes
            FROM loan_rate_periods WHERE id = ?
          `)
          .get(Number(info.lastInsertRowid))
      ),
      facility: getFacility(resolved.id, facility.id),
    };
  }

  function deleteRatePeriod(ledgerId, facilityId, ratePeriodId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const info = db
      .prepare('DELETE FROM loan_rate_periods WHERE id = ? AND facility_id = ?')
      .run(Number(ratePeriodId), facility.id);
    if (!info.changes) {
      throw new HttpError(`Rate period #${ratePeriodId} not found.`, 404);
    }
    invalidateCachedSchedule(facility.id);
    return { deletedId: Number(ratePeriodId), facility: getFacility(resolved.id, facility.id) };
  }

  function addOffsetLink(ledgerId, facilityId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const offsetAccountId = Number(body.offsetAccountId);
    requireAccountInLedger(resolved.id, offsetAccountId, 'Offset account');

    const offsetRatio = body.offsetRatio !== undefined ? Number(body.offsetRatio) : 1.0;
    if (!Number.isFinite(offsetRatio) || offsetRatio < 0 || offsetRatio > 1) {
      throw new HttpError('Offset ratio must be between 0.0 and 1.0 (e.g. 1.0 for 100%).', 400);
    }
    const activeFrom = body.activeFrom ? normalizeIsoDate(body.activeFrom) : null;
    if (body.activeFrom && !activeFrom) {
      throw new HttpError('Invalid activeFrom date (YYYY-MM-DD).', 400);
    }
    const activeTo = body.activeTo ? normalizeIsoDate(body.activeTo) : null;
    if (body.activeTo && !activeTo) {
      throw new HttpError('Invalid activeTo date (YYYY-MM-DD).', 400);
    }
    if (activeFrom && activeTo && activeFrom > activeTo) {
      throw new HttpError('activeFrom cannot be after activeTo.', 400);
    }
    const isPrimary = body.isPrimary === false ? 0 : 1;
    const notes = String(body.notes || '').trim().slice(0, 300);

    const info = db
      .prepare(`
        INSERT INTO loan_offset_links (
          facility_id, offset_account_id, offset_ratio, active_from, active_to, is_primary, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(facility.id, offsetAccountId, offsetRatio, activeFrom, activeTo, isPrimary, notes);

    invalidateCachedSchedule(facility.id);
    return {
      offsetLinkId: Number(info.lastInsertRowid),
      facility: getFacility(resolved.id, facility.id),
    };
  }

  function deleteOffsetLink(ledgerId, facilityId, linkId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const info = db
      .prepare('DELETE FROM loan_offset_links WHERE id = ? AND facility_id = ?')
      .run(Number(linkId), facility.id);
    if (!info.changes) {
      throw new HttpError(`Offset link #${linkId} not found.`, 404);
    }
    invalidateCachedSchedule(facility.id);
    return { deletedId: Number(linkId), facility: getFacility(resolved.id, facility.id) };
  }

  function loadLedgerEntriesForAccounts(ledgerId, accountIds, upToDate) {
    const uniqueIds = [...new Set(accountIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) return [];
    if (Array.isArray(journalEntries)) {
      const accountSet = new Set(uniqueIds);
      const rows = [];
      for (const entry of journalEntries) {
        const entryDate = String(entry.entryDate || '').slice(0, 10);
        if (!entryDate || entryDate > String(upToDate).slice(0, 10)) continue;
        for (const line of entry.lines || []) {
          if (!accountSet.has(Number(line.accountId))) continue;
          rows.push({
            entryId: Number(entry.id),
            entryDate,
            entryType: entry.entryType || '',
            description: entry.description || '',
            accountId: Number(line.accountId),
            debitCents: Number(line.debitCents || 0),
            creditCents: Number(line.creditCents || 0),
          });
        }
      }
      rows.sort((a, b) => {
        if (a.entryDate !== b.entryDate) return a.entryDate < b.entryDate ? -1 : 1;
        return a.entryId - b.entryId;
      });
      return rows;
    }
    return [];
  }

  function computeSchedule(ledgerId, facilityId, { startDate, endDate, persist = true, overrides = null } = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const s = normalizeIsoDate(startDate);
    const e = normalizeIsoDate(endDate);
    if (!s || !e || s > e) {
      throw new HttpError('Valid startDate and endDate (YYYY-MM-DD, startDate <= endDate) are required.', 400);
    }

    const effectiveFacility = {
      ...facility,
      ...(overrides?.dayCountBasis && VALID_DAY_COUNT_BASES.has(overrides.dayCountBasis)
        ? { dayCountBasis: overrides.dayCountBasis }
        : {}),
      ...(overrides?.cutoffMode && VALID_CUTOFF_MODES.has(overrides.cutoffMode)
        ? { cutoffMode: overrides.cutoffMode }
        : {}),
      ...(overrides?.offsetCapMode && VALID_OFFSET_CAP_MODES.has(overrides.offsetCapMode)
        ? { offsetCapMode: overrides.offsetCapMode }
        : {}),
      ...(overrides?.roundingMode && VALID_ROUNDING_MODES.has(overrides.roundingMode)
        ? { roundingMode: overrides.roundingMode }
        : {}),
    };

    const effectiveOffsetLinks =
      overrides && overrides.offsetRatio !== undefined && overrides.offsetRatio !== null && overrides.offsetRatio !== ''
        ? facility.offsetLinks.map((l) => ({
            ...l,
            offsetRatio: Math.max(0, Math.min(1, Number(overrides.offsetRatio))),
          }))
        : facility.offsetLinks;

    const trackedAccountIds = [
      effectiveFacility.loanAccountId,
      ...effectiveOffsetLinks.map((l) => l.offsetAccountId),
    ];
    const entries = loadLedgerEntriesForAccounts(resolved.id, trackedAccountIds, e);

    const result = generateLoanSchedule({
      facilityConfig: effectiveFacility,
      ratePeriods: facility.ratePeriods,
      offsetLinks: effectiveOffsetLinks,
      entries,
      startDate: s,
      endDate: e,
    });

    // Build entry metadata lookup for UI traceability drawer
    const entryMetaById = {};
    for (const row of entries) {
      if (!entryMetaById[row.entryId]) {
        entryMetaById[row.entryId] = {
          id: Number(row.entryId),
          entryDate: String(row.entryDate).slice(0, 10),
          entryType: row.entryType,
          description: row.description,
        };
      }
    }

    if (persist && !overrides) {
      const computedAt = utcNowIso();
      runInTransaction(db, () => {
        db.prepare(
          'DELETE FROM loan_daily_schedules WHERE facility_id = ? AND schedule_date >= ? AND schedule_date <= ?'
        ).run(facility.id, s, e);

        const ins = db.prepare(`
          INSERT INTO loan_daily_schedules (
            facility_id, schedule_date, rate_period_id, annual_rate_pct,
            opening_loan_balance, loan_movements, closing_loan_balance,
            opening_offset_balance, offset_movements, closing_offset_balance,
            qualifying_offset_balance, net_principal, day_divisor, daily_factor,
            expected_interest, cumulative_period_interest, source_entry_ids_json, computed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const r of result.rows) {
          ins.run(
            facility.id,
            r.scheduleDate,
            r.ratePeriodId,
            r.annualRatePct,
            r.openingLoanBalance,
            r.loanMovements,
            r.closingLoanBalance,
            r.openingOffsetBalance,
            r.offsetMovements,
            r.closingOffsetBalance,
            r.qualifyingOffsetBalance,
            r.netPrincipal,
            r.dayDivisor,
            r.dailyFactor,
            r.expectedInterest,
            r.cumulativePeriodInterest,
            JSON.stringify(r.sourceEntryIds || []),
            computedAt
          );
        }
      });
    }

    return {
      facility: effectiveFacility,
      isWhatIf: Boolean(overrides),
      ...result,
      entryMetaById,
    };
  }

  function recordStatementAndReconcile(ledgerId, facilityId, body = {}) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);

    const periodStart = normalizeIsoDate(body.periodStart);
    const periodEnd = normalizeIsoDate(body.periodEnd);
    const statementDate = normalizeIsoDate(body.statementDate || periodEnd);
    if (!periodStart || !periodEnd || periodStart > periodEnd) {
      throw new HttpError('Valid periodStart and periodEnd (YYYY-MM-DD) are required.', 400);
    }
    const actualInterestCharged = Number(body.actualInterestCharged);
    if (!Number.isFinite(actualInterestCharged) || actualInterestCharged < 0) {
      throw new HttpError('Actual interest charged must be a non-negative number.', 400);
    }
    const actualFeesCharged = Number(body.actualFeesCharged || 0);
    const actualRepaymentsTotal = Number(body.actualRepaymentsTotal || 0);
    const closingLoanBalance =
      body.closingLoanBalance !== undefined && body.closingLoanBalance !== null && body.closingLoanBalance !== ''
        ? Number(body.closingLoanBalance)
        : null;
    const closingOffsetBalance =
      body.closingOffsetBalance !== undefined && body.closingOffsetBalance !== null && body.closingOffsetBalance !== ''
        ? Number(body.closingOffsetBalance)
        : null;
    const notes = String(body.notes || '').trim().slice(0, 500);

    const schedule = computeSchedule(resolved.id, facility.id, {
      startDate: periodStart,
      endDate: periodEnd,
      persist: true,
    });

    const reconciliation = reconcileStatementPeriod({
      scheduleRows: schedule.rows,
      actualInterestCharged,
      toleranceCents: facility.varianceToleranceCents,
      roundingMode: facility.roundingMode,
    });

    let statementId = body.id ? Number(body.id) : null;
    let statementCorrectionId = null;
    if (statementId) {
      const existing = db
        .prepare('SELECT * FROM loan_statements WHERE id = ? AND facility_id = ?')
        .get(statementId, facility.id);
      if (!existing) {
        throw new HttpError(`Statement #${statementId} not found.`, 404);
      }
      db.prepare(`
        UPDATE loan_statements
        SET period_start = ?, period_end = ?, statement_date = ?,
            actual_interest_charged = ?, actual_fees_charged = ?, actual_repayments_total = ?,
            closing_loan_balance = ?, closing_offset_balance = ?,
            expected_interest_total = ?, variance_amount = ?, status = ?, notes = ?
        WHERE id = ? AND facility_id = ?
      `).run(
        periodStart,
        periodEnd,
        statementDate,
        roundHalfUpCent(actualInterestCharged),
        roundHalfUpCent(actualFeesCharged),
        roundHalfUpCent(actualRepaymentsTotal),
        closingLoanBalance,
        closingOffsetBalance,
        reconciliation.expectedInterestTotal,
        reconciliation.varianceAmount,
        reconciliation.status,
        notes,
        statementId,
        facility.id
      );
      const updatedRow = db.prepare('SELECT * FROM loan_statements WHERE id = ?').get(statementId);
      const correctionInfo = db.prepare(`
        INSERT INTO loan_statement_corrections (
          statement_id, facility_id, previous_json, updated_json, reason, corrected_by
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        statementId,
        facility.id,
        JSON.stringify(existing),
        JSON.stringify(updatedRow),
        String(body.correctionReason || body.reason || notes || 'Statement corrected through reconciliation update').slice(0, 500),
        String(body.correctedBy || body.user || 'system').slice(0, 120)
      );
      statementCorrectionId = Number(correctionInfo.lastInsertRowid);
    } else {
      const info = db
        .prepare(`
          INSERT INTO loan_statements (
            facility_id, period_start, period_end, statement_date,
            actual_interest_charged, actual_fees_charged, actual_repayments_total,
            closing_loan_balance, closing_offset_balance,
            expected_interest_total, variance_amount, status, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          facility.id,
          periodStart,
          periodEnd,
          statementDate,
          roundHalfUpCent(actualInterestCharged),
          roundHalfUpCent(actualFeesCharged),
          roundHalfUpCent(actualRepaymentsTotal),
          closingLoanBalance,
          closingOffsetBalance,
          reconciliation.expectedInterestTotal,
          reconciliation.varianceAmount,
          reconciliation.status,
          notes
        );
      statementId = Number(info.lastInsertRowid);
    }

    const statement = mapStatement(
      db
        .prepare(`
          SELECT id, facility_id AS facilityId, period_start AS periodStart,
                 period_end AS periodEnd, statement_date AS statementDate,
                 actual_interest_charged AS actualInterestCharged,
                 actual_fees_charged AS actualFeesCharged,
                 actual_repayments_total AS actualRepaymentsTotal,
                 closing_loan_balance AS closingLoanBalance,
                 closing_offset_balance AS closingOffsetBalance,
                 expected_interest_total AS expectedInterestTotal,
                 variance_amount AS varianceAmount, status, notes
          FROM loan_statements WHERE id = ?
        `)
        .get(statementId)
    );

    return {
      statement,
      reconciliation,
      schedule,
      facility: getFacility(resolved.id, facility.id),
      statementCorrectionId,
      correctionHistory: db.prepare(`
        SELECT id, statement_id AS statementId, previous_json AS previousJson,
               updated_json AS updatedJson, reason, corrected_by AS correctedBy,
               created_at AS createdAt
        FROM loan_statement_corrections WHERE statement_id = ? ORDER BY id DESC
      `).all(statementId),
    };
  }

  function deleteStatement(ledgerId, facilityId, statementId) {
    const resolved = ledger.resolveLedger(ledgerId);
    const facility = getFacility(resolved.id, facilityId);
    const info = db
      .prepare('DELETE FROM loan_statements WHERE id = ? AND facility_id = ?')
      .run(Number(statementId), facility.id);
    if (!info.changes) {
      throw new HttpError(`Statement #${statementId} not found.`, 404);
    }
    return { deletedId: Number(statementId), facility: getFacility(resolved.id, facility.id) };
  }

  return {
    listFacilities,
    getFacility,
    createFacility,
    updateFacility,
    deleteFacility,
    addRatePeriod,
    deleteRatePeriod,
    addOffsetLink,
    deleteOffsetLink,
    computeSchedule,
    recordStatementAndReconcile,
    deleteStatement,
  };
}
