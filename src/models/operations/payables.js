/**
 * Vendor and customer contact management, purchase orders and bill
 * conversion, vendor bills, bill payments, and accounts payable aging
 * reporting.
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

export const CONTACT_TYPES = ['vendor', 'customer', 'both'];
export const PAYMENT_METHODS = ['bank_transfer', 'check', 'card', 'cash', 'other'];

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(laterYmd, earlierYmd) {
  const [y1, m1, d1] = laterYmd.split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.floor((t1 - t2) / 86400000);
}

function isCashBankAccount(acc) {
  return acc.type === 'asset' && (acc.cashFlowBucket === 'cash' || acc.subtype === 'cash_bank');
}

function isCashOrCreditCardAccount(acc) {
  if (isCashBankAccount(acc)) return true;
  return acc.type === 'liability' && (acc.subtype === 'credit_card' || /credit\s*card/i.test(`${acc.code} ${acc.name}`));
}

export function createPayables(db, ledger) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function resolveDefaultApAccount(ledgerId, requestedAccountId = null) {
    if (requestedAccountId !== null && requestedAccountId !== undefined && requestedAccountId !== '') {
      const acc = findActiveAccount(db, ledgerId, requestedAccountId, 'Accounts Payable Account');
      if (acc.type !== 'liability') {
        throw new LedgerError('Accounts Payable Account must be a Liability account.', 400);
      }
      return acc;
    }
    const apAcc = db
      .prepare(`
        SELECT id, code, name, type, subtype, is_system AS isSystem, is_active AS isActive
        FROM accounts
        WHERE ledger_id = ? AND type = 'liability' AND is_system = 0 AND is_active = 1
          AND (code = '2100' OR LOWER(name) LIKE '%accounts payable%')
        ORDER BY CASE WHEN code = '2100' THEN 0 ELSE 1 END, id ASC
        LIMIT 1
      `)
      .get(ledgerId);
    if (!apAcc) {
      throw new LedgerError(
        'No Accounts Payable liability account found. Select an AP Liability account or create 2100 Accounts Payable.',
        400
      );
    }
    return apAcc;
  }

  /* ---------------- Contacts ---------------- */

  function mapContactRow(row) {
    const terms = Number(row.paymentTermsDays);
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      contactType: row.contactType,
      name: row.name,
      email: row.email || '',
      phone: row.phone || '',
      paymentTermsDays: terms,
      paymentTermsLabel: terms === 0 ? 'Due on Receipt' : `Net ${terms}`,
      taxId: row.taxId || '',
      address: row.address || '',
      notes: row.notes || '',
      isActive: Boolean(row.isActive),
      createdAt: normalizeUtcTimestamp(row.createdAt),
    };
  }

  function listContacts(ledgerId = null, { type = null, includeArchived = false } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const params = [activeLedger.id];
    let where = 'WHERE ledger_id = ?';

    if (!includeArchived) {
      where += ' AND is_active = 1';
    }
    if (type === 'vendor') {
      where += " AND contact_type IN ('vendor', 'both')";
    } else if (type === 'customer') {
      where += " AND contact_type IN ('customer', 'both')";
    }

    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, contact_type AS contactType, name,
          email, phone, payment_terms_days AS paymentTermsDays,
          tax_id AS taxId, address, notes, is_active AS isActive, created_at AS createdAt
        FROM contacts
        ${where}
        ORDER BY name ASC, id ASC
      `)
      .all(...params);

    return rows.map(mapContactRow);
  }

  function getContact(contactId, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const id = Number(contactId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid contact ID.', 400);
    }
    const row = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, contact_type AS contactType, name,
          email, phone, payment_terms_days AS paymentTermsDays,
          tax_id AS taxId, address, notes, is_active AS isActive, created_at AS createdAt
        FROM contacts
        WHERE id = ? AND ledger_id = ?
      `)
      .get(id, activeLedger.id);
    if (!row) {
      throw new LedgerError('Contact not found.', 404);
    }
    return mapContactRow(row);
  }

  function createContact(
    {
      contactType = 'vendor',
      name,
      email = '',
      phone = '',
      paymentTermsDays = 30,
      taxId = '',
      address = '',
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
      throw new LedgerError('Permission required to create contacts.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanType = String(contactType || 'vendor').trim().toLowerCase();
    if (!CONTACT_TYPES.includes(cleanType)) {
      throw new LedgerError(`Contact type must be one of: ${CONTACT_TYPES.join(', ')}.`, 400);
    }

    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanName) {
      throw new LedgerError('Contact name is required.', 400);
    }

    const terms = Number(paymentTermsDays);
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) {
      throw new LedgerError('Payment terms must be between 0 and 365 days.', 400);
    }

    try {
      const info = db
        .prepare(`
          INSERT INTO contacts (
            ledger_id, contact_type, name, email, phone, payment_terms_days,
            tax_id, address, notes, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
        `)
        .run(
          activeLedger.id,
          cleanType,
          cleanName,
          String(email || '').trim().slice(0, 160),
          String(phone || '').trim().slice(0, 60),
          terms,
          String(taxId || '').trim().slice(0, 60),
          String(address || '').trim().slice(0, 300),
          String(notes || '').trim().slice(0, 500),
          utcNowIso()
        );
      return getContact(Number(info.lastInsertRowid), activeLedger.id);
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE')) {
        throw new LedgerError(`A contact named "${cleanName}" already exists.`, 409);
      }
      throw err;
    }
  }

  function updateContact(contactId, updates = {}, ledgerId = null, actor = null) {
    if (
      actor &&
      !actorHasPermission(actor, 'journal.create') &&
      !actorHasPermission(actor, 'accounts.manage')
    ) {
      throw new LedgerError('Permission required to update contacts.', 403);
    }
    const existing = getContact(contactId, ledgerId);
    const nextType =
      updates.contactType !== undefined
        ? String(updates.contactType).trim().toLowerCase()
        : existing.contactType;
    if (!CONTACT_TYPES.includes(nextType)) {
      throw new LedgerError(`Contact type must be one of: ${CONTACT_TYPES.join(', ')}.`, 400);
    }
    const nextName =
      updates.name !== undefined && String(updates.name).trim()
        ? String(updates.name).trim().slice(0, 160)
        : existing.name;
    const nextTerms =
      updates.paymentTermsDays !== undefined ? Number(updates.paymentTermsDays) : existing.paymentTermsDays;
    if (!Number.isInteger(nextTerms) || nextTerms < 0 || nextTerms > 365) {
      throw new LedgerError('Payment terms must be between 0 and 365 days.', 400);
    }
    const nextActive =
      updates.isActive !== undefined ? (updates.isActive ? 1 : 0) : existing.isActive ? 1 : 0;

    try {
      db.prepare(`
        UPDATE contacts
        SET contact_type = ?, name = ?, email = ?, phone = ?, payment_terms_days = ?,
            tax_id = ?, address = ?, notes = ?, is_active = ?
        WHERE id = ? AND ledger_id = ?
      `).run(
        nextType,
        nextName,
        updates.email !== undefined ? String(updates.email || '').trim().slice(0, 160) : existing.email,
        updates.phone !== undefined ? String(updates.phone || '').trim().slice(0, 60) : existing.phone,
        nextTerms,
        updates.taxId !== undefined ? String(updates.taxId || '').trim().slice(0, 60) : existing.taxId,
        updates.address !== undefined ? String(updates.address || '').trim().slice(0, 300) : existing.address,
        updates.notes !== undefined ? String(updates.notes || '').trim().slice(0, 500) : existing.notes,
        nextActive,
        existing.id,
        existing.ledgerId
      );
      return getContact(existing.id, existing.ledgerId);
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE')) {
        throw new LedgerError(`A contact named "${nextName}" already exists.`, 409);
      }
      throw err;
    }
  }

  function deleteContact(contactId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'accounts.manage')) {
      throw new LedgerError('Permission "accounts.manage" is required to delete contacts.', 403);
    }
    const existing = getContact(contactId, ledgerId);
    const hasBills = Number(
      db.prepare('SELECT COUNT(*) AS c FROM bills WHERE vendor_id = ?').get(existing.id).c
    );
    const hasPos = Number(
      db.prepare('SELECT COUNT(*) AS c FROM purchase_orders WHERE vendor_id = ?').get(existing.id).c
    );
    const hasInvs = Number(
      db.prepare('SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?').get(existing.id).c
    );
    const hasCms = Number(
      db.prepare('SELECT COUNT(*) AS c FROM credit_memos WHERE customer_id = ?').get(existing.id).c
    );
    if (hasBills > 0 || hasPos > 0 || hasInvs > 0 || hasCms > 0) {
      db.prepare('UPDATE contacts SET is_active = 0 WHERE id = ? AND ledger_id = ?').run(
        existing.id,
        existing.ledgerId
      );
      return { archivedId: existing.id, deletedId: null };
    }
    db.prepare('DELETE FROM contacts WHERE id = ? AND ledger_id = ?').run(
      existing.id,
      existing.ledgerId
    );
    return { deletedId: existing.id, archivedId: null };
  }

  /* ---------------- Purchase Orders ---------------- */

  function normalizeSubledgerLines(ledgerId, rawLines) {
    if (!Array.isArray(rawLines) || rawLines.length === 0) {
      throw new LedgerError('At least one line item is required.', 400);
    }
    const normalized = [];
    let totalCents = 0;
    for (let i = 0; i < rawLines.length; i++) {
      const l = rawLines[i] || {};
      const acc = findActiveAccount(db, ledgerId, l.accountId, `Line ${i + 1} Account`);
      if (acc.type !== 'expense' && acc.type !== 'asset') {
        throw new LedgerError(`Line ${i + 1}: Bill/PO account must be an Expense or Asset account.`, 400);
      }
      const amountCents = l.amountCents !== undefined
        ? parsePositiveCents(l.amountCents, `Line ${i + 1} amount`)
        : parsePositiveDecimalToCents(l.amount, `Line ${i + 1} amount`);
      const deptId =
        l.departmentId !== undefined && l.departmentId !== null && l.departmentId !== ''
          ? Number(l.departmentId)
          : null;
      normalized.push({
        accountId: Number(acc.id),
        accountCode: acc.code,
        accountName: acc.name,
        description: String(l.description || '').trim().slice(0, 200),
        amountCents,
        departmentId: Number.isInteger(deptId) && deptId > 0 ? deptId : null,
      });
      totalCents += amountCents;
    }
    return { lines: normalized, totalCents };
  }

  function listPurchaseOrders(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          po.id, po.ledger_id AS ledgerId, po.po_number AS poNumber,
          po.vendor_id AS vendorId, c.name AS vendorName,
          po.po_date AS poDate, po.expected_date AS expectedDate,
          po.description, po.total_cents AS totalCents, po.lines_json AS linesJson,
          po.status, po.converted_bill_id AS convertedBillId,
          po.created_by_username AS createdByUsername, po.created_at AS createdAt
        FROM purchase_orders po
        JOIN contacts c ON c.id = po.vendor_id
        WHERE po.ledger_id = ?
        ORDER BY
          CASE po.status WHEN 'open' THEN 1 WHEN 'draft' THEN 2 WHEN 'billed' THEN 3 ELSE 4 END ASC,
          po.po_date DESC, po.id DESC
      `)
      .all(activeLedger.id);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      poNumber: r.poNumber,
      vendorId: Number(r.vendorId),
      vendorName: r.vendorName,
      poDate: r.poDate,
      expectedDate: r.expectedDate || null,
      description: r.description || '',
      totalCents: Number(r.totalCents),
      lines: JSON.parse(r.linesJson || '[]'),
      status: r.status,
      convertedBillId: r.convertedBillId ? Number(r.convertedBillId) : null,
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
    }));
  }

  function createPurchaseOrder(
    { poNumber = '', vendorId, poDate, expectedDate = null, description = '', lines = [] } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to create purchase orders.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const vendor = getContact(vendorId, activeLedger.id);
    if (vendor.contactType === 'customer') {
      throw new LedgerError(`"${vendor.name}" is marked as a Customer only, not a Vendor.`, 400);
    }

    const validPoDate = validateDate(poDate).slice(0, 10);
    const validExpected = expectedDate ? validateDate(expectedDate).slice(0, 10) : null;
    const { lines: normalizedLines, totalCents } = normalizeSubledgerLines(activeLedger.id, lines);

    const nextSeq =
      Number(
        db
          .prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM purchase_orders WHERE ledger_id = ?')
          .get(activeLedger.id).maxId
      ) + 1;
    const cleanPoNum = String(poNumber || '').trim().slice(0, 40) || `PO-${String(nextSeq).padStart(4, '0')}`;

    const info = db
      .prepare(`
        INSERT INTO purchase_orders (
          ledger_id, po_number, vendor_id, po_date, expected_date,
          description, total_cents, lines_json, status,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        cleanPoNum,
        vendor.id,
        validPoDate,
        validExpected,
        String(description || '').trim().slice(0, 200),
        totalCents,
        JSON.stringify(normalizedLines),
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    return listPurchaseOrders(activeLedger.id).find((p) => p.id === Number(info.lastInsertRowid));
  }

  function cancelPurchaseOrder(poId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to cancel purchase orders.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const po = listPurchaseOrders(activeLedger.id).find((p) => p.id === Number(poId));
    if (!po) throw new LedgerError('Purchase order not found.', 404);
    if (po.status === 'billed') {
      throw new LedgerError('Cannot cancel a purchase order that has already been converted to a bill.', 409);
    }
    db.prepare("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ? AND ledger_id = ?").run(
      po.id,
      activeLedger.id
    );
    return listPurchaseOrders(activeLedger.id).find((p) => p.id === po.id);
  }

  /* ---------------- Vendor Bills ---------------- */

  function listBills(ledgerId = null, { status = null, vendorId = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const params = [activeLedger.id];
    let where = 'WHERE b.ledger_id = ?';
    if (status) {
      where += ' AND b.status = ?';
      params.push(status);
    }
    if (vendorId) {
      where += ' AND b.vendor_id = ?';
      params.push(Number(vendorId));
    }

    const rows = db
      .prepare(`
        SELECT
          b.id, b.ledger_id AS ledgerId, b.vendor_id AS vendorId, c.name AS vendorName,
          b.ap_account_id AS apAccountId, ap.code AS apAccountCode, ap.name AS apAccountName,
          b.bill_number AS billNumber, b.bill_date AS billDate, b.due_date AS dueDate,
          b.description, b.total_cents AS totalCents, b.paid_cents AS paidCents,
          b.status, b.journal_entry_id AS journalEntryId, b.po_id AS poId,
          b.created_by_username AS createdByUsername, b.created_at AS createdAt
        FROM bills b
        JOIN contacts c ON c.id = b.vendor_id
        JOIN accounts ap ON ap.id = b.ap_account_id
        ${where}
        ORDER BY
          CASE b.status WHEN 'open' THEN 1 WHEN 'partial' THEN 2 WHEN 'paid' THEN 3 ELSE 4 END ASC,
          b.due_date ASC, b.id DESC
      `)
      .all(...params);

    const lineStmt = db.prepare(`
      SELECT
        bl.id, bl.account_id AS accountId, a.code AS accountCode, a.name AS accountName,
        bl.description, bl.amount_cents AS amountCents, bl.department_id AS departmentId
      FROM bill_lines bl
      JOIN accounts a ON a.id = bl.account_id
      WHERE bl.bill_id = ?
      ORDER BY bl.id ASC
    `);

    return rows.map((r) => {
      const totalCents = Number(r.totalCents);
      const paidCents = Number(r.paidCents);
      return {
        id: Number(r.id),
        ledgerId: Number(r.ledgerId),
        vendorId: Number(r.vendorId),
        vendorName: r.vendorName,
        apAccountId: Number(r.apAccountId),
        apAccountCode: r.apAccountCode,
        apAccountName: r.apAccountName,
        billNumber: r.billNumber || '',
        billDate: r.billDate,
        dueDate: r.dueDate,
        description: r.description || '',
        totalCents,
        paidCents,
        balanceDueCents: r.status === 'void' ? 0 : Math.max(0, totalCents - paidCents),
        status: r.status,
        journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
        poId: r.poId ? Number(r.poId) : null,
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

  function createBill(
    {
      vendorId,
      apAccountId = null,
      billNumber = '',
      billDate,
      dueDate = null,
      description = '',
      lines = [],
      poId = null,
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to enter vendor bills.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const vendor = getContact(vendorId, activeLedger.id);
    if (vendor.contactType === 'customer') {
      throw new LedgerError(`"${vendor.name}" is marked as a Customer only, not a Vendor.`, 400);
    }

    const apAcc = resolveDefaultApAccount(activeLedger.id, apAccountId);
    const validBillDate = validateDate(billDate).slice(0, 10);
    const validDueDate = dueDate
      ? validateDate(dueDate).slice(0, 10)
      : addDaysYmd(validBillDate, vendor.paymentTermsDays);
    if (validDueDate < validBillDate) {
      throw new LedgerError('Due date cannot be earlier than the bill date.', 400);
    }

    const { lines: normalizedLines, totalCents } = normalizeSubledgerLines(activeLedger.id, lines);
    const cleanBillNum = String(billNumber || '').trim().slice(0, 60);
    const cleanDesc =
      String(description || '').trim().slice(0, 200) ||
      `Vendor Bill${cleanBillNum ? ` #${cleanBillNum}` : ''} — ${vendor.name}`;

    // Post balanced GL entry: Dr Expense/Asset lines, Cr Accounts Payable
    const jeLines = [
      ...normalizedLines.map((l) => ({
        accountId: l.accountId,
        debit: formatCentsToDecimal(l.amountCents),
        credit: '0',
        memo: l.description || cleanDesc,
        departmentId: l.departmentId,
      })),
      {
        accountId: Number(apAcc.id),
        debit: '0',
        credit: formatCentsToDecimal(totalCents),
        memo: `AP: ${vendor.name}${cleanBillNum ? ` (${cleanBillNum})` : ''}`,
      },
    ];

    return withTransaction(db, () => {
    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: validBillDate,
        description: cleanDesc,
        merchant: vendor.name,
        receiptNumber: cleanBillNum,
        entryType: 'standard',
        lines: jeLines,
      },
      activeLedger.id,
      actor
    );

    // Stamp contact_id on posted journal lines for sub-ledger traceability
    db.prepare('UPDATE journal_lines SET contact_id = ? WHERE entry_id = ?').run(
      vendor.id,
      journalEntry.id
    );

    const billInfo = db
      .prepare(`
        INSERT INTO bills (
          ledger_id, vendor_id, ap_account_id, bill_number, bill_date, due_date,
          description, total_cents, paid_cents, status, journal_entry_id, po_id,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        vendor.id,
        Number(apAcc.id),
        cleanBillNum,
        validBillDate,
        validDueDate,
        cleanDesc,
        totalCents,
        journalEntry.id,
        poId ? Number(poId) : null,
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    const billId = Number(billInfo.lastInsertRowid);
    const insertLine = db.prepare(`
      INSERT INTO bill_lines (bill_id, account_id, description, amount_cents, department_id)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const l of normalizedLines) {
      insertLine.run(billId, l.accountId, l.description, l.amountCents, l.departmentId);
    }

    const bill = listBills(activeLedger.id).find((b) => b.id === billId);
    return { bill, journalEntry };
    });
  }

  function convertPurchaseOrderToBill(
    poId,
    { billDate = null, dueDate = null, billNumber = '', apAccountId = null } = {},
    ledgerId = null,
    actor = null
  ) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const po = listPurchaseOrders(activeLedger.id).find((p) => p.id === Number(poId));
    if (!po) throw new LedgerError('Purchase order not found.', 404);
    if (po.status !== 'open' && po.status !== 'draft') {
      throw new LedgerError(`Cannot convert a purchase order with status "${po.status}".`, 409);
    }

    return withTransaction(db, () => {
      const { bill, journalEntry } = createBill(
        {
          vendorId: po.vendorId,
          apAccountId,
          billNumber: billNumber || po.poNumber,
          billDate: billDate || po.poDate,
          dueDate,
          description: po.description || `Bill from ${po.poNumber} — ${po.vendorName}`,
          lines: po.lines,
          poId: po.id,
        },
        activeLedger.id,
        actor
      );

      db.prepare(
        "UPDATE purchase_orders SET status = 'billed', converted_bill_id = ? WHERE id = ? AND ledger_id = ?"
      ).run(bill.id, po.id, activeLedger.id);

      return {
        bill,
        journalEntry,
        purchaseOrder: listPurchaseOrders(activeLedger.id).find((p) => p.id === po.id),
      };
    });
  }

  function voidBill(billId, { reason = '' } = {}, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.void')) {
      throw new LedgerError('Permission "journal.void" is required to void vendor bills.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const bill = listBills(activeLedger.id).find((b) => b.id === Number(billId));
    if (!bill) throw new LedgerError('Vendor bill not found.', 404);
    if (bill.status === 'void') {
      throw new LedgerError('This bill has already been voided.', 409);
    }
    if (bill.paidCents > 0) {
      throw new LedgerError('Cannot void a bill that already has payments applied.', 409);
    }

    return withTransaction(db, () => {
      let voidResult = null;
      if (bill.journalEntryId) {
        voidResult = ledger.voidJournalEntry(
          bill.journalEntryId,
          { reason: reason || `Void Bill ${bill.billNumber || `#${bill.id}`}` },
          activeLedger.id,
          actor
        );
      }

      db.prepare("UPDATE bills SET status = 'void' WHERE id = ? AND ledger_id = ?").run(
        bill.id,
        activeLedger.id
      );

      return {
        bill: listBills(activeLedger.id).find((b) => b.id === bill.id),
        voidResult,
      };
    });
  }

  /* ---------------- Bill Payments / Check Register ---------------- */

  function listBillPayments(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          bp.id, bp.ledger_id AS ledgerId, bp.vendor_id AS vendorId, c.name AS vendorName,
          bp.payment_date AS paymentDate, bp.payment_account_id AS paymentAccountId,
          pa.code AS paymentAccountCode, pa.name AS paymentAccountName,
          bp.payment_method AS paymentMethod, bp.reference_number AS referenceNumber,
          bp.total_cents AS totalCents, bp.notes, bp.journal_entry_id AS journalEntryId,
          bp.created_by_username AS createdByUsername, bp.created_at AS createdAt
        FROM bill_payments bp
        JOIN contacts c ON c.id = bp.vendor_id
        JOIN accounts pa ON pa.id = bp.payment_account_id
        WHERE bp.ledger_id = ?
        ORDER BY bp.payment_date DESC, bp.id DESC
      `)
      .all(activeLedger.id);

    const allocStmt = db.prepare(`
      SELECT
        a.bill_id AS billId, b.bill_number AS billNumber, a.amount_cents AS amountCents
      FROM bill_payment_allocations a
      JOIN bills b ON b.id = a.bill_id
      WHERE a.payment_id = ?
      ORDER BY a.id ASC
    `);

    return rows.map((r) => ({
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      vendorId: Number(r.vendorId),
      vendorName: r.vendorName,
      paymentDate: r.paymentDate,
      paymentAccountId: Number(r.paymentAccountId),
      paymentAccountCode: r.paymentAccountCode,
      paymentAccountName: r.paymentAccountName,
      paymentMethod: r.paymentMethod,
      referenceNumber: r.referenceNumber || '',
      totalCents: Number(r.totalCents),
      notes: r.notes || '',
      journalEntryId: r.journalEntryId ? Number(r.journalEntryId) : null,
      createdByUsername: r.createdByUsername || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
      allocations: allocStmt.all(r.id).map((a) => ({
        billId: Number(a.billId),
        billNumber: a.billNumber || `#${a.billId}`,
        amountCents: Number(a.amountCents),
      })),
    }));
  }

  function payBills(
    {
      vendorId = null,
      paymentDate,
      paymentAccountId,
      paymentMethod = 'bank_transfer',
      referenceNumber = '',
      notes = '',
      allocations = [],
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to pay vendor bills.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const validPayDate = validateDate(paymentDate).slice(0, 10);
    const payAcc = findActiveAccount(db, activeLedger.id, paymentAccountId, 'Payment (Cash/Bank) Account');
    if (!isCashOrCreditCardAccount(payAcc)) {
      throw new LedgerError('Payment Account must be a Cash/Bank Asset or Credit Card Liability account.', 400);
    }

    const cleanMethod = PAYMENT_METHODS.includes(String(paymentMethod || '').trim())
      ? String(paymentMethod).trim()
      : 'bank_transfer';
    const cleanRef = String(referenceNumber || '').trim().slice(0, 60);

    if (!Array.isArray(allocations) || allocations.length === 0) {
      throw new LedgerError('Select at least one bill to pay.', 400);
    }

    const allBills = listBills(activeLedger.id);
    const resolvedAllocs = [];
    const seenBillIds = new Set();
    const apTotalsByAccount = new Map();
    let totalCents = 0;
    let resolvedVendorId = vendorId ? Number(vendorId) : null;

    for (const rawAlloc of allocations) {
      const billId = Number(rawAlloc?.billId);
      if (seenBillIds.has(billId)) {
        throw new LedgerError(`Duplicate allocation for bill #${billId} is not allowed.`, 422, 'DUPLICATE_ALLOCATION');
      }
      seenBillIds.add(billId);
      const bill = allBills.find((b) => b.id === billId);
      if (!bill) {
        throw new LedgerError(`Bill #${billId} not found.`, 404);
      }
      if (bill.status === 'void' || bill.status === 'paid' || bill.balanceDueCents <= 0) {
        throw new LedgerError(`Bill ${bill.billNumber || `#${bill.id}`} is already ${bill.status}.`, 409);
      }
      if (resolvedVendorId === null) {
        resolvedVendorId = bill.vendorId;
      } else if (bill.vendorId !== resolvedVendorId) {
        throw new LedgerError('All bills in a single payment run must belong to the same vendor.', 400);
      }

      const amountCents = rawAlloc.amountCents !== undefined
        ? parsePositiveCents(rawAlloc.amountCents, `Payment amount for bill ${bill.billNumber || `#${bill.id}`}`)
        : parsePositiveDecimalToCents(rawAlloc.amount, `Payment amount for bill ${bill.billNumber || `#${bill.id}`}`);
      if (amountCents > bill.balanceDueCents) {
        throw new LedgerError(
          `Payment for bill ${bill.billNumber || `#${bill.id}`} exceeds balance due (${formatCentsToDecimal(bill.balanceDueCents)}).`,
          400
        );
      }

      resolvedAllocs.push({ bill, amountCents });
      totalCents += amountCents;
      apTotalsByAccount.set(
        bill.apAccountId,
        (apTotalsByAccount.get(bill.apAccountId) || 0) + amountCents
      );
    }

    const vendor = getContact(resolvedVendorId, activeLedger.id);
    const refPart = cleanRef ? ` (${cleanMethod === 'check' ? 'Check #' : 'Ref '}${cleanRef})` : '';
    const desc = `Bill Payment — ${vendor.name}${refPart}`;

    const jeLines = [];
    for (const [apId, apAmt] of apTotalsByAccount.entries()) {
      jeLines.push({
        accountId: apId,
        debit: formatCentsToDecimal(apAmt),
        credit: '0',
        memo: desc,
      });
    }
    jeLines.push({
      accountId: Number(payAcc.id),
      debit: '0',
      credit: formatCentsToDecimal(totalCents),
      memo: desc,
    });

    return withTransaction(db, () => {
    const journalEntry = ledger.createJournalEntry(
      {
        entryDate: validPayDate,
        description: desc,
        merchant: vendor.name,
        receiptNumber: cleanRef,
        entryType: 'standard',
        lines: jeLines,
      },
      activeLedger.id,
      actor
    );

    db.prepare('UPDATE journal_lines SET contact_id = ? WHERE entry_id = ?').run(
      vendor.id,
      journalEntry.id
    );

    const payInfo = db
      .prepare(`
        INSERT INTO bill_payments (
          ledger_id, vendor_id, payment_date, payment_account_id,
          payment_method, reference_number, total_cents, notes,
          journal_entry_id, created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        vendor.id,
        validPayDate,
        Number(payAcc.id),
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
      'INSERT INTO bill_payment_allocations (payment_id, bill_id, amount_cents) VALUES (?, ?, ?)'
    );
    const updateBill = db.prepare(
      'UPDATE bills SET paid_cents = ?, status = ? WHERE id = ? AND ledger_id = ?'
    );

    for (const { bill, amountCents } of resolvedAllocs) {
      insertAlloc.run(paymentId, bill.id, amountCents);
      const nextPaid = bill.paidCents + amountCents;
      const nextStatus = nextPaid >= bill.totalCents ? 'paid' : 'partial';
      updateBill.run(nextPaid, nextStatus, bill.id, activeLedger.id);
    }

    const payment = listBillPayments(activeLedger.id).find((p) => p.id === paymentId);
    return { payment, journalEntry };
    });
  }

  /* ---------------- AP Aging Report ---------------- */

  function getApAging(ledgerId = null, { asOf = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const asOfYmd = asOf ? validateDate(asOf).slice(0, 10) : utcNowIso().slice(0, 10);
    const asOfIsoEnd = `${asOfYmd}T23:59:59.999Z`;

    const billRows = db
      .prepare(`
        SELECT
          b.id, b.vendor_id AS vendorId, c.name AS vendorName,
          b.ap_account_id AS apAccountId, b.bill_number AS billNumber,
          b.bill_date AS billDate, b.due_date AS dueDate,
          b.total_cents AS totalCents,
          COALESCE((
            SELECT SUM(a.amount_cents)
            FROM bill_payment_allocations a
            JOIN bill_payments bp ON bp.id = a.payment_id
            WHERE a.bill_id = b.id AND bp.payment_date <= ?
          ), 0) AS paidAsOfCents
        FROM bills b
        JOIN contacts c ON c.id = b.vendor_id
        WHERE b.ledger_id = ?
          AND b.status != 'void'
          AND b.bill_date <= ?
        ORDER BY c.name ASC, b.due_date ASC, b.id ASC
      `)
      .all(asOfYmd, activeLedger.id, asOfYmd);

    const vendorMap = new Map();
    const apAccountIds = new Set();
    const totals = {
      currentCents: 0,
      days1to30Cents: 0,
      days31to60Cents: 0,
      days61to90Cents: 0,
      days90PlusCents: 0,
      totalCents: 0,
    };

    for (const r of billRows) {
      apAccountIds.add(Number(r.apAccountId));
      const balanceCents = Math.max(0, Number(r.totalCents) - Number(r.paidAsOfCents));
      if (balanceCents <= 0) continue;

      const daysPastDue = diffDaysYmd(asOfYmd, r.dueDate);
      let bucketKey = 'currentCents';
      if (daysPastDue >= 1 && daysPastDue <= 30) bucketKey = 'days1to30Cents';
      else if (daysPastDue >= 31 && daysPastDue <= 60) bucketKey = 'days31to60Cents';
      else if (daysPastDue >= 61 && daysPastDue <= 90) bucketKey = 'days61to90Cents';
      else if (daysPastDue > 90) bucketKey = 'days90PlusCents';

      if (!vendorMap.has(Number(r.vendorId))) {
        vendorMap.set(Number(r.vendorId), {
          vendorId: Number(r.vendorId),
          vendorName: r.vendorName,
          currentCents: 0,
          days1to30Cents: 0,
          days31to60Cents: 0,
          days61to90Cents: 0,
          days90PlusCents: 0,
          totalCents: 0,
          openBillsCount: 0,
        });
      }
      const v = vendorMap.get(Number(r.vendorId));
      v[bucketKey] += balanceCents;
      v.totalCents += balanceCents;
      v.openBillsCount += 1;

      totals[bucketKey] += balanceCents;
      totals.totalCents += balanceCents;
    }

    // Also include default 2100 Accounts Payable in GL check even if 0 bills exist
    const defaultAp = db
      .prepare(`
        SELECT id FROM accounts
        WHERE ledger_id = ? AND type = 'liability' AND is_system = 0
          AND (code = '2100' OR LOWER(name) LIKE '%accounts payable%')
      `)
      .all(activeLedger.id);
    for (const row of defaultAp) {
      apAccountIds.add(Number(row.id));
    }

    let glApBalanceCents = 0;
    if (apAccountIds.size > 0) {
      const ids = [...apAccountIds];
      const placeholders = ids.map(() => '?').join(',');
      const glRow = db
        .prepare(`
          SELECT
            COALESCE(SUM(jl.credit_cents - jl.debit_cents), 0) AS netCreditCents
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE je.ledger_id = ?
            AND jl.account_id IN (${placeholders})
            AND je.entry_date <= ?
        `)
        .get(activeLedger.id, ...ids, asOfIsoEnd);
      glApBalanceCents = Number(glRow?.netCreditCents || 0);
    }

    const reconciliationDifferenceCents = totals.totalCents - glApBalanceCents;
    return {
      ledgerId: activeLedger.id,
      asOf: asOfYmd,
      vendors: [...vendorMap.values()],
      totals,
      glApBalanceCents,
      reconciliationDifferenceCents,
      reconcilesToGl: reconciliationDifferenceCents === 0,
    };
  }

  return {
    listContacts,
    getContact,
    createContact,
    updateContact,
    deleteContact,
    listPurchaseOrders,
    createPurchaseOrder,
    convertPurchaseOrderToBill,
    cancelPurchaseOrder,
    listBills,
    createBill,
    voidBill,
    listBillPayments,
    payBills,
    getApAging,
  };
}
