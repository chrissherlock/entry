import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'stock', targetId: 'erp-nav-root' });

const feedbackEl = document.getElementById('stock-feedback');
const itemsTbody = document.getElementById('stock-items-tbody');
const itemForm = document.getElementById('stock-item-form');
const moveForm = document.getElementById('stock-move-form');
const movementsCard = document.getElementById('stock-movements-card');
const movementsTitle = document.getElementById('stock-movements-title');
const movementsTbody = document.getElementById('stock-movements-tbody');
const reversalForm = document.getElementById('stock-reversal-form');
const reversalDateInput = document.getElementById('stock-reversal-date');
const reversalReasonInput = document.getElementById('stock-reversal-reason');
const itemToggleButton = document.getElementById('stock-toggle-item-btn');
const movementToggleButton = document.getElementById('stock-toggle-move-btn');
const legacyPostingHelp = document.getElementById('stock-legacy-posting-help');

const els = {
  statSkus: document.getElementById('stock-stat-skus'),
  statQty: document.getElementById('stock-stat-qty'),
  statValue: document.getElementById('stock-stat-value'),
  sku: document.getElementById('si-sku'),
  name: document.getElementById('si-name'),
  method: document.getElementById('si-method'),
  invAcc: document.getElementById('si-inv-acc'),
  cogsAcc: document.getElementById('si-cogs-acc'),
  shrinkAcc: document.getElementById('si-shrink-acc'),
  moveType: document.getElementById('sm-type'),
  moveItem: document.getElementById('sm-item'),
  moveDate: document.getElementById('sm-date'),
  moveQtyLabel: document.getElementById('sm-qty-label'),
  moveQty: document.getElementById('sm-qty'),
  moveCostWrap: document.getElementById('sm-cost-wrap'),
  moveCost: document.getElementById('sm-cost'),
  moveOffsetWrap: document.getElementById('sm-offset-wrap'),
  moveOffsetAcc: document.getElementById('sm-offset-acc'),
  moveNotes: document.getElementById('sm-notes'),
};

