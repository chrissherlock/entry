import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'payroll', targetId: 'erp-nav-root' });

const feedbackEl = document.getElementById('pay-feedback');
const linesTbody = document.getElementById('pay-lines-tbody');
const runsTbody = document.getElementById('pay-runs-tbody');
const runForm = document.getElementById('pay-run-form');
const csvBox = document.getElementById('pay-csv-box');
const csvTextEl = document.getElementById('pay-csv-text');

const els = {
  start: document.getElementById('pay-start'),
  end: document.getElementById('pay-end'),
  date: document.getElementById('pay-date'),
  desc: document.getElementById('pay-desc'),
  cashAcc: document.getElementById('pay-cash-acc'),
  wagesAcc: document.getElementById('pay-wages-acc'),
  empTaxAcc: document.getElementById('pay-emptax-acc'),
  taxLiabAcc: document.getElementById('pay-taxliab-acc'),
  superLiabAcc: document.getElementById('pay-superliab-acc'),
  statRuns: document.getElementById('pay-stat-runs'),
  statGross: document.getElementById('pay-stat-gross'),
  statTax: document.getElementById('pay-stat-tax'),
  statSuper: document.getElementById('pay-stat-super'),
  statNet: document.getElementById('pay-stat-net'),
  liveGross: document.getElementById('pay-live-gross'),
  liveEmpTax: document.getElementById('pay-live-emptax'),
  liveWithheld: document.getElementById('pay-live-withheld'),
  liveSuper: document.getElementById('pay-live-super'),
  liveNet: document.getElementById('pay-live-net'),
};

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtMoney(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function toCents(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function populateSelect(sel, accounts, { optional = false, preferPattern = null } = {}) {
  if (!sel) return;
  const opts = [];
  if (optional) opts.push('<option value="">(None / Use default)</option>');
  for (const a of accounts) {
    opts.push(`<option value="${a.id}">${esc(a.code)} · ${esc(a.name)}</option>`);
  }
  sel.innerHTML = opts.join('') || '<option value="">No matching accounts</option>';
  if (preferPattern) {
    const match = accounts.find((a) => preferPattern.test(`${a.code} ${a.name}`));
    if (match) sel.value = String(match.id);
  }
}

function recomputeLiveTotals() {
  let gross = 0;
  let empTax = 0;
  let withheld = 0;
  let sup = 0;
  for (const tr of linesTbody.querySelectorAll('tr')) {
    const g = toCents(tr.querySelector('.pl-gross')?.value);
    const et = toCents(tr.querySelector('.pl-emptax')?.value);
    const tw = toCents(tr.querySelector('.pl-withheld')?.value);
    const sp = toCents(tr.querySelector('.pl-super')?.value);
    const net = Math.max(0, g - tw);
    const netCell = tr.querySelector('.pl-net');
    if (netCell) netCell.textContent = fmtMoney(net);
    gross += g;
    empTax += et;
    withheld += tw;
    sup += sp;
  }
  els.liveGross.textContent = fmtMoney(gross);
  els.liveEmpTax.textContent = fmtMoney(empTax);
  els.liveWithheld.textContent = fmtMoney(withheld);
  els.liveSuper.textContent = fmtMoney(sup);
  els.liveNet.textContent = fmtMoney(Math.max(0, gross - withheld));
}

function addLineRow(line = {}) {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="pl-name" placeholder="Employee Name" value="${esc(line.employeeName || '')}" required /></td>
    <td class="num"><input type="number" step="0.01" min="0" class="pl-gross" value="${line.grossCents ? (line.grossCents / 100).toFixed(2) : ''}" placeholder="0.00" required /></td>
    <td class="num"><input type="number" step="0.01" min="0" class="pl-emptax" value="${line.employerTaxCents ? (line.employerTaxCents / 100).toFixed(2) : '0.00'}" /></td>
    <td class="num"><input type="number" step="0.01" min="0" class="pl-withheld" value="${line.taxWithheldCents ? (line.taxWithheldCents / 100).toFixed(2) : '0.00'}" /></td>
    <td class="num"><input type="number" step="0.01" min="0" class="pl-super" value="${line.superBenefitCents ? (line.superBenefitCents / 100).toFixed(2) : '0.00'}" /></td>
    <td class="num money pl-net">$0.00</td>
    <td><button type="button" class="btn btn-ghost btn-sm pl-del" title="Remove row">&times;</button></td>
  `;
  tr.addEventListener('input', recomputeLiveTotals);
  tr.querySelector('.pl-del').addEventListener('click', () => {
    if (linesTbody.querySelectorAll('tr').length > 1) {
      tr.remove();
      recomputeLiveTotals();
    }
  });
  linesTbody.appendChild(tr);
  recomputeLiveTotals();
}

function renderRuns(runs) {
  let totGross = 0;
  let totTax = 0;
  let totSuper = 0;
  let totNet = 0;
  for (const r of runs) {
    totGross += Number(r.totalGrossCents || 0);
    totTax += Number(r.totalTaxWithheldCents || 0);
    totSuper += Number(r.totalSuperBenefitCents || 0);
    totNet += Number(r.totalNetPayCents || 0);
  }
  els.statRuns.textContent = String(runs.length);
  els.statGross.textContent = fmtMoney(totGross);
  els.statTax.textContent = fmtMoney(totTax);
  els.statSuper.textContent = fmtMoney(totSuper);
  els.statNet.textContent = fmtMoney(totNet);

  if (!runs.length) {
    runsTbody.innerHTML = '<tr><td colspan="9" class="muted">No payroll runs recorded yet.</td></tr>';
    return;
  }

  runsTbody.innerHTML = runs
    .map(
      (r) => `
      <tr>
        <td>${esc(r.payDate)}</td>
        <td>${esc(r.payPeriodStart)} &rarr; ${esc(r.payPeriodEnd)}</td>
        <td>
          <strong>${esc(r.description || 'Payroll Run')}</strong>
          ${
            r.lines?.length
              ? `<div class="muted" style="font-size:12px;margin-top:3px;">${r.lines
                  .map((l) => `${esc(l.employeeName)} (${fmtMoney(l.netPayCents)} net)`)
                  .join(' · ')}</div>`
              : ''
          }
        </td>
        <td class="num">${r.lines?.length || 0}</td>
        <td class="num money">${fmtMoney(r.totalGrossCents)}</td>
        <td class="num money">${fmtMoney(r.totalTaxWithheldCents)}</td>
        <td class="num money">${fmtMoney(r.totalSuperBenefitCents)}</td>
        <td class="num money"><strong>${fmtMoney(r.totalNetPayCents)}</strong></td>
        <td>${r.journalEntryId ? `<a href="/#journal">Entry #${esc(r.journalEntryId)}</a>` : '—'}</td>
      </tr>
    `
    )
    .join('');
}

async function loadRuns() {
  const res = await fetch('/payroll/api/v1/runs', { credentials: 'same-origin' });
  if (res.status === 401) {
    window.location.replace('/');
    return;
  }
  if (res.status === 403) {
    const body = await res.json().catch(() => ({}));
    showMsg(body.error || 'Access to Entry.Pay is restricted for your account.', true);
    runsTbody.innerHTML = '<tr><td colspan="9" class="muted">You do not have permission to view payroll runs.</td></tr>';
    return;
  }
  const data = await res.json();
  renderRuns(data.runs || []);
}

async function init() {
  const today = todayIso();
  if (els.start) els.start.value = today;
  if (els.end) els.end.value = today;
  if (els.date) els.date.value = today;
  addLineRow();

  try {
    const statusRes = await fetch('/payroll/api/v1/status', { credentials: 'same-origin' });
    if (statusRes.status === 401) {
      window.location.replace('/');
      return;
    }
    if (statusRes.status === 403) {
      const body = await statusRes.json().catch(() => ({}));
      showMsg(body.error || 'Access to Entry.Pay is restricted.', true);
      return;
    }

    const accRes = await fetch('/api/v1/accounts', { credentials: 'same-origin' });
    const accData = await accRes.json().catch(() => ({}));
    const accounts = (accData.accounts || []).filter((a) => !a.isArchived);
    const assets = accounts.filter((a) => a.type === 'asset');
    const expenses = accounts.filter((a) => a.type === 'expense');
    const liabilities = accounts.filter((a) => a.type === 'liability');

    populateSelect(els.cashAcc, assets, { preferPattern: /cash|bank|checking|operating/i });
    populateSelect(els.wagesAcc, expenses, { preferPattern: /wage|salary|payroll/i });
    populateSelect(els.empTaxAcc, expenses, { optional: true, preferPattern: /payroll tax|super|benefit/i });
    populateSelect(els.taxLiabAcc, liabilities, { optional: true, preferPattern: /payg|withhold|tax payable/i });
    populateSelect(els.superLiabAcc, liabilities, { optional: true, preferPattern: /super|benefit payable/i });

    await loadRuns();
  } catch (err) {
    showMsg(err.message || 'Unable to load Entry.Pay', true);
  }
}

document.getElementById('pay-add-line-btn')?.addEventListener('click', () => addLineRow());
document.getElementById('pay-toggle-csv-btn')?.addEventListener('click', () => csvBox?.classList.toggle('hidden'));
document.getElementById('pay-clear-csv-btn')?.addEventListener('click', () => csvBox?.classList.add('hidden'));

document.getElementById('pay-parse-csv-btn')?.addEventListener('click', async () => {
  try {
    const res = await fetch('/payroll/api/v1/parse-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      credentials: 'same-origin',
      body: JSON.stringify({ csvText: csvTextEl?.value || '' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to parse CSV');
    if (!data.lines?.length) throw new Error('No employee rows found in CSV.');
    linesTbody.innerHTML = '';
    for (const line of data.lines) addLineRow(line);
    csvBox?.classList.add('hidden');
    showMsg(`Imported ${data.lines.length} employee line(s) from CSV.`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

runForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const lines = [];
    for (const tr of linesTbody.querySelectorAll('tr')) {
      const employeeName = tr.querySelector('.pl-name')?.value?.trim();
      if (!employeeName) continue;
      lines.push({
        employeeName,
        grossCents: toCents(tr.querySelector('.pl-gross')?.value),
        employerTaxCents: toCents(tr.querySelector('.pl-emptax')?.value),
        taxWithheldCents: toCents(tr.querySelector('.pl-withheld')?.value),
        superBenefitCents: toCents(tr.querySelector('.pl-super')?.value),
      });
    }
    if (!lines.length) throw new Error('Add at least one employee line.');

    const requestBody = {
        payPeriodStart: els.start.value,
        payPeriodEnd: els.end.value,
        payDate: els.date.value,
        description: els.desc.value.trim(),
        cashAccountId: Number(els.cashAcc.value),
        wagesExpenseAccountId: Number(els.wagesAcc.value),
        payrollTaxExpenseAccountId: els.empTaxAcc.value ? Number(els.empTaxAcc.value) : null,
        taxPayableAccountId: els.taxLiabAcc.value ? Number(els.taxLiabAcc.value) : null,
        superPayableAccountId: els.superLiabAcc.value ? Number(els.superLiabAcc.value) : null,
        lines,
      };
    const serializedBody = JSON.stringify(requestBody);
    let pending;
    try { pending = JSON.parse(sessionStorage.getItem('entry.payroll.pendingRun') || 'null'); } catch { pending = null; }
    if (!pending || pending.body !== serializedBody) {
      pending = { key: crypto.randomUUID(), body: serializedBody };
      sessionStorage.setItem('entry.payroll.pendingRun', JSON.stringify(pending));
    }
    const res = await fetch('/payroll/api/v1/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': pending.key },
      credentials: 'same-origin',
      body: serializedBody,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to post payroll run');
    sessionStorage.removeItem('entry.payroll.pendingRun');
    showMsg(`Payroll run posted (Journal Entry #${data.journalEntry?.id}).`);
    els.desc.value = '';
    linesTbody.innerHTML = '';
    addLineRow();
    await loadRuns();
  } catch (err) {
    showMsg(err.message, true);
  }
});

init();
