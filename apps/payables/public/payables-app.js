import { mountErpNav } from '/erp-shared/erp-shell.js';

mountErpNav({ activeAppKey: 'payables' });

const msgEl = document.getElementById('ap-msg');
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

async function api(method, path, body) {
  const res = await fetch('/payables' + path, {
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
    const [supRes, batchRes] = await Promise.all([
      api('GET', '/api/v1/suppliers'),
      api('GET', '/api/v1/payment-batches'),
    ]);
    const sups = supRes.suppliers || [];
    document.getElementById('ap-suppliers-tbody').innerHTML = sups.length
      ? sups
          .map(
            (s) =>
              `<tr><td>${esc(s.supplierCode || s.id)}</td><td><strong>${esc(s.legalName || s.name)}</strong></td><td>${esc(s.taxIdRef || s.tax_id || '—')}</td><td>${esc(s.netDays ?? s.payment_terms_days ?? 30)} days</td></tr>`
          )
          .join('')
      : '<tr><td colspan="4">No results.</td></tr>';

    const batches = batchRes.batches || [];
    document.getElementById('ap-batches-tbody').innerHTML = batches.length
      ? batches
          .map(
            (b) =>
              `<tr><td><strong>${esc(b.batchNumber || b.batch_number)}</strong></td><td>${esc(b.paymentDate || b.payment_date)}</td><td>${esc(fmt(b.totalCents ?? b.total_cents))}</td><td>${esc(b.status)}</td><td>${esc(b.preparedBy || b.prepared_by)}</td><td>${b.status === 'PENDING_APPROVAL' ? `<button type="button" class="btn btn-sm" data-approve-batch="${esc(b.id)}">Approve</button>` : '—'}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="6">No results.</td></tr>';
  } catch (err) {
    document.getElementById('ap-suppliers-tbody').innerHTML = '<tr><td colspan="4">No results.</td></tr>';
    document.getElementById('ap-batches-tbody').innerHTML = '<tr><td colspan="6">No results.</td></tr>';
    showMsg(err.message);
  }
}

document.getElementById('ap-supplier-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/suppliers', {
      legalName: String(fd.get('name') || '').trim(),
      taxIdRef: String(fd.get('taxId') || '').trim(),
      netDays: Number(fd.get('paymentTermsDays') || 30),
    });
    e.target.reset();
    showMsg('Supplier created.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('ap-batch-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/v1/payment-batches', {
      batchNumber: fd.get('batchNumber') || undefined,
      paymentRail: fd.get('paymentRail'),
      totalCents: Number(fd.get('totalCents') || 0),
    });
    e.target.reset();
    showMsg('Payment batch created.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('ap-batches-tbody')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-approve-batch]');
  if (!btn) return;
  try {
    await api('POST', `/api/v1/payment-batches/${btn.dataset.approveBatch}/approve`, {});
    showMsg(`Payment batch #${btn.dataset.approveBatch} approved.`);
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('ap-dispatch-btn')?.addEventListener('click', async () => {
  try {
    const out = await api('POST', '/api/v1/outbox/dispatch', {});
    showMsg(`Outbox dispatch complete: ${out.postedCount ?? out.posted ?? 0} posted, ${out.failed || 0} failed.`);
  } catch (err) {
    showMsg(err.message);
  }
});

refresh();
