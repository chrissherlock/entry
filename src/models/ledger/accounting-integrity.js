/**
 * Double-entry line balance validation, immutability guards for posted and
 * reversing journal entries, and full-ledger integrity verification checks.
 */

function buildIntegrityError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function assertBalancedLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw buildIntegrityError('A journal entry must contain at least two lines.');
  }

  let totalDebitCents = 0;
  let totalCreditCents = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] || {};
    const debit = line.debitCents ?? 0;
    const credit = line.creditCents ?? 0;

    if (!Number.isSafeInteger(debit) || debit < 0) {
      throw buildIntegrityError(`Line ${i + 1}: debitCents must be a non-negative integer.`);
    }
    if (!Number.isSafeInteger(credit) || credit < 0) {
      throw buildIntegrityError(`Line ${i + 1}: creditCents must be a non-negative integer.`);
    }
    if ((debit > 0 && credit > 0) || (debit === 0 && credit === 0)) {
      throw buildIntegrityError(
        `Line ${i + 1}: each journal line must have either a positive debit or a positive credit, not both or neither.`
      );
    }

    const nextDebitTotal = totalDebitCents + debit;
    if (!Number.isSafeInteger(nextDebitTotal)) {
      throw buildIntegrityError('Journal entry debit total exceeds the safe integer range.');
    }
    const nextCreditTotal = totalCreditCents + credit;
    if (!Number.isSafeInteger(nextCreditTotal)) {
      throw buildIntegrityError('Journal entry credit total exceeds the safe integer range.');
    }
    totalDebitCents = nextDebitTotal;
    totalCreditCents = nextCreditTotal;
  }

  if (totalDebitCents <= 0) {
    throw buildIntegrityError('Journal entry total must be greater than zero.');
  }
  if (totalDebitCents !== totalCreditCents) {
    throw buildIntegrityError(
      `Journal entry is out of balance: debits (${totalDebitCents}) != credits (${totalCreditCents}).`
    );
  }

  return { totalDebitCents, totalCreditCents, lineCount: lines.length };
}

export function assertImmutableEntryMutationAllowed(entry, operation = 'modify') {
  if (!entry || typeof entry !== 'object') {
    throw buildIntegrityError('Journal entry not found.', 404);
  }
  if (operation === 'void') {
    if (entry.voidedByEntryId || entry.voided_by_entry_id) {
      throw buildIntegrityError('This journal entry has already been voided.', 409);
    }
    if (entry.entryType === 'reversal' || entry.entry_type === 'reversal') {
      throw buildIntegrityError('Reversing entries cannot be voided directly.', 400);
    }
    return true;
  }
  throw buildIntegrityError(
    'Posted journal entries are immutable. Record a reversing entry to correct them.',
    405
  );
}