let items = [];
let capabilitySet = new Set();
let pendingReversalMovementId = null;

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtMoney(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

function populateSelect(sel, accounts, { optional = false, preferPattern = null } = {}) {
  if (!sel) return;
  const opts = [];
  if (optional) opts.push('<option value="">(Use COGS account)</option>');
  for (const a of accounts) {
    opts.push(`<option value="${a.id}">${esc(a.code)} · ${esc(a.name)}</option>`);
  }
  sel.innerHTML = opts.join('') || '<option value="">No matching accounts</option>';
  if (preferPattern) {
    const match = accounts.find((a) => preferPattern.test(`${a.code} ${a.name}`));
    if (match) sel.value = String(match.id);
  }
}

function syncMovementFields() {
  const type = els.moveType.value;
  const isPurchase = type === 'purchase';
  const isCount = type === 'count';
  els.moveCostWrap.classList.toggle('hidden', !isPurchase);
  els.moveOffsetWrap.classList.toggle('hidden', !isPurchase);
  els.moveQtyLabel.textContent = isCount ? 'Counted Qty On Hand' : 'Quantity';
}

function renderItems() {
  let totalQty = 0;
  let totalVal = 0;
  for (const item of items) {
    totalQty += Number(item.quantityOnHand || 0);
    totalVal += Number(item.totalValueCents || 0);
  }
  els.statSkus.textContent = String(items.length);
  els.statQty.textContent = totalQty.toLocaleString();
  els.statValue.textContent = fmtMoney(totalVal);

  els.moveItem.innerHTML = items.length
    ? items.map((i) => `<option value="${i.id}">${esc(i.sku)} · ${esc(i.name)} (${i.quantityOnHand} on hand)</option>`).join('')
    : '<option value="">Create an item first</option>';

  if (!items.length) {
    itemsTbody.innerHTML = '<tr><td colspan="8" class="muted">No inventory items yet. Click <strong>+ New Item</strong> to get started.</td></tr>';
    return;
  }

  itemsTbody.innerHTML = items
    .map(
      (item) => `
      <tr>
        <td><code>${esc(item.sku)}</code></td>
        <td><strong>${esc(item.name)}</strong></td>
        <td><span class="badge badge-asset">${item.costingMethod === 'fifo' ? 'FIFO' : 'Weighted Avg'}</span></td>
        <td class="num">${Number(item.quantityOnHand).toLocaleString()}</td>
        <td class="num money">${fmtMoney(item.unitCostCents)}</td>
        <td class="num money"><strong>${fmtMoney(item.totalValueCents)}</strong></td>
        <td>${esc(item.inventoryAccountCode)} ${esc(item.inventoryAccountName)}</td>
        <td><button type="button" class="btn btn-ghost btn-sm" data-view-movements="${item.id}">Movements</button></td>
      </tr>
    `
    )
    .join('');
}

async function loadItems() {
  const res = await fetch('/stock/api/v1/items', { credentials: 'same-origin' });
  if (res.status === 401) {
    window.location.replace('/');
    return;
  }
  if (res.status === 403) {
    const body = await res.json().catch(() => ({}));
    showMsg(body.error || 'Access to Entry.Stock is restricted.', true);
    itemsTbody.innerHTML = '<tr><td colspan="8" class="muted">Access to Entry.Stock is restricted for your account.</td></tr>';
    return;
  }
  const data = await res.json();
  items = data.items || [];
  renderItems();
}

async function openMovements(itemId) {
  const item = items.find((i) => Number(i.id) === Number(itemId));
  if (!item) return;
  movementsCard.dataset.itemId = String(itemId);
  movementsTitle.textContent = `Movements · ${item.sku} (${item.name})`;
  movementsTbody.innerHTML = '<tr><td colspan="8" class="muted">Loading movements…</td></tr>';
  movementsCard.classList.remove('hidden');

  const res = await fetch(`/stock/api/v1/items/${itemId}/movements`, { credentials: 'same-origin' });
  const data = await res.json();
  const rows = data.movements || [];
  movementsTbody.dataset.itemId = String(itemId);
  const latestMovementId = rows.reduce((max, movement) => Math.max(max, Number(movement.id) || 0), 0);
  if (!rows.length) {
    movementsTbody.innerHTML = '<tr><td colspan="8" class="muted">No movements recorded for this item yet.</td></tr>';
    return;
  }
  movementsTbody.innerHTML = rows
    .map(
      (m) => `
      <tr>
        <td>${esc(m.movementDate)}</td>
        <td><span class="badge ${m.movementType === 'purchase' ? 'badge-income' : 'badge-expense'}">${esc(m.movementType)}</span></td>
        <td class="num">${m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}</td>
        <td class="num money">${fmtMoney(m.unitCostCents)}</td>
        <td class="num money">${fmtMoney(m.totalCostCents)}</td>
        <td>${m.journalEntryId ? `<a href="/#journal">Entry #${esc(m.journalEntryId)}</a>` : '—'}</td>
        <td>${esc(m.notes)}</td>
        <td>${capabilitySet.has('stock:movement:void') && Number(m.id) === latestMovementId && m.postingStatus === 'posted' && m.journalEntryId && !m.originalMovementId ? `<button type="button" class="btn btn-ghost btn-sm" data-reverse-movement="${Number(m.id)}" data-reversal-min-date="${esc(m.movementDate)}">Reverse</button>` : '—'}</td>
      </tr>
    `
    )
    .join('');
}

async function loadCapabilities() {
  const res = await fetch('/api/v1/me/capabilities', { credentials: 'same-origin' });
  if (!res.ok) return false;
  const data = await res.json();
  capabilitySet = new Set(Array.isArray(data.capabilities) ? data.capabilities : []);
  const canManageItems = capabilitySet.has('stock:item:manage');
  const canRecordMovement = capabilitySet.has('stock:movement:create');
  if (itemToggleButton) itemToggleButton.hidden = !canManageItems;
  if (movementToggleButton) movementToggleButton.hidden = !canRecordMovement;
  if (legacyPostingHelp) legacyPostingHelp.hidden = canManageItems && canRecordMovement;
  return canManageItems || canRecordMovement;
}

async function reverseMovement(movementId, { reversalDate, reason } = {}) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 10 || cleanReason.length > 200) {
    showMsg('Enter a correction reason between 10 and 200 characters.', true);
    reversalReasonInput?.focus();
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(reversalDate || ''))) {
    showMsg('Enter a valid reversal date.', true);
    reversalDateInput?.focus();
    return;
  }
  try {
    const res = await fetch(`/stock/api/v1/inventory-movements/${movementId}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': crypto.randomUUID() },
      credentials: 'same-origin',
      body: JSON.stringify({ reversalDate, reason: cleanReason }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Stock movement correction was rejected.');
    reversalForm?.classList.add('hidden');
    pendingReversalMovementId = null;
    reversalForm?.reset();
    showMsg(data.posting?.status === 'posted' ? 'Stock correction acknowledged by Books.' : 'Stock correction request saved; Books acknowledgement is pending. Do not enter a replacement until it is acknowledged.');
    await loadItems();
    const itemId = movementsCard.dataset.itemId;
    if (itemId) await openMovements(itemId);
  } catch (err) {
    showMsg(err.message || 'Unable to request Stock correction.', true);
  }
}

async function init() {
  els.moveDate.value = new Date().toISOString().slice(0, 10);
  syncMovementFields();
  try {
    const canManageStock = await loadCapabilities();
    const statusRes = await fetch('/stock/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (statusRes.status === 403) {
      const body = await statusRes.json().catch(() => ({}));
      showMsg(body.error || 'Access to Entry.Stock is restricted.', true);
      return;
    }

    if (canManageStock) {
      const accRes = await fetch('/api/v1/accounts', { credentials: 'same-origin' });
      const accData = await accRes.json().catch(() => ({}));
      const accounts = (accData.accounts || []).filter((a) => !a.isArchived);
      const assets = accounts.filter((a) => a.type === 'asset');
      const expenses = accounts.filter((a) => a.type === 'expense');
      const offsetAccounts = accounts.filter((a) => a.type === 'asset' || a.type === 'liability');

      populateSelect(els.invAcc, assets, { preferPattern: /inventory|stock|merchandise/i });
      populateSelect(els.cogsAcc, expenses, { preferPattern: /cogs|cost of goods|cost of sales/i });
      populateSelect(els.shrinkAcc, expenses, { optional: true, preferPattern: /shrink|spoil|adjustment/i });
      populateSelect(els.moveOffsetAcc, offsetAccounts, { preferPattern: /cash|bank|payable/i });
    }

    await loadItems();
  } catch (err) {
    showMsg(err.message || 'Unable to load Entry.Stock', true);
  }
}

document.getElementById('stock-toggle-item-btn')?.addEventListener('click', () => {
  moveForm.classList.add('hidden');
  itemForm.classList.toggle('hidden');
});
document.getElementById('stock-cancel-item-btn')?.addEventListener('click', () => itemForm.classList.add('hidden'));
document.getElementById('stock-toggle-move-btn')?.addEventListener('click', () => {
  itemForm.classList.add('hidden');
  moveForm.classList.toggle('hidden');
});
document.getElementById('stock-cancel-move-btn')?.addEventListener('click', () => moveForm.classList.add('hidden'));
document.getElementById('stock-close-movements-btn')?.addEventListener('click', () => movementsCard.classList.add('hidden'));
els.moveType?.addEventListener('change', syncMovementFields);

movementsTbody?.addEventListener('click', (e) => {
  const reverseButton = e.target.closest('button[data-reverse-movement]');
  if (!reverseButton) return;
  pendingReversalMovementId = Number(reverseButton.dataset.reverseMovement);
  const minDate = reverseButton.dataset.reversalMinDate || '';
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  reversalDateInput.value = today < minDate ? minDate : today;
  reversalDateInput.min = minDate;
  reversalReasonInput.value = '';
  reversalForm.classList.remove('hidden');
  reversalReasonInput.focus();
});
reversalForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pendingReversalMovementId) return;
  await reverseMovement(pendingReversalMovementId, {
    reversalDate: reversalDateInput.value,
    reason: reversalReasonInput.value,
  });
});
document.getElementById('stock-cancel-reversal-btn')?.addEventListener('click', () => {
  pendingReversalMovementId = null;
  reversalForm?.reset();
  reversalForm?.classList.add('hidden');
});

