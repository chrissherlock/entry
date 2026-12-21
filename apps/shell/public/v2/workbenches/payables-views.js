/**
 * Full-Page Inline Enter Supplier Bill & New Supplier Views for `/v2/#payables`
 * (`apps/shell/public/v2/workbenches/payables-views.js`)
 *
 * Renders directly in the main workspace pane (zero cramped modals, never
 * bounces back to the classic v1 UI).
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(cents, currency = 'AUD') {
  const num = Number(cents || 0) / 100;
  try {
    return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(num);
  } catch {
    return `$${num.toFixed(2)}`;
  }
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

export function renderNewSupplierView(root, { currency = 'AUD', onBack, onCreated } = {}) {
  if (!root) return;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    supplierCode: '',
    legalName: '',
    taxIdRef: '',
    netDays: '30',
  };

  function render() {
    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-back-btn" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">New Supplier</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Create a supplier record to capture bills, enforce duplicate-invoice checks, and schedule payment runs.</p>
      </div>
    </section>
    <form id="v2-ap-sup-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Supplier Details</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Supplier Code (optional)</span>
            <input type="text" name="supplierCode" class="v2-input" value="${esc(formState.supplierCode)}" placeholder="Auto-generated if blank" autocomplete="off" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Legal / Trading Name</span>
            <input type="text" name="legalName" class="v2-input" value="${esc(formState.legalName)}" required placeholder="e.g. Sydney Office Supplies Pty Ltd" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">ABN / Tax ID (optional)</span>
            <input type="text" name="taxIdRef" class="v2-input" value="${esc(formState.taxIdRef)}" placeholder="e.g. 53 004 085 616" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Payment Terms (net days)</span>
            <input type="number" name="netDays" class="v2-input" min="0" max="365" value="${esc(formState.netDays)}" required />
          </label>
        </div>
      </section>
      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-cancel-btn">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting ? 'disabled' : ''}>${submitting ? 'Saving Supplier…' : 'Save Supplier'}</button>
      </div>
    </form>`;

    document.getElementById('v2-ap-back-btn')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-cancel-btn')?.addEventListener('click', () => onBack?.());

    const form = document.getElementById('v2-ap-sup-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      formState.supplierCode = String(fd.get('supplierCode') || '').trim();
      formState.legalName = String(fd.get('legalName') || '').trim();
      formState.taxIdRef = String(fd.get('taxIdRef') || '').trim();
      formState.netDays = String(fd.get('netDays') || '30');

      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/payables/api/v1/suppliers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            supplierCode: formState.supplierCode || undefined,
            legalName: formState.legalName,
            taxIdRef: formState.taxIdRef,
            defaultCurrency: currency,
            netDays: Number(formState.netDays || 30),
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not create supplier (HTTP ${res.status}).`);
        if (typeof onCreated === 'function') await onCreated(body.supplier || body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to create supplier.';
        render();
      }
    });
  }

  render();
}

export function renderEnterBillView(
  root,
  { suppliers = [], currency = 'AUD', onBack, onCreated, onRequestNewSupplier } = {}
) {
  if (!root) return;
  const issue = todayIso();
  const due = addDaysIso(issue, 30);

  let includeGst = true;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    supplierId: suppliers[0]?.id ? String(suppliers[0].id) : '',
    invoiceNumber: '',
    invoiceDate: issue,
    dueDate: due,
    subtotalDollars: '',
  };

  function calcTotals() {
    const subNum = Number(formState.subtotalDollars || 0);
    const subtotalCents = Number.isFinite(subNum) && subNum > 0 ? Math.round(subNum * 100) : 0;
    const taxCents = includeGst ? Math.round(subtotalCents * 0.1) : 0;
    return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
  }

  function render() {
    const { subtotalCents, taxCents, totalCents } = calcTotals();
    const hasSuppliers = suppliers.length > 0;

    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-bill-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">Enter Supplier Bill</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Capture a supplier bill with automatic duplicate-invoice protection and balanced Accounts Payable posting to Entry.Books.</p>
      </div>
    </section>
    <form id="v2-ap-bill-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      ${
        !hasSuppliers
          ? `<div class="entry-control-evidence entry-control-evidence--warning">
              <strong>No suppliers exist yet.</strong> Create your first supplier before entering a bill.
              <div style="margin-top:8px;">
                <button type="button" class="v2-btn v2-btn--primary" id="v2-ap-inline-new-sup">+ Create First Supplier</button>
              </div>
            </div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Bill Details</h2>
        <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Supplier</span>
            <select name="supplierId" class="v2-input" ${!hasSuppliers ? 'disabled' : ''} required>
              ${
                hasSuppliers
                  ? suppliers
                      .map(
                        (s) => `<option value="${esc(s.id)}" ${String(s.id) === formState.supplierId ? 'selected' : ''}>${esc(s.legalName || s.name || s.supplierCode)} (${esc(s.supplierCode || s.id)})</option>`
                      )
                      .join('')
                  : '<option value="">No suppliers available</option>'
              }
            </select>
          </label>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-add-sup-btn">+ New Supplier</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Supplier Invoice / Bill Number</span>
            <input type="text" name="invoiceNumber" class="v2-input" value="${esc(formState.invoiceNumber)}" required placeholder="e.g. BILL-9042" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Bill Date</span>
            <input type="date" name="invoiceDate" class="v2-input" value="${esc(formState.invoiceDate)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Due Date</span>
            <input type="date" name="dueDate" class="v2-input" value="${esc(formState.dueDate)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Amount ex-GST (${esc(currency)})</span>
            <input type="number" name="subtotalDollars" id="v2-ap-subtotal-input" class="v2-input" min="0.01" step="0.01" value="${esc(formState.subtotalDollars)}" placeholder="0.00" required />
          </label>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--ux-border);">
          <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);">
            <input type="checkbox" id="v2-ap-gst-toggle" ${includeGst ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
            <span>Add 10% GST (Input Tax Credit)</span>
          </label>
          <div style="min-width:260px;">
            <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:4px;">
              <span class="v2-muted">Subtotal</span>
              <span class="v2-num">${esc(fmtMoney(subtotalCents, currency))}</span>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:6px;">
              <span class="v2-muted">GST Paid (10%)</span>
              <span class="v2-num">${esc(fmtMoney(taxCents, currency))}</span>
            </div>
            <div style="display:flex;justify-content:space-between;font-weight:700;font-size:var(--text-lg);border-top:1px solid var(--ux-border);padding-top:6px;">
              <span>Total Payable (${esc(currency)})</span>
              <span class="v2-num">${esc(fmtMoney(totalCents, currency))}</span>
            </div>
          </div>
        </div>
      </section>
      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-bill-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting || !hasSuppliers ? 'disabled' : ''}>${submitting ? 'Saving Bill…' : 'Save Supplier Bill'}</button>
      </div>
    </form>`;

    const form = document.getElementById('v2-ap-bill-form');
    document.getElementById('v2-ap-bill-back')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-bill-cancel')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-add-sup-btn')?.addEventListener('click', () => onRequestNewSupplier?.());
    document.getElementById('v2-ap-inline-new-sup')?.addEventListener('click', () => onRequestNewSupplier?.());

    const syncFields = () => {
      if (!form) return;
      const fd = new FormData(form);
      formState.supplierId = String(fd.get('supplierId') || formState.supplierId);
      formState.invoiceNumber = String(fd.get('invoiceNumber') || '');
      formState.invoiceDate = String(fd.get('invoiceDate') || issue);
      formState.dueDate = String(fd.get('dueDate') || due);
      formState.subtotalDollars = String(fd.get('subtotalDollars') || '');
    };

    document.getElementById('v2-ap-subtotal-input')?.addEventListener('input', () => {
      syncFields();
      render();
      const el = document.getElementById('v2-ap-subtotal-input');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });

    document.getElementById('v2-ap-gst-toggle')?.addEventListener('change', (e) => {
      syncFields();
      includeGst = Boolean(e.target.checked);
      render();
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncFields();
      const { subtotalCents: sub, taxCents: tax } = calcTotals();
      if (!formState.supplierId) {
        errorMsg = 'Select a supplier first.';
        render();
        return;
      }
      if (sub <= 0) {
        errorMsg = 'Enter a positive bill amount.';
        render();
        return;
      }
      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/payables/api/v1/invoices', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            supplierId: Number(formState.supplierId),
            invoiceNumber: formState.invoiceNumber.trim(),
            invoiceDate: formState.invoiceDate,
            dueDate: formState.dueDate,
            subtotalCents: sub,
            taxCents: tax,
            emitOutboxOnMatch: true,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not save supplier bill (HTTP ${res.status}).`);
        if (typeof onCreated === 'function') await onCreated(body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to save supplier bill.';
        render();
      }
    });
  }

  render();
}

export function renderNewPaymentBatchView(root, { currency = 'AUD', onBack, onCreated } = {}) {
  if (!root) return;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    batchNumber: '',
    paymentDate: todayIso(),
    paymentRail: 'ACH_EFT',
    totalDollars: '',
  };

  function render() {
    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-batch-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">New Payment Batch</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Prepare a supplier payment run for approval and Treasury release.</p>
      </div>
    </section>
    <form id="v2-ap-batch-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Payment Batch Details</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Batch Number (optional)</span>
            <input type="text" name="batchNumber" class="v2-input" value="${esc(formState.batchNumber)}" placeholder="Auto-generated if blank" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Payment Date</span>
            <input type="date" name="paymentDate" class="v2-input" value="${esc(formState.paymentDate)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Payment Rail</span>
            <select name="paymentRail" class="v2-input">
              <option value="ACH_EFT" ${formState.paymentRail === 'ACH_EFT' ? 'selected' : ''}>EFT / Direct Credit (ABA)</option>
              <option value="NPP_OSKO" ${formState.paymentRail === 'NPP_OSKO' ? 'selected' : ''}>NPP / Osko Instant</option>
              <option value="BPAY" ${formState.paymentRail === 'BPAY' ? 'selected' : ''}>BPAY</option>
              <option value="WIRE" ${formState.paymentRail === 'WIRE' ? 'selected' : ''}>International Wire</option>
            </select>
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Total Amount (${esc(currency)})</span>
            <input type="number" name="totalDollars" class="v2-input" min="0.01" step="0.01" value="${esc(formState.totalDollars)}" placeholder="0.00" required />
          </label>
        </div>
      </section>
      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-batch-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting ? 'disabled' : ''}>${submitting ? 'Creating Batch…' : 'Create Payment Batch'}</button>
      </div>
    </form>`;

    document.getElementById('v2-ap-batch-back')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-batch-cancel')?.addEventListener('click', () => onBack?.());

    const form = document.getElementById('v2-ap-batch-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      formState.batchNumber = String(fd.get('batchNumber') || '').trim();
      formState.paymentDate = String(fd.get('paymentDate') || todayIso());
      formState.paymentRail = String(fd.get('paymentRail') || 'ACH_EFT');
      formState.totalDollars = String(fd.get('totalDollars') || '');
      const totalCents = Math.round(Number(formState.totalDollars || 0) * 100);
      if (totalCents <= 0) {
        errorMsg = 'Enter a positive batch total.';
        render();
        return;
      }
      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/payables/api/v1/payment-batches', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            batchNumber: formState.batchNumber || undefined,
            paymentDate: formState.paymentDate,
            paymentRail: formState.paymentRail,
            totalCents,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not create payment batch (HTTP ${res.status}).`);
        if (typeof onCreated === 'function') await onCreated(body.batch || body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to create payment batch.';
        render();
      }
    });
  }

  render();
}
