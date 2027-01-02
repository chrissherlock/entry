/**
 * Accounts receivable workflows covering customer invoices, voids,
 * payment allocations, credit memos, AR aging, bad-debt allowance
 * adjustments, and customer statements.
 */

import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { normalizeUtcTimestamp } from '../ledger/db.js';
import { LedgerError, validateDate } from '../ledger/ledger.js';
import {
  findActiveAccount,
  formatCentsToDecimal,
  parsePositiveCents,
  parsePositiveDecimalToCents,
} from '../ledger/accounting-helpers.js';
import { actorHasPermission } from '../auth/permissions.js';

const PAYMENT_METHODS = ['bank_transfer', 'check', 'card', 'cash', 'other'];

function isCashBankAccount(acc) {
  return acc.type === 'asset' && (acc.cashFlowBucket === 'cash' || acc.subtype === 'cash_bank');
}

export const DEFAULT_BAD_DEBT_RATES = {
  current: 0.01,
  days1to30: 0.03,
  days31to60: 0.1,
  days61to90: 0.25,
  days90Plus: 0.5,
};

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(laterYmd, earlierYmd) {
  const [y1, m1, d1] = laterYmd.split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.split('-').map(Number);
  return Math.floor((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000);
}

export function createReceivables(db, ledger, payables) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function resolveDefaultArAccount(ledgerId, requestedAccountId = null) {
    if (requestedAccountId !== null && requestedAccountId !== undefined && requestedAccountId !== '') {
      const acc = findActiveAccount(db, ledgerId, requestedAccountId, 'Accounts Receivable Account');
      if (acc.type !== 'asset') {
        throw new LedgerError('Accounts Receivable Account must be an Asset account.', 400);
      }
      return acc;
    }

    const existing = db
      .prepare(`
        SELECT id, code, name, type, subtype, is_system AS isSystem, is_active AS isActive
        FROM accounts
        WHERE ledger_id = ? AND type = 'asset' AND is_system = 0 AND is_active = 1
          AND (code = '1150' OR LOWER(name) LIKE '%accounts receivable%')
        ORDER BY CASE WHEN code = '1150' THEN 0 ELSE 1 END, id ASC
        LIMIT 1
      `)
      .get(ledgerId);

    if (existing) return existing;

    // Auto-provision 1150 Accounts Receivable so AR works out of the box on any ledger
    const created = ledger.createAccount(
      {
        code: '1150',
        name: 'Accounts Receivable',
        type: 'asset',
        subtype: 'current_asset',
        cashFlowBucket: 'operating',
      },
      ledgerId
    );
    return {
      id: created.id,
      code: created.code,
      name: created.name,
      type: created.type,
      subtype: created.subtype,
    };
  }

  /* ---------------- Customer Invoices ---------------- */

  function listInvoices(ledgerId = null, { status = null, customerId = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const params = [activeLedger.id];
    let where = 'WHERE i.ledger_id = ?';
    if (status) {
      where += ' AND i.status = ?';
      params.push(status);
    }
    if (customerId) {
      where += ' AND i.customer_id = ?';
      params.push(Number(customerId));
    }

    const rows = db
      .prepare(`
        SELECT
          i.id, i.ledger_id AS ledgerId, i.customer_id AS customerId, c.name AS customerName,
          i.ar_account_id AS arAccountId, ar.code AS arAccountCode, ar.name AS arAccountName,
          i.invoice_number AS invoiceNumber, i.invoice_date AS invoiceDate, i.due_date AS dueDate,
          i.description, i.total_cents AS totalCents, i.paid_cents AS paidCents,
          i.credited_cents AS creditedCents, i.status, i.journal_entry_id AS journalEntryId,
          i.created_by_username AS createdByUsername, i.created_at AS createdAt
        FROM invoices i
        JOIN contacts c ON c.id = i.customer_id
        JOIN accounts ar ON ar.id = i.ar_account_id
        ${where}
        ORDER BY
          CASE i.status WHEN 'open' THEN 1 WHEN 'partial' THEN 2 WHEN 'paid' THEN 3 ELSE 4 END ASC,
          i.due_date ASC, i.id DESC
      `)
      .all(...params);

    const lineStmt = db.prepare(`
      SELECT
        il.id, il.account_id AS accountId, a.code AS accountCode, a.name AS accountName,
        il.description, il.amount_cents AS amountCents, il.department_id AS departmentId
      FROM invoice_lines il
      JOIN accounts a ON a.id = il.account_id
      WHERE il.invoice_id = ?
      ORDER BY il.id ASC
    `);

    return rows.map((r) => {
      const totalCents = Number(r.totalCents);
      const paidCents = Number(r.paidCents);
      const creditedCents = Number(r.creditedCents);
      return {
        id: Number(r.id),
        ledgerId: Number(r.ledgerId),
        customerId: Number(r.customerId),
        customerName: r.customerName,
        arAccountId: Number(r.arAccountId),
        arAccountCode: r.arAccountCode,
        arAccountName: r.arAccountName,
        invoiceNumber: r.invoiceNumber || '',
        invoiceDate: r.invoiceDate,
        dueDate: r.dueDate,
        description: r.description || '',
        totalCents,
        paidCents,
        creditedCents,
        balanceDueCents:
          r.status === 'void' ? 0 : Math.max(0, totalCents - paidCents - creditedCents),
        status: r.status,
        journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
        createdByUsername: r.createdByUsername || '',
        createdAt: normalizeUtcTimestamp(r.createdAt),
        lines: lineStmt.all(r.id).map((l) => ({
          id: Number(l.id),
          accountId: Number(l.accountId),
          accountCode: l.accountCode,
          accountName: l.accountName,
          description: l.description || '',
          amountCents: Number(l.amountCents),
          departmentId: l.departmentId ? Number(l.departmentId) : null,
        })),
      };
    });
  }

  function createInvoice(
    {
      customerId,
      arAccountId = null,
      invoiceNumber = '',
      invoiceDate,
      dueDate = null,
      description = '',
      lines = [],
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to issue invoices.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const customer = payables.getContact(customerId, activeLedger.id);
    if (customer.contactType === 'vendor') {
      throw new LedgerError(`"${customer.name}" is marked as a Vendor only, not a Customer.`, 400);
    }

    const arAcc = resolveDefaultArAccount(activeLedger.id, arAccountId);
    const validInvDate = validateDate(invoiceDate).slice(0, 10);
    const validDueDate = dueDate
      ? validateDate(dueDate).slice(0, 10)
      : addDaysYmd(validInvDate, customer.paymentTermsDays);
    if (validDueDate < validInvDate) {
      throw new LedgerError('Due date cannot be earlier than the invoice date.', 400);
    }

    if (!Array.isArray(lines) || lines.length === 0) {
      throw new LedgerError('At least one invoice line is required.', 400);
    }

    const normalizedLines = [];
    let totalCents = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] || {};
      const acc = findActiveAccount(db, activeLedger.id, l.accountId, `Line ${i + 1} Revenue Account`);
      if (acc.type !== 'income' && acc.type !== 'liability') {
        throw new LedgerError(
          `Line ${i + 1}: Invoice account must be an Income/Revenue or Deferred Revenue Liability account.`,
          400
        );
      }
      const amountCents = l.amountCents !== undefined
        ? parsePositiveCents(l.amountCents, `Line ${i + 1} amount`)
        : parsePositiveDecimalToCents(l.amount, `Line ${i + 1} amount`);
      const deptId =
        l.departmentId !== undefined && l.departmentId !== null && l.departmentId !== ''
          ? Number(l.departmentId)
          : null;
      normalizedLines.push({
        accountId: Number(acc.id),
        description: String(l.description || '').trim().slice(0, 200),
        amountCents,
        departmentId: Number.isInteger(deptId) && deptId > 0 ? deptId : null,
      });
      totalCents += amountCents;
    }

    const nextSeq =
      Number(
        db
          .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM invoices WHERE ledger_id = ?')
          .get(activeLedger.id).maxId
      ) + 1;
    const cleanInvNum =
      String(invoiceNumber || '').trim().slice(0, 60) || `INV-${String(nextSeq).padStart(4, '0')}`;
    const cleanDesc =
      String(description || '').trim().slice(0, 200) ||
      `Customer Invoice ${cleanInvNum} — ${customer.name}`;

    // Post balanced GL entry: Dr Accounts Receivable / Cr Revenue lines
    const jeLines = [
      {
        accountId: Number(arAcc.id),
        debit: formatCentsToDecimal(totalCents),
        credit: '0',
        memo: `AR: ${customer.name} (${cleanInvNum})`,
      },
      ...normalizedLines.map((l) => ({
        accountId: l.accountId,
        debit: '0',
        credit: formatCentsToDecimal(l.amountCents),
        memo: l.description || cleanDesc,
        departmentId: l.departmentId,
      })),
    ];

    return withTransaction(db, () => {
    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: validInvDate,
        description: cleanDesc,
        merchant: customer.name,
        receiptNumber: cleanInvNum,
        entryType: 'standard',
        lines: jeLines,
      },
      activeLedger.id,
      actor
    );

    db.prepare('UPDATE journal_lines SET contact_id = ? WHERE entry_id = ?').run(
      customer.id,
      journalEntry.id
    );

    const invInfo = db
      .prepare(`
        INSERT INTO invoices (
          ledger_id, customer_id, ar_account_id, invoice_number, invoice_date, due_date,
          description, total_cents, paid_cents, credited_cents, status, journal_entry_id,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'open', ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        customer.id,
        Number(arAcc.id),
        cleanInvNum,
        validInvDate,
        validDueDate,
        cleanDesc,
        totalCents,
        journalEntry.id,
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    const invoiceId = Number(invInfo.lastInsertRowid);
    const insertLine = db.prepare(`
      INSERT INTO invoice_lines (invoice_id, account_id, description, amount_cents, department_id)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const l of normalizedLines) {
      insertLine.run(invoiceId, l.accountId, l.description, l.amountCents, l.departmentId);
    }

    const invoice = listInvoices(activeLedger.id).find((inv) => inv.id === invoiceId);
    return { invoice, journalEntry };
    });
  }

  function voidInvoice(invoiceId, { reason = '' } = {}, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.void')) {
      throw new LedgerError('Permission "journal.void" is required to void invoices.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const inv = listInvoices(activeLedger.id).find((i) => i.id === Number(invoiceId));
    if (!inv) throw new LedgerError('Invoice not found.', 404);
    if (inv.status === 'void') {
      throw new LedgerError('This invoice has already been voided.', 409);
    }
    if (inv.paidCents > 0 || inv.creditedCents > 0) {
      throw new LedgerError(
        'Cannot void an invoice that already has payments or credit memos applied.',
        409
      );
    }

    return withTransaction(db, () => {
      let voidResult = null;
      if (inv.journalEntryId) {
        voidResult = ledger.voidJournalEntry(
          inv.journalEntryId,
          { reason: reason || `Void Invoice ${inv.invoiceNumber || `#${inv.id}`}` },
          activeLedger.id,
          actor
        );
      }

      db.prepare("UPDATE invoices SET status = 'void' WHERE id = ? AND ledger_id = ?").run(
        inv.id,
        activeLedger.id
      );

      return {
        invoice: listInvoices(activeLedger.id).find((i) => i.id === inv.id),
        voidResult,
      };
    });
  }

  /* ---------------- Customer Payments ---------------- */

  function listInvoicePayments(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          ip.id, ip.ledger_id AS ledgerId, ip.customer_id AS customerId, c.name AS customerName,
          ip.payment_date AS paymentDate, ip.deposit_account_id AS depositAccountId,
          da.code AS depositAccountCode, da.name AS depositAccountName,
          ip.payment_method AS paymentMethod, ip.reference_number AS referenceNumber,
          ip.total_cents AS totalCents, ip.notes, ip.journal_entry_id AS journalEntryId,
          ip.created_by_username AS createdByUsername, ip.created_at AS createdAt
        FROM invoice_payments ip
        JOIN contacts c ON c.id = ip.customer_id
        JOIN accounts da ON da.id = ip.deposit_account_id
        WHERE ip.ledger_id = ?
        ORDER BY ip.payment_date DESC, ip.id DESC
      `)
      .all(activeLedger.id);

    const allocStmt = db.prepare(`
      SELECT a.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber, a.amount_cents AS amountCents
      FROM invoice_payment_allocations a
      JOIN invoices i ON i.id = a.invoice_id
      WHERE a.payment_id = ?
      ORDER BY a.id ASC
    `);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      customerId: Number(r.customerId),
      customerName: r.customerName,
      paymentDate: r.paymentDate,
      depositAccountId: Number(r.depositAccountId),
      depositAccountCode: r.depositAccountCode,
      depositAccountName: r.depositAccountName,
      paymentMethod: r.paymentMethod,
      referenceNumber: r.referenceNumber || '',
      totalCents: Number(r.totalCents),
      notes: r.notes || '',
      journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
      allocations: allocStmt.all(r.id).map((a) => ({
        invoiceId: Number(a.invoiceId),
        invoiceNumber: a.invoiceNumber || `#${a.invoiceId}`,
        amountCents: Number(a.amountCents),
      })),
    }));
  }

  function receivePayment(
    {
      customerId = null,
      paymentDate,
      depositAccountId,
      paymentMethod = 'bank_transfer',
      referenceNumber = '',
      notes = '',
      allocations = [],
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record customer payments.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const validPayDate = validateDate(paymentDate).slice(0, 10);
    const depAcc = findActiveAccount(db, activeLedger.id, depositAccountId, 'Deposit (Cash/Bank) Account');
    if (!isCashBankAccount(depAcc)) {
      throw new LedgerError('Deposit Account must be a Cash/Bank Asset account.', 400);
    }

    const cleanMethod = PAYMENT_METHODS.includes(String(paymentMethod || '').trim())
      ? String(paymentMethod).trim()
      : 'bank_transfer';
    const cleanRef = String(referenceNumber || '').trim().slice(0, 60);

    if (!Array.isArray(allocations) || allocations.length === 0) {
      throw new LedgerError('Select at least one invoice to apply payment.', 400);
    }

    const allInvoices = listInvoices(activeLedger.id);
    const resolvedAllocs = [];
    const seenInvoiceIds = new Set();
    const arTotalsByAccount = new Map();
    let totalCents = 0;
    let resolvedCustomerId = customerId ? Number(customerId) : null;

    for (const rawAlloc of allocations) {
      const invoiceId = Number(rawAlloc?.invoiceId);
      if (seenInvoiceIds.has(invoiceId)) {
        throw new LedgerError(`Duplicate allocation for invoice #${invoiceId} is not allowed.`, 422, 'DUPLICATE_ALLOCATION');
      }
      seenInvoiceIds.add(invoiceId);
      const inv = allInvoices.find((i) => i.id === invoiceId);
      if (!inv) {
        throw new LedgerError(`Invoice #${invoiceId} not found.`, 404);
      }
      if (inv.status === 'void' || inv.status === 'paid' || inv.balanceDueCents <= 0) {
        throw new LedgerError(
          `Invoice ${inv.invoiceNumber || `#${inv.id}`} is already ${inv.status}.`,
          409
        );
      }
      if (resolvedCustomerId === null) {
        resolvedCustomerId = inv.customerId;
      } else if (inv.customerId !== resolvedCustomerId) {
        throw new LedgerError('All invoices in a single payment must belong to the same customer.', 400);
      }

      const amountCents = rawAlloc.amountCents !== undefined
        ? parsePositiveCents(rawAlloc.amountCents, `Payment amount for invoice ${inv.invoiceNumber || `#${inv.id}`}`)
        : parsePositiveDecimalToCents(rawAlloc.amount, `Payment amount for invoice ${inv.invoiceNumber || `#${inv.id}`}`);
      if (amountCents > inv.balanceDueCents) {
        throw new LedgerError(
          `Payment for invoice ${inv.invoiceNumber || `#${inv.id}`} exceeds balance due (${formatCentsToDecimal(inv.balanceDueCents)}).`,
          400
        );
      }

      resolvedAllocs.push({ inv, amountCents });
      totalCents += amountCents;
      arTotalsByAccount.set(
        inv.arAccountId,
        (arTotalsByAccount.get(inv.arAccountId) || 0) + amountCents
      );
    }

    const customer = payables.getContact(resolvedCustomerId, activeLedger.id);
    const desc = `Customer Payment — ${customer.name}${cleanRef ? ` (${cleanRef})` : ''}`;

    const jeLines = [
      {
        accountId: Number(depAcc.id),
        debit: formatCentsToDecimal(totalCents),
        credit: '0',
        memo: desc,
      },
    ];
    for (const [arId, arAmt] of arTotalsByAccount.entries()) {
      jeLines.push({
        accountId: arId,
        debit: '0',
        credit: formatCentsToDecimal(arAmt),
        memo: desc,
      });
    }

    return withTransaction(db, () => {
    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: validPayDate,
        description: desc,
        merchant: customer.name,
        receiptNumber: cleanRef,
        entryType: 'standard',
        lines: jeLines,
      },
      activeLedger.id,
      actor
    );

    db.prepare('UPDATE journal_lines SET contact_id = ? WHERE entry_id = ?').run(
      customer.id,
      journalEntry.id
    );

    const payInfo = db
      .prepare(`
        INSERT INTO invoice_payments (
          ledger_id, customer_id, payment_date, deposit_account_id,
          payment_method, reference_number, total_cents, notes,
          journal_entry_id, created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        customer.id,
        validPayDate,
        Number(depAcc.id),
        cleanMethod,
        cleanRef,
        totalCents,
        String(notes || '').trim().slice(0, 500),
        journalEntry.id,
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    const paymentId = Number(payInfo.lastInsertRowid);
    const insertAlloc = db.prepare(
      'INSERT INTO invoice_payment_allocations (payment_id, invoice_id, amount_cents) VALUES (?, ?, ?)'
    );
    const updateInv = db.prepare(
      'UPDATE invoices SET paid_cents = ?, status = ? WHERE id = ? AND ledger_id = ?'
    );

    for (const { inv, amountCents } of resolvedAllocs) {
      insertAlloc.run(paymentId, inv.id, amountCents);
      const nextPaid = inv.paidCents + amountCents;
      const nextStatus = nextPaid + inv.creditedCents >= inv.totalCents ? 'paid' : 'partial';
      updateInv.run(nextPaid, nextStatus, inv.id, activeLedger.id);
    }

    const payment = listInvoicePayments(activeLedger.id).find((p) => p.id === paymentId);
    return { payment, journalEntry };
    });
  }

  /* ---------------- Credit Memos ---------------- */

  function listCreditMemos(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          cm.id, cm.ledger_id AS ledgerId, cm.customer_id AS customerId, c.name AS customerName,
          cm.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber,
          cm.ar_account_id AS arAccountId, cm.returns_account_id AS returnsAccountId,
          ra.code AS returnsAccountCode, ra.name AS returnsAccountName,
          cm.memo_number AS memoNumber, cm.memo_date AS memoDate, cm.reason,
          cm.amount_cents AS amountCents, cm.journal_entry_id AS journalEntryId,
          cm.created_by_username AS createdByUsername, cm.created_at AS createdAt
        FROM credit_memos cm
        JOIN contacts c ON c.id = cm.customer_id
        JOIN accounts ra ON ra.id = cm.returns_account_id
        LEFT JOIN invoices i ON i.id = cm.invoice_id
        WHERE cm.ledger_id = ?
        ORDER BY cm.memo_date DESC, cm.id DESC
      `)
      .all(activeLedger.id);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      customerId: Number(r.customerId),
      customerName: r.customerName,
      invoiceId: r.invoiceId ? Number(r.invoiceId) : null,
      invoiceNumber: r.invoiceNumber || '',
      arAccountId: Number(r.arAccountId),
      returnsAccountId: Number(r.returnsAccountId),
      returnsAccountCode: r.returnsAccountCode,
      returnsAccountName: r.returnsAccountName,
      memoNumber: r.memoNumber,
      memoDate: r.memoDate,
      reason: r.reason || '',
      amountCents: Number(r.amountCents),
      journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
    }));
  }

  function createCreditMemo(
    {
      customerId,
      invoiceId = null,
      arAccountId = null,
      returnsAccountId,
      memoNumber = '',
      memoDate,
      reason = '',
      amount,
      amountCents,
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to issue credit memos.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const customer = payables.getContact(customerId, activeLedger.id);
    if (customer.contactType === 'vendor') {
      throw new LedgerError(`"${customer.name}" is marked as a Vendor only, not a Customer.`, 400);
    }

    const validDate = validateDate(memoDate).slice(0, 10);
    const resolvedAmountCents = amountCents !== undefined
      ? parsePositiveCents(amountCents, 'Credit memo amount')
      : parsePositiveDecimalToCents(amount, 'Credit memo amount');
    const returnsAcc = findActiveAccount(
      db,
      activeLedger.id,
      returnsAccountId,
      'Sales Returns & Allowances / Revenue Account'
    );
    if (returnsAcc.type !== 'income') {
      throw new LedgerError(
        'Credit Memo account must be an Income / Contra-Revenue account (e.g. Sales Returns & Allowances).',
        400
      );
    }

    let linkedInv = null;
    if (invoiceId !== null && invoiceId !== undefined && invoiceId !== '') {
      linkedInv = listInvoices(activeLedger.id).find((i) => i.id === Number(invoiceId));
      if (!linkedInv || linkedInv.customerId !== customer.id) {
        throw new LedgerError('Selected invoice does not belong to this customer.', 400);
      }
      if (linkedInv.status === 'void' || linkedInv.balanceDueCents <= 0) {
        throw new LedgerError('Cannot apply a credit memo to a void or already-paid invoice.', 409);
      }
      if (resolvedAmountCents > linkedInv.balanceDueCents) {
        throw new LedgerError(
          `Credit memo amount exceeds invoice balance due (${formatCentsToDecimal(linkedInv.balanceDueCents)}).`,
          400
        );
      }
    }

    const arAcc = resolveDefaultArAccount(
      activeLedger.id,
      arAccountId || (linkedInv ? linkedInv.arAccountId : null)
    );

    const nextSeq =
      Number(
        db
          .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM credit_memos WHERE ledger_id = ?')
          .get(activeLedger.id).maxId
      ) + 1;
    const cleanNum =
      String(memoNumber || '').trim().slice(0, 60) || `CM-${String(nextSeq).padStart(4, '0')}`;
    const cleanReason = String(reason || '').trim().slice(0, 200);
    const desc = `Credit Memo ${cleanNum} — ${customer.name}${cleanReason ? `: ${cleanReason}` : ''}`.slice(
      0,
      200
    );

    return withTransaction(db, () => {
    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: validDate,
        description: desc,
        merchant: customer.name,
        receiptNumber: cleanNum,
        entryType: 'standard',
        lines: [
          {
            accountId: Number(returnsAcc.id),
            debit: formatCentsToDecimal(resolvedAmountCents),
            credit: '0',
            memo: desc,
          },
          {
            accountId: Number(arAcc.id),
            debit: '0',
            credit: formatCentsToDecimal(resolvedAmountCents),
            memo: desc,
          },
        ],
      },
      activeLedger.id,
      actor
    );

    db.prepare('UPDATE journal_lines SET contact_id = ? WHERE entry_id = ?').run(
      customer.id,
      journalEntry.id
    );

    const cmInfo = db
      .prepare(`
        INSERT INTO credit_memos (
          ledger_id, customer_id, invoice_id, ar_account_id, returns_account_id,
          memo_number, memo_date, reason, amount_cents, journal_entry_id,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        customer.id,
        linkedInv ? linkedInv.id : null,
        Number(arAcc.id),
        Number(returnsAcc.id),
        cleanNum,
        validDate,
        cleanReason,
        resolvedAmountCents,
        journalEntry.id,
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    if (linkedInv) {
      const nextCredited = linkedInv.creditedCents + resolvedAmountCents;
      const nextStatus =
        linkedInv.paidCents + nextCredited >= linkedInv.totalCents ? 'paid' : 'partial';
      db.prepare(
        'UPDATE invoices SET credited_cents = ?, status = ? WHERE id = ? AND ledger_id = ?'
      ).run(nextCredited, nextStatus, linkedInv.id, activeLedger.id);
    }

    const creditMemo = listCreditMemos(activeLedger.id).find(
      (cm) => cm.id === Number(cmInfo.lastInsertRowid)
    );
    return { creditMemo, journalEntry };
    });
  }

  /* ---------------- AR Aging & Bad Debt Allowance ---------------- */

  function getArAging(ledgerId = null, { asOf = null, rates = {} } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const asOfYmd = asOf ? validateDate(asOf).slice(0, 10) : utcNowIso().slice(0, 10);
    const asOfIsoEnd = `${asOfYmd}T23:59:59.999Z`;

    const effectiveRates = {
      current: rates.current !== undefined ? Number(rates.current) : DEFAULT_BAD_DEBT_RATES.current,
      days1to30:
        rates.days1to30 !== undefined ? Number(rates.days1to30) : DEFAULT_BAD_DEBT_RATES.days1to30,
      days31to60:
        rates.days31to60 !== undefined
          ? Number(rates.days31to60)
          : DEFAULT_BAD_DEBT_RATES.days31to60,
      days61to90:
        rates.days61to90 !== undefined
          ? Number(rates.days61to90)
          : DEFAULT_BAD_DEBT_RATES.days61to90,
      days90Plus:
        rates.days90Plus !== undefined
          ? Number(rates.days90Plus)
          : DEFAULT_BAD_DEBT_RATES.days90Plus,
    };

    const invRows = db
      .prepare(`
        SELECT
          i.id, i.customer_id AS customerId, c.name AS customerName,
          i.ar_account_id AS arAccountId, i.invoice_number AS invoiceNumber,
          i.invoice_date AS invoiceDate, i.due_date AS dueDate,
          i.total_cents AS totalCents,
          COALESCE((
            SELECT SUM(a.amount_cents)
            FROM invoice_payment_allocations a
            JOIN invoice_payments ip ON ip.id = a.payment_id
            WHERE a.invoice_id = i.id AND ip.payment_date <= ?
          ), 0) AS paidAsOfCents,
          COALESCE((
            SELECT SUM(cm.amount_cents)
            FROM credit_memos cm
            WHERE cm.invoice_id = i.id AND cm.memo_date <= ?
          ), 0) AS creditedAsOfCents
        FROM invoices i
        JOIN contacts c ON c.id = i.customer_id
        WHERE i.ledger_id = ?
          AND i.status != 'void'
          AND i.invoice_date <= ?
        ORDER BY c.name ASC, i.due_date ASC, i.id ASC
      `)
      .all(asOfYmd, asOfYmd, activeLedger.id, asOfYmd);

    const customerMap = new Map();
    const arAccountIds = new Set();
    const totals = {
      currentCents: 0,
      days1to30Cents: 0,
      days31to60Cents: 0,
      days61to90Cents: 0,
      days90PlusCents: 0,
      unappliedCreditsCents: 0,
      totalCents: 0,
    };

    function ensureCust(custId, custName) {
      if (!customerMap.has(custId)) {
        customerMap.set(custId, {
          customerId: custId,
          customerName: custName,
          currentCents: 0,
          days1to30Cents: 0,
          days31to60Cents: 0,
          days61to90Cents: 0,
          days90PlusCents: 0,
          unappliedCreditsCents: 0,
          totalCents: 0,
          openInvoicesCount: 0,
        });
      }
      return customerMap.get(custId);
    }

    for (const r of invRows) {
      arAccountIds.add(Number(r.arAccountId));
      const balanceCents = Math.max(
        0,
        Number(r.totalCents) - Number(r.paidAsOfCents) - Number(r.creditedAsOfCents)
      );
      if (balanceCents <= 0) continue;

      const daysPastDue = diffDaysYmd(asOfYmd, r.dueDate);
      let bucketKey = 'currentCents';
      if (daysPastDue >= 1 && daysPastDue <= 30) bucketKey = 'days1to30Cents';
      else if (daysPastDue >= 31 && daysPastDue <= 60) bucketKey = 'days31to60Cents';
      else if (daysPastDue >= 61 && daysPastDue <= 90) bucketKey = 'days61to90Cents';
      else if (daysPastDue > 90) bucketKey = 'days90PlusCents';

      const c = ensureCust(Number(r.customerId), r.customerName);
      c[bucketKey] += balanceCents;
      c.totalCents += balanceCents;
      c.openInvoicesCount += 1;

      totals[bucketKey] += balanceCents;
      totals.totalCents += balanceCents;
    }

    // Account for unapplied credit memos (invoice_id IS NULL) dated <= asOf
    const unappliedCms = db
      .prepare(`
        SELECT cm.customer_id AS customerId, c.name AS customerName,
               cm.ar_account_id AS arAccountId, SUM(cm.amount_cents) AS amtCents
        FROM credit_memos cm
        JOIN contacts c ON c.id = cm.customer_id
        WHERE cm.ledger_id = ? AND cm.invoice_id IS NULL AND cm.memo_date <= ?
        GROUP BY cm.customer_id, cm.ar_account_id
      `)
      .all(activeLedger.id, asOfYmd);

    for (const u of unappliedCms) {
      arAccountIds.add(Number(u.arAccountId));
      const amt = Number(u.amtCents || 0);
      if (amt <= 0) continue;
      const c = ensureCust(Number(u.customerId), u.customerName);
      c.unappliedCreditsCents += amt;
      c.totalCents -= amt;
      totals.unappliedCreditsCents += amt;
      totals.totalCents -= amt;
    }

    // Include any Accounts Receivable account in GL check even if 0 invoices exist
    const defaultArRows = db
      .prepare(`
        SELECT id FROM accounts
        WHERE ledger_id = ? AND type = 'asset' AND is_system = 0
          AND (code = '1150' OR LOWER(name) LIKE '%accounts receivable%')
      `)
      .all(activeLedger.id);
    for (const row of defaultArRows) {
      arAccountIds.add(Number(row.id));
    }

    let glArBalanceCents = 0;
    if (arAccountIds.size > 0) {
      const ids = [...arAccountIds];
      const placeholders = ids.map(() => '?').join(',');
      const glRow = db
        .prepare(`
          SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS netDebitCents
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE je.ledger_id = ?
            AND jl.account_id IN (${placeholders})
            AND je.entry_date <= ?
        `)
        .get(activeLedger.id, ...ids, asOfIsoEnd);
      glArBalanceCents = Number(glRow?.netDebitCents || 0);
    }

    const badDebtEstimate = {
      rates: effectiveRates,
      currentAllowanceCents: Math.round(totals.currentCents * effectiveRates.current),
      days1to30AllowanceCents: Math.round(totals.days1to30Cents * effectiveRates.days1to30),
      days31to60AllowanceCents: Math.round(totals.days31to60Cents * effectiveRates.days31to60),
      days61to90AllowanceCents: Math.round(totals.days61to90Cents * effectiveRates.days61to90),
      days90PlusAllowanceCents: Math.round(totals.days90PlusCents * effectiveRates.days90Plus),
    };
    badDebtEstimate.totalEstimatedAllowanceCents =
      badDebtEstimate.currentAllowanceCents +
      badDebtEstimate.days1to30AllowanceCents +
      badDebtEstimate.days31to60AllowanceCents +
      badDebtEstimate.days61to90AllowanceCents +
      badDebtEstimate.days90PlusAllowanceCents;

    const reconciliationDifferenceCents = totals.totalCents - glArBalanceCents;
    return {
      ledgerId: activeLedger.id,
      asOf: asOfYmd,
      customers: [...customerMap.values()],
      totals,
      glArBalanceCents,
      reconciliationDifferenceCents,
      reconcilesToGl: reconciliationDifferenceCents === 0,
      badDebtEstimate,
    };
  }

  function postBadDebtAdjustment(
    ledgerId = null,
    {
      entryDate = null,
      badDebtExpenseAccountId,
      allowanceAccountId,
      targetAllowanceCents = null,
      description = '',
    } = {},
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError(
        'Permission "journal.create" is required to post bad debt adjustments.',
        403
      );
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const asOfYmd = entryDate ? validateDate(entryDate).slice(0, 10) : utcNowIso().slice(0, 10);
    const asOfIsoEnd = `${asOfYmd}T23:59:59.999Z`;

    const expAcc = findActiveAccount(db, activeLedger.id, badDebtExpenseAccountId, 'Bad Debt Expense Account');
    if (expAcc.type !== 'expense') {
      throw new LedgerError('Bad Debt Expense Account must be an Expense account.', 400);
    }
    const allowAcc = findActiveAccount(
      db,
      activeLedger.id,
      allowanceAccountId,
      'Allowance for Doubtful Accounts'
    );
    if (allowAcc.type !== 'asset' || !allowAcc.isContra) {
      throw new LedgerError('Allowance for Doubtful Accounts must be a Contra-Asset account.', 400);
    }

    const targetCents =
      targetAllowanceCents !== null && targetAllowanceCents !== undefined
        ? Number(targetAllowanceCents)
        : getArAging(activeLedger.id, { asOf: asOfYmd }).badDebtEstimate
            .totalEstimatedAllowanceCents;

    if (!Number.isInteger(targetCents) || targetCents < 0) {
      throw new LedgerError('Target allowance must be a non-negative integer in cents.', 400);
    }

    // Current credit-normal balance of Allowance for Doubtful Accounts as of asOfYmd
    const curRow = db
      .prepare(`
        SELECT COALESCE(SUM(jl.credit_cents - jl.debit_cents), 0) AS creditBalCents
        FROM journal_lines jl
        JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.ledger_id = ? AND jl.account_id = ? AND je.entry_date <= ?
      `)
      .get(activeLedger.id, Number(allowAcc.id), asOfIsoEnd);
    const existingAllowanceCents = Number(curRow?.creditBalCents || 0);
    const deltaCents = targetCents - existingAllowanceCents;

    if (deltaCents === 0) {
      return {
        posted: false,
        existingAllowanceCents,
        targetAllowanceCents: targetCents,
        deltaCents: 0,
        journalEntry: null,
      };
    }

    const absDelta = Math.abs(deltaCents);
    const lines =
      deltaCents > 0
        ? [
            { accountId: Number(expAcc.id), debit: formatCentsToDecimal(absDelta), credit: '0' },
            { accountId: Number(allowAcc.id), debit: '0', credit: formatCentsToDecimal(absDelta) },
          ]
        : [
            { accountId: Number(allowAcc.id), debit: formatCentsToDecimal(absDelta), credit: '0' },
            { accountId: Number(expAcc.id), debit: '0', credit: formatCentsToDecimal(absDelta) },
          ];

    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: asOfYmd,
        description:
          String(description || '').trim().slice(0, 200) ||
          `Allowance for Doubtful Accounts Adjustment (${asOfYmd})`,
        entryType: 'adjusting',
        adjustingCategory: 'other',
        lines,
      },
      activeLedger.id,
      actor
    );

    return {
      posted: true,
      existingAllowanceCents,
      targetAllowanceCents: targetCents,
      deltaCents,
      journalEntry,
    };
  }

  /* ---------------- Printable Customer Statement ---------------- */

  function getCustomerStatement(
    customerId,
    ledgerId = null,
    { startDate = null, endDate = null } = {}
  ) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const customer = payables.getContact(customerId, activeLedger.id);
    const endYmd = endDate ? validateDate(endDate).slice(0, 10) : utcNowIso().slice(0, 10);
    const startYmd = startDate
      ? validateDate(startDate).slice(0, 10)
      : `${endYmd.slice(0, 4)}-01-01`;

    // Gather all customer events (invoices, payments, credit memos) up to endYmd
    const invs = db
      .prepare(`
        SELECT id, invoice_number AS ref, invoice_date AS eventDate, due_date AS dueDate,
               description, total_cents AS amountCents
        FROM invoices
        WHERE ledger_id = ? AND customer_id = ? AND status != 'void' AND invoice_date <= ?
      `)
      .all(activeLedger.id, customer.id, endYmd);

    const pays = db
      .prepare(`
        SELECT id, reference_number AS ref, payment_date AS eventDate,
               payment_method AS method, total_cents AS amountCents
        FROM invoice_payments
        WHERE ledger_id = ? AND customer_id = ? AND payment_date <= ?
      `)
      .all(activeLedger.id, customer.id, endYmd);

    const cms = db
      .prepare(`
        SELECT id, memo_number AS ref, memo_date AS eventDate, reason, amount_cents AS amountCents
        FROM credit_memos
        WHERE ledger_id = ? AND customer_id = ? AND memo_date <= ?
      `)
      .all(activeLedger.id, customer.id, endYmd);

    const events = [
      ...invs.map((r) => ({
        type: 'invoice',
        date: r.eventDate,
        dueDate: r.dueDate,
        reference: r.ref || `INV-${r.id}`,
        description: r.description || `Invoice ${r.ref}`,
        chargeCents: Number(r.amountCents),
        creditCents: 0,
        deltaCents: Number(r.amountCents),
      })),
      ...pays.map((r) => ({
        type: 'payment',
        date: r.eventDate,
        dueDate: null,
        reference: r.ref || `PMT-${r.id}`,
        description: `Payment (${String(r.method || 'bank_transfer').replace('_', ' ')})`,
        chargeCents: 0,
        creditCents: Number(r.amountCents),
        deltaCents: -Number(r.amountCents),
      })),
      ...cms.map((r) => ({
        type: 'credit_memo',
        date: r.eventDate,
        dueDate: null,
        reference: r.ref || `CM-${r.id}`,
        description: r.reason ? `Credit Memo: ${r.reason}` : `Credit Memo ${r.ref}`,
        chargeCents: 0,
        creditCents: Number(r.amountCents),
        deltaCents: -Number(r.amountCents),
      })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    let openingBalanceCents = 0;
    const activity = [];
    for (const ev of events) {
      if (ev.date < startYmd) {
        openingBalanceCents += ev.deltaCents;
      } else {
        activity.push(ev);
      }
    }

    let runningCents = openingBalanceCents;
    const lines = activity.map((ev) => {
      runningCents += ev.deltaCents;
      return {
        ...ev,
        runningBalanceCents: runningCents,
      };
    });

    const openInvoices = listInvoices(activeLedger.id, { customerId: customer.id }).filter(
      (i) => i.status === 'open' || i.status === 'partial'
    );

    return {
      ledgerName: activeLedger.name,
      currency: activeLedger.currency,
      customer,
      startDate: startYmd,
      endDate: endYmd,
      openingBalanceCents,
      totalChargesCents: lines.reduce((s, l) => s + l.chargeCents, 0),
      totalCreditsCents: lines.reduce((s, l) => s + l.creditCents, 0),
      closingBalanceCents: runningCents,
      lines,
      openInvoices,
    };
  }

  return {
    listInvoices,
    createInvoice,
    voidInvoice,
    listInvoicePayments,
    receivePayment,
    listCreditMemos,
    createCreditMemo,
    getArAging,
    postBadDebtAdjustment,
    getCustomerStatement,
  };
}
