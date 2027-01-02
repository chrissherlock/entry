import '/api-client.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'treasury' });

const msgEl = document.getElementById('tr-msg');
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
    document.getElementById('tr-tbody').innerHTML = rows.length
      ? rows
          .map(
            (a) =>
              `<tr><td><strong>${esc(a.name)}</strong></td><td>${esc(a.accountType)}</td><td>${esc(fmt(a.ledgerBalanceCents))}</td><td>${esc(fmt(a.clearedBalanceCents))}</td><td>${esc(fmt(a.floatCents))}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">No treasury accounts created yet.</td></tr>';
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
    await loadAccounts();
  } catch (err) {
    showMsg(err.message);
  }
});

loadAccounts();
