import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'leases', targetId: 'erp-nav-root' });

fetch('/api/v1/erp/ui-preferences', { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : null))
  .then((prefs) => {
    if (prefs?.uiProfile === 'FULL_ACCOUNTING') {
      window.location.replace('/leasing/');
    }
  })
  .catch(() => {});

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
  lvResEstimated: document.getElementById('lv-res-estimated'),
  lvAtoBps: document.getElementById('lv-ato-bps'),
  lvResEstBadge: document.getElementById('lv-res-est-badge'),
  lvEstimateAtoBtn: document.getElementById('lv-estimate-ato-btn'),
  lvResAcc: document.getElementById('lv-res-acc'),
  lvPoolAcc: document.getElementById('lv-pool-acc'),
  lvMidtermToggle: document.getElementById('lv-midterm-toggle'),
  lvMidtermFields: document.getElementById('lv-midterm-fields'),
  lvMidtermDate: document.getElementById('lv-midterm-date'),
  lvOpenRes: document.getElementById('lv-open-res'),
  lvOpenPool: document.getElementById('lv-open-pool'),
  lvPostOpening: document.getElementById('lv-post-opening'),
  lvPayoutQuote: document.getElementById('lv-payout-quote'),
  lvPayoutDate: document.getElementById('lv-payout-date'),
  lscEditId: document.getElementById('lsc-edit-id'),
  lscLease: document.getElementById('lsc-lease'),
  lscComp: document.getElementById('lsc-comp'),
  lscTax: document.getElementById('lsc-tax'),
  lscAmt: document.getElementById('lsc-amt'),
  lscFrom: document.getElementById('lsc-from'),
  lscTo: document.getElementById('lsc-to'),
  lscSubmitBtn: document.getElementById('lsc-submit-btn'),
  lscCancelBtn: document.getElementById('lsc-cancel-btn'),
  payFreqBadge: document.getElementById('lease-pay-freq-badge'),
  schedSummary: document.getElementById('lease-schedule-summary'),
  lrpType: document.getElementById('lrp-type'),
  lrpYear: document.getElementById('lrp-year'),
  lrpSalary: document.getElementById('lrp-salary'),
};

const COMPONENT_LABELS = {
  lease_finance: 'Lease Finance',
  fuel: 'Fuel / Charging',
  maintenance: 'Maintenance',
  rego_ctp: 'Rego & CTP',
  tyres: 'Tyres',
  insurance: 'Insurance',
  roadside: 'Roadside',
  admin_fee: 'Admin Fee',
  other: 'Other',
};

const PAY_FREQ_LABELS = {
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
};

let accounts = [];
let activeDateFormat = 'DMY';

function formatDate(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  const [, y, mo, d] = m;
  if (activeDateFormat === 'MDY') return `${mo}/${d}/${y}`;
  if (activeDateFormat === 'YMD') return `${y}-${mo}-${d}`;
  return `${d}/${mo}/${y}`;
}

function scheduleStatus(s, todayIso) {
  if (s.effectiveFrom && s.effectiveFrom > todayIso) {
    return { label: 'Scheduled', cls: 'badge-asset' };
  }
  if (s.effectiveTo && s.effectiveTo < todayIso) {
    return { label: 'Superseded', cls: '' };
  }
  return { label: 'Active', cls: 'badge-income' };
}

