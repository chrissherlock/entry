/**
 * Payroll CSV parsing and payroll run recording, computing gross wages,
 * employer taxes, tax withholdings, superannuation/benefits, and net pay
 * with balanced general ledger postings.
 */

import { normalizeUtcTimestamp, utcNowIso, runInTransaction } from '../../src/models/ledger/db.js';
import { LedgerError, validateDate } from '../../src/models/ledger/ledger.js';
import {
  findActiveAccount,
  formatCentsToDecimal,
  parseNonNegativeCents,
  parsePositiveCents,
} from '../../src/models/ledger/accounting-helpers.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';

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

export function createPayroll(db, ledger, { entryDb = db } = {}) {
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
          created_at AS createdAt
        FROM payroll_runs
        WHERE ledger_id = ?
        ORDER BY pay_date DESC, id DESC
      `)
      .all(activeLedger.id);

    const lineStmt = db.prepare(`
      SELECT id, employee_name AS employeeName, gross_cents AS grossCents,
             employer_tax_cents AS employerTaxCents, tax_withheld_cents AS taxWithheldCents,
             super_benefit_cents AS superBenefitCents, net_pay_cents AS netPayCents
      FROM payroll_lines
      WHERE run_id = ?
      ORDER BY id ASC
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
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
      lines: lineStmt.all(r.id).map((l) => ({
        id: Number(l.id),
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

    return runInTransaction(db, () => {
      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validPayDate,
          description: cleanDesc,
          entryType: 'standard',
          lines: jeLines,
        },
        activeLedger.id,
        actor
      );

      const runInfo = db
        .prepare(`
          INSERT INTO payroll_runs (
            ledger_id, pay_period_start, pay_period_end, pay_date, description,
            total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents,
            total_super_benefit_cents, total_net_pay_cents,
            cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id,
            tax_payable_account_id, super_payable_account_id,
            journal_entry_id, created_by_user_id, created_by_username, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          activeLedger.id,
          validStart,
          validEnd,
          validPayDate,
          cleanDesc,
          totalGrossCents,
          totalEmployerTaxCents,
          totalTaxWithheldCents,
          totalSuperBenefitCents,
          totalNetPayCents,
          Number(cashAcc.id),
          Number(wagesAcc.id),
          payrollTaxExpAcc ? Number(payrollTaxExpAcc.id) : null,
          taxPayableAcc ? Number(taxPayableAcc.id) : null,
          superPayableAcc ? Number(superPayableAcc.id) : null,
          journalEntry.id,
          actor?.id ? Number(actor.id) : null,
          actor?.username || 'system',
          utcNowIso()
        );

      const runId = Number(runInfo.lastInsertRowid);
      const insertLine = db.prepare(`
        INSERT INTO payroll_lines (
          run_id, employee_name, gross_cents, employer_tax_cents,
          tax_withheld_cents, super_benefit_cents, net_pay_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const l of normalizedLines) {
        insertLine.run(
          runId,
          l.employeeName,
          l.grossCents,
          l.employerTaxCents,
          l.taxWithheldCents,
          l.superBenefitCents,
          l.netPayCents
        );
      }

      const run = listPayrollRuns(activeLedger.id).find((r) => r.id === runId);
      return { run, journalEntry };
    });
  }

  return {
    listPayrollRuns,
    createPayrollRun,
  };
}
