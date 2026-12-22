import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'treasury' });

const msgEl = document.getElementById('tr-msg');
let treasuryAccounts = [];
function showMsg(text) {
  msgEl.textContent = text;
  msgEl.style.display = 'block';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmt(cents) {
  return '$' + (Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function loadAccounts() {
  try {
    const res = await fetch('/treasury/api/v1/accounts', { headers: { 'X-Requested-With': 'fetch' } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Sign in to view treasury accounts.');
    const rows = d.accounts || [];
    treasuryAccounts = rows;
    document.getElementById('tr-tbody').innerHTML = rows.length
      ? rows
          .map(
            (a) =>
              `<tr><td><strong>${esc(a.name)}</strong></td><td>${esc(a.accountType)}</td><td>${esc(fmt(a.ledgerBalanceCents))}</td><td>${esc(fmt(a.clearedBalanceCents))}</td><td>${esc(fmt(a.floatCents))}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">No treasury accounts created yet.</td></tr>';
    await loadPayablesHandoffs();
  } catch (err) {
    document.getElementById('tr-tbody').innerHTML = `<tr><td colspan="5">${esc(err.message)}</td></tr>`;
  }
}

document.getElementById('tr-account-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const res = await fetch('/treasury/api/v1/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        name: fd.get('name'),
        accountType: fd.get('accountType'),
        institutionName: fd.get('institutionName') || '',
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    e.target.reset();
    showMsg(`Created treasury account "${d.account?.name || fd.get('name')}".`);
    await 
async function loadPayablesHandoffs() {
  const tbody = document.getElementById('tr-payables-handoffs');
  if (!tbody) return;
  try {
    const res = await fetch('/treasury/api/v1/payables/payment-handoffs', {
      headers: { 'X-Requested-With': 'fetch' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Unable to load Payables payment hand-offs.');
    const handoffs = data.handoffs || [];
    tbody.innerHTML = handoffs.length ? handoffs.map((h) => {
      let action = '<span>Waiting for Treasury action</span>';
      if (h.status === 'RECEIVED') {
        const accountOptions = treasuryAccounts
          .filter((a) => a.status === 'ACTIVE' && a.currency === h.currency)
          .map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.currency)})</option>`)
          .join('');
        action = `
          <form class="tr-handoff-prepare mod-form" data-handoff-id="${esc(h.handoffId)}">
            <label>Source bank account <select name="sourceAccountId" required>${accountOptions || '<option value="">No active matching-currency account</option>'}</select></label>
            <label>Beneficiary name <input name="beneficiaryName" required maxlength="180" /></label>
            <label>Beneficiary reference <input name="beneficiaryRef" maxlength="160" /></label>
            <label>Payment rail
              <select name="rail"><option value="NPP">NPP</option><option value="RTGS">RTGS</option><option value="ACH_BACS">ACH / BACS</option><option value="SWIFT">SWIFT</option><option value="CHEQUE">Cheque</option></select>
            </label>
            <label>Requested value date <input name="requestedValueDate" type="date" required value="${new Date().toISOString().slice(0, 10)}" /></label>
            <button class="btn primary" type="submit" ${accountOptions ? '' : 'disabled'}>Prepare Treasury payment</button>
          </form>`;
      } else if (h.treasuryPaymentStatus === 'PENDING_APPROVAL') {
        action = `<button class="btn primary" type="button" data-approve-payment="${esc(h.treasuryPaymentId)}">Approve Treasury payment</button>`;
      } else if (h.treasuryPaymentStatus === 'APPROVED' && !h.executionId) {
        action = `
          <form class="tr-handoff-execution mod-form" data-payment-id="${esc(h.treasuryPaymentId)}">
            <label>External bank transfer reference <input name="externalReference" required maxlength="160" /></label>
            <label>Transfer date <input name="executionDate" type="date" required value="${new Date().toISOString().slice(0, 10)}" /></label>
            <button class="btn primary" type="submit">Record external transfer</button>
          </form>`;
      } else if (h.executionId) {
        action = `<span>Transfer reference ${esc(h.executionReference)} recorded on ${esc(h.executionDate)}. Awaiting bank statement evidence.</span>`;
      }
      const status = h.executionId ? 'MANUAL TRANSFER RECORDED' : (h.treasuryPaymentStatus || h.status);
      return `<tr>
        <td>#${esc(h.paymentItemId)}</td>
        <td>#${esc(h.invoiceId)}</td>
        <td>${esc(h.currency)} ${esc(fmt(h.amountCents))}</td>
        <td>${esc(status)}</td>
        <td>${action}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="5">No Payables payment hand-offs awaiting Treasury.</td></tr>';
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5">${esc(err.message)}</td></tr>`;
  }
}

document.getElementById('tr-payables-handoffs')?.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!form.matches('.tr-handoff-prepare, .tr-handoff-execution')) return;
  event.preventDefault();
  const fd = new FormData(form);
  const isPrepare = form.matches('.tr-handoff-prepare');
  const endpoint = isPrepare
    ? `/treasury/api/v1/payables/payment-handoffs/${encodeURIComponent(form.dataset.handoffId)}/prepare-payment`
    : `/treasury/api/v1/payments/${encodeURIComponent(form.dataset.paymentId)}/record-manual-execution`;
  const payload = isPrepare
    ? {
        sourceAccountId: Number(fd.get('sourceAccountId')),
        beneficiaryName: fd.get('beneficiaryName'),
        beneficiaryRef: fd.get('beneficiaryRef'),
        rail: fd.get('rail'),
        requestedValueDate: fd.get('requestedValueDate'),
      }
    : {
        externalReference: fd.get('externalReference'),
        executionDate: fd.get('executionDate'),
      };
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showMsg(isPrepare ? 'Treasury payment prepared and awaiting independent approval.' : 'External transfer reference recorded. Bank settlement is not yet confirmed.');
    await loadPayablesHandoffs();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('tr-payables-handoffs')?.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-approve-payment]');
  if (!button) return;
  try {
    const res = await fetch(`/treasury/api/v1/payments/${encodeURIComponent(button.dataset.approvePayment)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showMsg('Treasury payment approved. Record the external transfer only after completing it with the bank.');
    await loadPayablesHandoffs();
  } catch (err) {
    showMsg(err.message);
  }
});

loadAccounts();
  } catch (err) {
    showMsg(err.message);
  }
});

loadAccounts();