function resetScheduleForm() {
  if (els.lscEditId) els.lscEditId.value = '';
  if (els.lscAmt) els.lscAmt.value = '';
  if (els.lscTo) els.lscTo.value = '';
  if (els.lscSubmitBtn) els.lscSubmitBtn.textContent = '+ Add Deduction';
  els.lscCancelBtn?.classList.add('hidden');
}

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
    const rowsHtml = leases
      .map((l) => {
        const targetRes = Number(l.residualValueIncGst || l.residualValueExGst || 0);
        const resAccInfo = l.residualAccount || l.residualAccountBalance || null;
        const savedRes = Number(resAccInfo?.balance || 0);
        const pct = targetRes > 0 ? Math.max(0, Math.min(100, Math.round((savedRes / targetRes) * 100))) : 0;
        const statusLower = String(l.status || 'active').toLowerCase();
        const statusClass = statusLower === 'active' ? 'badge-income' : 'badge-liability';
        const statusLabel = statusLower.charAt(0).toUpperCase() + statusLower.slice(1);
        const estPill = l.residualIsEstimated
          ? '<span class="badge badge-asset" style="font-size:10.5px;margin-left:4px;">Estimated</span>'
          : '';
        const payoutMeta =
          l.latestPayoutQuote !== null && l.latestPayoutQuote !== undefined
            ? `<div class="muted" style="font-size:11px;margin-top:2px;">Payout quote: ${fmt(l.latestPayoutQuote)}${l.latestPayoutQuoteDate ? ` as of ${esc(formatDate(l.latestPayoutQuoteDate))}` : ''}</div>`
            : '';
        const residualCell =
          targetRes > 0
            ? `<div style="min-width:185px;">
                <div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;white-space:nowrap;">
                  <span><strong>${fmt(targetRes)}</strong>${estPill}</span>
                  <span class="muted">${pct}% (${fmt(savedRes)} saved)</span>
                </div>
                <div role="progressbar" aria-label="Residual savings progress for ${esc(l.vehicleLabel)}" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" style="height:6px;border-radius:999px;background:var(--border);overflow:hidden;margin-top:4px;">
                  <div style="height:100%;width:${pct}%;background:var(--primary);border-radius:999px;"></div>
                </div>
                ${
                  resAccInfo
                    ? `<div class="muted" style="font-size:11px;margin-top:2px;">GL ${esc(resAccInfo.code)}</div>`
                    : ''
                }
                ${payoutMeta}
              </div>`
            : `<div style="min-width:150px;">
                <div><span class="badge badge-asset" style="font-size:11px;">Unset / Estimated</span></div>
                ${
                  resAccInfo
                    ? `<div class="muted" style="font-size:11.5px;margin-top:4px;white-space:nowrap;">Saved (${esc(resAccInfo.code)}): <strong>${fmt(savedRes)}</strong></div>`
                    : ''
                }
                ${payoutMeta}
              </div>`;
        return `<tr>
          <td><strong>${esc(l.vehicleLabel)}</strong></td>
          <td>${esc(l.financierName || '—')}</td>
          <td style="white-space:nowrap;font-variant-numeric:tabular-nums;">${esc(formatDate(l.leaseStartDate))} &rarr; ${esc(formatDate(l.leaseEndDate))}</td>
          <td class="num money" style="white-space:nowrap;">${fmt(l.fbtBaseCost)}</td>
          <td>${residualCell}</td>
          <td style="white-space:nowrap;"><span class="badge ${statusClass}">${esc(statusLabel)}</span></td>
          <td class="num" style="white-space:nowrap;">
            <button type="button" class="btn btn-ghost btn-sm" data-edit-lease="${l.id}" style="min-height:32px;padding:4px 12px;">Edit</button>
          </td>
        </tr>`;
      })
      .join('');

    fleetEl.innerHTML = `<table class="ledger-table" aria-label="Vehicles and Residual Progress">
      <thead>
        <tr>
          <th>Vehicle</th>
          <th>Financier</th>
          <th>Lease Term</th>
          <th class="num">FBT Base</th>
          <th>Residual &amp; Progress</th>
          <th>Status</th>
          <th class="num">Actions</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
  }

  const leaseById = new Map(leases.map((l) => [Number(l.id), l.vehicleLabel]));
  const scheds = acc.schedules || [];
  const todayIso = new Date().toISOString().slice(0, 10);
  const freqLabel = PAY_FREQ_LABELS[acc.payFrequency] || acc.payFrequency || 'Per Pay';
  if (els.payFreqBadge) els.payFreqBadge.textContent = `Pay Cycle: ${freqLabel}`;

  let activePreTax = 0;
  let activePostTax = 0;
  for (const s of scheds) {
    const st = scheduleStatus(s, todayIso);
    if (st.label === 'Active') {
      if (s.taxType === 'pre_tax') activePreTax += Number(s.amountPerPay || 0);
      else activePostTax += Number(s.amountPerPay || 0);
    }
  }
  if (els.schedSummary) {
    els.schedSummary.innerHTML = `
      <div class="stat-card stat-accent-assets" style="justify-content:space-between;"><span class="stat-label">Active Pre-Tax (${esc(freqLabel)})</span><strong class="stat-value">${fmt(activePreTax)}</strong></div>
      <div class="stat-card stat-accent-liabilities" style="justify-content:space-between;"><span class="stat-label">Active Post-Tax ECM (${esc(freqLabel)})</span><strong class="stat-value">${fmt(activePostTax)}</strong></div>
      <div class="stat-card stat-accent-income" style="justify-content:space-between;"><span class="stat-label">Combined Deduction (${esc(freqLabel)})</span><strong class="stat-value">${fmt(activePreTax + activePostTax)}</strong></div>
    `;
  }

  schedulesTbody.innerHTML = scheds.length
    ? scheds
        .map((s) => {
          const st = scheduleStatus(s, todayIso);
          const compLabel = COMPONENT_LABELS[s.componentType] || s.componentType;
          const periodLabel = `${esc(formatDate(s.effectiveFrom))} &rarr; ${s.effectiveTo ? esc(formatDate(s.effectiveTo)) : '<span class="muted">Ongoing</span>'}`;
          return `<tr>
            <td>${periodLabel}</td>
            <td><span class="badge ${st.cls}">${st.label}</span></td>
            <td>${s.novatedLeaseId ? esc(leaseById.get(Number(s.novatedLeaseId)) || `#${s.novatedLeaseId}`) : 'Account-level'}</td>
            <td>${esc(compLabel)}</td>
            <td><span class="badge ${s.taxType === 'pre_tax' ? 'badge-income' : 'badge-asset'}">${s.taxType === 'pre_tax' ? 'Pre-Tax' : 'Post-Tax (ECM)'}</span></td>
            <td class="num money">${fmt(s.amountPerPay)}</td>
            <td style="white-space:nowrap;display:flex;gap:6px;align-items:center;">
              <button type="button" class="btn btn-ghost btn-sm" data-edit-sched="${s.id}">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm" data-del-sched="${s.id}" aria-label="Delete deduction" title="Delete deduction" style="width:32px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center;">&times;</button>
            </td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="7" class="muted">No deduction schedule items added yet.</td></tr>';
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

    const [accRes, glRes, meRes] = await Promise.all([
      fetch('/leases/api/v1/accounts', { credentials: 'same-origin' }),
      fetch('/api/v1/accounts', { credentials: 'same-origin' }),
      fetch('/api/v1/auth/me', { credentials: 'same-origin' }),
    ]);
    const data = await accRes.json();
    const glData = await glRes.json().catch(() => ({}));
    const meData = await meRes.json().catch(() => ({}));
    activeDateFormat = meData?.user?.dateFormat || meData?.systemSettings?.dateFormat || 'DMY';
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

