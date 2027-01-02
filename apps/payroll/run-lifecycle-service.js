/**
 * Payroll run lifecycle & Books posting service (#923).
 *
 * Owns payroll_runs, payroll_run_items, payroll_run_calculation_links,
 * payroll_posting_operations, payroll_acknowledgement_outbox, Books journal
 * posting, and #615 obligation correlation.
 */

import crypto from 'node:crypto';
import { parsePayrollCsv } from './csv-parser.js';
import { normalizeUtcTimestamp } from '../../src/models/ledger/db.js';
import { HttpError, validateDate, utcNowIso, runInTransaction } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import {
  findActiveAccount,
  formatCentsToDecimal,
  parseNonNegativeCents,
  parseNonNegativeDecimalToCents,
  parsePositiveCents,
  parsePositiveDecimalToCents,
} from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { classifyLegacyPayrollCurrency, normalizePayrollCurrency } from './payroll-currency.js';
import { resolvePayrollAccountRoleMappings } from './accounting-configuration.js';
import {
  buildPostingLineCorrelationRef,
  correlateAndPersistObligations,
} from './obligation-subledger.js';

export function createPayrollRunLifecycleService({
  db,
  entryDb,
  ledger,
  accountingCommands = null,
  resolveActiveLedger,
  requireLedgerCurrency,
  assertCurrencyMatch,
  getPayrollCalculationBatch,
  resolvePayrollAccountMappings,
}) {
  function listPayrollRuns(ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new HttpError('Permission "payroll.manage" is required to view payroll runs.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const hasRunCalculationLinks = Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_run_calculation_links'"
    ).get());
    const hasLineCalculationLinks = Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_run_calculation_line_links'"
    ).get());
    const calculationBatchSelect = hasRunCalculationLinks
      ? '(SELECT calculation_batch_id FROM payroll_run_calculation_links WHERE payroll_run_id = payroll_runs.id)'
      : 'NULL';
    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, pay_period_start AS payPeriodStart,
          pay_period_end AS payPeriodEnd, pay_date AS payDate, description,
          currency, currency_verified AS currencyVerified, total_gross_cents AS totalGrossCents, total_employer_tax_cents AS totalEmployerTaxCents,
          total_tax_withheld_cents AS totalTaxWithheldCents,
          total_super_benefit_cents AS totalSuperBenefitCents,
          total_net_pay_cents AS totalNetPayCents,
          journal_entry_id AS journalEntryId, created_by_username AS createdByUsername,
          created_at AS createdAt,
          ${calculationBatchSelect} AS calculationBatchId
        FROM payroll_runs
        WHERE ledger_id = ?
        ORDER BY pay_date DESC, id DESC
      `)
      .all(activeLedger.id);

    const calculationLineSelect = hasLineCalculationLinks
      ? 'calc_link.calculation_line_id'
      : 'NULL';
    const calculationLineJoin = hasLineCalculationLinks
      ? 'LEFT JOIN payroll_run_calculation_line_links calc_link ON calc_link.payroll_line_id = payroll_lines.id'
      : '';
    const lineStmt = db.prepare(`
      SELECT payroll_lines.id, employee_name AS employeeName, gross_cents AS grossCents,
             ${calculationLineSelect} AS calculationLineId,
             employer_tax_cents AS employerTaxCents, tax_withheld_cents AS taxWithheldCents,
             super_benefit_cents AS superBenefitCents, net_pay_cents AS netPayCents
      FROM payroll_lines
      ${calculationLineJoin}
      WHERE run_id = ?
      ORDER BY payroll_lines.id ASC
    `);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      payPeriodStart: r.payPeriodStart,
      payPeriodEnd: r.payPeriodEnd,
      payDate: r.payDate,
      description: r.description || '',
      currency: r.currency || null,
      currencyVerified: Number(r.currencyVerified || 0),
      currencyStatus: classifyLegacyPayrollCurrency({ currency: r.currency, currencyVerified: r.currencyVerified }) === 'UNKNOWN' ? 'UNKNOWN' : 'VERIFIED',
      totalGrossCents: Number(r.totalGrossCents),
      totalEmployerTaxCents: Number(r.totalEmployerTaxCents),
      totalTaxWithheldCents: Number(r.totalTaxWithheldCents),
      totalSuperBenefitCents: Number(r.totalSuperBenefitCents),
      totalNetPayCents: Number(r.totalNetPayCents),
      journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
      calculationBatchId: r.calculationBatchId ? Number(r.calculationBatchId) : null,
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
      lines: lineStmt.all(r.id).map((l) => ({
        id: Number(l.id),
        calculationLineId: l.calculationLineId ? Number(l.calculationLineId) : null,
        employeeName: l.employeeName,
        grossCents: Number(l.grossCents),
        employerTaxCents: Number(l.employerTaxCents),
        taxWithheldCents: Number(l.taxWithheldCents),
        superBenefitCents: Number(l.superBenefitCents),
        netPayCents: Number(l.netPayCents),
      })),
    }));
  }

  function createPayrollRun(
    {
      payPeriodStart,
      payPeriodEnd,
      payDate,
      description = '',
      cashAccountId,
      wagesExpenseAccountId,
      payrollTaxExpenseAccountId = null,
      taxPayableAccountId = null,
      superPayableAccountId = null,
      lines = [],
      csvText = '',
      idempotencyKey = '',
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new HttpError('Permission "payroll.manage" is required to record payroll runs.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const ledgerCurrency = requireLedgerCurrency(activeLedger);
    const validStart = validateDate(payPeriodStart).slice(0, 10);
    const validEnd = validateDate(payPeriodEnd).slice(0, 10);
    const validPayDate = validateDate(payDate).slice(0, 10);

    const parsedLines =
      typeof csvText === 'string' && csvText.trim()
        ? parsePayrollCsv(csvText)
        : (Array.isArray(lines) ? lines : []).map((l, idx) => ({
            employeeName: String(l?.employeeName || '').trim().slice(0, 120),
            grossCents: l?.grossCents !== undefined
              ? parsePositiveCents(l.grossCents, `Employee ${idx + 1} Gross`)
              : parsePositiveDecimalToCents(l?.gross, `Employee ${idx + 1} Gross`),
            employerTaxCents: l?.employerTaxCents !== undefined
              ? parseNonNegativeCents(l.employerTaxCents, `Employee ${idx + 1} Employer Tax`)
              : parseNonNegativeDecimalToCents(l?.employerTax, `Employee ${idx + 1} Employer Tax`),
            taxWithheldCents: l?.taxWithheldCents !== undefined
              ? parseNonNegativeCents(l.taxWithheldCents, `Employee ${idx + 1} Tax Withheld`)
              : parseNonNegativeDecimalToCents(l?.taxWithheld, `Employee ${idx + 1} Tax Withheld`),
            superBenefitCents: l?.superBenefitCents !== undefined
              ? parseNonNegativeCents(l.superBenefitCents, `Employee ${idx + 1} Super/Benefits`)
              : parseNonNegativeDecimalToCents(l?.superBenefit, `Employee ${idx + 1} Super/Benefits`),
          }));

    if (!parsedLines.length) {
      throw new HttpError('Provide at least one employee payroll line or a valid CSV.', 400);
    }

    let totalGrossCents = 0;
    let totalEmployerTaxCents = 0;
    let totalTaxWithheldCents = 0;
    let totalSuperBenefitCents = 0;
    let totalNetPayCents = 0;

    const normalizedLines = parsedLines.map((l, idx) => {
      if (!l.employeeName) {
        throw new HttpError(`Employee ${idx + 1}: name is required.`, 400);
      }
      if (l.taxWithheldCents > l.grossCents) {
        throw new HttpError(
          `Employee "${l.employeeName}": tax withheld cannot exceed gross wages.`,
          400
        );
      }
      const netPayCents = l.grossCents - l.taxWithheldCents;
      totalGrossCents += l.grossCents;
      totalEmployerTaxCents += l.employerTaxCents;
      totalTaxWithheldCents += l.taxWithheldCents;
      totalSuperBenefitCents += l.superBenefitCents;
      totalNetPayCents += netPayCents;
      return { ...l, netPayCents };
    });

    const cashAcc = findActiveAccount(entryDb, activeLedger.id, cashAccountId, 'Cash/Bank Account');
    if (cashAcc.type !== 'asset') {
      throw new HttpError('Cash/Bank Account must be an Asset account.', 400);
    }
    const wagesAcc = findActiveAccount(entryDb, activeLedger.id, wagesExpenseAccountId, 'Wages & Salaries Expense');
    if (wagesAcc.type !== 'expense') {
      throw new HttpError('Wages & Salaries Account must be an Expense account.', 400);
    }

    const totalEmployerContribCents = totalEmployerTaxCents + totalSuperBenefitCents;
    const totalTaxLiabCents = totalTaxWithheldCents + totalEmployerTaxCents;

    const payrollTaxExpAcc =
      totalEmployerContribCents > 0
        ? payrollTaxExpenseAccountId
          ? findActiveAccount(entryDb, activeLedger.id, payrollTaxExpenseAccountId, 'Payroll Tax / Benefits Expense')
          : wagesAcc
        : null;

    const taxPayableAcc =
      totalTaxLiabCents > 0
        ? findActiveAccount(entryDb, activeLedger.id, taxPayableAccountId, 'Payroll Tax Payable Liability')
        : null;
    if (taxPayableAcc && taxPayableAcc.type !== 'liability') {
      throw new HttpError('Payroll Tax Payable Account must be a Liability account.', 400);
    }

    const superPayableAcc =
      totalSuperBenefitCents > 0
        ? superPayableAccountId
          ? findActiveAccount(entryDb, activeLedger.id, superPayableAccountId, 'Super / Benefits Payable Liability')
          : taxPayableAcc
        : null;
    if (superPayableAcc && superPayableAcc.type !== 'liability') {
      throw new HttpError('Super / Benefits Payable Account must be a Liability account.', 400);
    }

    const cleanDesc =
      String(description || '').trim().slice(0, 200) ||
      `Payroll Run (${validStart} to ${validEnd})`;

    // Build balanced GL entry:
    // Dr Wages Expense (gross) + Dr Payroll Tax/Benefits Expense (employer tax + super)
    // Cr Cash (net pay) + Cr Tax Payable (withheld + employer tax) + Cr Super Payable (super)
    const jeLines = [
      {
        accountId: Number(wagesAcc.id),
        debit: formatCentsToDecimal(totalGrossCents),
        credit: '0',
        memo: 'Gross salaries & wages',
      },
    ];
    if (totalEmployerContribCents > 0) {
      jeLines.push({
        accountId: Number(payrollTaxExpAcc.id),
        debit: formatCentsToDecimal(totalEmployerContribCents),
        credit: '0',
        memo: 'Employer payroll taxes & super/benefits',
      });
    }
    if (totalNetPayCents > 0) {
      jeLines.push({
        accountId: Number(cashAcc.id),
        debit: '0',
        credit: formatCentsToDecimal(totalNetPayCents),
        memo: 'Net employee take-home pay',
      });
    }
    if (totalTaxLiabCents > 0) {
      jeLines.push({
        accountId: Number(taxPayableAcc.id),
        debit: '0',
        credit: formatCentsToDecimal(totalTaxLiabCents),
        memo: 'Payroll tax withheld & employer tax payable',
      });
    }
    if (totalSuperBenefitCents > 0) {
      jeLines.push({
        accountId: Number(superPayableAcc.id),
        debit: '0',
        credit: formatCentsToDecimal(totalSuperBenefitCents),
        memo: 'Superannuation / employee benefits payable',
      });
    }

    if (!accountingCommands) {
      return runInTransaction(db, () => {
        const journalEntry = ledger.createJournalEntry({ entryDate: validPayDate, description: cleanDesc, entryType: 'standard', lines: jeLines }, activeLedger.id, actor);
        const info = db.prepare(`INSERT INTO payroll_runs (
          ledger_id, pay_period_start, pay_period_end, pay_date, description,
          total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents, total_super_benefit_cents, total_net_pay_cents,
          cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id, tax_payable_account_id, super_payable_account_id,
          journal_entry_id, created_by_user_id, created_by_username, created_at, currency, currency_verified
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          activeLedger.id, validStart, validEnd, validPayDate, cleanDesc, totalGrossCents, totalEmployerTaxCents,
          totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents, Number(cashAcc.id), Number(wagesAcc.id),
          payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null, taxPayableAcc ? Number(taxPayableAcc.id) : null,
          superPayableAcc ? Number(superPayableAcc.id) : null, Number(journalEntry.id), actor && actor.id ? Number(actor.id) : null,
          actor && actor.username || 'system', utcNowIso(), ledgerCurrency, 1
        );
        const runId = Number(info.lastInsertRowid);
        const insertLine = db.prepare('INSERT INTO payroll_lines (run_id, employee_name, gross_cents, employer_tax_cents, tax_withheld_cents, super_benefit_cents, net_pay_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const line of normalizedLines) insertLine.run(runId, line.employeeName, line.grossCents, line.employerTaxCents, line.taxWithheldCents, line.superBenefitCents, line.netPayCents);
        const run = listPayrollRuns(activeLedger.id).find((item) => item.id === runId);
        return { run, journalEntry };
      });
    }

    const operationKey = String(idempotencyKey || crypto.randomUUID()).trim();
    if (!operationKey || operationKey.length > 100) throw new HttpError('A stable Idempotency-Key of at most 100 characters is required to post a payroll run.', 400);
    const postingPayload = {
      payPeriodStart: validStart, payPeriodEnd: validEnd, payDate: validPayDate, description: cleanDesc,
      totalGrossCents, totalEmployerTaxCents, totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents,
      cashAccountId: Number(cashAcc.id), wagesExpenseAccountId: Number(wagesAcc.id),
      payrollTaxExpenseAccountId: payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null,
      taxPayableAccountId: taxPayableAcc ? Number(taxPayableAcc.id) : null,
      superPayableAccountId: superPayableAcc ? Number(superPayableAcc.id) : null,
      lines: normalizedLines, journalLines: jeLines, currency: ledgerCurrency,
    };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(postingPayload)).digest('hex');
    const payloadJson = JSON.stringify(postingPayload);
    const operation = runInTransaction(db, () => {
      const prior = db.prepare('SELECT id, payload_hash AS payloadHash, status, response_json AS responseJson FROM payroll_posting_operations WHERE ledger_id = ? AND idempotency_key = ?').get(activeLedger.id, operationKey);
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new HttpError('Idempotency-Key was already used for a different payroll run payload.', 409);
        if (prior.status === 'COMPLETED' && prior.responseJson) return { completed: JSON.parse(prior.responseJson), replay: true, id: Number(prior.id) };
        return { completed: null, replay: true, id: Number(prior.id) };
      }
      const now = utcNowIso();
      const info = db.prepare("INSERT INTO payroll_posting_operations (ledger_id, idempotency_key, payload_hash, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'PENDING_BOOKS', ?, ?)").run(activeLedger.id, operationKey, payloadHash, payloadJson, now, now);
      return { completed: null, replay: false, id: Number(info.lastInsertRowid) };
    });
    if (operation.completed) return { ...operation.completed, idempotentReplay: true };
    const commandResult = accountingCommands.executeCommand({
      commandType: 'journal.post_external', sourceSystem: 'entry.payroll', externalReference: 'payroll-run:' + operationKey,
      payload: { date: validPayDate, description: cleanDesc, reference: 'entry.payroll:payroll-run:' + operationKey, lines: jeLines },
    }, activeLedger.id, actor);
    const journalEntry = commandResult.result;
    if (!journalEntry || !journalEntry.id) throw new HttpError('Books did not return a committed journal entry for the payroll posting operation.', 502);
    return runInTransaction(db, () => {
      const latest = db.prepare('SELECT status, response_json AS responseJson FROM payroll_posting_operations WHERE id = ?').get(operation.id);
      if (latest?.status === 'COMPLETED' && latest.responseJson) {
        return { ...JSON.parse(latest.responseJson), idempotentReplay: true };
      }
      const runInfo = db.prepare(`INSERT INTO payroll_runs (
        ledger_id, pay_period_start, pay_period_end, pay_date, description,
        total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents, total_super_benefit_cents, total_net_pay_cents,
        cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id, tax_payable_account_id, super_payable_account_id,
        journal_entry_id, created_by_user_id, created_by_username, created_at, posting_operation_id, currency, currency_verified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        activeLedger.id, validStart, validEnd, validPayDate, cleanDesc,
        totalGrossCents, totalEmployerTaxCents, totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents,
        Number(cashAcc.id), Number(wagesAcc.id), payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null,
        taxPayableAcc ? Number(taxPayableAcc.id) : null, superPayableAcc ? Number(superPayableAcc.id) : null,
        Number(journalEntry.id), actor && actor.id ? Number(actor.id) : null, actor && actor.username || 'system', utcNowIso(), operation.id, ledgerCurrency, 1
      );
      const runId = Number(runInfo.lastInsertRowid);
      const insertLine = db.prepare('INSERT INTO payroll_lines (run_id, employee_name, gross_cents, employer_tax_cents, tax_withheld_cents, super_benefit_cents, net_pay_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const line of normalizedLines) insertLine.run(runId, line.employeeName, line.grossCents, line.employerTaxCents, line.taxWithheldCents, line.superBenefitCents, line.netPayCents);
      const run = listPayrollRuns(activeLedger.id).find((item) => item.id === runId);
      const response = { run, journalEntry };
      db.prepare("UPDATE payroll_posting_operations SET status = 'COMPLETED', journal_entry_id = ?, payroll_run_id = ?, response_json = ?, updated_at = ? WHERE id = ? AND status = 'PENDING_BOOKS'").run(Number(journalEntry.id), runId, JSON.stringify(response), utcNowIso(), operation.id);
      return { ...response, idempotentReplay: operation.replay };
    });
  }

  function createPayrollRunFromCalculationBatch(
    { calculationBatchId, idempotencyKey = '', entityId = 'default' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new HttpError('Permission "payroll.manage" is required to post a calculated payroll run.', 403);
    }
    if (!accountingCommands) {
      throw new HttpError('Calculated payroll posting requires the canonical Books accounting command service.', 503);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const batchId = Number(calculationBatchId);
    if (!Number.isSafeInteger(batchId) || batchId <= 0) {
      throw new HttpError('A valid payroll calculation batch ID is required.', 400);
    }
    const operationKey = String(idempotencyKey || '').trim();
    const normalizedEntityId = String(entityId || '').trim();
    if (!normalizedEntityId || normalizedEntityId.length > 120) throw new HttpError('A valid Payroll acknowledgement entity scope is required.', 400);
    if (!operationKey || operationKey.length > 100) {
      throw new HttpError('A stable Idempotency-Key of at most 100 characters is required to post a calculated payroll run.', 400);
    }

    const hasCalculationLinkSchema = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_calculation_batches'").get()) &&
      Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_run_calculation_links'").get()) &&
      Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_run_calculation_line_links'").get());
    if (!hasCalculationLinkSchema) throw new HttpError('Payroll calculation posting schema is not available in this legacy database; use the isolated Entry.Pay database.', 503);
    const batch = db.prepare(
      'SELECT * FROM payroll_calculation_batches WHERE id = ? AND ledger_id = ?'
    ).get(batchId, activeLedger.id);
    if (!batch) throw new HttpError('Payroll calculation batch not found.', 404);
    if (batch.status !== 'CALCULATED') throw new HttpError('Only a completed immutable calculation batch can be posted.', 409);
    const batchCurrency = classifyLegacyPayrollCurrency({ currency: batch.currency, currencyVerified: batch.currency_verified });
    if (batchCurrency === 'UNKNOWN') {
      throw new HttpError('Calculated Payroll batch has missing or unverified legacy currency; it cannot be posted or promoted automatically.', 422, 'PAYROLL_CURRENCY_UNKNOWN');
    }
    const ledgerCurrency = requireLedgerCurrency(activeLedger);
    assertCurrencyMatch(ledgerCurrency, batchCurrency);

    const calculationLines = db.prepare(
      'SELECT * FROM payroll_calculation_lines WHERE batch_id = ? ORDER BY id'
    ).all(batchId);
    if (!calculationLines.length) throw new HttpError('Payroll calculation batch has no worker lines.', 409);

    const totals = {
      gross: 0,
      employerTax: 0,
      taxWithheld: 0,
      super: 0,
      net: 0,
    };
    const synthesisLines = [];
    const workerFacts = [];
    const roles = new Set(['GROSS_WAGES_EXPENSE', 'NET_PAY_CLEARING']);

    for (const line of calculationLines) {
      const gross = Number(line.gross_earnings_cents);
      const payg = Number(line.payg_withheld_cents);
      const help = Number(line.help_withholding_cents);
      const employerTax = Number(line.employer_payroll_tax_cents);
      const superCents = Number(line.employer_super_cents);
      const net = Number(line.net_pay_cents);
      if (![gross, payg, help, employerTax, superCents, net].every(Number.isSafeInteger) ||
          gross <= 0 || [payg, help, employerTax, superCents, net].some((value) => value < 0)) {
        throw new HttpError('Calculated worker line contains invalid or non-postable integer-cent values.', 422);
      }
      totals.gross += gross;
      totals.employerTax += employerTax;
      totals.taxWithheld += payg + help;
      totals.super += superCents;
      totals.net += net;

      let synthesis;
      try {
        synthesis = JSON.parse(line.journal_synthesis_json);
      } catch {
        throw new HttpError('Calculated worker line has malformed journal synthesis evidence.', 422);
      }
      if (!synthesis || synthesis.balanced !== true || !Array.isArray(synthesis.lines)) {
        throw new HttpError('Calculated worker line does not contain a balanced journal synthesis.', 422);
      }
      let debit = 0;
      let credit = 0;
      for (const item of synthesis.lines) {
        const amount = Number(item.amountCents);
        if (!Object.hasOwn({ DEBIT: true, CREDIT: true }, item.side) ||
            !Number.isSafeInteger(amount) || amount <= 0 ||
            typeof item.role !== 'string' || !item.role.trim()) {
          throw new HttpError('Calculated journal synthesis contains an invalid role, side or amount.', 422);
        }
        roles.add(item.role);
        if (item.side === 'DEBIT') debit += amount;
        else credit += amount;
        synthesisLines.push({ role: item.role, side: item.side, amountCents: amount });
      }
      if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit) || debit !== credit ||
          debit !== Number(synthesis.totalDebitsCents) || credit !== Number(synthesis.totalCreditsCents)) {
        throw new HttpError('Calculated worker journal synthesis fails its exact-cent balance check.', 422);
      }
      workerFacts.push({
        calculationLineId: Number(line.id),
        workerId: line.worker_id,
        employeeRef: String(line.employee_ref || '').trim(),
        employeeName: String(line.worker_name || line.worker_id).slice(0, 120),
        grossCents: gross,
        employerTaxCents: employerTax,
        taxWithheldCents: payg + help,
        superBenefitCents: superCents,
        netPayCents: net,
      });
    }

    let acknowledgementFacts = [];
    const novatedDeductionRows = db.prepare(
      "SELECT id, component_type AS componentType, applied_cents AS appliedCents, requested_cents AS requestedCents, " +
      "shortfall_cents AS shortfallCents, agreement_id AS agreementId, profile_id AS profileId, deed_id AS deedId, " +
      "effective_date AS effectiveDate, source_reference AS sourceReference, evidence_json AS evidenceJson " +
      "FROM payroll_calculation_deductions WHERE payroll_line_id = ? AND component_type IN ('NOVATED_PRE_TAX', 'NOVATED_ECM') ORDER BY id"
    );
    for (const line of calculationLines) {
      const employeeRef = String(line.employee_ref || '').trim();
      for (const deduction of novatedDeductionRows.all(line.id)) {
        const appliedCents = Number(deduction.appliedCents);
        const requestedCents = Number(deduction.requestedCents);
        const shortfallCents = Number(deduction.shortfallCents);
        if (!Number.isSafeInteger(requestedCents) || requestedCents < 0 || !Number.isSafeInteger(shortfallCents) || shortfallCents < 0 || requestedCents !== appliedCents + shortfallCents) {
          throw new HttpError('Novated deduction requested, applied and shortfall amounts do not reconcile.', 422);
        }
        if (!Number.isSafeInteger(appliedCents) || appliedCents < 0) {
          throw new HttpError('Novated deduction applied amount is not a valid integer-cent value.', 422);
        }
        if (appliedCents === 0) continue;
        const profileId = Number(deduction.profileId);
        const deedId = Number(deduction.deedId);
        if (!employeeRef || !Number.isSafeInteger(profileId) || profileId <= 0 ||
            !Number.isSafeInteger(deedId) || deedId <= 0 || !String(deduction.agreementId || '').trim()) {
          throw new HttpError('An applied Novated deduction requires employeeRef, agreementId, profileId and deedId before Payroll posting.', 422);
        }
        let evidence;
        try {
          evidence = JSON.parse(deduction.evidenceJson);
        } catch {
          throw new HttpError('Applied Novated deduction evidence is unreadable; Payroll posting is blocked.', 422);
        }
        if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
          throw new HttpError('Applied Novated deduction requires non-empty structured evidence.', 422);
        }
        acknowledgementFacts.push({
          calculationLineId: Number(line.id),
          deductionId: Number(deduction.id),
          componentType: deduction.componentType,
          amountCents: appliedCents,
          agreementId: String(deduction.agreementId),
          profileId,
          deedId,
          employeeRef,
          effectiveDate: deduction.effectiveDate,
          sourceReference: deduction.sourceReference,
          currency: batchCurrency,
          evidence,
        });
      }
    }

    const expectedTotals = {
      gross: Number(batch.total_gross_cents),
      employerTax: Number(batch.total_employer_payroll_tax_cents),
      taxWithheld: Number(batch.total_payg_withheld_cents) + Number(batch.total_help_withholding_cents),
      super: Number(batch.total_employer_super_cents),
      net: Number(batch.total_net_pay_cents),
    };
    if (Object.keys(totals).some((key) => !Number.isSafeInteger(totals[key]) || totals[key] !== expectedTotals[key])) {
      throw new HttpError('Payroll calculation batch totals do not reconcile to its immutable worker lines.', 422);
    }
    const totalDebits = synthesisLines.filter((line) => line.side === 'DEBIT').reduce((sum, line) => sum + line.amountCents, 0);
    const totalCredits = synthesisLines.filter((line) => line.side === 'CREDIT').reduce((sum, line) => sum + line.amountCents, 0);
    if (!Number.isSafeInteger(totalDebits) || !Number.isSafeInteger(totalCredits) || totalDebits !== totalCredits) {
      throw new HttpError('Aggregated calculated payroll journal does not balance in exact cents.', 422);
    }

    const cleanDesc = String(batch.description || '').trim().slice(0, 200) ||
      `Payroll Run (${batch.pay_period_start} to ${batch.pay_period_end})`;
    const existingByKey = db.prepare(
      'SELECT id, calculation_batch_id AS calculationBatchId, payload_hash AS payloadHash, payload_json AS payloadJson, status, response_json AS responseJson FROM payroll_posting_operations WHERE ledger_id = ? AND idempotency_key = ?'
    ).get(activeLedger.id, operationKey);
    let operation;
    let postingPayload;

    if (existingByKey) {
      if (Number(existingByKey.calculationBatchId) !== batchId) {
        throw new HttpError('Idempotency-Key was already used for a different Payroll posting operation.', 409);
      }
      try {
        postingPayload = JSON.parse(existingByKey.payloadJson);
      } catch {
        throw new HttpError('Persisted Payroll posting intent is unreadable and requires administrator recovery.', 500);
      }
      if (postingPayload.calculationBatchHash !== batch.payload_hash ||
          postingPayload.calculationBatchId !== batchId || postingPayload.entityId !== normalizedEntityId ||
          postingPayload.currency !== batchCurrency) {
        throw new HttpError('Persisted Payroll posting intent no longer matches its immutable calculation batch.', 409);
      }
      operation = {
        id: Number(existingByKey.id),
        replay: true,
        completed: existingByKey.status === 'COMPLETED' && existingByKey.responseJson
          ? JSON.parse(existingByKey.responseJson)
          : null,
      };
    } else {
      const existingForBatch = db.prepare(
        'SELECT id, idempotency_key AS idempotencyKey FROM payroll_posting_operations WHERE ledger_id = ? AND calculation_batch_id = ?'
      ).get(activeLedger.id, batchId);
      if (existingForBatch) {
        throw new HttpError('This calculation batch already has a posting operation; retry it with the original Idempotency-Key.', 409);
      }
      const linked = db.prepare(
        'SELECT id FROM payroll_run_calculation_links WHERE calculation_batch_id = ?'
      ).get(batchId);
      if (linked) throw new HttpError('This calculation batch is already linked to a posted Payroll run.', 409);

      const resolvedAccounts = resolvePayrollAccountMappings([...roles], batch.pay_date, activeLedger.id);
      const roleAccountIds = Object.fromEntries(
        Object.entries(resolvedAccounts).map(([role, account]) => [role, Number(account.id)])
      );
      const journalLines = synthesisLines.map((line, idx) => ({
        accountId: roleAccountIds[line.role],
        debit: line.side === 'DEBIT' ? formatCentsToDecimal(line.amountCents) : '0',
        credit: line.side === 'CREDIT' ? formatCentsToDecimal(line.amountCents) : '0',
        memo: `Payroll ${line.role}`,
        mappingKey: line.role,
        sourceCorrelationRef: buildPostingLineCorrelationRef(batchId, idx, line.role),
      }));
      if (journalLines.some((line) => !Number.isSafeInteger(Number(line.accountId)) || Number(line.accountId) <= 0)) {
        throw new HttpError('A calculated journal role has no validated Books account mapping.', 409);
      }
      postingPayload = {
        calculationBatchId: batchId,
        calculationBatchHash: batch.payload_hash,
        currency: batchCurrency,
        entityId: normalizedEntityId,
        effectiveDate: batch.pay_date,
        description: cleanDesc,
        roleAccountIds,
        journalLines,
        acknowledgementFacts,
        totals: {
          grossCents: totals.gross,
          employerTaxCents: totals.employerTax,
          taxWithheldCents: totals.taxWithheld,
          superBenefitCents: totals.super,
          netPayCents: totals.net,
        },
      };
      const payloadJson = JSON.stringify(postingPayload);
      const payloadHash = crypto.createHash('sha256').update(payloadJson).digest('hex');
      operation = runInTransaction(db, () => {
        const sameKey = db.prepare(
          'SELECT id, calculation_batch_id AS calculationBatchId, payload_hash AS payloadHash, payload_json AS payloadJson, status, response_json AS responseJson FROM payroll_posting_operations WHERE ledger_id = ? AND idempotency_key = ?'
        ).get(activeLedger.id, operationKey);
        if (sameKey) {
          if (Number(sameKey.calculationBatchId) !== batchId) {
            throw new HttpError('Idempotency-Key was already used for a different Payroll posting operation.', 409);
          }
          return {
            id: Number(sameKey.id),
            replay: true,
            completed: sameKey.status === 'COMPLETED' && sameKey.responseJson ? JSON.parse(sameKey.responseJson) : null,
          };
        }
        const sameBatch = db.prepare(
          'SELECT id FROM payroll_posting_operations WHERE ledger_id = ? AND calculation_batch_id = ?'
        ).get(activeLedger.id, batchId);
        if (sameBatch) throw new HttpError('This calculation batch already has a posting operation; retry it with the original Idempotency-Key.', 409);
        const info = db.prepare(
          "INSERT INTO payroll_posting_operations (ledger_id, idempotency_key, payload_hash, payload_json, status, calculation_batch_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'PENDING_BOOKS', ?, ?, ?)"
        ).run(activeLedger.id, operationKey, payloadHash, payloadJson, batchId, utcNowIso(), utcNowIso());
        return { id: Number(info.lastInsertRowid), replay: false, completed: null };
      });
      if (operation.replay) {
        const saved = db.prepare(
          'SELECT payload_json AS payloadJson FROM payroll_posting_operations WHERE id = ?'
        ).get(operation.id);
        postingPayload = JSON.parse(saved.payloadJson);
      }
    }

    const persistedIntent = db.prepare(
      'SELECT payload_hash AS payloadHash, payload_json AS payloadJson FROM payroll_posting_operations WHERE id = ?'
    ).get(operation.id);
    if (!persistedIntent || crypto.createHash('sha256').update(persistedIntent.payloadJson).digest('hex') !== persistedIntent.payloadHash) {
      throw new HttpError('Persisted Payroll posting intent failed its integrity check and requires administrator recovery.', 500);
    }
    try {
      postingPayload = JSON.parse(persistedIntent.payloadJson);
    } catch {
      throw new HttpError('Persisted Payroll posting intent is unreadable and requires administrator recovery.', 500);
    }
    if (postingPayload.calculationBatchId !== batchId || postingPayload.calculationBatchHash !== batch.payload_hash ||
        postingPayload.entityId !== normalizedEntityId || postingPayload.currency !== batchCurrency) {
      throw new HttpError('Persisted Payroll posting intent no longer matches its immutable calculation batch.', 409);
    }
    if (!Array.isArray(postingPayload.acknowledgementFacts)) {
      throw new HttpError('Persisted Payroll posting intent has no acknowledgement evidence snapshot.', 500);
    }
    acknowledgementFacts = postingPayload.acknowledgementFacts;
    for (const acknowledgement of acknowledgementFacts) {
      assertCurrencyMatch(batchCurrency, acknowledgement.currency);
    }
    if (operation.completed) return { ...operation.completed, idempotentReplay: true };

    const commandResult = accountingCommands.executeCommand({
      commandType: 'journal.post_external',
      sourceSystem: 'entry.payroll',
      externalReference: 'payroll-calculation-batch:' + batchId,
      payload: {
        date: batch.pay_date,
        description: postingPayload.description,
        reference: 'entry.payroll:calculation-batch:' + batchId,
        lines: postingPayload.journalLines,
      },
    }, activeLedger.id, actor);
    const journalEntry = commandResult?.result;
    if (!journalEntry?.id) {
      throw new HttpError('Books did not return a committed journal entry for the calculated Payroll posting.', 502);
    }

    return runInTransaction(db, () => {
      const latest = db.prepare(
        'SELECT status, response_json AS responseJson FROM payroll_posting_operations WHERE id = ?'
      ).get(operation.id);
      if (latest?.status === 'COMPLETED' && latest.responseJson) {
        return { ...JSON.parse(latest.responseJson), idempotentReplay: true };
      }
      const roleAccountIds = postingPayload.roleAccountIds;
      const runInfo = db.prepare(`INSERT INTO payroll_runs (
        ledger_id, pay_period_start, pay_period_end, pay_date, description,
        total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents, total_super_benefit_cents, total_net_pay_cents,
        cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id, tax_payable_account_id, super_payable_account_id,
        journal_entry_id, created_by_user_id, created_by_username, created_at, posting_operation_id, currency, currency_verified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        activeLedger.id, batch.pay_period_start, batch.pay_period_end, batch.pay_date, postingPayload.description,
        postingPayload.totals.grossCents, postingPayload.totals.employerTaxCents,
        postingPayload.totals.taxWithheldCents, postingPayload.totals.superBenefitCents, postingPayload.totals.netPayCents,
        roleAccountIds.NET_PAY_CLEARING, roleAccountIds.GROSS_WAGES_EXPENSE,
        roleAccountIds.PAYROLL_TAX_EXPENSE || roleAccountIds.EMPLOYER_SUPER_EXPENSE || null,
        roleAccountIds.PAYG_WITHHOLDING_PAYABLE || roleAccountIds.PAYROLL_TAX_PAYABLE || null,
        roleAccountIds.SUPER_PAYABLE || null,
        Number(journalEntry.id), actor?.id ? Number(actor.id) : null, actor?.username || 'system', utcNowIso(), operation.id, batchCurrency, 1
      );
      const runId = Number(runInfo.lastInsertRowid);
      const linkInfo = db.prepare(
        'INSERT INTO payroll_run_calculation_links (payroll_run_id, calculation_batch_id, linked_at) VALUES (?, ?, ?)'
      ).run(runId, batchId, utcNowIso());
      const linkId = Number(linkInfo.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO payroll_lines (run_id, employee_name, gross_cents, employer_tax_cents, tax_withheld_cents, super_benefit_cents, net_pay_cents) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const insertLineLink = db.prepare(
        'INSERT INTO payroll_run_calculation_line_links (run_calculation_link_id, payroll_line_id, calculation_line_id) VALUES (?, ?, ?)'
      );
      for (const line of workerFacts) {
        const info = insertLine.run(
          runId, line.employeeName, line.grossCents, line.employerTaxCents,
          line.taxWithheldCents, line.superBenefitCents, line.netPayCents
        );
        const payrollLineId = Number(info.lastInsertRowid);
        insertLineLink.run(linkId, payrollLineId, line.calculationLineId);
        for (const acknowledgement of acknowledgementFacts.filter((item) => item.calculationLineId === line.calculationLineId)) {
          const eventId = `payroll-deduction:${runId}:${payrollLineId}:${acknowledgement.deductionId}`;
          const identityHash = crypto.createHash('sha256')
            .update(`${acknowledgement.agreementId}|${acknowledgement.componentType}|${acknowledgement.sourceReference}`)
            .digest('hex');
          const acknowledgementKey = `entry.pay:${runId}:${payrollLineId}:${identityHash}`;
          const acknowledgementCurrency = assertCurrencyMatch(batchCurrency, acknowledgement.currency);
          const envelope = {
            eventType: 'PAYROLL_DEDUCTION_ACKNOWLEDGED',
            schemaVersion: 1,
            producerModule: 'entry.pay',
            eventId,
            idempotencyKey: acknowledgementKey,
            payload: {
              payrollRunId: runId,
              payrollLineId,
              payrollJournalEntryId: Number(journalEntry.id),
              agreementId: acknowledgement.agreementId,
              profileId: acknowledgement.profileId,
              deedId: acknowledgement.deedId,
              employeeRef: acknowledgement.employeeRef,
              componentType: acknowledgement.componentType,
              amountCents: acknowledgement.amountCents,
              currency: acknowledgementCurrency,
              effectiveDate: acknowledgement.effectiveDate,
              payDate: batch.pay_date,
              sourceReference: acknowledgement.sourceReference,
              evidence: acknowledgement.evidence,
            },
          };
          const ackInfo = db.prepare(
            "INSERT INTO payroll_acknowledgement_outbox (event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, status, created_at) VALUES (?, ?, ?, ?, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', ?, 'pending', ?)"
          ).run(eventId, acknowledgementKey, postingPayload.entityId, activeLedger.id, JSON.stringify(envelope), utcNowIso());
          attachOutboxProvenance(db, 'payroll_acknowledgement_outbox', Number(ackInfo.lastInsertRowid), actor, {
            sourceActionRef: 'payroll.run.post_and_acknowledge',
            sourceRecordRef: `payroll_runs:${runId}`,
            sourceEventRef: `payroll_acknowledgement_outbox:${Number(ackInfo.lastInsertRowid)}`,
            fallbackSystemActorId: 'system:payroll.internal',
          });
        }
      }
      const obligations = correlateAndPersistObligations(db, {
        activeLedger,
        runId,
        batchId,
        operationId: operation.id,
        postingPayload,
        journalEntry,
        nowIso: utcNowIso(),
      });
      const run = listPayrollRuns(activeLedger.id).find((item) => item.id === runId);
      const response = { run, journalEntry, obligations };
      db.prepare(
        "UPDATE payroll_posting_operations SET status = 'COMPLETED', journal_entry_id = ?, payroll_run_id = ?, response_json = ?, updated_at = ? WHERE id = ? AND status = 'PENDING_BOOKS'"
      ).run(Number(journalEntry.id), runId, JSON.stringify(response), utcNowIso(), operation.id);
      return { ...response, idempotentReplay: operation.replay };
    });
  }

  return {
    listPayrollRuns,
    createPayrollRun,
    createPayrollRunFromCalculationBatch,
  };
}
