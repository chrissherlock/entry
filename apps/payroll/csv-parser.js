/**
 * Pure RFC-4180 Payroll CSV parser extracted from payroll-service.js (#923).
 */

import {
  parseNonNegativeDecimalToCents,
  parsePositiveDecimalToCents,
} from '../../src/models/ledger/accounting-helpers.js';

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
    const grossCents = parsePositiveDecimalToCents(cols[1] || '0', `CSV row ${i + 1} Gross`);
    const employerTaxCents = parseNonNegativeDecimalToCents(cols[2] || '0', `CSV row ${i + 1} Employer Tax`);
    const taxWithheldCents = parseNonNegativeDecimalToCents(cols[3] || '0', `CSV row ${i + 1} Tax Withheld`);
    const superBenefitCents = parseNonNegativeDecimalToCents(cols[4] || '0', `CSV row ${i + 1} Super/Benefits`);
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
