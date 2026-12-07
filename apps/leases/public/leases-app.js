import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'leases', targetId: 'erp-nav-root' });

const selectEl = document.getElementById('lease-account-select');
const emptyEl = document.getElementById('lease-empty-state');
const workspaceEl = document.getElementById('lease-workspace');
const fleetEl = document.getElementById('lease-fleet-list');
const feedbackEl = document.getElementById('lease-feedback');
const newAccForm = document.getElementById('lease-new-account-form');
const vehicleForm = document.getElementById('lease-vehicle-form');
const schedulesTbody = document.getElementById('lease-schedules-tbody');
const reportOutput = document.getElementById('lease-report-output');

const els = {
  lvEditId: document.getElementById('lv-edit-id'),
  lvTitle: document.getElementById('lv-form-title'),
  lvLabel: document.getElementById('lv-label'),
  lvFinancier: document.getElementById('lv-financier'),
  lvStatus: document.getElementById('lv-status'),
  lvStart: document.getElementById('lv-start'),
  lvEnd: document.getElementById('lv-end'),
  lvFbtBase: document.getElementById('lv-fbt-base'),
  lvFbtTreat: document.getElementById('lv-fbt-treat'),
  lvResEx: document.getElementById('lv-res-ex'),
  lvResInc: document.getElementById('lv-res-inc'),
  lvResAcc: document.getElementById('lv-res-acc'),
  lvPoolAcc: document.getElementById('lv-pool-acc'),
  lscLease: document.getElementById('lsc-lease'),
  lscComp: document.getElementById('lsc-comp'),
  lscTax: document.getElementById('lsc-tax'),
  lscAmt: document.getElementById('lsc-amt'),
  lscFrom: document.getElementById('lsc-from'),
  lrpType: document.getElementById('lrp-type'),
  lrpYear: document.getElementById('lrp-year'),
  lrpSalary: document.getElementById('lrp-salary'),
};

let accounts = [];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmt(n) {
  return `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

function activeAccount() {
  const id = Number(selectEl?.value || 0);
  return accounts.find((a) => Number(a.id) === id) || accounts[0] || null;
}

function populateOptionalAccounts(sel, list) {
  if (!sel) return;
  sel.innerHTML =
    '<option value="">(None)</option>' +
    list.map((a) => `<option value="${a.id}">${esc(a.code)} · ${esc(a.name)}</option>`).join('');
}

function renderActive() {
  const acc = activeAccount();
  if (!acc) {
    emptyEl.textContent = 'No packaging accounts yet. Click + New Packaging Account to get started.';
    emptyEl.classList.remove('hidden');
    workspaceEl.classList.add('hidden');
    return;
  }
  emptyEl.classList.add('hidden');
  workspaceEl.classList.remove('hidden');

  const leases = acc.leases || [];
  els.lscLease.innerHTML =
    '<option value="">Account-level</option>' +
    leases.map((l) => `<option value="${l.id}">${esc(l.vehicleLabel)}</option>`).join('');

  if (!leases.length) {
    fleetEl.innerHTML = `<p class="muted">Account <strong>${esc(acc.employeeName)} · ${esc(acc.providerName)}</strong> has no vehicles yet.</p>`;
  } else {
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
          <p style="margin:0 0 6px;font-size:13px;">
            FBT Base: <strong>${fmt(l.fbtBaseCost)}</strong> · Residual: <strong>${fmt(l.residualValueIncGst || l.residualValueExGst)}</strong>
          </p>
          ${
            l.residualAccountBalance
              ? `<p class="muted" style="margin:0 0 8px;font-size:12px;">Residual Savings (${esc(l.residualAccountBalance.code)}): <strong>${fmt(l.residualAccountBalance.balance)}</strong></p>`
              : ''
          }
          <button type="button" class="btn btn-ghost btn-sm" data-edit-lease="${l.id}">Edit Vehicle</button>
        </article>`
      )
      .join('');
  }

  const leaseById = new Map(leases.map((l) => [Number(l.id), l.vehicleLabel]));
  const scheds = acc.schedules || [];
  schedulesTbody.innerHTML = scheds.length
    ? scheds
        .map(
          (s) => `<tr>
            <td>${esc(s.effectiveFrom)}${s.effectiveTo ? ` &rarr; ${esc(s.effectiveTo)}` : ''}</td>
            <td>${s.novatedLeaseId ? esc(leaseById.get(Number(s.novatedLeaseId)) || `#${s.novatedLeaseId}`) : 'Account-level'}</td>
            <td>${esc(s.componentType)}</td>
            <td><span class="badge ${s.taxType === 'pre_tax' ? 'badge-income' : 'badge-asset'}">${s.taxType === 'pre_tax' ? 'Pre-Tax' : 'Post-Tax (ECM)'}</span></td>
            <td class="num money">${fmt(s.amountPerPay)}</td>
            <td><button type="button" class="btn btn-ghost btn-sm" data-del-sched="${s.id}">&times;</button></td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="muted">No deduction schedule items added yet.</td></tr>';
}

