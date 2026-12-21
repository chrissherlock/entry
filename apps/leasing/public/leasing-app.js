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
const aasb16Card = document.getElementById('lsg-aasb16-card');
const aasb16Title = document.getElementById('lsg-aasb16-title');
const icTbody = document.getElementById('ic-tbody');

let contracts = [];
let glAccounts = [];
let activeHistoryContractId = null;

const TODAY = new Date().toISOString().slice(0, 10);

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtCents(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(dec) {
  return `${(Number(dec || 0) * 100).toFixed(2)}%`;
}

function showMsg(msg, isErr = false) {
  if (!feedbackEl) return;
  feedbackEl.textContent = msg;
  feedbackEl.className = `toast ${isErr ? 'toast-err' : 'toast-ok'}`;
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      'X-Requested-With': 'fetch',
      ...(opts.headers || {}),
    },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (typeof data.error === 'string' ? data.error : data.error?.message) ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data;
}

function isNovatedContract(c) {
  return (
    String(c.leaseType || '').toLowerCase() === 'novated' ||
    String(c.contractNumber || '').toUpperCase().startsWith('NOV-MIG-')
  );
}

// ---------- Sub-Tab Navigation ----------
const subtabsEl = document.getElementById('lsg-subtabs');
let novatedWorkbenchLoaded = false;
function switchSubtab(tabKey) {
  document.querySelectorAll('#lsg-subtabs [data-lsg-tab]').forEach((btn) => {
    const active = btn.dataset.lsgTab === tabKey;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('[data-lsg-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.lsgPanel !== tabKey);
  });
  if (tabKey === 'novated' && !novatedWorkbenchLoaded) {
    novatedWorkbenchLoaded = true;
    import('/leasing/novated-workbench.js').catch((err) => showMsg(`Could not load Novated Packaging: ${err.message}`, true));
  }
  if (tabKey === 'pipeline') {
    loadCriticalDates();
    loadAssetsSyncQueue();
  }
}

subtabsEl?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-lsg-tab]');
  if (!btn) return;
  switchSubtab(btn.dataset.lsgTab);
});

// Initialize default dates across tabs
function initDefaultDates() {
  const yr = Number(TODAY.slice(0, 4));
  const mo = Number(TODAY.slice(5, 7));
  const fyStart = mo >= 7 ? `${yr}-07-01` : `${yr - 1}-07-01`;
  const fyEnd = mo >= 7 ? `${yr + 1}-06-30` : `${yr}-06-30`;
  const setIfEmpty = (id, val) => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = val;
  };
  setIfEmpty('mod-date', TODAY);
  setIfEmpty('cpi-date', TODAY);
  setIfEmpty('reclass-date', fyEnd);
  setIfEmpty('disc-from', fyStart);
  setIfEmpty('disc-to', fyEnd);
  setIfEmpty('sim-start', TODAY);
  setIfEmpty('alert-asof', TODAY);
  setIfEmpty('sub-date', TODAY);
  setIfEmpty('fx-asof', TODAY);
  setIfEmpty('ibr-eff', TODAY);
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

