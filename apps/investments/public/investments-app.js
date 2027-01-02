import '/api-client.js';
import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'investments' });

const msgEl = document.getElementById('inv-msg');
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

async function api(method, path, body) {
  const res = await fetch('/investments' + path, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function refresh() {
  try {
    const [secRes, recon] = await Promise.all([
      api('GET', '/api/v1/securities'),
      api('GET', '/api/v1/reconciliation/control-balances'),
    ]);
    const secs = secRes.securities || [];
    document.getElementById('sec-tbody').innerHTML = secs.length
      ? secs
          .map(
            (s) =>
              `<tr><td><strong>${esc(s.ticker)}</strong></td><td>${esc(s.name)}</td><td>${esc(s.assetClass)}</td><td>${esc(s.exchangeCode)}</td><td>${esc(s.currency)}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5">No securities added yet.</td></tr>';
    document.getElementById('trade-sec').innerHTML = secs
      .map((s) => `<option value="${esc(s.id)}">${esc(s.ticker)} — ${esc(s.name)}</option>`)
      .join('');
    const bal = (recon.balances && recon.balances[0]) || {
      subledgerBalance: 0,
      openLotCount: 0,
      pendingOutboxCount: 0,
    };
    document.getElementById('kpi-cost').textContent =
      '$' +
      Number(bal.subledgerBalance || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    document.getElementById('kpi-meta').textContent = `Open Tax Lots: ${bal.openLotCount || 0} · Pending Outbox: ${bal.pendingOutboxCount || 0}`;
  } catch (err) {
    showMsg(err.message);
  }
}

document.getElementById('sec-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/securities', {
      ticker: fd.get('ticker'),
      name: fd.get('name'),
      assetClass: fd.get('assetClass'),
    });
    e.target.reset();
    showMsg('Security added.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('trade-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const side = String(fd.get('side') || 'BUY').toUpperCase();
  try {
    const endpoint = side === 'SELL' ? '/api/v1/trades/sell' : '/api/v1/trades/buy';
    const out = await api('POST', endpoint, {
      securityId: Number(fd.get('securityId')),
      units: String(fd.get('units')),
      unitPrice: String(fd.get('unitPrice')),
      feeCents: Number(fd.get('feeCents') || 0),
    });
    showMsg(
      side === 'SELL'
        ? `Sell trade #${out.tradeId} recorded. Realized gain/loss: $${(Number(out.realizedGainCents || 0) / 100).toFixed(2)}.`
        : `Buy trade #${out.tradeId} recorded.`
    );
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('btn-dispatch')?.addEventListener('click', async () => {
  try {
    const out = await api('POST', '/api/v1/outbox/dispatch', {});
    showMsg(`Outbox dispatch complete: ${out.postedCount ?? out.posted ?? 0} posted, ${out.failed || 0} failed.`);
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

refresh();
