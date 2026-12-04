import { normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError, parseAmountToCents, validateDate } from './ledger.js';
import { actorHasPermission } from './permissions.js';

export const COSTING_METHODS = ['weighted_average', 'fifo'];
export const APPROVAL_ENTITY_TYPES = [
  'journal_entry',
  'purchase_order',
  'bill_payment',
  'credit_memo',
];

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

function runAtomic(db, fn) {
  const depth = db._txDepth || 0;
  const spName = `sp_ent_${depth}_${Math.random().toString(36).slice(2, 8)}`;
  if (depth > 0) {
    db.exec(`SAVEPOINT ${spName};`);
  } else {
    db.exec('BEGIN IMMEDIATE;');
  }
  db._txDepth = depth + 1;
  try {
    const result = fn();
    if (depth > 0) {
      db.exec(`RELEASE SAVEPOINT ${spName};`);
    } else {
      db.exec('COMMIT;');
    }
    return result;
  } catch (err) {
    try {
      if (depth > 0) {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
        db.exec(`RELEASE SAVEPOINT ${spName};`);
      } else {
        db.exec('ROLLBACK;');
      }
    } catch {
      // ignore rollback errors
    }
    throw err;
  } finally {
    db._txDepth = Math.max(0, (db._txDepth || 1) - 1);
  }
}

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

export function detectSodWarnings(permissions = []) {
  const set = new Set(permissions || []);
  const warnings = [];
  if (set.has('cash.receive') && set.has('bank.reconcile')) {
    warnings.push(
      'Segregation of Duties conflict: combining "cash.receive" with "bank.reconcile" allows concealing cash skimming.'
    );
  }
  if (set.has('journal.create') && set.has('journal.approve') && !set.has('settings.system')) {
    warnings.push(
      'Note: users with both "journal.create" and "journal.approve" still cannot approve their own entries (enforced by 4-eyes check).'
    );
  }
  return warnings;
}

