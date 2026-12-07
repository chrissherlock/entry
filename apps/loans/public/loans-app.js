import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'loans', targetId: 'erp-nav-root' });

const feedbackEl = document.getElementById('loan-feedback');
const selectEl = document.getElementById('loan-facility-select');
const emptyEl = document.getElementById('loan-empty-state');
const workspaceEl = document.getElementById('loan-workspace');
const facilityForm = document.getElementById('loan-facility-form');

const els = {
  lfName: document.getElementById('lf-name'),
  lfLoanAcc: document.getElementById('lf-loan-acc'),
  lfIntAcc: document.getElementById('lf-int-acc'),
  lfDayCount: document.getElementById('lf-daycount'),
  lfCutoff: document.getElementById('lf-cutoff'),
  lfRounding: document.getElementById('lf-rounding'),
  lfTol: document.getElementById('lf-tol'),
  lrDate: document.getElementById('lr-date'),
  lrPct: document.getElementById('lr-pct'),
  lrType: document.getElementById('lr-type'),
  ratesTbody: document.getElementById('loan-rates-tbody'),
  loAcc: document.getElementById('lo-acc'),
  loRatio: document.getElementById('lo-ratio'),
  offsetsTbody: document.getElementById('loan-offsets-tbody'),
  lsStart: document.getElementById('ls-start'),
  lsEnd: document.getElementById('ls-end'),
  lsWhatIfDay: document.getElementById('ls-whatif-day'),
  schedSummary: document.getElementById('loan-schedule-summary'),
  schedTbody: document.getElementById('loan-schedule-tbody'),
  stStart: document.getElementById('st-start'),
  stEnd: document.getElementById('st-end'),
  stActual: document.getElementById('st-actual'),
  stFees: document.getElementById('st-fees'),
  stNotes: document.getElementById('st-notes'),
  statementsTbody: document.getElementById('loan-statements-tbody'),
};

let facilities = [];

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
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

function populateSelect(sel, accounts, preferPattern = null) {
  if (!sel) return;
  sel.innerHTML =
    accounts.map((a) => `<option value="${a.id}">${esc(a.code)} · ${esc(a.name)}</option>`).join('') ||
    '<option value="">No matching accounts</option>';
  if (preferPattern) {
    const m = accounts.find((a) => preferPattern.test(`${a.code} ${a.name}`));
    if (m) sel.value = String(m.id);
  }
}

function activeFacility() {
  const id = Number(selectEl?.value || 0);
  return facilities.find((f) => Number(f.id) === id) || facilities[0] || null;
}

