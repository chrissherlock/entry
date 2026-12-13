import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({
  activeAppKey: 'leasing',
  targetId: 'erp-nav-root',
  mark: '📄',
  title: 'Entry.Lease',
  subtitle: 'Commercial, equipment & novated leasing',
});

const feedbackEl = document.getElementById('lsg-feedback');
const contractsTbody = document.getElementById('lsg-contracts-tbody');
const contractForm = document.getElementById('lsg-contract-form');
const paymentForm = document.getElementById('lsg-payment-form');
const historyCard = document.getElementById('lsg-history-card');
const historyTitle = document.getElementById('lsg-history-title');
const historyTbody = document.getElementById('lsg-history-tbody');

let contracts = [];
let glAccounts = [];
let activeHistoryContractId = null;

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtCents(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

function isNovatedContract(c) {
  return (
    String(c.leaseType || '').toLowerCase() === 'novated' ||
    String(c.contractNumber || '').toUpperCase().startsWith('NOV-MIG-')
  );
}

function populateGlSelects() {
  const opts = ['<option value="">Use Posting Rules / Default</option>']
    .concat(
      glAccounts.map(
        (a) => `<option value="${a.id}">${esc(a.code)} — ${esc(a.name)} (${esc(a.type)})</option>`
      )
    )
    .join('');
  const drEl = document.getElementById('lc-debit-acc');
  const crEl = document.getElementById('lc-credit-acc');
  if (drEl) drEl.innerHTML = opts;
  if (crEl) crEl.innerHTML = opts;
}

function openContractForm(c = null) {
  document.getElementById('lc-edit-id').value = c ? String(c.id) : '';
  document.getElementById('lc-form-title').textContent = c ? `Edit Contract: ${c.title}` : 'New Lease Contract';
  document.getElementById('lc-title').value = c?.title || '';
  document.getElementById('lc-num').value = c?.contractNumber || '';
  document.getElementById('lc-counterparty').value = c?.counterpartyName || '';
  document.getElementById('lc-role').value = c?.role || 'LESSEE';
  document.getElementById('lc-type').value = c?.leaseType || 'finance';
  document.getElementById('lc-start').value = c?.primaryStartDate || '';
  document.getElementById('lc-end').value = c?.maturityDate || '';
  document.getElementById('lc-po-type').value = c?.purchaseOptionType || 'none';
  document.getElementById('lc-payment').value = c?.periodicPaymentCents ? (c.periodicPaymentCents / 100).toFixed(2) : '';
  document.getElementById('lc-freq').value = c?.paymentFrequency || 'monthly';
  document.getElementById('lc-rate').value = c?.annualRateBps ? (c.annualRateBps / 100).toFixed(2) : '';
  document.getElementById('lc-principal').value = c?.principalCents ? (c.principalCents / 100).toFixed(2) : '';
  document.getElementById('lc-tax').value = c?.taxTreatment || 'NONE';
  document.getElementById('lc-debit-acc').value = c?.debitAccountId ? String(c.debitAccountId) : '';
  document.getElementById('lc-credit-acc').value = c?.creditAccountId ? String(c.creditAccountId) : '';
  paymentForm?.classList.add('hidden');
  contractForm.classList.remove('hidden');
}

function updatePaymentPreview(contract) {
  const previewEl = document.getElementById('lp-preview');
  if (!previewEl || !contract) return;
  const amt = Number(document.getElementById('lp-amount')?.value || 0);
  const accMap = new Map(glAccounts.map((a) => [Number(a.id), `${a.code} ${a.name}`]));
  const drName = contract.debitAccountId
    ? accMap.get(Number(contract.debitAccountId)) || `Account #${contract.debitAccountId}`
    : 'Resolved via Posting Rules / Lease Expense';
  const crName = contract.creditAccountId
    ? accMap.get(Number(contract.creditAccountId)) || `Account #${contract.creditAccountId}`
    : 'Resolved via Posting Rules / Cash';
  previewEl.innerHTML = `<strong>Posting Preview:</strong> DR ${esc(drName)} $${amt.toFixed(2)} / CR ${esc(crName)} $${amt.toFixed(2)}`;
}

function openPaymentForm(contract) {
  document.getElementById('lp-contract-id').value = String(contract.id);
  document.getElementById('lp-title').textContent = `Record Payment: ${contract.title}`;
  document.getElementById('lp-date').value = new Date().toISOString().slice(0, 10);
  const defaultAmt = contract.periodicPaymentCents > 0 ? (contract.periodicPaymentCents / 100).toFixed(2) : '';
  document.getElementById('lp-amount').value = defaultAmt;
  document.getElementById('lp-desc').value = `${contract.title} — scheduled ${contract.paymentFrequency || 'monthly'} payment`;
  updatePaymentPreview(contract);
  contractForm?.classList.add('hidden');
  paymentForm.classList.remove('hidden');
}

async function openHistory(contract) {
  activeHistoryContractId = contract.id;
  historyTitle.textContent = `Ledger History: ${contract.title}`;
  historyCard.classList.remove('hidden');
  historyTbody.innerHTML = '<tr><td colspan="6" class="muted">Loading…</td></tr>';
  try {
    const res = await fetch(`/leasing/api/v1/contracts/${contract.id}/events`, { credentials: 'same-origin' });
    const data = await res.json();
    const events = data.events || [];
    historyTbody.innerHTML = events.length
      ? events
          .map((ev) => {
            const isPosted = ev.status === 'posted' && ev.journalEntryId;
            const isReversed = Boolean(ev.reversedByOutboxId);
            const statusHtml = isReversed
              ? `<span class="badge">Reversed</span> (JE #${ev.journalEntryId})`
              : isPosted
                ? `<span class="badge badge-income">Posted</span> · <a href="/?tab=journal" style="text-decoration:underline;">JE #${ev.journalEntryId}</a>`
                : `<span class="badge badge-liability">${esc(ev.status)}</span>${ev.lastError ? `<div class="muted" style="font-size:11px;">${esc(ev.lastError)}</div>` : ''}`;
            const actionHtml =
              isPosted && !isReversed
                ? `<button type="button" class="btn btn-ghost btn-sm" data-reverse-event="${ev.id}">Reverse Posting</button>`
                : '—';
            return `<tr>
              <td>${esc(ev.effectiveDate)}</td>
              <td><code>${esc(ev.eventType)}</code></td>
              <td>${esc(ev.description)}</td>
              <td class="num money">${fmtCents(ev.amountCents)}</td>
              <td>${statusHtml}</td>
              <td>${actionHtml}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="6" class="muted">No financial events recorded for this contract yet.</td></tr>';
  } catch (err) {
    historyTbody.innerHTML = `<tr><td colspan="6" class="muted">${esc(err.message)}</td></tr>`;
  }
}

async function loadAll() {
  try {
    const [cRes, glRes] = await Promise.all([
      fetch('/leasing/api/v1/contracts', { credentials: 'same-origin' }),
      fetch('/api/v1/accounts', { credentials: 'same-origin' }),
    ]);
    if (cRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (cRes.status === 403) {
      const err = await cRes.json().catch(() => ({}));
      showMsg(err.error || 'Access restricted.', true);
      return;
    }
    const cData = await cRes.json();
    const glData = await glRes.json().catch(() => ({}));
    glAccounts = (glData.accounts || []).filter((a) => a.isActive !== false && !a.isSystem);
    populateGlSelects();
    contracts = cData.contracts || [];

    contractsTbody.innerHTML = contracts.length
      ? contracts
          .map((c) => {
            const novated = isNovatedContract(c);
            const paymentSummary = c.periodicPaymentCents
              ? `${fmtCents(c.periodicPaymentCents)} / ${esc(c.paymentFrequency || 'monthly')}`
              : '<span class="muted">Not set</span>';
            const actions = novated
              ? `<a href="/leases/" class="btn btn-ghost btn-sm" style="text-decoration:none;">Manage in Novated &rarr;</a>`
              : `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-ghost btn-sm" data-edit-contract="${c.id}">Edit</button>
                  <button type="button" class="btn btn-primary btn-sm" data-record-payment="${c.id}">Record Payment</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-view-history="${c.id}">Ledger History</button>
                </div>`;
            return `<tr>
              <td><strong>${esc(c.title)}</strong>${c.contractNumber ? `<div class="muted" style="font-size:12px;">${esc(c.contractNumber)}</div>` : ''}</td>
              <td><span class="badge badge-asset">${esc(c.role)}</span> <span class="muted">${esc(c.leaseType)}</span></td>
              <td>${esc(c.counterpartyName || '—')}</td>
              <td>${paymentSummary}</td>
              <td><span class="badge badge-income">${esc(c.status)}</span></td>
              <td>${esc(c.primaryStartDate || '—')} &rarr; ${esc(c.maturityDate || '—')}</td>
              <td>${actions}</td>
            </tr>`;
          })
          .join('')
      : '<tr><td colspan="7" class="muted">No lease contracts yet. Click <strong>+ New Contract</strong> to create one.</td></tr>';
  } catch (err) {
    showMsg(err.message, true);
  }
}

document.getElementById('lsg-new-contract-btn')?.addEventListener('click', () => openContractForm(null));
document.getElementById('lsg-cancel-contract-btn')?.addEventListener('click', () => contractForm.classList.add('hidden'));
document.getElementById('lp-cancel-btn')?.addEventListener('click', () => paymentForm.classList.add('hidden'));
document.getElementById('lsg-history-close-btn')?.addEventListener('click', () => historyCard.classList.add('hidden'));

document.getElementById('lp-amount')?.addEventListener('input', () => {
  const id = Number(document.getElementById('lp-contract-id').value);
  const c = contracts.find((x) => Number(x.id) === id);
  if (c) updatePaymentPreview(c);
});

contractForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const editId = document.getElementById('lc-edit-id').value;
  const payload = {
    title: document.getElementById('lc-title').value.trim(),
    contractNumber: document.getElementById('lc-num').value.trim(),
    counterpartyName: document.getElementById('lc-counterparty').value.trim(),
    role: document.getElementById('lc-role').value,
    leaseType: document.getElementById('lc-type').value,
    primaryStartDate: document.getElementById('lc-start').value || null,
    maturityDate: document.getElementById('lc-end').value || null,
    purchaseOptionType: document.getElementById('lc-po-type').value,
    periodicPaymentCents: Math.round(Number(document.getElementById('lc-payment').value || 0) * 100),
    paymentFrequency: document.getElementById('lc-freq').value,
    annualRateBps: Math.round(Number(document.getElementById('lc-rate').value || 0) * 100),
    principalCents: Math.round(Number(document.getElementById('lc-principal').value || 0) * 100),
    taxTreatment: document.getElementById('lc-tax').value,
    debitAccountId: document.getElementById('lc-debit-acc').value ? Number(document.getElementById('lc-debit-acc').value) : null,
    creditAccountId: document.getElementById('lc-credit-acc').value ? Number(document.getElementById('lc-credit-acc').value) : null,
  };
  try {
    const res = await fetch(editId ? `/leasing/api/v1/contracts/${editId}` : '/leasing/api/v1/contracts', {
      method: editId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to save contract');
    contractForm.reset();
    contractForm.classList.add('hidden');
    showMsg(editId ? `Updated contract "${data.contract?.title}".` : `Created contract "${data.contract?.title}".`);
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

paymentForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const contractId = Number(document.getElementById('lp-contract-id').value);
  const amountCents = Math.round(Number(document.getElementById('lp-amount').value || 0) * 100);
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    showMsg('Enter a payment amount greater than $0.00.', true);
    return;
  }
  try {
    const res = await fetch(`/leasing/api/v1/contracts/${contractId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        eventType: 'lease.schedule_posted',
        effectiveDate: document.getElementById('lp-date').value || new Date().toISOString().slice(0, 10),
        amountCents,
        description: document.getElementById('lp-desc').value.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to record payment');
    const postedEvt = (data.dispatch?.results || []).find(
      (r) => Number(r.outboxEventId) === Number(data.outboxEventId) && r.status === 'posted'
    );
    paymentForm.classList.add('hidden');
    if (data.dispatchError) {
      showMsg(`Payment queued, but Entry.Books rejected sync: ${data.dispatchError}`, true);
    } else if (postedEvt?.journalEntryId) {
      showMsg(`Payment posted and synced to Entry.Books (Journal Entry #${postedEvt.journalEntryId}).`);
    } else {
      showMsg('Payment queued in outbox (not yet synced to Entry.Books — check Ledger History).', true);
    }
    await loadAll();
    const c = contracts.find((x) => Number(x.id) === contractId);
    if (c) await openHistory(c);
  } catch (err) {
    showMsg(err.message, true);
  }
});

contractsTbody?.addEventListener('click', (e) => {
  const editBtn = e.target.closest('button[data-edit-contract]');
  if (editBtn) {
    const c = contracts.find((x) => Number(x.id) === Number(editBtn.dataset.editContract));
    if (c) openContractForm(c);
    return;
  }
  const payBtn = e.target.closest('button[data-record-payment]');
  if (payBtn) {
    const c = contracts.find((x) => Number(x.id) === Number(payBtn.dataset.recordPayment));
    if (c) openPaymentForm(c);
    return;
  }
  const histBtn = e.target.closest('button[data-view-history]');
  if (histBtn) {
    const c = contracts.find((x) => Number(x.id) === Number(histBtn.dataset.viewHistory));
    if (c) openHistory(c);
  }
});

historyTbody?.addEventListener('click', async (e) => {
  const revBtn = e.target.closest('button[data-reverse-event]');
  if (!revBtn || !activeHistoryContractId) return;
  const reason = window.prompt('Reason for reversing this lease posting:', 'Posted in error');
  if (reason === null) return;
  try {
    const res = await fetch(
      `/leasing/api/v1/contracts/${activeHistoryContractId}/events/${revBtn.dataset.reverseEvent}/reverse`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        credentials: 'same-origin',
        body: JSON.stringify({ reason }),
      }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to reverse posting');
    showMsg(`Reversal posted to Entry.Books (Journal Entry #${data.journalEntryId}).`);
    const c = contracts.find((x) => Number(x.id) === Number(activeHistoryContractId));
    if (c) await openHistory(c);
  } catch (err) {
    showMsg(err.message, true);
  }
});

loadAll();