function populateContractSelectors() {
  const commercial = contracts.filter((c) => !isNovatedContract(c));
  const makeOpts = (list, emptyLabel) =>
    list.length
      ? list.map((c) => `<option value="${c.id}">${esc(c.contractNumber ? `${c.contractNumber} — ` : '')}${esc(c.title)} (${esc(c.role)})</option>`).join('')
      : `<option value="">${esc(emptyLabel)}</option>`;

  const modSel = document.getElementById('mod-contract');
  if (modSel) modSel.innerHTML = makeOpts(commercial, 'No commercial contracts available');

  const fxSel = document.getElementById('fx-contract');
  if (fxSel) fxSel.innerHTML = makeOpts(commercial, 'No commercial contracts available');

  const lessees = commercial.filter((c) => String(c.role || '').toUpperCase() === 'LESSEE');
  const lessors = commercial.filter((c) => String(c.role || '').toUpperCase() === 'LESSOR');
  const subHead = document.getElementById('sub-head');
  if (subHead) subHead.innerHTML = makeOpts(lessees, 'No LESSEE head leases available');
  const subContract = document.getElementById('sub-contract');
  if (subContract) subContract.innerHTML = makeOpts(lessors, 'No LESSOR sublease contracts available');

  const cpiList = document.getElementById('cpi-contracts-list');
  if (cpiList) {
    cpiList.innerHTML = commercial.length
      ? commercial
          .map(
            (c) => `<label style="display:flex;align-items:center;gap:6px;padding:4px 8px;border:1px solid var(--border);border-radius:8px;font-size:0.88rem;">
              <input type="checkbox" name="cpi-contract-id" value="${c.id}" checked />
              <span>${esc(c.contractNumber || `#${c.id}`)} — ${esc(c.title)}</span>
            </label>`
          )
          .join('')
      : '<span class="muted">No commercial contracts available for batch CPI escalation.</span>';
  }
}

// ---------- Tab 1: Contracts, Payment, Ledger History & AASB 16.24 ----------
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
  document.getElementById('lp-date').value = TODAY;
  const defaultAmt = contract.periodicPaymentCents > 0 ? (contract.periodicPaymentCents / 100).toFixed(2) : '';
  document.getElementById('lp-amount').value = defaultAmt;
  document.getElementById('lp-desc').value = `${contract.title} — scheduled ${contract.paymentFrequency || 'monthly'} payment`;
  updatePaymentPreview(contract);
  contractForm?.classList.add('hidden');
  paymentForm.classList.remove('hidden');
}

async function openAasb16Drawer(contract) {
  document.getElementById('aasb-contract-id').value = String(contract.id);
  aasb16Title.textContent = `AASB 16.24 Initial RoU & Schedule: ${contract.title}`;
  document.getElementById('cl-start').value = contract.primaryStartDate || TODAY;
  document.getElementById('cl-pmt').value = contract.periodicPaymentCents ? (contract.periodicPaymentCents / 100).toFixed(2) : '1000.00';
  document.getElementById('cl-ibr').value = contract.annualRateBps ? (contract.annualRateBps / 100).toFixed(2) : '6.00';
  if (contract.primaryStartDate && contract.maturityDate) {
    const d1 = new Date(contract.primaryStartDate);
    const d2 = new Date(contract.maturityDate);
    const months = Math.max(1, Math.round((d2 - d1) / (1000 * 60 * 60 * 24 * 30.4375)));
    document.getElementById('cl-term').value = String(months);
  }
  document.getElementById('lsg-classify-result').classList.add('hidden');
  aasb16Card.classList.remove('hidden');
  await loadInitialConditions(contract.id);
}

async function loadInitialConditions(contractId) {
  icTbody.innerHTML = '<tr><td colspan="5" class="muted">Loading…</td></tr>';
  try {
    const data = await apiJson(`/leasing/api/v1/contracts/${contractId}/initial-conditions`);
    const rows = data.conditions || [];
    icTbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
              <td><code>${esc(r.condition_type || r.conditionType)}</code></td>
              <td>${esc(r.description || '—')}</td>
              <td>${esc(r.source_ref || r.sourceRef || r.source_module || 'MANUAL')}</td>
              <td class="num money">${fmtCents(r.amount_cents ?? r.amountCents)}</td>
              <td>${(r.is_future_value || r.isFutureValue) ? 'Yes (PV)' : 'No'}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">No initial conditions recorded yet.</td></tr>';
  } catch (err) {
    icTbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(err.message)}</td></tr>`;
  }
}

async function openHistory(contract) {
  activeHistoryContractId = contract.id;
  historyTitle.textContent = `Ledger History: ${contract.title}`;
  historyCard.classList.remove('hidden');
  historyTbody.innerHTML = '<tr><td colspan="6" class="muted">Loading…</td></tr>';
  try {
    const data = await apiJson(`/leasing/api/v1/contracts/${contract.id}/events`);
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
    populateContractSelectors();

    const commercialContracts = contracts.filter((c) => !isNovatedContract(c));
    contractsTbody.innerHTML = commercialContracts.length
      ? commercialContracts
          .map((c) => {
            const paymentSummary = c.periodicPaymentCents
              ? `${fmtCents(c.periodicPaymentCents)} / ${esc(c.paymentFrequency || 'monthly')}`
              : '<span class="muted">Not set</span>';
            const actions = `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-ghost btn-sm" data-edit-contract="${c.id}">Edit</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-aasb16-contract="${c.id}">AASB 16 / RoU</button>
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
      : '<tr><td colspan="7" class="muted">No commercial lease contracts yet. Click <strong>+ New Contract</strong> to create one.</td></tr>';
  } catch (err) {
    showMsg(err.message, true);
  }
}

document.getElementById('lsg-new-contract-btn')?.addEventListener('click', () => openContractForm(null));
document.getElementById('lsg-cancel-contract-btn')?.addEventListener('click', () => contractForm.classList.add('hidden'));
document.getElementById('lp-cancel-btn')?.addEventListener('click', () => paymentForm.classList.add('hidden'));
document.getElementById('lsg-history-close-btn')?.addEventListener('click', () => historyCard.classList.add('hidden'));
document.getElementById('lsg-aasb16-close-btn')?.addEventListener('click', () => aasb16Card.classList.add('hidden'));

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
    const data = await apiJson(editId ? `/leasing/api/v1/contracts/${editId}` : '/leasing/api/v1/contracts', {
      method: editId ? 'PATCH' : 'POST',
      body: JSON.stringify(payload),
    });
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
    const data = await apiJson(`/leasing/api/v1/contracts/${contractId}/events`, {
      method: 'POST',
      body: JSON.stringify({
        eventType: 'lease.schedule_posted',
        effectiveDate: document.getElementById('lp-date').value || TODAY,
        amountCents,
        description: document.getElementById('lp-desc').value.trim(),
      }),
    });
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

document.getElementById('ic-add-btn')?.addEventListener('click', async () => {
  const contractId = Number(document.getElementById('aasb-contract-id').value);
  const amountCents = Math.round(Number(document.getElementById('ic-amount').value || 0) * 100);
  if (!contractId || amountCents <= 0) {
    showMsg('Enter a positive initial condition amount.', true);
    return;
  }
  try {
    await apiJson(`/leasing/api/v1/contracts/${contractId}/initial-conditions`, {
      method: 'POST',
      body: JSON.stringify({
        conditionType: document.getElementById('ic-type').value,
        amountCents,
        description: document.getElementById('ic-desc').value.trim(),
        sourceRef: document.getElementById('ic-source').value.trim() || null,
        isFutureValue: document.getElementById('ic-is-fv').checked,
      }),
    });
    document.getElementById('ic-amount').value = '';
    document.getElementById('ic-desc').value = '';
    document.getElementById('ic-source').value = '';
    document.getElementById('ic-is-fv').checked = false;
    showMsg('Added AASB 16.24 initial condition.');
    await loadInitialConditions(contractId);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-classify-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const contractId = Number(document.getElementById('aasb-contract-id').value);
  if (!contractId) return;
  try {
    const res = await apiJson(`/leasing/api/v1/contracts/${contractId}/classify`, {
      method: 'POST',
      body: JSON.stringify({
        standard: document.getElementById('cl-std').value,
        startDate: document.getElementById('cl-start').value,
        termMonths: Number(document.getElementById('cl-term').value || 36),
        monthlyPaymentCents: Math.round(Number(document.getElementById('cl-pmt').value || 0) * 100),
        discountRateAnnual: Number(document.getElementById('cl-ibr').value || 0) / 100,
        electShortTermExemption: document.getElementById('cl-short-term').checked,
      }),
    });
    const box = document.getElementById('lsg-classify-result');
    box.innerHTML = `
      <strong>Classification Complete (Schedule Version v${esc(res.scheduleVersion || 1)})</strong>
      <div class="kpi-grid" style="margin-top:8px;">
        <div class="kpi"><span class="kpi-label">Classification</span><span class="kpi-value">${esc(res.classification || 'ROU_SINGLE')}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 Lease Liability</span><span class="kpi-value money">${fmtCents(res.initialLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 RoU Asset</span><span class="kpi-value money">${fmtCents(res.initialRouAssetCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Schedule Periods</span><span class="kpi-value">${esc(res.schedule?.length ?? 0)}</span></div>
      </div>`;
    box.classList.remove('hidden');
    showMsg(`Generated bi-temporal schedule v${res.scheduleVersion || 1}.`);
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
  const aasbBtn = e.target.closest('button[data-aasb16-contract]');
  if (aasbBtn) {
    const c = contracts.find((x) => Number(x.id) === Number(aasbBtn.dataset.aasb16Contract));
    if (c) openAasb16Drawer(c);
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
    const data = await apiJson(
      `/leasing/api/v1/contracts/${activeHistoryContractId}/events/${revBtn.dataset.reverseEvent}/reverse`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    );
    showMsg(`Reversal posted to Entry.Books (Journal Entry #${data.journalEntryId}).`);
    const c = contracts.find((x) => Number(x.id) === Number(activeHistoryContractId));
    if (c) await openHistory(c);
  } catch (err) {
    showMsg(err.message, true);
  }
});

// ---------- Tab 2: Bi-Temporal Modifications & Batch CPI ----------
document.getElementById('lsg-mod-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const contractId = Number(document.getElementById('mod-contract').value);
  if (!contractId) {
    showMsg('Select a contract to modify.', true);
    return;
  }
  const payload = {
    modificationType: document.getElementById('mod-type').value,
    effectiveDate: document.getElementById('mod-date').value,
    reason: document.getElementById('mod-reason').value.trim(),
  };
  const scopePct = Number(document.getElementById('mod-scope-pct').value);
  if (scopePct > 0) payload.scopeReductionPct = scopePct / 100;
  const remMonths = Number(document.getElementById('mod-rem-months').value);
  if (remMonths > 0) payload.revisedRemainingMonths = remMonths;
  const newPmt = Number(document.getElementById('mod-new-pmt').value);
  if (newPmt > 0) payload.revisedMonthlyPaymentCents = Math.round(newPmt * 100);
  const newIbr = Number(document.getElementById('mod-new-ibr').value);
  if (newIbr > 0) payload.revisedIbrAnnual = newIbr / 100;
  const penalty = Number(document.getElementById('mod-penalty').value);
  if (penalty > 0) payload.terminationPenaltyCents = Math.round(penalty * 100);

  try {
    const res = await apiJson(`/leasing/api/v1/contracts/${contractId}/modifications`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const box = document.getElementById('lsg-mod-result');
    box.innerHTML = `
      <strong>Modification Applied (Schedule v${esc(res.scheduleVersion)})</strong>
      <div class="kpi-grid" style="margin-top:8px;">
        <div class="kpi"><span class="kpi-label">Prior Liability</span><span class="kpi-value money">${fmtCents(res.priorLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">New Liability</span><span class="kpi-value money">${fmtCents(res.newLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">P&amp;L Gain / (Loss)</span><span class="kpi-value money">${fmtCents(res.pnlGainLossCents || 0)}</span></div>
        <div class="kpi"><span class="kpi-label">Historical Rows Preserved</span><span class="kpi-value">${esc(res.historicalRowCount ?? 0)}</span></div>
      </div>`;
    box.classList.remove('hidden');
    showMsg(`Applied ${payload.modificationType} (v${res.scheduleVersion}).`);
    await loadAll();
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-batch-cpi-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ids = [...document.querySelectorAll('input[name="cpi-contract-id"]:checked')].map((el) => Number(el.value));
  if (!ids.length) {
    showMsg('Select at least one contract for batch CPI escalation.', true);
    return;
  }
  try {
    const res = await apiJson('/leasing/api/v1/modifications/batch-cpi', {
      method: 'POST',
      body: JSON.stringify({
        contractIds: ids,
        effectiveDate: document.getElementById('cpi-date').value,
        cpiPct: Number(document.getElementById('cpi-pct').value || 0) / 100,
        reason: document.getElementById('cpi-reason').value.trim(),
      }),
    });
    const box = document.getElementById('lsg-batch-cpi-result');
    box.innerHTML = `
      <div class="table-wrap">
        <table class="ledger-table">
          <thead><tr><th>Contract ID</th><th>Schedule Ver</th><th class="num">Revised Monthly Payment</th><th class="num">Retained Original IBR</th><th class="num">New Liability</th></tr></thead>
          <tbody>
            ${(res.results || [])
              .map(
                (r) => `<tr>
                  <td>#${esc(r.contractId)}</td>
                  <td>v${esc(r.scheduleVersion)}</td>
                  <td class="num money">${fmtCents(r.revisedMonthlyPaymentCents)}</td>
                  <td class="num">${fmtPct(r.appliedDiscountRateAnnual)}</td>
                  <td class="num money">${fmtCents(r.newLiabilityCents)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
    box.classList.remove('hidden');
    showMsg(`Batch CPI escalation processed ${res.processedCount || 0} contract(s).`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

// ---------- Tab 3: Current/Non-Current Reclassification & AASB 16 Disclosures ----------
document.getElementById('lsg-reclass-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiJson('/leasing/api/v1/reclassifications/run', {
      method: 'POST',
      body: JSON.stringify({ asOfDate: document.getElementById('reclass-date').value }),
    });
    const box = document.getElementById('lsg-reclass-result');
    box.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi"><span class="kpi-label">Contracts Reclassified</span><span class="kpi-value">${esc(res.contractCount)}</span></div>
        <div class="kpi"><span class="kpi-label">Total Carrying Liability</span><span class="kpi-value money">${fmtCents(res.totalCarryingCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Current (&le; 12m)</span><span class="kpi-value money">${fmtCents(res.totalCurrentCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Non-Current (&gt; 12m)</span><span class="kpi-value money">${fmtCents(res.totalNonCurrentCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Auto-Reverse Date</span><span class="kpi-value">${esc(res.autoReverseDate || '—')}</span></div>
        <div class="kpi"><span class="kpi-label">Net Impact</span><span class="kpi-value money">${fmtCents(res.netLiabilityImpactCents)}</span></div>
      </div>`;
    box.classList.remove('hidden');
    showMsg(`Current / Non-Current reclassification completed for ${res.contractCount} contract(s).`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-disc-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fromDate = document.getElementById('disc-from').value;
  const toDate = document.getElementById('disc-to').value;
  try {
    const p = await apiJson(`/leasing/api/v1/disclosures/aasb16?fromDate=${encodeURIComponent(fromDate)}&toDate=${encodeURIComponent(toDate)}`);
    const m = p.maturityAnalysis || {};
    const pm = p.portfolioMetrics || {};
    const rfL = p.rollForward?.leaseLiability || {};
    const rfR = p.rollForward?.rouAsset || {};
    const ex = p.expenseAndCashSummary || {};
    const box = document.getElementById('lsg-disc-result');
    box.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:14px;">
        <div class="kpi"><span class="kpi-label">Active On-BS Leases</span><span class="kpi-value">${esc(pm.activeContractCount ?? 0)}</span></div>
        <div class="kpi"><span class="kpi-label">Weighted-Avg Remaining Term</span><span class="kpi-value">${Number(pm.weightedAverageRemainingTermMonths || 0).toFixed(1)} mo</span></div>
        <div class="kpi"><span class="kpi-label">Weighted-Avg IBR</span><span class="kpi-value">${fmtPct(pm.weightedAverageIbrAnnual)}</span></div>
        <div class="kpi"><span class="kpi-label">Short-Term Expense</span><span class="kpi-value money">${fmtCents(ex.shortTermLeaseExpenseCents)}</span></div>
      </div>
      <h3>Maturity Analysis (Undiscounted Cash Flows) ${m.reconcilesToCarryingLiability ? '<span class="badge badge-income">Reconciled</span>' : ''}</h3>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table class="ledger-table">
          <thead><tr><th>&lt; 1 Year</th><th>1–2 Years</th><th>2–5 Years</th><th>&gt; 5 Years</th><th>Total Undiscounted</th><th>Imputed Interest</th><th>Carrying Liability</th></tr></thead>
          <tbody><tr>
            <td class="num money">${fmtCents(m.lessThan1YearCents)}</td>
            <td class="num money">${fmtCents(m.oneToTwoYearsCents)}</td>
            <td class="num money">${fmtCents(m.twoToFiveYearsCents)}</td>
            <td class="num money">${fmtCents(m.overFiveYearsCents)}</td>
            <td class="num money"><strong>${fmtCents(m.totalUndiscountedCents)}</strong></td>
            <td class="num money">${fmtCents(m.imputedInterestCents)}</td>
            <td class="num money"><strong>${fmtCents(m.carryingLiabilityCents)}</strong></td>
          </tr></tbody>
        </table>
      </div>
      <h3>Roll-Forward Summary (${esc(fromDate)} &rarr; ${esc(toDate)})</h3>
      <div class="table-wrap">
        <table class="ledger-table">
          <thead><tr><th>Balance</th><th class="num">Opening</th><th class="num">Additions</th><th class="num">Interest / Depr</th><th class="num">Payments</th><th class="num">Closing</th></tr></thead>
          <tbody>
            <tr>
              <td><strong>Lease Liability</strong> (Curr: ${fmtCents(rfL.currentCents)} / Non-Curr: ${fmtCents(rfL.nonCurrentCents)})</td>
              <td class="num money">${fmtCents(rfL.openingCents)}</td>
              <td class="num money">${fmtCents(rfL.additionsCents)}</td>
              <td class="num money">${fmtCents(rfL.interestAccretionCents)}</td>
              <td class="num money">${fmtCents(rfL.leasePaymentsCents)}</td>
              <td class="num money"><strong>${fmtCents(rfL.closingCents)}</strong></td>
            </tr>
            <tr>
              <td><strong>Right-of-Use (RoU) Asset</strong></td>
              <td class="num money">${fmtCents(rfR.openingCents)}</td>
              <td class="num money">${fmtCents(rfR.additionsCents)}</td>
              <td class="num money">${fmtCents(rfR.depreciationCents)}</td>
              <td class="num money">—</td>
              <td class="num money"><strong>${fmtCents(rfR.closingCents)}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>`;
    box.classList.remove('hidden');
    showMsg('Generated AASB 16 statutory disclosure pack.');
  } catch (err) {
    showMsg(err.message, true);
  }
});

// ---------- Tab 4: What-If Simulator ----------
document.getElementById('lsg-sim-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const conditions = [];
  const idc = Math.round(Number(document.getElementById('sim-idc').value || 0) * 100);
  const inc = Math.round(Number(document.getElementById('sim-inc').value || 0) * 100);
  const mg = Math.round(Number(document.getElementById('sim-mg').value || 0) * 100);
  if (idc > 0) conditions.push({ conditionType: 'INITIAL_DIRECT_COST', amountCents: idc });
  if (inc > 0) conditions.push({ conditionType: 'LEASE_INCENTIVE', amountCents: inc });
  if (mg > 0) conditions.push({ conditionType: 'RESTORATION_PROVISION', amountCents: mg, isFutureValue: true });

  try {
    const sim = await apiJson('/leasing/api/v1/simulator/what-if', {
      method: 'POST',
      body: JSON.stringify({
        startDate: document.getElementById('sim-start').value,
        termMonths: Number(document.getElementById('sim-term').value || 60),
        monthlyPaymentCents: Math.round(Number(document.getElementById('sim-pmt').value || 0) * 100),
        discountRateAnnual: Number(document.getElementById('sim-ibr').value || 0) / 100,
        conditions,
      }),
    });
    const y1 = sim.year1Impact || {};
    const box = document.getElementById('lsg-sim-result');
    box.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi"><span class="kpi-label">Day-1 RoU Asset</span><span class="kpi-value money">${fmtCents(sim.day1RouAssetCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 Lease Liability</span><span class="kpi-value money">${fmtCents(sim.day1LeaseLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 Current (&le;12m)</span><span class="kpi-value money">${fmtCents(sim.day1CurrentLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 Non-Current</span><span class="kpi-value money">${fmtCents(sim.day1NonCurrentLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Year-1 EBITDA Uplift</span><span class="kpi-value money">${fmtCents(y1.ebitdaUpliftCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Year-1 Interest + Depr</span><span class="kpi-value money">${fmtCents((y1.interestExpenseCents || 0) + (y1.depreciationExpenseCents || 0))}</span></div>
      </div>`;
    box.classList.remove('hidden');
  } catch (err) {
    showMsg(err.message, true);
  }
});

// ---------- Tab 5: Critical Dates & Entry.Assets RoU Sync ----------
async function loadCriticalDates() {
  const tbody = document.getElementById('lsg-alerts-tbody');
  if (!tbody) return;
  const asOf = document.getElementById('alert-asof')?.value || TODAY;
  const horizon = document.getElementById('alert-horizon')?.value || '12';
  tbody.innerHTML = '<tr><td colspan="5" class="muted">Loading…</td></tr>';
  try {
    const data = await apiJson(`/leasing/api/v1/alerts/critical-dates?asOfDate=${encodeURIComponent(asOf)}&horizonMonths=${encodeURIComponent(horizon)}`);
    const rows = data.expiringContracts || [];
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
              <td><strong>${esc(r.title)}</strong>${r.contractNumber ? ` <span class="muted">(${esc(r.contractNumber)})</span>` : ''}</td>
              <td>${esc(r.counterpartyName || '—')}</td>
              <td>${esc(r.maturityDate || '—')}</td>
              <td class="num">${esc(r.daysRemaining)}</td>
              <td><span class="badge ${r.daysRemaining <= 90 ? 'badge-liability' : 'badge-asset'}">${r.daysRemaining <= 90 ? 'Urgent' : 'Upcoming'}</span></td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">No contracts maturing within the selected horizon.</td></tr>';
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(err.message)}</td></tr>`;
  }
}

async function loadAssetsSyncQueue() {
  const tbody = document.getElementById('lsg-sync-tbody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" class="muted">Loading…</td></tr>';
  try {
    const data = await apiJson('/leasing/api/v1/assets-sync/events');
    const rows = data.events || [];
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (ev) => `<tr>
              <td>#${esc(ev.id)}</td>
              <td>#${esc(ev.contract_id ?? ev.contractId)}</td>
              <td><code>${esc(ev.event_type || ev.eventType)}</code></td>
              <td><span class="badge ${ev.status === 'synced' ? 'badge-income' : 'badge-asset'}">${esc(ev.status)}</span></td>
              <td>${ev.synced_asset_id || ev.syncedAssetId ? `Asset #${esc(ev.synced_asset_id || ev.syncedAssetId)}` : '—'}</td>
              <td>${esc((ev.created_at || ev.createdAt || '').slice(0, 19))}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="6" class="muted">No Entry.Assets RoU sync events recorded yet.</td></tr>';
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${esc(err.message)}</td></tr>`;
  }
}

document.getElementById('lsg-alerts-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  loadCriticalDates();
});
document.getElementById('lsg-sync-refresh-btn')?.addEventListener('click', loadAssetsSyncQueue);

// ---------- Tab 6: Subleases, FX & IBR Curve ----------
document.getElementById('lsg-sublease-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiJson('/leasing/api/v1/subleases', {
      method: 'POST',
      body: JSON.stringify({
        headLeaseId: Number(document.getElementById('sub-head').value),
        subleaseContractId: Number(document.getElementById('sub-contract').value),
        effectiveDate: document.getElementById('sub-date').value,
        proportionPct: Number(document.getElementById('sub-prop').value || 50) / 100,
        monthlySubleasePaymentCents: Math.round(Number(document.getElementById('sub-pmt').value || 0) * 100),
        subleaseTermMonths: Number(document.getElementById('sub-term').value || 24),
      }),
    });
    const box = document.getElementById('lsg-sublease-result');
    box.innerHTML = `
      <strong>Sublease Registered: <span class="badge badge-asset">${esc(res.subleaseClassification)}</span></strong>
      <div class="kpi-grid" style="margin-top:8px;">
        <div class="kpi"><span class="kpi-label">Derecognized RoU</span><span class="kpi-value money">${fmtCents(res.derecognizedRouCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Net Investment</span><span class="kpi-value money">${fmtCents(res.netInvestmentCents || 0)}</span></div>
        <div class="kpi"><span class="kpi-label">Day-1 P&amp;L Gain/(Loss)</span><span class="kpi-value money">${fmtCents(res.pnlGainLossCents || 0)}</span></div>
      </div>`;
    box.classList.remove('hidden');
    showMsg(`Registered ${res.subleaseClassification} sublease.`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-fx-profile-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const contractId = Number(document.getElementById('fx-contract').value);
  if (!contractId) return showMsg('Select a contract.', true);
  try {
    await apiJson(`/leasing/api/v1/contracts/${contractId}/currency`, {
      method: 'PATCH',
      body: JSON.stringify({
        currency: document.getElementById('fx-cur').value.trim().toUpperCase(),
        functionalCurrency: document.getElementById('fx-func').value.trim().toUpperCase(),
        initialFxRate: Number(document.getElementById('fx-init-rate').value || 1),
      }),
    });
    showMsg('Saved contract currency profile.');
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-fx-remeasure-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const contractId = Number(document.getElementById('fx-contract').value);
  if (!contractId) return showMsg('Select a contract.', true);
  try {
    const res = await apiJson(`/leasing/api/v1/contracts/${contractId}/fx-remeasure`, {
      method: 'POST',
      body: JSON.stringify({
        asOfDate: document.getElementById('fx-asof').value,
        closingFxRate: Number(document.getElementById('fx-close-rate').value || 1),
      }),
    });
    const box = document.getElementById('lsg-fx-result');
    box.innerHTML = `
      <strong>AASB 121 FX Remeasurement (${esc(res.leaseCurrency)} &rarr; ${esc(res.functionalCurrency)})</strong>
      <div class="kpi-grid" style="margin-top:8px;">
        <div class="kpi"><span class="kpi-label">Carrying Functional Liab</span><span class="kpi-value money">${fmtCents(res.carryingFunctionalLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Remeasured Functional Liab</span><span class="kpi-value money">${fmtCents(res.remeasuredFunctionalLiabilityCents)}</span></div>
        <div class="kpi"><span class="kpi-label">Unrealized FX Gain/(Loss)</span><span class="kpi-value money">${fmtCents(res.unrealizedFxGainLossCents)}</span></div>
        <div class="kpi"><span class="kpi-label">RoU Asset (Historical Spot)</span><span class="kpi-value money">${fmtCents(res.rouHistoricalFunctionalCents)}</span></div>
      </div>`;
    box.classList.remove('hidden');
    showMsg('Completed AASB 121 FX remeasurement.');
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('lsg-ibr-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiJson('/leasing/api/v1/ibr-curves', {
      method: 'POST',
      body: JSON.stringify({
        entityId: document.getElementById('ibr-entity').value.trim() || 'default',
        currency: document.getElementById('ibr-cur').value.trim().toUpperCase(),
        tenorMonths: Number(document.getElementById('ibr-tenor').value || 36),
        effectiveFrom: document.getElementById('ibr-eff').value,
        ibrAnnual: Number(document.getElementById('ibr-rate').value || 0) / 100,
      }),
    });
    showMsg(`Saved IBR rate (${fmtPct(res.rate?.ibr_annual ?? res.rate?.ibrAnnual)}).`);
  } catch (err) {
    showMsg(err.message, true);
  }
});

document.getElementById('ibr-lookup-btn')?.addEventListener('click', async () => {
  const entityId = document.getElementById('ibr-entity').value.trim() || 'default';
  const currency = document.getElementById('ibr-cur').value.trim().toUpperCase();
  const tenorMonths = document.getElementById('ibr-tenor').value || '36';
  const asOfDate = document.getElementById('ibr-eff').value || TODAY;
  try {
    const res = await apiJson(
      `/leasing/api/v1/ibr-curves/lookup?entityId=${encodeURIComponent(entityId)}&currency=${encodeURIComponent(currency)}&tenorMonths=${encodeURIComponent(tenorMonths)}&asOfDate=${encodeURIComponent(asOfDate)}`
    );
    const box = document.getElementById('lsg-ibr-result');
    box.innerHTML = res.rate
      ? `<strong>Matched IBR Curve:</strong> ${esc(res.rate.entity_id)} · ${esc(res.rate.currency)} · ${esc(res.rate.tenor_months)}m effective ${esc(res.rate.effective_from)} = <strong>${fmtPct(res.rate.ibr_annual)}</strong>`
      : '<span class="muted">No IBR curve rate found for those parameters.</span>';
    box.classList.remove('hidden');
  } catch (err) {
    showMsg(err.message, true);
  }
});

initDefaultDates();
fetch('/api/v1/erp/ui-preferences', { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : null))
  .then((prefs) => {
    if (prefs?.uiProfile === 'SIMPLIFIED_PERSONAL') {
      window.location.replace('/leases/');
      return;
    }
    loadAll();
  })
  .catch(() => loadAll());