function syncMidtermVisibility() {
  if (!els.lvMidtermToggle || !els.lvMidtermFields) return;
  els.lvMidtermFields.classList.toggle('hidden', !els.lvMidtermToggle.checked);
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
  if (els.lvResEstimated) els.lvResEstimated.value = lease?.residualIsEstimated ? '1' : '0';
  if (els.lvAtoBps) els.lvAtoBps.value = lease?.atoMinimumResidualBps ? String(lease.atoMinimumResidualBps) : '';
  els.lvResEstBadge?.classList.toggle('hidden', !lease?.residualIsEstimated);
  els.lvResAcc.value = lease?.residualAssetAccountId ? String(lease.residualAssetAccountId) : '';
  els.lvPoolAcc.value = lease?.poolLiabilityAccountId ? String(lease.poolLiabilityAccountId) : '';

  const startMs = Date.parse(`${els.lvStart.value}T00:00:00Z`);
  const isPastStart = Number.isFinite(startMs) && Date.now() - startMs > 30 * 86_400_000;
  const hasMidterm = Boolean(lease?.openingResidualSavings || lease?.openingPackagingPool || (isPastStart && !lease?.openingJournalEntryId));
  if (els.lvMidtermToggle) els.lvMidtermToggle.checked = hasMidterm;
  if (els.lvMidtermDate) els.lvMidtermDate.value = lease?.midtermAsOfDate || today;
  if (els.lvOpenRes) els.lvOpenRes.value = lease?.openingResidualSavings ?? 0;
  if (els.lvOpenPool) els.lvOpenPool.value = lease?.openingPackagingPool ?? 0;
  if (els.lvPostOpening) els.lvPostOpening.checked = !lease?.openingJournalEntryId;
  if (els.lvPayoutQuote) els.lvPayoutQuote.value = lease?.latestPayoutQuote ?? '';
  if (els.lvPayoutDate) els.lvPayoutDate.value = lease?.latestPayoutQuoteDate || '';
  syncMidtermVisibility();
  vehicleForm.classList.remove('hidden');
}

// Linked Ex-GST <-> Inc-GST 10% GST auto-calculation (integer-cent math)
els.lvResEx?.addEventListener('input', () => {
  const exCents = Math.max(0, Math.round(Number(els.lvResEx.value || 0) * 100));
  const incCents = Math.round((exCents * 11) / 10);
  if (els.lvResInc) els.lvResInc.value = (incCents / 100).toFixed(2);
  if (els.lvResEstimated) els.lvResEstimated.value = '0';
  els.lvResEstBadge?.classList.add('hidden');
});

els.lvResInc?.addEventListener('input', () => {
  const incCents = Math.max(0, Math.round(Number(els.lvResInc.value || 0) * 100));
  const exCents = Math.round((incCents * 10) / 11);
  if (els.lvResEx) els.lvResEx.value = (exCents / 100).toFixed(2);
  if (els.lvResEstimated) els.lvResEstimated.value = '0';
  els.lvResEstBadge?.classList.add('hidden');
});

