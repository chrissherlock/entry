import '/api-client.js';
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

function fmt(cents, currency = 'AUD') {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: String(currency || 'AUD'),
  }).format(Number(cents || 0) / 100);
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
    const [supRes, batchRes, invoiceRes] = await Promise.all([
      api('GET', '/api/v1/suppliers'),
      api('GET', '/api/v1/payment-batches'),
      api('GET', '/api/v1/invoices'),
    ]);
    const sups = supRes.suppliers || [];
    document.getElementById('ap-suppliers-tbody').innerHTML = sups.length
      ? sups.map((s) =>
          `<tr><td>${esc(s.supplierCode || s.id)}</td><td><strong>${esc(s.legalName || s.name)}</strong></td><td>${esc(s.taxIdRef || s.tax_id || '—')}</td><td>${esc(s.netDays ?? s.payment_terms_days ?? 30)} days</td></tr>`
        ).join('')
      : '<tr><td colspan="4">No results.</td></tr>';

    const batches = batchRes.batches || [];
    document.getElementById('ap-batches-tbody').innerHTML = batches.length
      ? batches.map((b) => {
          const action = [
            b.status === 'DRAFT' ? `<button type="button" class="btn btn-sm" data-submit-batch="${esc(b.id)}">Submit for approval</button>` : '',
            b.status === 'PENDING_APPROVAL' ? `<button type="button" class="btn btn-sm" data-approve-batch="${esc(b.id)}">Approve</button>` : '',
            ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(b.status) ? `<button type="button" class="btn btn-sm" data-void-batch="${esc(b.id)}">Void</button>` : '',
          ].filter(Boolean).join(' ');
          return `<tr><td><strong>${esc(b.batchNumber)}</strong></td><td>${esc(b.paymentDate)}</td><td>${esc(b.currency || '—')}</td><td>${esc(b.itemCount || 0)}</td><td>${esc(fmt(b.totalCents, b.currency || 'AUD'))}</td><td>${esc(b.status)}</td><td>${esc(b.preparedBy)}</td><td>${action}</td></tr>`;
        }).join('')
      : '<tr><td colspan="8">No results.</td></tr>';

    const draftBatches = batches.filter((b) => b.status === 'DRAFT');
    const batchSelect = document.querySelector('#ap-item-form select[name="batchId"]');
    batchSelect.innerHTML = draftBatches.length
      ? '<option value="">Select a draft batch</option>' + draftBatches.map((b) => `<option value="${esc(b.id)}">${esc(b.batchNumber)}</option>`).join('')
      : '<option value="">Create a draft batch first</option>';

    const eligibleInvoices = (invoiceRes.invoices || []).filter((i) => Number(i.eligibleForPayment) === 1);
    const invoiceSelect = document.querySelector('#ap-item-form select[name="invoiceId"]');
    invoiceSelect.innerHTML = eligibleInvoices.length
      ? '<option value="">Select a posted invoice</option>' + eligibleInvoices.map((i) =>
          `<option value="${esc(i.id)}">${esc(i.invoiceNumber)} — ${esc(i.supplierName)} — ${esc(fmt(i.totalCents, i.currency))}</option>`
        ).join('')
      : '<option value="">No eligible posted invoices</option>';
  } catch (err) {
    document.getElementById('ap-suppliers-tbody').innerHTML = '<tr><td colspan="4">No results.</td></tr>';
    document.getElementById('ap-batches-tbody').innerHTML = '<tr><td colspan="8">No results.</td></tr>';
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
    });
    e.target.reset();
    showMsg('Draft payment batch created. Add one posted supplier invoice, then submit it for approval.');
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('ap-item-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const batchId = String(fd.get('batchId') || '');
  try {
    const out = await api('POST', `/api/v1/payment-batches/${encodeURIComponent(batchId)}/items`, {
      invoiceId: Number(fd.get('invoiceId')),
    });
    showMsg(`Invoice added to batch. Full outstanding amount: ${fmt(out.item.amountCents, out.item.currency)}.`);
    e.target.reset();
    await refresh();
  } catch (err) {
    showMsg(err.message);
  }
});

document.getElementById('ap-batches-tbody')?.addEventListener('click', async (e) => {
  const submit = e.target.closest('[data-submit-batch]');
  const approve = e.target.closest('[data-approve-batch]');
  const voidBatch = e.target.closest('[data-void-batch]');
  try {
    if (submit) {
      await api('POST', `/api/v1/payment-batches/${submit.dataset.submitBatch}/submit`, {});
      showMsg(`Payment batch #${submit.dataset.submitBatch} submitted for approval.`);
      await refresh();
    } else if (approve) {
      await api('POST', `/api/v1/payment-batches/${approve.dataset.approveBatch}/approve`, {});
      showMsg(`Payment batch #${approve.dataset.approveBatch} approved.`);
      await refresh();
    } else if (voidBatch) {
      const reason = window.prompt('Why is this payment batch being voided?');
      if (!reason) return;
      await api('POST', `/api/v1/payment-batches/${voidBatch.dataset.voidBatch}/void`, { reason });
      showMsg(`Payment batch #${voidBatch.dataset.voidBatch} voided; its invoice allocation has been released.`);
      await refresh();
    }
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