export function createEnterprise(db, ledger, payables = null, receivables = null) {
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
        SELECT id, code, name, type, subtype, is_system AS isSystem, is_active AS isActive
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

  /* ---------------- Controls & Module Toggles ---------------- */

  function getControlsConfig(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const row = db
      .prepare(`
        SELECT
          approval_enabled AS approvalEnabled,
          approval_threshold_cents AS approvalThresholdCents,
          enable_inventory AS enableInventory,
          enable_payroll AS enablePayroll
        FROM ledgers
        WHERE id = ?
      `)
      .get(activeLedger.id);

    const pendingCount = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM approval_requests WHERE ledger_id = ? AND status = 'pending_approval'"
        )
        .get(activeLedger.id).c
    );

    return {
      ledgerId: activeLedger.id,
      approvalEnabled: Boolean(row?.approvalEnabled),
      approvalThresholdCents: Number(row?.approvalThresholdCents || 0),
      enableInventory: Boolean(row?.enableInventory),
      enablePayroll: Boolean(row?.enablePayroll),
      pendingApprovalsCount: pendingCount,
    };
  }

  function updateControlsConfig(
    ledgerId = null,
    { approvalEnabled, approvalThreshold, approvalThresholdCents, enableInventory, enablePayroll } = {},
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'settings.system')
    ) {
      throw new LedgerError(
        'Permission "period.lock" or "settings.system" is required to update enterprise controls.',
        403
      );
    }

    const current = getControlsConfig(ledgerId);
    const nextApprovalEnabled =
      approvalEnabled !== undefined ? Boolean(approvalEnabled) : current.approvalEnabled;
    const nextThreshold =
      approvalThresholdCents !== undefined
        ? parseNonNegativeCents(approvalThresholdCents, 'Approval threshold')
        : approvalThreshold !== undefined
        ? parseNonNegativeCents(approvalThreshold, 'Approval threshold')
        : current.approvalThresholdCents;
    const nextInv = enableInventory !== undefined ? Boolean(enableInventory) : current.enableInventory;
    const nextPay = enablePayroll !== undefined ? Boolean(enablePayroll) : current.enablePayroll;

    if (
      actor &&
      (nextInv !== current.enableInventory || nextPay !== current.enablePayroll) &&
      !actorHasPermission(actor, 'settings.system')
    ) {
      throw new LedgerError(
        'Permission "settings.system" is required to enable or disable Inventory and Payroll modules.',
        403
      );
    }

    db.prepare(`
      UPDATE ledgers
      SET approval_enabled = ?,
          approval_threshold_cents = ?,
          enable_inventory = ?,
          enable_payroll = ?
      WHERE id = ?
    `).run(
      nextApprovalEnabled ? 1 : 0,
      nextThreshold,
      nextInv ? 1 : 0,
      nextPay ? 1 : 0,
      current.ledgerId
    );

    return getControlsConfig(current.ledgerId);
  }

  /* ---------------- 10A. 4-Eyes Approval Queue ---------------- */

  function mapApprovalRow(r) {
    return {
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      entityType: r.entityType,
      entityId: r.entityId ? Number(r.entityId) : null,
      amountCents: Number(r.amountCents),
      summary: r.summary,
      payload: JSON.parse(r.payloadJson || '{}'),
      status: r.status,
      createdByUserId: r.createdByUserId ? Number(r.createdByUserId) : null,
      createdByUsername: r.createdByUsername || '',
      approvedByUserId: r.approvedByUserId ? Number(r.approvedByUserId) : null,
      approvedByUsername: r.approvedByUsername || '',
      approvedAt: r.approvedAt ? normalizeUtcTimestamp(r.approvedAt) : null,
      rejectionReason: r.rejectionReason || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
    };
  }

  function listApprovalRequests(ledgerId = null, { status = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const params = [activeLedger.id];
    let where = 'WHERE ledger_id = ?';
    if (status) {
      where += ' AND status = ?';
      params.push(status);
    }
    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, entity_type AS entityType, entity_id AS entityId,
          amount_cents AS amountCents, summary, payload_json AS payloadJson, status,
          created_by_user_id AS createdByUserId, created_by_username AS createdByUsername,
          approved_by_user_id AS approvedByUserId, approved_by_username AS approvedByUsername,
          approved_at AS approvedAt, rejection_reason AS rejectionReason, created_at AS createdAt
        FROM approval_requests
        ${where}
        ORDER BY
          CASE status WHEN 'pending_approval' THEN 1 WHEN 'draft' THEN 2 WHEN 'posted' THEN 3 ELSE 4 END ASC,
          id DESC
      `)
      .all(...params);
    return rows.map(mapApprovalRow);
  }

  function submitApprovalRequest(
    { entityType = 'journal_entry', amountCents = 0, summary = '', payload = {} } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to submit for approval.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanType = String(entityType || 'journal_entry').trim();
    if (!APPROVAL_ENTITY_TYPES.includes(cleanType)) {
      throw new LedgerError(
        `Entity type must be one of: ${APPROVAL_ENTITY_TYPES.join(', ')}.`,
        400
      );
    }

    const cleanSummary = String(summary || payload?.description || '').trim().slice(0, 200);
    if (!cleanSummary) {
      throw new LedgerError('Approval request summary / description is required.', 400);
    }

    const resolvedAmt = parseNonNegativeCents(amountCents, 'Amount');

    const info = db
      .prepare(`
        INSERT INTO approval_requests (
          ledger_id, entity_type, amount_cents, summary, payload_json, status,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        cleanType,
        resolvedAmt,
        cleanSummary,
        JSON.stringify(payload || {}),
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    return listApprovalRequests(activeLedger.id).find((r) => r.id === Number(info.lastInsertRowid));
  }

  function assertCanApprove(req, actor) {
    const requiredPerm =
      req.entityType === 'purchase_order' || req.entityType === 'bill_payment'
        ? 'ap.approve'
        : 'journal.approve';

    if (actor && !actorHasPermission(actor, requiredPerm)) {
      throw new LedgerError(
        `Permission "${requiredPerm}" is required to approve or reject this ${req.entityType.replace('_', ' ')}.`,
        403
      );
    }

    // Strict 4-Eyes Segregation of Duties: creator CANNOT approve/reject their own request
    if (
      req.createdByUserId !== null &&
      actor?.id !== null &&
      actor?.id !== undefined &&
      Number(req.createdByUserId) === Number(actor.id)
    ) {
      throw new LedgerError(
        '4-Eyes Control violation: the user who submitted this item cannot approve it. A second authorized user must review and approve.',
        403
      );
    }
  }

  function approveRequest(requestId, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const req = listApprovalRequests(activeLedger.id).find((r) => r.id === Number(requestId));
    if (!req) throw new LedgerError('Approval request not found.', 404);
    if (req.status !== 'pending_approval' && req.status !== 'draft') {
      throw new LedgerError(`Approval request is already "${req.status}".`, 409);
    }

    assertCanApprove(req, actor);

    return runAtomic(db, () => {
      const nowIso = utcNowIso();
      let postedEntityId = null;
      let postedEntry = null;

      if (req.entityType === 'journal_entry') {
      postedEntry = ledger.createJournalEntry(req.payload, activeLedger.id, actor);
      postedEntityId = postedEntry.id;
      db.prepare(`
        UPDATE journal_entries
        SET approval_status = 'posted',
            approved_by_user_id = ?,
            approved_by_username = ?,
            approved_at = ?,
            created_by_user_id = COALESCE(?, created_by_user_id),
            created_by_username = CASE WHEN ? != '' THEN ? ELSE created_by_username END
        WHERE id = ?
      `).run(
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        nowIso,
        req.createdByUserId,
        req.createdByUsername,
        req.createdByUsername,
        postedEntry.id
      );
    } else if (req.entityType === 'purchase_order' && payables) {
      const po = payables.createPurchaseOrder(req.payload, activeLedger.id, actor);
      postedEntityId = po.id;
      db.prepare(`
        UPDATE purchase_orders
        SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
        WHERE id = ?
      `).run(actor?.id ? Number(actor.id) : null, actor?.username || 'system', nowIso, po.id);
    } else if (req.entityType === 'bill_payment' && payables) {
      const res = payables.payBills(req.payload, activeLedger.id, actor);
      postedEntityId = res.payment.id;
      postedEntry = res.journalEntry;
      db.prepare(`
        UPDATE bill_payments
        SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
        WHERE id = ?
      `).run(
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        nowIso,
        res.payment.id
      );
    } else if (req.entityType === 'credit_memo' && receivables) {
      const res = receivables.createCreditMemo(req.payload, activeLedger.id, actor);
      postedEntityId = res.creditMemo.id;
      postedEntry = res.journalEntry;
      db.prepare(`
        UPDATE credit_memos
        SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
        WHERE id = ?
      `).run(
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        nowIso,
        res.creditMemo.id
      );
    }

    db.prepare(`
      UPDATE approval_requests
      SET status = 'posted',
          entity_id = ?,
          approved_by_user_id = ?,
          approved_by_username = ?,
          approved_at = ?
      WHERE id = ? AND ledger_id = ?
    `).run(
      postedEntityId,
      actor?.id ? Number(actor.id) : null,
      actor?.username || 'system',
      nowIso,
      req.id,
      activeLedger.id
    );

      return {
        request: listApprovalRequests(activeLedger.id).find((r) => r.id === req.id),
        postedEntry,
      };
    });
  }

  function rejectRequest(requestId, { reason = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const req = listApprovalRequests(activeLedger.id).find((r) => r.id === Number(requestId));
    if (!req) throw new LedgerError('Approval request not found.', 404);
    if (req.status !== 'pending_approval' && req.status !== 'draft') {
      throw new LedgerError(`Approval request is already "${req.status}".`, 409);
    }

    assertCanApprove(req, actor);

    db.prepare(`
      UPDATE approval_requests
      SET status = 'rejected',
          approved_by_user_id = ?,
          approved_by_username = ?,
          approved_at = ?,
          rejection_reason = ?
      WHERE id = ? AND ledger_id = ?
    `).run(
      actor?.id ? Number(actor.id) : null,
      actor?.username || 'system',
      utcNowIso(),
      String(reason || '').trim().slice(0, 300),
      req.id,
      activeLedger.id
    );

    return {
      request: listApprovalRequests(activeLedger.id).find((r) => r.id === req.id),
    };
  }

  /* ---------------- 10B. Perpetual Inventory & COGS ---------------- */

  function mapInventoryItemRow(r) {
    return {
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      sku: r.sku,
      name: r.name,
      costingMethod: r.costingMethod,
      inventoryAccountId: Number(r.inventoryAccountId),
      inventoryAccountCode: r.invCode || '',
      inventoryAccountName: r.invName || '',
      cogsAccountId: Number(r.cogsAccountId),
      cogsAccountCode: r.cogsCode || '',
      cogsAccountName: r.cogsName || '',
      shrinkageAccountId: r.shrinkageAccountId ? Number(r.shrinkageAccountId) : null,
      quantityOnHand: Number(r.quantityOnHand),
      totalValueCents: Number(r.totalValueCents),
      unitCostCents: Number(r.unitCostCents),
      fifoLayers: JSON.parse(r.fifoLayersJson || '[]'),
      isActive: Boolean(r.isActive),
      createdAt: normalizeUtcTimestamp(r.createdAt),
    };
  }

  function listInventoryItems(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const rows = db
      .prepare(`
        SELECT
          i.id, i.ledger_id AS ledgerId, i.sku, i.name, i.costing_method AS costingMethod,
          i.inventory_account_id AS inventoryAccountId, inv.code AS invCode, inv.name AS invName,
          i.cogs_account_id AS cogsAccountId, cg.code AS cogsCode, cg.name AS cogsName,
          i.shrinkage_account_id AS shrinkageAccountId,
          i.quantity_on_hand AS quantityOnHand, i.total_value_cents AS totalValueCents,
          i.unit_cost_cents AS unitCostCents, i.fifo_layers_json AS fifoLayersJson,
          i.is_active AS isActive, i.created_at AS createdAt
        FROM inventory_items i
        JOIN accounts inv ON inv.id = i.inventory_account_id
        JOIN accounts cg ON cg.id = i.cogs_account_id
        WHERE i.ledger_id = ? AND i.is_active = 1
        ORDER BY i.sku ASC, i.id ASC
      `)
      .all(activeLedger.id);
    return rows.map(mapInventoryItemRow);
  }

  function getInventoryItem(itemId, ledgerId = null) {
    const found = listInventoryItems(ledgerId).find((i) => i.id === Number(itemId));
    if (!found) throw new LedgerError('Inventory item not found.', 404);
    return found;
  }

  function createInventoryItem(
    {
      sku,
      name,
      costingMethod = 'weighted_average',
      inventoryAccountId,
      cogsAccountId,
      shrinkageAccountId = null,
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to create inventory items.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanSku = String(sku || '').trim().slice(0, 60);
    const cleanName = String(name || '').trim().slice(0, 160);
    if (!cleanSku || !cleanName) {
      throw new LedgerError('SKU and item name are required.', 400);
    }
    const method = String(costingMethod || 'weighted_average').trim().toLowerCase();
    if (!COSTING_METHODS.includes(method)) {
      throw new LedgerError(`Costing method must be one of: ${COSTING_METHODS.join(', ')}.`, 400);
    }

    const invAcc = findAccount(activeLedger.id, inventoryAccountId, 'Inventory Asset Account');
    if (invAcc.type !== 'asset') {
      throw new LedgerError('Inventory Account must be an Asset account.', 400);
    }
    const cogsAcc = findAccount(activeLedger.id, cogsAccountId, 'COGS Expense Account');
    if (cogsAcc.type !== 'expense') {
      throw new LedgerError('COGS Account must be an Expense account.', 400);
    }

    let shrinkId = Number(cogsAcc.id);
    if (shrinkageAccountId) {
      const shAcc = findAccount(activeLedger.id, shrinkageAccountId, 'Inventory Shrinkage Account');
      if (shAcc.type !== 'expense') {
        throw new LedgerError('Inventory Shrinkage Account must be an Expense account.', 400);
      }
      shrinkId = Number(shAcc.id);
    }

    try {
      const info = db
        .prepare(`
          INSERT INTO inventory_items (
            ledger_id, sku, name, costing_method, inventory_account_id,
            cogs_account_id, shrinkage_account_id, quantity_on_hand,
            total_value_cents, unit_cost_cents, fifo_layers_json, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '[]', 1, ?)
        `)
        .run(
          activeLedger.id,
          cleanSku,
          cleanName,
          method,
          Number(invAcc.id),
          Number(cogsAcc.id),
          shrinkId,
          utcNowIso()
        );
      return getInventoryItem(Number(info.lastInsertRowid), activeLedger.id);
    } catch (err) {
      if (String(err.message || '').includes('UNIQUE')) {
        throw new LedgerError(`SKU "${cleanSku}" already exists.`, 409);
      }
      throw err;
    }
  }

  function recordInventoryPurchase(
    itemId,
    { movementDate, quantity, unitCost, unitCostCents, offsetAccountId, notes = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record inventory purchases.', 403);
    }
    const item = getInventoryItem(itemId, ledgerId);
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new LedgerError('Purchase quantity must be greater than zero.', 400);
    }
    const resolvedUnitCents = parsePositiveCents(
      unitCostCents !== undefined ? unitCostCents : unitCost,
      'Unit cost'
    );
    const totalCostCents = Math.round(qty * resolvedUnitCents);
    const offsetAcc = findAccount(item.ledgerId, offsetAccountId, 'Cash or AP Offset Account');
    if (offsetAcc.type !== 'asset' && offsetAcc.type !== 'liability') {
      throw new LedgerError('Offset account must be Cash/Bank (Asset) or Accounts Payable (Liability).', 400);
    }

    return runAtomic(db, () => {
      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `Inventory Purchase (${item.sku} × ${qty}): ${item.name}`,
          entryType: 'standard',
          lines: [
            { accountId: item.inventoryAccountId, debit: formatCentsToDecimal(totalCostCents), credit: '0' },
            { accountId: Number(offsetAcc.id), debit: '0', credit: formatCentsToDecimal(totalCostCents) },
          ],
        },
        item.ledgerId,
        actor
      );

      const nextQty = item.quantityOnHand + qty;
      const nextVal = item.totalValueCents + totalCostCents;
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      const layers = [...item.fifoLayers, { qty, unitCostCents: resolvedUnitCents }];

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(layers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        qty,
        resolvedUnitCents,
        totalCostCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return { item: getInventoryItem(item.id, item.ledgerId), journalEntry, totalCostCents };
    });
  }

  function consumeInventoryCost(item, qtyToConsume) {
    if (qtyToConsume > item.quantityOnHand + 1e-9) {
      throw new LedgerError(
        `Insufficient stock for ${item.sku}: requested ${qtyToConsume}, on hand ${item.quantityOnHand}.`,
        400
      );
    }

    const isFullDepletion = Math.abs(qtyToConsume - item.quantityOnHand) < 1e-9;

    if (item.costingMethod === 'fifo') {
      let remaining = qtyToConsume;
      let cogsCents = 0;
      const nextLayers = [];
      for (const layer of item.fifoLayers) {
        if (remaining <= 0) {
          nextLayers.push(layer);
          continue;
        }
        if (layer.qty <= remaining + 1e-9) {
          cogsCents += Math.round(layer.qty * layer.unitCostCents);
          remaining -= layer.qty;
        } else {
          cogsCents += Math.round(remaining * layer.unitCostCents);
          nextLayers.push({ qty: layer.qty - remaining, unitCostCents: layer.unitCostCents });
          remaining = 0;
        }
      }
      if (isFullDepletion) {
        cogsCents = item.totalValueCents;
      }
      const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
      const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
      const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: isFullDepletion ? [] : nextLayers };
    }

    // Weighted-Average Perpetual Costing
    const cogsCents = isFullDepletion
      ? item.totalValueCents
      : Math.round(qtyToConsume * (item.totalValueCents / item.quantityOnHand));
    const nextQty = isFullDepletion ? 0 : item.quantityOnHand - qtyToConsume;
    const nextVal = isFullDepletion ? 0 : Math.max(0, item.totalValueCents - cogsCents);
    const nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
    return { cogsCents, nextQty, nextVal, nextUnit, nextLayers: item.fifoLayers };
  }

  function recordInventorySale(
    itemId,
    { movementDate, quantity, notes = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record inventory sales/COGS.', 403);
    }
    const item = getInventoryItem(itemId, ledgerId);
    const validDate = validateDate(movementDate).slice(0, 10);
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new LedgerError('Sale quantity must be greater than zero.', 400);
    }

    const { cogsCents, nextQty, nextVal, nextUnit, nextLayers } = consumeInventoryCost(item, qty);
    if (cogsCents <= 0) {
      throw new LedgerError('Computed COGS is $0.00; record inventory purchases first.', 400);
    }

    return runAtomic(db, () => {
      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `COGS (${item.sku} × ${qty}, ${item.costingMethod}): ${item.name}`,
          entryType: 'standard',
          lines: [
            { accountId: item.cogsAccountId, debit: formatCentsToDecimal(cogsCents), credit: '0' },
            { accountId: item.inventoryAccountId, debit: '0', credit: formatCentsToDecimal(cogsCents) },
          ],
        },
        item.ledgerId,
        actor
      );

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        -qty,
        Math.round(cogsCents / qty),
        cogsCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return { item: getInventoryItem(item.id, item.ledgerId), journalEntry, cogsCents };
    });
  }

  function recordPhysicalCount(
    itemId,
    { movementDate, countedQuantity, unitCost, unitCostCents, notes = '' } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to record physical counts.', 403);
    }
    const item = getInventoryItem(itemId, ledgerId);
    const validDate = validateDate(movementDate).slice(0, 10);
    const counted = Number(countedQuantity);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new LedgerError('Counted quantity must be zero or greater.', 400);
    }

    const delta = counted - item.quantityOnHand;
    if (Math.abs(delta) < 1e-9) {
      return { item, journalEntry: null, adjustmentCents: 0, quantityDelta: 0 };
    }

    const shrinkAccId = item.shrinkageAccountId || item.cogsAccountId;
    let adjustmentCents = 0;
    let nextQty = counted;
    let nextVal = item.totalValueCents;
    let nextUnit = item.unitCostCents;
    let nextLayers = item.fifoLayers;
    let lines = [];

    if (delta < 0) {
      // Shrinkage: Dr Inventory Shrinkage / Cr Inventory
      const consumed = consumeInventoryCost(item, -delta);
      adjustmentCents = consumed.cogsCents;
      nextQty = consumed.nextQty;
      nextVal = consumed.nextVal;
      nextUnit = consumed.nextUnit;
      nextLayers = consumed.nextLayers;
      lines = [
        { accountId: shrinkAccId, debit: formatCentsToDecimal(adjustmentCents), credit: '0' },
        { accountId: item.inventoryAccountId, debit: '0', credit: formatCentsToDecimal(adjustmentCents) },
      ];
    } else {
      // Overage: Dr Inventory / Cr Inventory Shrinkage
      const hasExplicitCost =
        (unitCostCents !== undefined && unitCostCents !== null && unitCostCents !== '') ||
        (unitCost !== undefined && unitCost !== null && unitCost !== '');
      let unitCents = 0;
      if (hasExplicitCost) {
        unitCents = parsePositiveCents(
          unitCostCents !== undefined ? unitCostCents : unitCost,
          'Overage unit cost'
        );
      } else if (item.unitCostCents > 0) {
        unitCents = item.unitCostCents;
      } else {
        throw new LedgerError(
          'Unit cost is required when recording an inventory count overage for an item with zero current unit cost.',
          400
        );
      }
      adjustmentCents = Math.round(delta * unitCents);
      nextVal = item.totalValueCents + adjustmentCents;
      nextUnit = nextQty > 0 ? Math.round(nextVal / nextQty) : 0;
      nextLayers = [...item.fifoLayers, { qty: delta, unitCostCents: unitCents }];
      lines = [
        { accountId: item.inventoryAccountId, debit: formatCentsToDecimal(adjustmentCents), credit: '0' },
        { accountId: shrinkAccId, debit: '0', credit: formatCentsToDecimal(adjustmentCents) },
      ];
    }

    return runAtomic(db, () => {
      const journalEntry = ledger.createJournalEntry(
        {
          entryDate: validDate,
          description: `Physical Inventory Count Adjustment (${item.sku}, Δ${delta > 0 ? `+${delta}` : delta}): ${item.name}`,
          entryType: 'adjusting',
          adjustingCategory: 'other',
          lines,
        },
        item.ledgerId,
        actor
      );

      db.prepare(`
        UPDATE inventory_items
        SET quantity_on_hand = ?, total_value_cents = ?, unit_cost_cents = ?, fifo_layers_json = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextQty, nextVal, nextUnit, JSON.stringify(nextLayers), item.id, item.ledgerId);

      db.prepare(`
        INSERT INTO inventory_movements (
          item_id, ledger_id, movement_type, movement_date, quantity_delta,
          unit_cost_cents, total_cost_cents, journal_entry_id, notes, created_by_username, created_at
        ) VALUES (?, ?, 'count_adjustment', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.ledgerId,
        validDate,
        delta,
        Math.round(adjustmentCents / Math.abs(delta)),
        adjustmentCents,
        journalEntry.id,
        String(notes || '').trim().slice(0, 300),
        actor?.username || 'system',
        utcNowIso()
      );

      return {
        item: getInventoryItem(item.id, item.ledgerId),
        journalEntry,
        adjustmentCents,
        quantityDelta: delta,
      };
    });
  }

  /* ---------------- 10C. Payroll Register & CSV Import ---------------- */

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

    const cashAcc = findAccount(activeLedger.id, cashAccountId, 'Cash/Bank Account');
    if (cashAcc.type !== 'asset') {
      throw new LedgerError('Cash/Bank Account must be an Asset account.', 400);
    }
    const wagesAcc = findAccount(activeLedger.id, wagesExpenseAccountId, 'Wages & Salaries Expense');
    if (wagesAcc.type !== 'expense') {
      throw new LedgerError('Wages & Salaries Account must be an Expense account.', 400);
    }

    const totalEmployerContribCents = totalEmployerTaxCents + totalSuperBenefitCents;
    const totalTaxLiabCents = totalTaxWithheldCents + totalEmployerTaxCents;

    const payrollTaxExpAcc =
      totalEmployerContribCents > 0
        ? payrollTaxExpenseAccountId
          ? findAccount(activeLedger.id, payrollTaxExpenseAccountId, 'Payroll Tax / Benefits Expense')
          : wagesAcc
        : null;

    const taxPayableAcc =
      totalTaxLiabCents > 0
        ? findAccount(activeLedger.id, taxPayableAccountId, 'Payroll Tax Payable Liability')
        : null;
    if (taxPayableAcc && taxPayableAcc.type !== 'liability') {
      throw new LedgerError('Payroll Tax Payable Account must be a Liability account.', 400);
    }

    const superPayableAcc =
      totalSuperBenefitCents > 0
        ? superPayableAccountId
          ? findAccount(activeLedger.id, superPayableAccountId, 'Super / Benefits Payable Liability')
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

    return runAtomic(db, () => {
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
    getControlsConfig,
    updateControlsConfig,
    listApprovalRequests,
    submitApprovalRequest,
    approveRequest,
    rejectRequest,
    listInventoryItems,
    getInventoryItem,
    createInventoryItem,
    recordInventoryPurchase,
    recordInventorySale,
    recordPhysicalCount,
    listPayrollRuns,
    createPayrollRun,
  };
}
