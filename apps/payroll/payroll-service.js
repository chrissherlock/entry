/**
 * Payroll CSV parsing and payroll run recording, computing gross wages,
 * employer taxes, tax withholdings, superannuation/benefits, and net pay
 * with balanced general ledger postings.
 */

import crypto from 'node:crypto';
import { normalizeUtcTimestamp, utcNowIso, runInTransaction } from '../../src/models/ledger/db.js';
import { LedgerError, validateDate } from '../../src/models/ledger/ledger.js';
import {
  findActiveAccount,
  formatCentsToDecimal,
  parseNonNegativeCents,
  parsePositiveCents,
} from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { calculateEmployeePayLine } from './gross-to-net.js';
import {
  listPayrollAccountRoleMappingHistory,
  resolvePayrollAccountRoleMappings,
  savePayrollAccountRoleMappings,
} from './accounting-configuration.js';

function splitCsvRow(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses an RFC-4180 payroll CSV (header + rows: Employee, Gross, Employer Tax, Tax Withheld, Super/Benefits).
 */
export function parsePayrollCsv(csvText) {
  const raw = String(csvText || '').trim();
  if (!raw) return [];
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];

  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = splitCsvRow(lines[i]);
    if (i === 0 && /employee|name/i.test(cols[0] || '')) {
      continue; // skip header row
    }
    const employeeName = cols[0] || '';
    if (!employeeName) continue;
    const grossCents = parsePositiveCents(cols[1] || '0', `CSV row ${i + 1} Gross`);
    const employerTaxCents = parseNonNegativeCents(cols[2] || '0', `CSV row ${i + 1} Employer Tax`);
    const taxWithheldCents = parseNonNegativeCents(cols[3] || '0', `CSV row ${i + 1} Tax Withheld`);
    const superBenefitCents = parseNonNegativeCents(cols[4] || '0', `CSV row ${i + 1} Super/Benefits`);
    rows.push({
      employeeName,
      grossCents,
      employerTaxCents,
      taxWithheldCents,
      superBenefitCents,
    });
  }
  return rows;
}

