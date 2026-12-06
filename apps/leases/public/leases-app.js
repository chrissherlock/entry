import { initTheme } from '/theme.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

initTheme();
mountErpNav({ activeAppKey: 'leases', targetId: 'erp-nav-root' });

const selectEl = document.getElementById('lease-account-select');
const fleetEl = document.getElementById('lease-fleet-list');
const statusEl = document.getElementById('lease-app-status');
const feedbackEl = document.getElementById('lease-feedback');
const newAccBtn = document.getElementById('lease-new-account-btn');
const newAccForm = document.getElementById('lease-new-account-form');

let accounts = [];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

function renderActive() {
  const id = Number(selectEl?.value || 0);
  const acc = accounts.find((a) => a.id === id) || accounts[0];
  if (!acc) {
    fleetEl.innerHTML = '<p class="muted">No packaging accounts yet. Click <strong>+ New Packaging Account</strong> to get started.</p>';
    return;
  }
  const leases = acc.leases || [];
  if (leases.length === 0) {
    fleetEl.innerHTML = `<p class="muted">Account <strong>${esc(acc.employeeName)} · ${esc(acc.providerName)}</strong> has no vehicles yet.</p>`;
    return;
  }
  fleetEl.innerHTML = leases
    .map(
      (l) => `<article class="stat-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>${esc(l.vehicleLabel)}</strong>
          <span class="badge badge-asset">${esc(l.status)}</span>
        </div>
        <p class="muted" style="margin:6px 0;font-size:13px;">
          ${esc(l.financierName || 'Financier')} · ${esc(l.leaseStartDate)} &rarr; ${esc(l.leaseEndDate)}
        </p>
        <p style="margin:0;font-size:13px;">
          FBT Base: <strong>$${Number(l.fbtBaseCost || 0).toLocaleString()}</strong> · Treatment: <code>${esc(l.fbtTreatment)}</code>
        </p>
      </article>`
    )
    .join('');
}

async function loadAll() {
  try {
    const stRes = await fetch('/leases/api/v1/status', { credentials: 'same-origin' });
    if (stRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (stRes.status === 403) {
      const errBody = await stRes.json().catch(() => ({}));
      showMsg(errBody.error || 'You do not have access to Entry.Lease. Contact a System Administrator.', true);
      if (fleetEl) fleetEl.innerHTML = '<p class="muted">Access to Entry.Lease is restricted for your account.</p>';
      return;
    }
    const st = await stRes.json();
    if (statusEl) {
      statusEl.textContent = st.systemSlug ? `System: ${st.systemSlug}` : '';
    }

    const res = await fetch('/leases/api/v1/accounts', { credentials: 'same-origin' });
    const data = await res.json();
    accounts = data.accounts || [];
    selectEl.innerHTML =
      accounts.length > 0
        ? accounts.map((a) => `<option value="${a.id}">${esc(a.employeeName)} (${esc(a.providerName)})</option>`).join('')
        : '<option value="">No accounts</option>';
    renderActive();
  } catch (err) {
    showMsg(err.message || 'Failed to load Entry.Lease', true);
  }
}

selectEl?.addEventListener('change', renderActive);
newAccBtn?.addEventListener('click', () => newAccForm?.classList.toggle('hidden'));
newAccForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/leases/api/v1/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        employeeName: document.getElementById('la-employee')?.value?.trim(),
        employerName: document.getElementById('la-employer')?.value?.trim(),
        providerName: document.getElementById('la-provider')?.value?.trim(),
        payFrequency: document.getElementById('la-freq')?.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create account.');
    newAccForm.reset();
    newAccForm.classList.add('hidden');
    showMsg('Created packaging account in Entry.Lease.');
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

loadAll();