itemsTbody?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-view-movements]');
  if (btn) openMovements(btn.dataset.viewMovements);
});

itemForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/stock/api/v1/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        sku: els.sku.value.trim(),
        name: els.name.value.trim(),
        costingMethod: els.method.value,
        inventoryAccountId: Number(els.invAcc.value),
        cogsAccountId: Number(els.cogsAcc.value),
        shrinkageAccountId: els.shrinkAcc.value ? Number(els.shrinkAcc.value) : null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create inventory item');
    itemForm.reset();
    itemForm.classList.add('hidden');
    showMsg(`Created item ${data.item?.sku}.`);
    await loadItems();
  } catch (err) {
    showMsg(err.message, true);
  }
});

moveForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const itemId = Number(els.moveItem.value);
    if (!itemId) throw new Error('Select an inventory item.');
    const type = els.moveType.value;
    const endpoint =
      type === 'purchase'
        ? `/stock/api/v1/items/${itemId}/purchase`
        : type === 'sale'
          ? `/stock/api/v1/items/${itemId}/sale`
          : `/stock/api/v1/items/${itemId}/count`;

    const body =
      type === 'purchase'
        ? {
            movementDate: els.moveDate.value,
            quantity: Number(els.moveQty.value),
            unitCost: els.moveCost.value,
            offsetAccountId: Number(els.moveOffsetAcc.value),
            notes: els.moveNotes.value.trim(),
          }
        : type === 'sale'
          ? {
              movementDate: els.moveDate.value,
              quantity: Number(els.moveQty.value),
              notes: els.moveNotes.value.trim(),
            }
          : {
              movementDate: els.moveDate.value,
              countedQuantity: Number(els.moveQty.value),
              notes: els.moveNotes.value.trim(),
            };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to post stock movement');
    moveForm.classList.add('hidden');
    els.moveQty.value = '';
    els.moveCost.value = '';
    els.moveNotes.value = '';
    showMsg(`Stock movement posted${data.journalEntry?.id ? ` (Journal Entry #${data.journalEntry.id})` : ''}.`);
    await loadItems();
  } catch (err) {
    showMsg(err.message, true);
  }
});

init();