els.lvEstimateAtoBtn?.addEventListener('click', async () => {
  try {
    const qs = new URLSearchParams({
      leaseStart: els.lvStart?.value || '',
      leaseEnd: els.lvEnd?.value || '',
      fbtBaseCost: String(Number(els.lvFbtBase?.value || 0)),
    });
    const res = await fetch(`/leases/api/v1/ato-residual-estimate?${qs}`, { credentials: 'same-origin' });
    const est = await res.json();
    if (!res.ok) throw new Error(est.error || 'Failed to estimate ATO residual');
    if (els.lvResEx) els.lvResEx.value = Number(est.residualExGst || 0).toFixed(2);
    if (els.lvResInc) els.lvResInc.value = Number(est.residualIncGst || 0).toFixed(2);
    if (els.lvResEstimated) els.lvResEstimated.value = '1';
    if (els.lvAtoBps) els.lvAtoBps.value = String(est.atoMinimumResidualBps || '');
    els.lvResEstBadge?.classList.remove('hidden');
    showMsg(`Estimated ${est.termYears}-year ATO minimum residual (${est.atoMinimumResidualPct}%): ${fmt(est.residualExGst)} Ex-GST / ${fmt(est.residualIncGst)} Inc-GST.`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

els.lvMidtermToggle?.addEventListener('change', syncMidtermVisibility);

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

els.lscCancelBtn?.addEventListener('click', () => resetScheduleForm());

schedulesTbody?.addEventListener('click', async (e) => {
  const editBtn = e.target.closest('button[data-edit-sched]');
  const acc = activeAccount();
  if (editBtn && acc) {
    const sched = (acc.schedules || []).find((s) => Number(s.id) === Number(editBtn.dataset.editSched));
    if (sched) {
      if (els.lscEditId) els.lscEditId.value = String(sched.id);
      if (els.lscLease) els.lscLease.value = sched.novatedLeaseId ? String(sched.novatedLeaseId) : '';
      if (els.lscComp) els.lscComp.value = sched.componentType || 'other';
      if (els.lscTax) els.lscTax.value = sched.taxType || 'pre_tax';
      if (els.lscAmt) els.lscAmt.value = String(sched.amountPerPay ?? '');
      if (els.lscFrom) els.lscFrom.value = sched.effectiveFrom || '';
      if (els.lscTo) els.lscTo.value = sched.effectiveTo || '';
      if (els.lscSubmitBtn) els.lscSubmitBtn.textContent = 'Save Changes';
      els.lscCancelBtn?.classList.remove('hidden');
      els.lscAmt?.focus();
    }
    return;
  }

  const btn = e.target.closest('button[data-del-sched]');
  if (!btn || !acc) return;
  try {
    const res = await fetch(`/leases/api/v1/accounts/${acc.id}/schedules/${btn.dataset.delSched}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('Failed to remove schedule item');
    resetScheduleForm();
    showMsg('Deduction item removed (audited).');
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
        residualIsEstimated: els.lvResEstimated?.value === '1',
        atoMinimumResidualBps: els.lvAtoBps?.value ? Number(els.lvAtoBps.value) : null,
        residualAssetAccountId: els.lvResAcc.value ? Number(els.lvResAcc.value) : null,
        poolLiabilityAccountId: els.lvPoolAcc.value ? Number(els.lvPoolAcc.value) : null,
        midtermAsOfDate: els.lvMidtermToggle?.checked ? (els.lvMidtermDate?.value || null) : null,
        openingResidualSavings: els.lvMidtermToggle?.checked ? Number(els.lvOpenRes?.value || 0) : 0,
        openingPackagingPool: els.lvMidtermToggle?.checked ? Number(els.lvOpenPool?.value || 0) : 0,
        postOpeningBalancesToBooks: Boolean(els.lvMidtermToggle?.checked && els.lvPostOpening?.checked),
        latestPayoutQuote: els.lvPayoutQuote?.value !== '' ? Number(els.lvPayoutQuote.value) : null,
        latestPayoutQuoteDate: els.lvPayoutDate?.value || null,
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
  const rawAmt = els.lscAmt.value.trim();
  const amt = Number(rawAmt);
  if (!rawAmt || !Number.isFinite(amt) || amt <= 0) {
    showMsg('Enter an Amount / Pay greater than $0.00.', true);
    els.lscAmt?.focus();
    return;
  }
  const editId = els.lscEditId?.value || '';
  try {
    const url = editId
      ? `/leases/api/v1/accounts/${acc.id}/schedules/${editId}`
      : `/leases/api/v1/accounts/${acc.id}/schedules`;
    const res = await fetch(url, {
      method: editId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        novatedLeaseId: els.lscLease.value ? Number(els.lscLease.value) : null,
        componentType: els.lscComp.value,
        taxType: els.lscTax.value,
        amountPerPay: amt,
        effectiveFrom: els.lscFrom.value,
        effectiveTo: els.lscTo?.value || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to save deduction');
    resetScheduleForm();
    showMsg(editId ? 'Deduction item updated (audited).' : 'Deduction item added (audited).');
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