export function createPayroll(db, ledger, { entryDb = db, accountingCommands = null } = {}) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function listPayrollRuns(ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new LedgerError('Permission "payroll.manage" is required to view payroll runs.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, pay_period_start AS payPeriodStart,
          pay_period_end AS payPeriodEnd, pay_date AS payDate, description,
          total_gross_cents AS totalGrossCents, total_employer_tax_cents AS totalEmployerTaxCents,
          total_tax_withheld_cents AS totalTaxWithheldCents,
          total_super_benefit_cents AS totalSuperBenefitCents,
          total_net_pay_cents AS totalNetPayCents,
          journal_entry_id AS journalEntryId, created_by_username AS createdByUsername,
          created_at AS createdAt,
          (SELECT calculation_batch_id FROM payroll_run_calculation_links WHERE payroll_run_id = payroll_runs.id) AS calculationBatchId
        FROM payroll_runs
        WHERE ledger_id = ?
        ORDER BY pay_date DESC, id DESC
      `)
      .all(activeLedger.id);

    const lineStmt = db.prepare(`
      SELECT payroll_lines.id, employee_name AS employeeName, gross_cents AS grossCents,
             calc_link.calculation_line_id AS calculationLineId,
             employer_tax_cents AS employerTaxCents, tax_withheld_cents AS taxWithheldCents,
             super_benefit_cents AS superBenefitCents, net_pay_cents AS netPayCents
      FROM payroll_lines
      LEFT JOIN payroll_run_calculation_line_links calc_link ON calc_link.payroll_line_id = payroll_lines.id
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
      throw new LedgerError('Permission "payroll.manage" is required to record payroll runs.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const validStart = validateDate(payPeriodStart).slice(0, 10);
    const validEnd = validateDate(payPeriodEnd).slice(0, 10);
    const validPayDate = validateDate(payDate).slice(0, 10);

    const parsedLines =
      typeof csvText === 'string' && csvText.trim()
        ? parsePayrollCsv(csvText)
        : (Array.isArray(lines) ? lines : []).map((l, idx) => ({
            employeeName: String(l?.employeeName || '').trim().slice(0, 120),
            grossCents: parsePositiveCents(
              l?.grossCents !== undefined ? l.grossCents : l?.gross,
              `Employee ${idx + 1} Gross`
            ),
            employerTaxCents: parseNonNegativeCents(
              l?.employerTaxCents !== undefined ? l.employerTaxCents : l?.employerTax,
              `Employee ${idx + 1} Employer Tax`
            ),
            taxWithheldCents: parseNonNegativeCents(
              l?.taxWithheldCents !== undefined ? l.taxWithheldCents : l?.taxWithheld,
              `Employee ${idx + 1} Tax Withheld`
            ),
            superBenefitCents: parseNonNegativeCents(
              l?.superBenefitCents !== undefined ? l.superBenefitCents : l?.superBenefit,
              `Employee ${idx + 1} Super/Benefits`
            ),
          }));

    if (!parsedLines.length) {
      throw new LedgerError('Provide at least one employee payroll line or a valid CSV.', 400);
    }

    let totalGrossCents = 0;
    let totalEmployerTaxCents = 0;
    let totalTaxWithheldCents = 0;
    let totalSuperBenefitCents = 0;
    let totalNetPayCents = 0;

    const normalizedLines = parsedLines.map((l, idx) => {
      if (!l.employeeName) {
        throw new LedgerError(`Employee ${idx + 1}: name is required.`, 400);
      }
      if (l.taxWithheldCents > l.grossCents) {
        throw new LedgerError(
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
      throw new LedgerError('Cash/Bank Account must be an Asset account.', 400);
    }
    const wagesAcc = findActiveAccount(entryDb, activeLedger.id, wagesExpenseAccountId, 'Wages & Salaries Expense');
    if (wagesAcc.type !== 'expense') {
      throw new LedgerError('Wages & Salaries Account must be an Expense account.', 400);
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
      throw new LedgerError('Payroll Tax Payable Account must be a Liability account.', 400);
    }

    const superPayableAcc =
      totalSuperBenefitCents > 0
        ? superPayableAccountId
          ? findActiveAccount(entryDb, activeLedger.id, superPayableAccountId, 'Super / Benefits Payable Liability')
          : taxPayableAcc
        : null;
    if (superPayableAcc && superPayableAcc.type !== 'liability') {
      throw new LedgerError('Super / Benefits Payable Account must be a Liability account.', 400);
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
          journal_entry_id, created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          activeLedger.id, validStart, validEnd, validPayDate, cleanDesc, totalGrossCents, totalEmployerTaxCents,
          totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents, Number(cashAcc.id), Number(wagesAcc.id),
          payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null, taxPayableAcc ? Number(taxPayableAcc.id) : null,
          superPayableAcc ? Number(superPayableAcc.id) : null, Number(journalEntry.id), actor && actor.id ? Number(actor.id) : null,
          actor && actor.username || 'system', utcNowIso()
        );
        const runId = Number(info.lastInsertRowid);
        const insertLine = db.prepare('INSERT INTO payroll_lines (run_id, employee_name, gross_cents, employer_tax_cents, tax_withheld_cents, super_benefit_cents, net_pay_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const line of normalizedLines) insertLine.run(runId, line.employeeName, line.grossCents, line.employerTaxCents, line.taxWithheldCents, line.superBenefitCents, line.netPayCents);
        const run = listPayrollRuns(activeLedger.id).find((item) => item.id === runId);
        return { run, journalEntry };
      });
    }

    const operationKey = String(idempotencyKey || crypto.randomUUID()).trim();
    if (!operationKey || operationKey.length > 100) throw new LedgerError('A stable Idempotency-Key of at most 100 characters is required to post a payroll run.', 400);
    const postingPayload = {
      payPeriodStart: validStart, payPeriodEnd: validEnd, payDate: validPayDate, description: cleanDesc,
      totalGrossCents, totalEmployerTaxCents, totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents,
      cashAccountId: Number(cashAcc.id), wagesExpenseAccountId: Number(wagesAcc.id),
      payrollTaxExpenseAccountId: payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null,
      taxPayableAccountId: taxPayableAcc ? Number(taxPayableAcc.id) : null,
      superPayableAccountId: superPayableAcc ? Number(superPayableAcc.id) : null,
      lines: normalizedLines, journalLines: jeLines,
    };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(postingPayload)).digest('hex');
    const payloadJson = JSON.stringify(postingPayload);
    const operation = runInTransaction(db, () => {
      const prior = db.prepare('SELECT id, payload_hash AS payloadHash, status, response_json AS responseJson FROM payroll_posting_operations WHERE ledger_id = ? AND idempotency_key = ?').get(activeLedger.id, operationKey);
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new LedgerError('Idempotency-Key was already used for a different payroll run payload.', 409);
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
    if (!journalEntry || !journalEntry.id) throw new LedgerError('Books did not return a committed journal entry for the payroll posting operation.', 502);
    return runInTransaction(db, () => {
      const latest = db.prepare('SELECT status, response_json AS responseJson FROM payroll_posting_operations WHERE id = ?').get(operation.id);
      if (latest?.status === 'COMPLETED' && latest.responseJson) {
        return { ...JSON.parse(latest.responseJson), idempotentReplay: true };
      }
      const runInfo = db.prepare(`INSERT INTO payroll_runs (
        ledger_id, pay_period_start, pay_period_end, pay_date, description,
        total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents, total_super_benefit_cents, total_net_pay_cents,
        cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id, tax_payable_account_id, super_payable_account_id,
        journal_entry_id, created_by_user_id, created_by_username, created_at, posting_operation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        activeLedger.id, validStart, validEnd, validPayDate, cleanDesc,
        totalGrossCents, totalEmployerTaxCents, totalTaxWithheldCents, totalSuperBenefitCents, totalNetPayCents,
        Number(cashAcc.id), Number(wagesAcc.id), payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null,
        taxPayableAcc ? Number(taxPayableAcc.id) : null, superPayableAcc ? Number(superPayableAcc.id) : null,
        Number(journalEntry.id), actor && actor.id ? Number(actor.id) : null, actor && actor.username || 'system', utcNowIso(), operation.id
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

  function createPayrollCalculationBatch(
    {
      idempotencyKey,
      payPeriodStart,
      payPeriodEnd,
      payDate,
      description = '',
      calculationVersion = 'ENTRY_PAY_GROSS_TO_NET_V1',
      workers = [],
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new LedgerError('Permission "payroll.manage" is required to calculate payroll.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const idem = String(idempotencyKey || '').trim();
    if (!idem || idem.length > 200) throw new LedgerError('A stable Idempotency-Key is required for a payroll calculation batch.', 400);
    const validStart = validateDate(payPeriodStart).slice(0, 10);
    const validEnd = validateDate(payPeriodEnd).slice(0, 10);
    const validPayDate = validateDate(payDate).slice(0, 10);
    if (validStart > validEnd || validPayDate < validEnd) {
      throw new LedgerError('Payroll period dates and pay date are inconsistent.', 400);
    }
    if (String(calculationVersion) !== 'ENTRY_PAY_GROSS_TO_NET_V1') {
      throw new LedgerError('Unsupported payroll calculation version.', 400);
    }
    if (!Array.isArray(workers) || workers.length === 0) {
      throw new LedgerError('At least one worker calculation is required.', 400);
    }
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify({
      ledgerId: activeLedger.id, validStart, validEnd, validPayDate, description, calculationVersion, workers,
    })).digest('hex');
    const prior = db.prepare(
      'SELECT id, payload_hash FROM payroll_calculation_batches WHERE ledger_id = ? AND idempotency_key = ?'
    ).get(activeLedger.id, idem);
    if (prior) {
      if (prior.payload_hash !== payloadHash) {
        throw new LedgerError('Idempotency-Key was already used for a different payroll calculation payload.', 409);
      }
      return { ...getPayrollCalculationBatch(Number(prior.id), activeLedger.id, actor), idempotentReplay: true };
    }

    const allowedPreTaxTypes = new Set(['NOVATED_PRE_TAX', 'SALARY_SACRIFICED_SUPER', 'OTHER_PRE_TAX']);
    const allowedPostTaxTypes = new Set(['NOVATED_ECM', 'OTHER_POST_TAX']);
    const cents = (value, label) => {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 0) throw new LedgerError(label + ' must be a non-negative integer-cent amount.', 400);
      return n;
    };
    const evidenceJson = (value, label) => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
        throw new LedgerError(label + ' requires non-empty evidence.', 400);
      }
      return JSON.stringify(value);
    };
    const seenWorkers = new Set();
    const calculated = workers.map((worker, index) => {
      const workerId = String(worker?.workerId || '').trim();
      if (!workerId || workerId.length > 120) throw new LedgerError('Worker ' + (index + 1) + ' requires a stable workerId.', 400);
      if (seenWorkers.has(workerId)) throw new LedgerError('Duplicate workerId in payroll calculation batch: ' + workerId, 409);
      seenWorkers.add(workerId);
      const ruleFields = ['oteRuleCode', 'oteRuleVersion', 'superRuleCode', 'superRuleVersion',
        'paygRuleCode', 'paygRuleVersion', 'payrollTaxRuleCode', 'payrollTaxRuleVersion', 'ruleEffectiveFrom'];
      for (const field of ruleFields) {
        if (!String(worker[field] || '').trim()) throw new LedgerError('Worker ' + workerId + ' requires ' + field + '.', 400);
      }
      const ruleEvidence = evidenceJson(worker.ruleEvidence, 'Payroll calculation rules');
      const ruleEffectiveFrom = validateDate(worker.ruleEffectiveFrom).slice(0, 10);
      const ruleEffectiveTo = worker.ruleEffectiveTo ? validateDate(worker.ruleEffectiveTo).slice(0, 10) : null;
      if (ruleEffectiveFrom > validStart || (ruleEffectiveTo && ruleEffectiveTo < validEnd)) {
        throw new LedgerError('Worker ' + workerId + ' payroll rules do not cover the entire pay period.', 409);
      }
      if (worker.paygWithheldCents === undefined || worker.superRateBps === undefined ||
          worker.employerPayrollTaxCents === undefined) {
        throw new LedgerError('Worker ' + workerId + ' requires explicit PAYG withholding, SG rate and employer payroll-tax amount; defaults are not inferred.', 400);
      }
      const explicitWorkerInputs = [
        'ordinaryEarningsCents', 'overtimeEarningsCents', 'allowancesCents', 'casualLoadingBps',
        'paygWithheldCents', 'helpWithholdingCents', 'superRateBps', 'employerPayrollTaxCents',
        'protectedNetFloorCents', 'ordinaryHours', 'annualLeaveAccrualRateBps', 'hourlyRateCents',
      ];
      for (const field of explicitWorkerInputs) {
        if (worker[field] === undefined || worker[field] === null) {
          throw new LedgerError('Worker ' + workerId + ' must explicitly supply ' + field + '; zero must be stated when not applicable.', 400);
        }
      }
      if (!Array.isArray(worker.preTaxComponents) || !Array.isArray(worker.postTaxDeductions)) {
        throw new LedgerError('Worker ' + workerId + ' must explicitly supply preTaxComponents and postTaxDeductions arrays, even when empty.', 400);
      }
      const preTaxComponents = worker.preTaxComponents;
      const postTaxComponents = worker.postTaxDeductions;
      const sourceReferences = new Set();
      let preTaxDeductionsCents = 0;
      const normalizedPreTax = preTaxComponents.map((component, componentIndex) => {
        const componentType = String(component?.componentType || '').toUpperCase();
        if (!allowedPreTaxTypes.has(componentType)) throw new LedgerError('Unsupported pre-tax component type for worker ' + workerId + '.', 400);
        const amountCents = cents(component?.amountCents, 'Pre-tax component ' + (componentIndex + 1));
        const effectiveDate = validateDate(component?.effectiveDate).slice(0, 10);
        if (effectiveDate < validStart || effectiveDate > validEnd) {
          throw new LedgerError('Pre-tax component effective date must fall within the pay period.', 409);
        }
        const sourceReference = String(component?.sourceReference || '').trim();
        if (!sourceReference) throw new LedgerError('Pre-tax component sourceReference is required.', 400);
        if (sourceReferences.has(sourceReference)) throw new LedgerError('Deduction source references must be unique within a worker pay line.', 409);
        sourceReferences.add(sourceReference);
        if (['NOVATED_PRE_TAX', 'SALARY_SACRIFICED_SUPER'].includes(componentType) && !String(component?.agreementId || '').trim() && componentType === 'NOVATED_PRE_TAX') {
          throw new LedgerError('NOVATED_PRE_TAX requires a stable employee-vehicle agreementId.', 400);
        }
        const evidence = evidenceJson(component?.evidence, 'Pre-tax component');
        preTaxDeductionsCents += amountCents;
        return {
          componentCode: String(component?.code || componentType).trim(),
          componentType,
          amountCents,
          agreementId: component?.agreementId ? String(component.agreementId).trim() : null,
          effectiveDate,
          sourceReference,
          evidenceJson: evidence,
        };
      });
      const normalizedPostTax = postTaxComponents.map((component, componentIndex) => {
        const componentType = String(component?.componentType || 'OTHER_POST_TAX').toUpperCase();
        if (!allowedPostTaxTypes.has(componentType)) throw new LedgerError('Unsupported post-tax component type for worker ' + workerId + '.', 400);
        const amountCents = cents(component?.amountCents, 'Post-tax component ' + (componentIndex + 1));
        const effectiveDate = validateDate(component?.effectiveDate).slice(0, 10);
        if (effectiveDate < validStart || effectiveDate > validEnd) {
          throw new LedgerError('Post-tax component effective date must fall within the pay period.', 409);
        }
        const sourceReference = String(component?.sourceReference || '').trim();
        if (!sourceReference) throw new LedgerError('Post-tax component sourceReference is required.', 400);
        if (sourceReferences.has(sourceReference)) throw new LedgerError('Deduction source references must be unique within a worker pay line.', 409);
        sourceReferences.add(sourceReference);
        if (componentType === 'NOVATED_ECM' && !String(component?.agreementId || '').trim()) {
          throw new LedgerError('NOVATED_ECM requires a stable employee-vehicle agreementId.', 400);
        }
        const evidence = evidenceJson(component?.evidence, 'Post-tax component');
        return {
          code: String(component?.code || componentType).trim(),
          componentType,
          agreementId: component?.agreementId ? String(component.agreementId).trim() : null,
          amountCents,
          priorityRank: Number(component?.priorityRank || 99),
          effectiveDate,
          sourceReference,
          evidence: JSON.parse(evidence),
        };
      });
      const superRateBps = cents(worker.superRateBps, 'SG rate in basis points');
      const employerPayrollTaxCents = cents(worker.employerPayrollTaxCents, 'Employer payroll tax');
      const casualLoadingBps = cents(worker.casualLoadingBps, 'Casual loading rate');
      const annualLeaveAccrualRateBps = cents(worker.annualLeaveAccrualRateBps, 'Annual leave accrual rate');
      const ordinaryHours = Number(worker.ordinaryHours);
      if (!Number.isFinite(ordinaryHours) || ordinaryHours < 0) throw new LedgerError('Ordinary hours must be a non-negative number.', 400);
      if ([superRateBps, casualLoadingBps, annualLeaveAccrualRateBps].some((rate) => rate > 10000)) {
        throw new LedgerError('Payroll percentage rates must not exceed 10000 basis points.', 400);
      }
      const paygWithheldCents = cents(worker.paygWithheldCents, 'PAYG withholding');
      const helpWithholdingCents = cents(worker.helpWithholdingCents, 'HELP withholding');
      const calculation = calculateEmployeePayLine({
        workerId,
        workerName: String(worker.workerName || '').trim().slice(0, 120),
        ordinaryEarningsCents: cents(worker.ordinaryEarningsCents, 'Ordinary earnings'),
        overtimeEarningsCents: cents(worker.overtimeEarningsCents, 'Overtime earnings'),
        allowancesCents: cents(worker.allowancesCents, 'Allowances'),
        casualLoadingBps,
        oteEarningsCents: worker.oteEarningsCents === undefined || worker.oteEarningsCents === null
          ? null : cents(worker.oteEarningsCents, 'OTE basis'),
        preTaxDeductionsCents,
        paygWithheldCents,
        helpWithholdingCents,
        postTaxDeductions: normalizedPostTax,
        protectedNetFloorCents: cents(worker.protectedNetFloorCents, 'Protected net-pay floor'),
        superRateBps,
        employerPayrollTaxCents,
        ordinaryHours,
        annualLeaveAccrualRateBps,
        hourlyRateCents: cents(worker.hourlyRateCents, 'Hourly rate'),
      });
      if (!calculation.journalSynthesis.balanced) {
        throw new LedgerError('Worker ' + workerId + ' gross-to-net journal synthesis is not balanced.', 422);
      }
      return {
        workerId,
        workerName: calculation.workerName,
        calculation,
        preTaxComponents: normalizedPreTax,
        postTaxComponents: normalizedPostTax,
        ruleEvidence: {
          oteRuleCode: String(worker.oteRuleCode), oteRuleVersion: String(worker.oteRuleVersion),
          superRuleCode: String(worker.superRuleCode), superRuleVersion: String(worker.superRuleVersion),
          paygRuleCode: String(worker.paygRuleCode), paygRuleVersion: String(worker.paygRuleVersion),
          payrollTaxRuleCode: String(worker.payrollTaxRuleCode), payrollTaxRuleVersion: String(worker.payrollTaxRuleVersion),
          ruleEffectiveFrom, ruleEffectiveTo, ruleEvidence: JSON.parse(ruleEvidence),
        },
      };
    });

    const totals = {
      gross: 0, ote: 0, preTax: 0, taxable: 0, payg: 0, help: 0,
      postTax: 0, net: 0, super: 0, payrollTax: 0, leave: 0,
    };
    for (const row of calculated) {
      const c = row.calculation;
      totals.gross += c.grossEarningsCents;
      totals.ote += c.oteCents;
      totals.preTax += c.preTaxDeductionsCents;
      totals.taxable += c.taxableGrossCents;
      totals.payg += c.paygWithheldCents;
      totals.help += c.helpWithholdingCents;
      totals.postTax += c.totalPostTaxCents;
      totals.net += c.netPayCents;
      totals.super += c.employerSuperCents;
      totals.payrollTax += c.employerPayrollTaxCents;
      totals.leave += c.leaveLiabilityDeltaCents;
    }
    if (!Object.values(totals).every(Number.isSafeInteger)) {
      throw new LedgerError('Payroll calculation batch exceeds the safe integer-cent range.', 422);
    }

    return runInTransaction(db, () => {
      const priorInTransaction = db.prepare(
        'SELECT id, payload_hash FROM payroll_calculation_batches WHERE ledger_id = ? AND idempotency_key = ?'
      ).get(activeLedger.id, idem);
      if (priorInTransaction) {
        if (priorInTransaction.payload_hash !== payloadHash) {
          throw new LedgerError('Idempotency-Key was already used for a different payroll calculation payload.', 409);
        }
        return { ...getPayrollCalculationBatch(Number(priorInTransaction.id), activeLedger.id, actor), idempotentReplay: true };
      }
      const info = db.prepare(
        'INSERT INTO payroll_calculation_batches (ledger_id, pay_period_start, pay_period_end, pay_date, description, ' +
        'calculation_version, idempotency_key, payload_hash, total_gross_cents, total_ote_cents, total_pre_tax_deductions_cents, ' +
        'total_taxable_gross_cents, total_payg_withheld_cents, total_help_withholding_cents, total_post_tax_deductions_cents, ' +
        'total_net_pay_cents, total_employer_super_cents, total_employer_payroll_tax_cents, total_leave_liability_delta_cents, ' +
        'created_by_username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        activeLedger.id, validStart, validEnd, validPayDate, String(description || '').slice(0, 200),
        String(calculationVersion), idem, payloadHash, totals.gross, totals.ote, totals.preTax, totals.taxable,
        totals.payg, totals.help, totals.postTax, totals.net, totals.super, totals.payrollTax, totals.leave,
        actor?.username || 'system', utcNowIso()
      );
      const batchId = Number(info.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO payroll_calculation_lines (batch_id, worker_id, worker_name, gross_earnings_cents, ote_cents, ' +
        'pre_tax_deductions_cents, taxable_gross_cents, payg_withheld_cents, help_withholding_cents, post_tax_deductions_cents, ' +
        'net_pay_cents, employer_super_cents, employer_payroll_tax_cents, leave_liability_delta_cents, journal_synthesis_json, calculation_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insertDeduction = db.prepare(
        'INSERT INTO payroll_calculation_deductions (payroll_line_id, component_code, component_type, requested_cents, applied_cents, ' +
        'shortfall_cents, agreement_id, effective_date, source_reference, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const row of calculated) {
        const c = row.calculation;
        const lineInfo = insertLine.run(
          batchId, row.workerId, row.workerName, c.grossEarningsCents, c.oteCents,
          c.preTaxDeductionsCents, c.taxableGrossCents, c.paygWithheldCents, c.helpWithholdingCents,
          c.totalPostTaxCents, c.netPayCents, c.employerSuperCents, c.employerPayrollTaxCents,
          c.leaveLiabilityDeltaCents, JSON.stringify(c.journalSynthesis),
          JSON.stringify({ ...c, ruleEvidence: row.ruleEvidence })
        );
        const lineId = Number(lineInfo.lastInsertRowid);
        for (const component of row.preTaxComponents) {
          insertDeduction.run(
            lineId, component.componentCode, component.componentType, component.amountCents, component.amountCents,
            0, component.agreementId, component.effectiveDate, component.sourceReference, component.evidenceJson
          );
        }
        for (const component of row.postTaxComponents) {
          const applied = c.appliedPostTax.find((x) => x.code === component.code &&
            x.componentType === component.componentType && x.agreementId === component.agreementId &&
            x.sourceReference === component.sourceReference);
          if (!applied) throw new LedgerError('Calculated post-tax component could not be matched to its source evidence.', 500);
          insertDeduction.run(
            lineId, component.code, component.componentType, applied.requestedCents, applied.appliedCents,
            applied.shortfallCents, component.agreementId, component.effectiveDate, component.sourceReference,
            JSON.stringify(component.evidence)
          );
        }
      }
      return { ...getPayrollCalculationBatch(batchId, activeLedger.id, actor), idempotentReplay: false };
    });
  }

  function getPayrollCalculationBatch(batchId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new LedgerError('Permission "payroll.manage" is required to view payroll calculations.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const batch = db.prepare('SELECT * FROM payroll_calculation_batches WHERE id = ? AND ledger_id = ?')
      .get(Number(batchId), activeLedger.id);
    if (!batch) throw new LedgerError('Payroll calculation batch not found.', 404);
    const lines = db.prepare('SELECT * FROM payroll_calculation_lines WHERE batch_id = ? ORDER BY id').all(batch.id);
    const deductions = db.prepare('SELECT * FROM payroll_calculation_deductions WHERE payroll_line_id = ? ORDER BY id');
    return {
      ...batch,
      lines: lines.map((line) => ({
        ...line,
        calculation: JSON.parse(line.calculation_json),
        journalSynthesis: JSON.parse(line.journal_synthesis_json),
        deductions: deductions.all(line.id),
      })),
    };
  }

  function listPayrollAccountMappings(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return listPayrollAccountRoleMappingHistory(db, activeLedger.id);
  }

  function savePayrollAccountMappings(payload, ledgerId = null, actor = null) {
    const canConfigure = actor && (
      actor.activeDuty === 'admin' || actor.role === 'admin' || actor.role === 'owner' ||
      actorHasPermission(actor, 'settings.system')
    );
    if (!canConfigure) throw new LedgerError('Administrator or Owner privileges are required to modify Payroll accounting configuration.', 403);
    const activeLedger = resolveActiveLedger(ledgerId);
    return savePayrollAccountRoleMappings(db, entryDb, activeLedger, payload, actor);
  }

  function resolvePayrollAccountMappings(roles, effectiveDate, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    return resolvePayrollAccountRoleMappings(db, entryDb, activeLedger, effectiveDate, roles);
  }

  return {
    listPayrollRuns,
    createPayrollRun,
    createPayrollCalculationBatch,
    getPayrollCalculationBatch,
    listPayrollAccountMappings,
    savePayrollAccountMappings,
    resolvePayrollAccountMappings,
  };
}