async function loadAll(selectId = null) {
  try {
    const stRes = await fetch('/leases/api/v1/status', { credentials: 'same-origin' });
    if (stRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (stRes.status === 403) {
      const errBody = await stRes.json().catch(() => ({}));
      showMsg(errBody.error || 'Access to Entry.Lease is restricted for your account.', true);
      emptyEl.textContent = 'Access to Entry.Lease is restricted for your account.';
      return;
    }

    const [accRes, glRes] = await Promise.all([
      fetch('/leases/api/v1/accounts', { credentials: 'same-origin' }),
      fetch('/api/v1/accounts', { credentials: 'same-origin' }),
    ]);
    const data = await accRes.json();
    const glData = await glRes.json().catch(() => ({}));
    const glAccounts = (glData.accounts || []).filter((a) => !a.isArchived);
    populateOptionalAccounts(els.lvResAcc, glAccounts.filter((a) => a.type === 'asset'));
    populateOptionalAccounts(els.lvPoolAcc, glAccounts.filter((a) => a.type === 'asset' || a.type === 'liability'));

    accounts = data.accounts || [];
    selectEl.innerHTML = accounts.length
      ? accounts.map((a) => `<option value="${a.id}">${esc(a.employeeName)} (${esc(a.providerName)})</option>`).join('')
      : '<option value="">No accounts</option>';
    if (selectId) selectEl.value = String(selectId);
    renderActive();
  } catch (err) {
    showMsg(err.message || 'Failed to load Entry.Lease', true);
  }
}

function openVehicleForm(lease = null) {
  els.lvEditId.value = lease ? String(lease.id) : '';
  els.lvTitle.textContent = lease ? `Edit Vehicle: ${lease.vehicleLabel}` : 'Add Novated Lease Vehicle';
  els.lvLabel.value = lease?.vehicleLabel || '';
  els.lvFinancier.value = lease?.financierName || '';
  els.lvStatus.value = lease?.status || 'active';
  const today = new Date().toISOString().slice(0, 10);
  els.lvStart.value = lease?.leaseStartDate || today;
  els.lvEnd.value = lease?.leaseEndDate || `${new Date().getFullYear() + 3}${today.slice(4)}`;
  els.lvFbtBase.value = lease?.fbtBaseCost ?? 0;
  els.lvFbtTreat.value = lease?.fbtTreatment || 'statutory_fraction';
  els.lvResEx.value = lease?.residualValueExGst ?? 0;
  els.lvResInc.value = lease?.residualValueIncGst ?? 0;
  els.lvResAcc.value = lease?.residualAssetAccountId ? String(lease.residualAssetAccountId) : '';
  els.lvPoolAcc.value = lease?.poolLiabilityAccountId ? String(lease.poolLiabilityAccountId) : '';
  vehicleForm.classList.remove('hidden');
}

selectEl?.addEventListener('change', renderActive);
document.getElementById('lease-new-account-btn')?.addEventListener('click', () => newAccForm.classList.toggle('hidden'));
document.getElementById('lease-cancel-account-btn')?.addEventListener('click', () => newAccForm.classList.add('hidden'));
document.getElementById('lease-add-vehicle-btn')?.addEventListener('click', () => openVehicleForm(null));
document.getElementById('lv-cancel-btn')?.addEventListener('click', () => vehicleForm.classList.add('hidden'));

fleetEl?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-edit-lease]');
  if (!btn) return;
  const acc = activeAccount();
  const lease = acc?.leases?.find((l) => Number(l.id) === Number(btn.dataset.editLease));
  if (lease) openVehicleForm(lease);
});

