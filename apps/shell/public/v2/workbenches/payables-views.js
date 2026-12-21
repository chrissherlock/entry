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
  { suppliers = [], purchaseOrders = [], currency = 'AUD', onBack, onCreated, onRequestNewSupplier } = {}
) {
  if (!root) return;
  const issue = todayIso();
  const due = addDaysIso(issue, 30);

  let includeGst = true;
  let requireThreeWayMatch = false;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    supplierId: suppliers[0]?.id ? String(suppliers[0].id) : '',
    purchaseOrderId: '',
    invoiceNumber: '',
    invoiceDate: issue,
    dueDate: due,
    subtotalDollars: '',
    toleranceDollars: '1.00',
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

    const supplierPos = purchaseOrders.filter(
      (po) => !formState.supplierId || String(po.supplierId) === String(formState.supplierId)
    );
    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-bill-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">Enter Supplier Bill</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Capture a supplier bill with optional Purchase Order 3-Way Match, duplicate-invoice protection, and balanced posting to Entry.Books.</p>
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
        <h2 style="margin:0 0 12px;">Bill &amp; 3-Way Match Details</h2>
        <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Supplier</span>
            <select name="supplierId" id="v2-ap-bill-supplier" class="v2-input" ${!hasSuppliers ? 'disabled' : ''} required>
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
            <span style="font-weight:600;font-size:var(--text-sm);">Purchase Order (for 3-Way Match)</span>
            <select name="purchaseOrderId" id="v2-ap-bill-po" class="v2-input">
              <option value="">None (Direct / Non-PO Bill)</option>
              ${supplierPos
                .map(
                  (po) => `<option value="${esc(po.id)}" ${String(po.id) === formState.purchaseOrderId ? 'selected' : ''}>${esc(po.poNumber)} — ${esc(fmtMoney(po.totalCents, po.currency || currency))}</option>`
                )
                .join('')}
            </select>
          </label>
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
          ${
            formState.purchaseOrderId
              ? `<label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">Match Tolerance (${esc(currency)})</span>
                  <input type="number" name="toleranceDollars" class="v2-input" min="0" step="0.01" value="${esc(formState.toleranceDollars)}" />
                </label>`
              : ''
          }
        </div>
        ${
          formState.purchaseOrderId
            ? `<label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);margin-bottom:12px;">
                <input type="checkbox" id="v2-ap-3way-toggle" ${requireThreeWayMatch ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
                <span>Require 3-Way Match (verify PO total + Passed Goods/Service Receipt within tolerance)</span>
              </label>`
            : ''
        }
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
      formState.purchaseOrderId = String(fd.get('purchaseOrderId') || '');
      formState.invoiceNumber = String(fd.get('invoiceNumber') || '');
      formState.invoiceDate = String(fd.get('invoiceDate') || issue);
      formState.dueDate = String(fd.get('dueDate') || due);
      formState.subtotalDollars = String(fd.get('subtotalDollars') || '');
      if (fd.has('toleranceDollars')) formState.toleranceDollars = String(fd.get('toleranceDollars') || '1.00');
    };

    document.getElementById('v2-ap-bill-supplier')?.addEventListener('change', () => {
      syncFields();
      formState.purchaseOrderId = '';
      requireThreeWayMatch = false;
      render();
    });

    document.getElementById('v2-ap-bill-po')?.addEventListener('change', () => {
      syncFields();
      requireThreeWayMatch = Boolean(formState.purchaseOrderId);
      render();
    });

    document.getElementById('v2-ap-3way-toggle')?.addEventListener('change', (e) => {
      syncFields();
      requireThreeWayMatch = Boolean(e.target.checked);
      render();
    });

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
            purchaseOrderId: formState.purchaseOrderId ? Number(formState.purchaseOrderId) : null,
            invoiceNumber: formState.invoiceNumber.trim(),
            invoiceDate: formState.invoiceDate,
            dueDate: formState.dueDate,
            subtotalCents: sub,
            taxCents: tax,
            toleranceCents: Math.max(0, Math.round(Number(formState.toleranceDollars || 1) * 100)),
            requireThreeWayMatch: Boolean(formState.purchaseOrderId && requireThreeWayMatch),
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