export function verifyLedgerIntegrity(db, ledgerId = 1) {
  const lid = Number(ledgerId);
  const violations = [];

  // 1. SQLite structural & foreign-key checks
  const fkRows = db.prepare('PRAGMA foreign_key_check').all();
  if (fkRows.length > 0) {
    violations.push({
      code: 'FOREIGN_KEY_VIOLATION',
      message: `Database has ${fkRows.length} foreign key violation(s).`,
      details: fkRows.slice(0, 5),
    });
  }

  const integrityRow = db.prepare('PRAGMA integrity_check(1)').get();
  const integrityVal = integrityRow ? Object.values(integrityRow)[0] : 'unknown';
  if (integrityVal !== 'ok') {
    violations.push({
      code: 'SQLITE_INTEGRITY_FAILED',
      message: `SQLite integrity_check returned "${integrityVal}".`,
    });
  }

  // 2. Per-entry double-entry balance & line count
  const unbalancedEntries = db
    .prepare(
      `SELECT
         je.id,
         COUNT(jl.id) AS lineCount,
         COALESCE(SUM(jl.debit_cents), 0) AS totalDebitCents,
         COALESCE(SUM(jl.credit_cents), 0) AS totalCreditCents
       FROM journal_entries je
       LEFT JOIN journal_lines jl ON jl.entry_id = je.id
       WHERE je.ledger_id = ?
       GROUP BY je.id
       HAVING lineCount < 2
           OR totalDebitCents != totalCreditCents
           OR totalDebitCents <= 0`
    )
    .all(lid);

  for (const row of unbalancedEntries) {
    violations.push({
      code: 'UNBALANCED_ENTRY',
      entryId: Number(row.id),
      message: `Entry #${row.id} is invalid (lines=${row.lineCount}, DR=${row.totalDebitCents}, CR=${row.totalCreditCents}).`,
    });
  }

  // 3. Global Trial Balance
  const tbRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(jl.debit_cents), 0) AS totalDebitCents,
         COALESCE(SUM(jl.credit_cents), 0) AS totalCreditCents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE je.ledger_id = ?`
    )
    .get(lid);

  const totalDebitCents = Number(tbRow?.totalDebitCents || 0);
  const totalCreditCents = Number(tbRow?.totalCreditCents || 0);
  if (totalDebitCents !== totalCreditCents) {
    violations.push({
      code: 'TRIAL_BALANCE_MISMATCH',
      message: `Trial balance mismatch: DR (${totalDebitCents}) != CR (${totalCreditCents}).`,
    });
  }

  // 4. Fundamental Accounting Equation: Assets = Liabilities + Equity + (Income - Expenses)
  const typeRows = db
    .prepare(
      `SELECT
         a.type,
         COALESCE(SUM(jl.debit_cents), 0) AS dr,
         COALESCE(SUM(jl.credit_cents), 0) AS cr
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je ON je.id = jl.entry_id AND je.ledger_id = a.ledger_id
       WHERE a.ledger_id = ?
       GROUP BY a.type`
    )
    .all(lid);

  const byType = new Map(typeRows.map((r) => [r.type, { dr: Number(r.dr), cr: Number(r.cr) }]));
  const netDebit = (t) => (byType.get(t)?.dr || 0) - (byType.get(t)?.cr || 0);
  const netCredit = (t) => (byType.get(t)?.cr || 0) - (byType.get(t)?.dr || 0);

  const assetsCents = netDebit('asset');
  const liabilitiesCents = netCredit('liability');
  const equityCents = netCredit('equity');
  const incomeCents = netCredit('income');
  const expenseCents = netDebit('expense');
  const netIncomeCents = incomeCents - expenseCents;
  const equationDiffCents = assetsCents - (liabilitiesCents + equityCents + netIncomeCents);

  if (equationDiffCents !== 0) {
    violations.push({
      code: 'ACCOUNTING_EQUATION_IMBALANCE',
      message: `Accounting equation out of balance by ${equationDiffCents} cents.`,
    });
  }

  // 5. Reversal / void referential integrity
  const brokenVoids = db
    .prepare(
      `SELECT je.id, je.voided_by_entry_id AS voidedByEntryId
       FROM journal_entries je
       LEFT JOIN journal_entries rev ON rev.id = je.voided_by_entry_id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NOT NULL
         AND (rev.id IS NULL OR rev.reverses_entry_id != je.id)`
    )
    .all(lid);

  for (const row of brokenVoids) {
    violations.push({
      code: 'BROKEN_VOID_LINK',
      entryId: Number(row.id),
      message: `Entry #${row.id} references voiding entry #${row.voidedByEntryId} without a matching reversal link.`,
    });
  }

  return {
    ok: violations.length === 0,
    ledgerId: lid,
    trialBalance: {
      totalDebitCents,
      totalCreditCents,
      balanced: totalDebitCents === totalCreditCents,
    },
    accountingEquation: {
      assetsCents,
      liabilitiesCents,
      equityCents,
      netIncomeCents,
      differenceCents: equationDiffCents,
      balanced: equationDiffCents === 0,
    },
    violations,
  };
}