schedulesTbody?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-del-sched]');
  const acc = activeAccount();
  if (!btn || !acc) return;
  try {
    const res = await fetch(`/leases/api/v1/accounts/${acc.id}/schedules/${btn.dataset.delSched}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('Failed to remove schedule item');
    showMsg('Deduction item removed.');
    await loadAll(acc.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

newAccForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/leases/api/v1/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        employeeName: document.getElementById('la-employee').value.trim(),
        employerName: document.getElementById('la-employer').value.trim(),
        providerName: document.getElementById('la-provider').value.trim(),
        payFrequency: document.getElementById('la-freq').value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create account');
    newAccForm.reset();
    newAccForm.classList.add('hidden');
    showMsg('Packaging account created.');
    await loadAll(data.account?.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

vehicleForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const acc = activeAccount();
  if (!acc) return;
  const editId = els.lvEditId.value;
  try {
    const url = editId
      ? `/leases/api/v1/accounts/${acc.id}/vehicles/${editId}`
      : `/leases/api/v1/accounts/${acc.id}/vehicles`;
    const res = await fetch(url, {
      method: editId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        vehicleLabel: els.lvLabel.value.trim(),
        financierName: els.lvFinancier.value.trim(),
        status: els.lvStatus.value,
        leaseStartDate: els.lvStart.value,
        leaseEndDate: els.lvEnd.value,
        fbtBaseCost: Number(els.lvFbtBase.value || 0),
        fbtTreatment: els.lvFbtTreat.value,
        residualValueExGst: Number(els.lvResEx.value || 0),
        residualValueIncGst: Number(els.lvResInc.value || 0),
        residualAssetAccountId: els.lvResAcc.value ? Number(els.lvResAcc.value) : null,
        poolLiabilityAccountId: els.lvPoolAcc.value ? Number(els.lvPoolAcc.value) : null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save vehicle');
    vehicleForm.classList.add('hidden');
    showMsg(editId ? 'Vehicle updated (change audited).' : 'Vehicle added.');
    await loadAll(acc.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lease-schedule-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const acc = activeAccount();
  if (!acc) return;
  try {
    const res = await fetch(`/leases/api/v1/accounts/${acc.id}/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        novatedLeaseId: els.lscLease.value ? Number(els.lscLease.value) : null,
        componentType: els.lscComp.value,
        taxType: els.lscTax.value,
        amountPerPay: Number(els.lscAmt.value),
        effectiveFrom: els.lscFrom.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add deduction');
    els.lscAmt.value = '';
    showMsg('Deduction item added.');
    await loadAll(acc.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lease-report-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const acc = activeAccount();
  if (!acc) return;
  try {
    const qs = new URLSearchParams({
      periodType: els.lrpType.value,
      periodYear: els.lrpYear.value,
      grossAnnualIncome: els.lrpSalary.value,
      includeMedicareLevy: '1',
    });
    const res = await fetch(`/leases/api/v1/accounts/${acc.id}/tax-report?${qs}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to calculate savings');
    const r = data.report || {};
    reportOutput.innerHTML = `
      <article class="stat-card"><span class="stat-label">Pre-Tax Packaged</span><strong class="stat-value money">${fmt(r.totalPreTaxDeductions)}</strong></article>
      <article class="stat-card"><span class="stat-label">Income Tax + Medicare Saved</span><strong class="stat-value money">${fmt(r.incomeTaxAndMedicareSavings)}</strong></article>
      <article class="stat-card"><span class="stat-label">GST Credits Saved</span><strong class="stat-value money">${fmt(r.gstSavings)}</strong></article>
      <article class="stat-card"><span class="stat-label">Total Estimated Savings</span><strong class="stat-value money">${fmt(r.totalEstimatedSavings)}</strong></article>
    `;
  } catch (err) {
    showMsg(err.message, true);
  }
});

els.lscFrom.value = new Date().toISOString().slice(0, 10);
loadAll();
