import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({
  activeAppKey: 'leasing',
  targetId: 'erp-nav-root',
  mark: '📄',
  title: 'erp.leasing',
  subtitle: 'Commercial & equipment leasing (Lessor / Lessee)',
});

const feedbackEl = document.getElementById('lsg-feedback');
const contractsTbody = document.getElementById('lsg-contracts-tbody');
const outboxTbody = document.getElementById('lsg-outbox-tbody');
const contractForm = document.getElementById('lsg-contract-form');

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

async function loadAll() {
  try {
    const [cRes, oRes] = await Promise.all([
      fetch('/leasing/api/v1/contracts', { credentials: 'same-origin' }),
      fetch('/leasing/api/v1/outbox', { credentials: 'same-origin' }),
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
    const oData = await oRes.json();
    const contracts = cData.contracts || [];
    const outbox = oData.events || [];

    contractsTbody.innerHTML = contracts.length
      ? contracts
          .map(
            (c) => `<tr>
            <td><strong>${esc(c.title)}</strong>${c.contractNumber ? `<div class="muted" style="font-size:12px;">${esc(c.contractNumber)}</div>` : ''}</td>
            <td><span class="badge badge-asset">${esc(c.role)}</span></td>
            <td>${esc(c.leaseType)}</td>
            <td>${esc(c.counterpartyName || '—')}</td>
            <td><span class="badge badge-income">${esc(c.status)}</span></td>
            <td>${esc(c.primaryStartDate || '—')} &rarr; ${esc(c.maturityDate || '—')}</td>
            <td>
              <button type="button" class="btn btn-ghost btn-sm" data-emit-event="${c.id}" data-event-type="lease.schedule_posted">Post Rent ($1,000)</button>
            </td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="muted">No lease contracts yet. Click <strong>+ New Contract</strong> to create one.</td></tr>';

    outboxTbody.innerHTML = outbox.length
      ? outbox
          .map(
            (e) => `<tr>
            <td><code>${esc(e.eventType)}</code></td>
            <td>${esc(e.effectiveDate)}</td>
            <td>${esc(e.externalRef)}</td>
            <td><span class="badge ${e.status === 'posted' ? 'badge-income' : e.status === 'failed' ? 'badge-expense' : 'badge-liability'}">${esc(e.status)}</span></td>
            <td>${e.journalEntryId ? `<a href="/#journal">Entry #${esc(e.journalEntryId)}</a>` : '—'}</td>
            <td class="muted">${esc(e.lastError)}</td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="6" class="muted">No outbox events queued yet.</td></tr>';
  } catch (err) {
    showMsg(err.message, true);
  }
}

document.getElementById('lsg-new-contract-btn')?.addEventListener('click', () => contractForm.classList.toggle('hidden'));
document.getElementById('lsg-cancel-contract-btn')?.addEventListener('click', () => contractForm.classList.add('hidden'));

contractForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/leasing/api/v1/contracts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        title: document.getElementById('lc-title').value.trim(),
        contractNumber: document.getElementById('lc-num').value.trim(),
        counterpartyName: document.getElementById('lc-counterparty').value.trim(),
        role: document.getElementById('lc-role').value,
        leaseType: document.getElementById('lc-type').value,
        primaryStartDate: document.getElementById('lc-start').value || null,
        maturityDate: document.getElementById('lc-end').value || null,
        purchaseOptionType: document.getElementById('lc-po-type').value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to create contract');
    contractForm.reset();
    contractForm.classList.add('hidden');
    showMsg(`Created contract "${data.contract?.title}".`);
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

contractsTbody?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-emit-event]');
  if (!btn) return;
  try {
    const res = await fetch(`/leasing/api/v1/contracts/${btn.dataset.emitEvent}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        eventType: btn.dataset.eventType,
        effectiveDate: new Date().toISOString().slice(0, 10),
        amountCents: 100000,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Failed to enqueue event');
    showMsg(`Queued ${btn.dataset.eventType} in local outbox (#${data.outboxEventId}).`);
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-dispatch-btn')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/leasing/api/v1/outbox/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({ erpBooksBaseUrl: window.location.origin }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || data.error || 'Dispatch failed');
    showMsg(`Dispatched ${data.processed} event(s): ${data.posted} posted, ${data.failed} failed.`);
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

loadAll();