function renderActiveFacility() {
  const f = activeFacility();
  if (!f) {
    emptyEl.textContent = 'No loan facilities yet. Click + New Loan Facility to get started.';
    emptyEl.classList.remove('hidden');
    workspaceEl.classList.add('hidden');
    return;
  }
  emptyEl.classList.add('hidden');
  workspaceEl.classList.remove('hidden');

  els.ratesTbody.innerHTML = (f.ratePeriods || []).length
    ? f.ratePeriods
        .map(
          (r) => `<tr><td>${esc(r.effectiveDate)}</td><td class="num">${Number(r.annualRatePct).toFixed(3)}%</td><td>${esc(r.rateType)}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="3" class="muted">No rate periods added yet.</td></tr>';

  els.offsetsTbody.innerHTML = (f.offsetLinks || []).length
    ? f.offsetLinks
        .map(
          (o) => `<tr><td>${esc(o.offsetAccountCode)} ${esc(o.offsetAccountName)}</td><td class="num">${Math.round(Number(o.offsetRatio || 0) * 100)}%</td></tr>`
        )
        .join('')
    : '<tr><td colspan="2" class="muted">No offset accounts linked.</td></tr>';

  els.statementsTbody.innerHTML = (f.statements || []).length
    ? f.statements
        .map((s) => {
          const badge =
            s.status === 'matched'
              ? '<span class="badge badge-income">Matched</span>'
              : s.status === 'variance_flagged'
                ? '<span class="badge badge-expense">Variance Flagged</span>'
                : '<span class="badge badge-liability">Unreconciled</span>';
          return `<tr>
            <td>${esc(s.periodStart)} &rarr; ${esc(s.periodEnd)}</td>
            <td class="num money">${s.expectedInterestTotal != null ? fmt(s.expectedInterestTotal) : '—'}</td>
            <td class="num money">${fmt(s.actualInterestCharged)}</td>
            <td class="num money">${s.varianceAmount != null ? fmt(s.varianceAmount) : '—'}</td>
            <td>${badge}</td>
            <td>${esc(s.notes)}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="muted">No bank statements reconciled yet.</td></tr>';
}

async function loadFacilities(selectId = null) {
  const res = await fetch('/loans/api/v1/facilities', { credentials: 'same-origin' });
  if (res.status === 401) {
    window.location.replace('/');
    return;
  }
  if (res.status === 403) {
    const body = await res.json().catch(() => ({}));
    showMsg(body.error || 'Access to Entry.Loan is restricted.', true);
    emptyEl.textContent = 'Access to Entry.Loan is restricted for your account.';
    return;
  }
  const data = await res.json();
  facilities = data.facilities || [];
  selectEl.innerHTML = facilities.length
    ? facilities.map((f) => `<option value="${f.id}">${esc(f.name)} (${esc(f.loanAccountCode)})</option>`).join('')
    : '<option value="">No facilities</option>';
  if (selectId) selectEl.value = String(selectId);
  renderActiveFacility();
}

async function init() {
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const today = now.toISOString().slice(0, 10);
  els.lrDate.value = monthStart;
  els.lsStart.value = monthStart;
  els.lsEnd.value = today;
  els.stStart.value = monthStart;
  els.stEnd.value = today;

  try {
    const statusRes = await fetch('/loans/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (statusRes.status === 403) {
      const body = await statusRes.json().catch(() => ({}));
      showMsg(body.error || 'Access to Entry.Loan is restricted.', true);
      emptyEl.textContent = 'Access to Entry.Loan is restricted for your account.';
      return;
    }

    const accRes = await fetch('/api/v1/accounts', { credentials: 'same-origin' });
    const accData = await accRes.json().catch(() => ({}));
    const accounts = (accData.accounts || []).filter((a) => !a.isArchived);
    populateSelect(els.lfLoanAcc, accounts.filter((a) => a.type === 'liability'), /loan|mortgage/i);
    populateSelect(els.lfIntAcc, accounts.filter((a) => a.type === 'expense'), /interest/i);
    populateSelect(els.loAcc, accounts.filter((a) => a.type === 'asset'), /offset|savings|bank/i);

    await loadFacilities();
  } catch (err) {
    showMsg(err.message || 'Unable to load Entry.Loan', true);
  }
}

selectEl?.addEventListener('change', renderActiveFacility);
document.getElementById('loan-new-facility-btn')?.addEventListener('click', () => facilityForm.classList.toggle('hidden'));
document.getElementById('loan-cancel-facility-btn')?.addEventListener('click', () => facilityForm.classList.add('hidden'));

facilityForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/loans/api/v1/facilities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        name: els.lfName.value.trim(),
        loanAccountId: Number(els.lfLoanAcc.value),
        interestExpenseAccountId: Number(els.lfIntAcc.value),
        dayCountBasis: els.lfDayCount.value,
        cutoffMode: els.lfCutoff.value,
        roundingMode: els.lfRounding.value,
        varianceToleranceCents: Number(els.lfTol.value || 2),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create facility');
    facilityForm.reset();
    facilityForm.classList.add('hidden');
    showMsg(`Created loan facility "${data.facility?.name}".`);
    await loadFacilities(data.facility?.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('loan-rate-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = activeFacility();
  if (!f) return;
  try {
    const res = await fetch(`/loans/api/v1/facilities/${f.id}/rates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        effectiveDate: els.lrDate.value,
        annualRatePct: Number(els.lrPct.value),
        rateType: els.lrType.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add rate period');
    showMsg('Rate period added.');
    await loadFacilities(f.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('loan-offset-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = activeFacility();
  if (!f) return;
  try {
    const res = await fetch(`/loans/api/v1/facilities/${f.id}/offsets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        offsetAccountId: Number(els.loAcc.value),
        offsetRatio: Number(els.loRatio.value || 1),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to link offset account');
    showMsg('Offset account linked.');
    await loadFacilities(f.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('loan-recompute-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = activeFacility();
  if (!f) return;
  try {
    const whatIfDay = els.lsWhatIfDay.value;
    const res = await fetch(`/loans/api/v1/facilities/${f.id}/recompute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        startDate: els.lsStart.value,
        endDate: els.lsEnd.value,
        persist: !whatIfDay,
        overrides: whatIfDay ? { dayCountBasis: whatIfDay } : null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to compute daily schedule');
    const rows = data.rows || [];
    const totalExpected = rows.length ? rows[rows.length - 1].cumulativePeriodInterest : 0;
    els.schedSummary.innerHTML = `${data.isWhatIf ? '<span class="badge badge-liability">What-If Preview</span> ' : ''}<strong>${rows.length} days</strong> · Expected Interest Total: <strong>${fmt(totalExpected)}</strong>`;
    els.schedTbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
            <td>${esc(r.scheduleDate)}</td>
            <td class="num">${Number(r.annualRatePct).toFixed(3)}%</td>
            <td class="num money">${fmt(r.closingLoanBalance)}</td>
            <td class="num money">${fmt(r.qualifyingOffsetBalance)}</td>
            <td class="num money">${fmt(r.netPrincipal)}</td>
            <td class="num money">${fmt(r.expectedInterest)}</td>
            <td class="num money"><strong>${fmt(r.cumulativePeriodInterest)}</strong></td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="muted">No days in range.</td></tr>';
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('loan-statement-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = activeFacility();
  if (!f) return;
  try {
    const res = await fetch(`/loans/api/v1/facilities/${f.id}/statements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({
        periodStart: els.stStart.value,
        periodEnd: els.stEnd.value,
        statementDate: els.stEnd.value,
        actualInterestCharged: Number(els.stActual.value),
        actualFeesCharged: Number(els.stFees.value || 0),
        notes: els.stNotes.value.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to reconcile statement');
    showMsg(`Statement reconciled (${data.statement?.status || 'saved'}).`);
    await loadFacilities(f.id);
  } catch (err) {
    showMsg(err.message, true);
  }
});

init();