export function renderNewPurchaseOrderView(
  root,
  { suppliers = [], currency = 'AUD', onBack, onCreated, onRequestNewSupplier } = {}
) {
  if (!root) return;
  let includeGst = true;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    supplierId: suppliers[0]?.id ? String(suppliers[0].id) : '',
    poNumber: '',
    orderType: 'STANDARD',
    orderDate: todayIso(),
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
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-po-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">New Purchase Order</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Issue a Purchase Order to anchor 3-Way Matching (PO + Goods/Service Receipt + Supplier Bill).</p>
      </div>
    </section>
    <form id="v2-ap-po-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      ${
        !hasSuppliers
          ? `<div class="entry-control-evidence entry-control-evidence--warning">
              <strong>No suppliers exist yet.</strong> Create a supplier first.
              <div style="margin-top:8px;">
                <button type="button" class="v2-btn v2-btn--primary" id="v2-ap-po-new-sup">+ Create First Supplier</button>
              </div>
            </div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Purchase Order Details</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:14px;">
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
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">PO Number (optional)</span>
            <input type="text" name="poNumber" class="v2-input" value="${esc(formState.poNumber)}" placeholder="Auto-generated if blank" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Order Type</span>
            <select name="orderType" class="v2-input">
              <option value="STANDARD" ${formState.orderType === 'STANDARD' ? 'selected' : ''}>Standard PO</option>
              <option value="BLANKET" ${formState.orderType === 'BLANKET' ? 'selected' : ''}>Blanket PO</option>
              <option value="SERVICE_SOW" ${formState.orderType === 'SERVICE_SOW' ? 'selected' : ''}>Service SOW</option>
            </select>
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Order Date</span>
            <input type="date" name="orderDate" class="v2-input" value="${esc(formState.orderDate)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Amount ex-GST (${esc(currency)})</span>
            <input type="number" name="subtotalDollars" id="v2-ap-po-sub" class="v2-input" min="0.01" step="0.01" value="${esc(formState.subtotalDollars)}" placeholder="0.00" required />
          </label>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--ux-border);">
          <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);">
            <input type="checkbox" id="v2-ap-po-gst" ${includeGst ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
            <span>Add 10% GST</span>
          </label>
          <div style="font-weight:700;font-size:var(--text-lg);">PO Total: <span class="v2-num">${esc(fmtMoney(totalCents, currency))}</span></div>
        </div>
      </section>
      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-po-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting || !hasSuppliers ? 'disabled' : ''}>${submitting ? 'Issuing PO…' : 'Issue Purchase Order'}</button>
      </div>
    </form>`;

    const form = document.getElementById('v2-ap-po-form');
    const sync = () => {
      if (!form) return;
      const fd = new FormData(form);
      formState.supplierId = String(fd.get('supplierId') || formState.supplierId);
      formState.poNumber = String(fd.get('poNumber') || '');
      formState.orderType = String(fd.get('orderType') || 'STANDARD');
      formState.orderDate = String(fd.get('orderDate') || todayIso());
      formState.subtotalDollars = String(fd.get('subtotalDollars') || '');
    };
    document.getElementById('v2-ap-po-back')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-po-cancel')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-po-new-sup')?.addEventListener('click', () => onRequestNewSupplier?.());
    document.getElementById('v2-ap-po-sub')?.addEventListener('input', () => {
      sync();
      render();
      const el = document.getElementById('v2-ap-po-sub');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
    document.getElementById('v2-ap-po-gst')?.addEventListener('change', (e) => {
      sync();
      includeGst = Boolean(e.target.checked);
      render();
    });
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      sync();
      const { subtotalCents: sub, taxCents: tax } = calcTotals();
      if (sub <= 0) {
        errorMsg = 'Enter a positive Purchase Order amount.';
        render();
        return;
      }
      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/payables/api/v1/purchase-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            supplierId: Number(formState.supplierId),
            poNumber: formState.poNumber.trim() || undefined,
            orderType: formState.orderType,
            orderDate: formState.orderDate,
            subtotalCents: sub,
            taxCents: tax,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not create Purchase Order (HTTP ${res.status}).`);
        if (typeof onCreated === 'function') await onCreated(body.purchaseOrder || body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to issue Purchase Order.';
        render();
      }
    });
  }

  render();
}

export function renderRecordReceiptView(
  root,
  { purchaseOrders = [], defaultPoId = null, currency = 'AUD', onBack, onCreated, onRequestNewPo } = {}
) {
  if (!root) return;
  let submitting = false;
  let errorMsg = '';

  const initialPo = purchaseOrders.find((p) => String(p.id) === String(defaultPoId)) || purchaseOrders[0] || null;
  const formState = {
    purchaseOrderId: initialPo ? String(initialPo.id) : '',
    receiptNumber: '',
    receiptType: 'GOODS_RECEIPT',
    receivedDollars: initialPo ? (Number(initialPo.totalCents || 0) / 100).toFixed(2) : '',
    inspectionStatus: 'PASSED',
  };

  function render() {
    const hasPos = purchaseOrders.length > 0;
    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ap-grn-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Bills &amp; Suppliers</button>
        </div>
        <h1 style="margin:0;">Record Goods / Service Receipt</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Confirm physical delivery or service sign-off against a Purchase Order to complete 3-Way Matching.</p>
      </div>
    </section>
    <form id="v2-ap-grn-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      ${
        !hasPos
          ? `<div class="entry-control-evidence entry-control-evidence--warning">
              <strong>No Purchase Orders exist yet.</strong> Issue a Purchase Order before recording a receipt.
              <div style="margin-top:8px;">
                <button type="button" class="v2-btn v2-btn--primary" id="v2-ap-grn-new-po">+ Issue First Purchase Order</button>
              </div>
            </div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Receipt Details</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Purchase Order</span>
            <select name="purchaseOrderId" id="v2-ap-grn-po" class="v2-input" ${!hasPos ? 'disabled' : ''} required>
              ${
                hasPos
                  ? purchaseOrders
                      .map(
                        (po) => `<option value="${esc(po.id)}" ${String(po.id) === formState.purchaseOrderId ? 'selected' : ''}>${esc(po.poNumber)} — ${esc(po.supplierName || `Supplier #${po.supplierId}`)} (${esc(fmtMoney(po.totalCents, po.currency || currency))})</option>`
                      )
                      .join('')
                  : '<option value="">No Purchase Orders available</option>'
              }
            </select>
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Receipt Number (optional)</span>
            <input type="text" name="receiptNumber" class="v2-input" value="${esc(formState.receiptNumber)}" placeholder="Auto-generated if blank" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Receipt Type</span>
            <select name="receiptType" class="v2-input">
              <option value="GOODS_RECEIPT" ${formState.receiptType === 'GOODS_RECEIPT' ? 'selected' : ''}>Goods Receipt (GRN)</option>
              <option value="SERVICE_SIGN_OFF" ${formState.receiptType === 'SERVICE_SIGN_OFF' ? 'selected' : ''}>Service Sign-Off</option>
            </select>
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Received Value (${esc(currency)})</span>
            <input type="number" name="receivedDollars" class="v2-input" min="0.01" step="0.01" value="${esc(formState.receivedDollars)}" placeholder="0.00" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Inspection Status</span>
            <select name="inspectionStatus" class="v2-input">
              <option value="PASSED" ${formState.inspectionStatus === 'PASSED' ? 'selected' : ''}>Passed</option>
              <option value="PARTIAL_REJECT" ${formState.inspectionStatus === 'PARTIAL_REJECT' ? 'selected' : ''}>Partial Reject</option>
              <option value="HOLD" ${formState.inspectionStatus === 'HOLD' ? 'selected' : ''}>On Hold</option>
            </select>
          </label>
        </div>
      </section>
      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-grn-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting || !hasPos ? 'disabled' : ''}>${submitting ? 'Recording…' : 'Record Receipt'}</button>
      </div>
    </form>`;

    const form = document.getElementById('v2-ap-grn-form');
    document.getElementById('v2-ap-grn-back')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-grn-cancel')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ap-grn-new-po')?.addEventListener('click', () => onRequestNewPo?.());

    document.getElementById('v2-ap-grn-po')?.addEventListener('change', (e) => {
      formState.purchaseOrderId = e.target.value;
      const po = purchaseOrders.find((p) => String(p.id) === String(formState.purchaseOrderId));
      if (po) formState.receivedDollars = (Number(po.totalCents || 0) / 100).toFixed(2);
      render();
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      formState.purchaseOrderId = String(fd.get('purchaseOrderId') || '');
      formState.receiptNumber = String(fd.get('receiptNumber') || '').trim();
      formState.receiptType = String(fd.get('receiptType') || 'GOODS_RECEIPT');
      formState.receivedDollars = String(fd.get('receivedDollars') || '');
      formState.inspectionStatus = String(fd.get('inspectionStatus') || 'PASSED');
      const po = purchaseOrders.find((p) => String(p.id) === String(formState.purchaseOrderId));
      const receivedCents = Math.round(Number(formState.receivedDollars || 0) * 100);
      if (!po || receivedCents <= 0) {
        errorMsg = 'Select a Purchase Order and enter a positive received value.';
        render();
        return;
      }
      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/payables/api/v1/receipts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
          body: JSON.stringify({
            purchaseOrderId: Number(po.id),
            supplierId: Number(po.supplierId),
            receiptNumber: formState.receiptNumber || undefined,
            receiptType: formState.receiptType,
            receivedCents,
            inspectionStatus: formState.inspectionStatus,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Could not record receipt (HTTP ${res.status}).`);
        if (typeof onCreated === 'function') await onCreated(body.receipt || body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to record receipt.';
        render();
      }
    });
  }

  render();
}
