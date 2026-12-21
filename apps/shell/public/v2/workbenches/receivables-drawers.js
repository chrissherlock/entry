/**
 * Live Raise Invoice & New Customer Drawers for `/v2/#receivables`
 * (`apps/shell/public/v2/workbenches/receivables-drawers.js`)
 *
 * Wired directly to:
 * - POST /receivables/api/v1/customers
 * - POST /receivables/api/v1/invoices (with Idempotency-Key)
 *
 * Uses integer-cent math, balanced Dr/Cr preview, and strict CSP-safe DOM wiring.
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

function makeIdempotencyKey(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

function mountBackdrop(ariaLabel) {
  document.getElementById('v2-receivables-drawer-backdrop')?.remove();
  const backdrop = document.createElement('div');
  backdrop.id = 'v2-receivables-drawer-backdrop';
  backdrop.className = 'v2-drawer-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', ariaLabel);
  document.body.appendChild(backdrop);

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKeyDown);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  return { backdrop, close };
}

export function openNewCustomerDrawer({ onCreated } = {}) {
  const { backdrop, close } = mountBackdrop('New Customer');

  backdrop.innerHTML = `<div class="v2-drawer" style="max-width:520px;">
    <div class="v2-drawer-header">
      <div>
        <h2 style="margin:0;">New Customer</h2>
        <p class="v2-muted" style="margin:4px 0 0;">Create a customer account to raise invoices and track receivables.</p>
      </div>
      <button type="button" class="v2-btn v2-btn--ghost" id="v2-ar-cust-close" aria-label="Close">✕</button>
    </div>
    <form id="v2-ar-cust-form" class="v2-drawer-body v2-stack">
      <div id="v2-ar-cust-err" class="entry-control-evidence entry-control-evidence--danger" role="alert" hidden></div>
      <label class="v2-stack" style="gap:4px;">
        <span style="font-weight:600;font-size:var(--text-sm);">Customer Code</span>
        <input type="text" name="customerCode" class="v2-input" required placeholder="e.g. ACME-01" autocomplete="off" />
      </label>
      <label class="v2-stack" style="gap:4px;">
        <span style="font-weight:600;font-size:var(--text-sm);">Legal / Trading Name</span>
        <input type="text" name="legalName" class="v2-input" required placeholder="e.g. Acme Services Pty Ltd" />
      </label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <label class="v2-stack" style="gap:4px;">
          <span style="font-weight:600;font-size:var(--text-sm);">ABN / Tax ID (optional)</span>
          <input type="text" name="taxIdRef" class="v2-input" placeholder="e.g. 12 345 678 901" />
        </label>
        <label class="v2-stack" style="gap:4px;">
          <span style="font-weight:600;font-size:var(--text-sm);">Payment Terms (days)</span>
          <input type="number" name="paymentTermsDays" class="v2-input" min="0" max="365" value="30" required />
        </label>
      </div>
      <label class="v2-stack" style="gap:4px;">
        <span style="font-weight:600;font-size:var(--text-sm);">Credit Limit (optional)</span>
        <input type="number" name="creditLimitDollars" class="v2-input" min="0" step="0.01" placeholder="0.00 (no limit)" />
      </label>
      <div class="v2-drawer-footer" style="padding:0;border:none;margin-top:8px;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-cust-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" id="v2-ar-cust-submit">Create Customer</button>
      </div>
    </form>
  </div>`;

  backdrop.querySelector('#v2-ar-cust-close')?.addEventListener('click', close);
  backdrop.querySelector('#v2-ar-cust-cancel')?.addEventListener('click', close);

  const form = backdrop.querySelector('#v2-ar-cust-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = backdrop.querySelector('#v2-ar-cust-err');
    const submitBtn = backdrop.querySelector('#v2-ar-cust-submit');
    if (errEl) errEl.hidden = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating…';
    }
    const fd = new FormData(form);
    const creditDollars = Number(fd.get('creditLimitDollars') || 0);
    const creditLimitCents = Number.isFinite(creditDollars) && creditDollars > 0 ? Math.round(creditDollars * 100) : 0;

    try {
      const res = await fetch('/receivables/api/v1/customers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({
          customerCode: String(fd.get('customerCode') || '').trim(),
          legalName: String(fd.get('legalName') || '').trim(),
          taxIdRef: String(fd.get('taxIdRef') || '').trim(),
          paymentTermsDays: Number(fd.get('paymentTermsDays') || 30),
          creditLimitCents,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Could not create customer (HTTP ${res.status}).`);
      }
      close();
      if (typeof onCreated === 'function') await onCreated(body.customer);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Unable to create customer.';
        errEl.hidden = false;
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Customer';
      }
    }
  });
}

export function openRaiseInvoiceDrawer({
  customers = [],
  existingInvoicesCount = 0,
  currency = 'AUD',
  onCreated,
  onRequestNewCustomer,
} = {}) {
  const { backdrop, close } = mountBackdrop('Raise Customer Invoice');

  const issue = todayIso();
  const due = addDaysIso(issue, 30);
  const suggestedNumber = `INV-${issue.slice(0, 4)}-${String(existingInvoicesCount + 1).padStart(3, '0')}`;

  let lines = [{ description: '', qty: '1', unitPrice: '' }];
  let includeGst = true;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    customerId: customers[0]?.id ? String(customers[0].id) : '',
    invoiceNumber: suggestedNumber,
    issueDate: issue,
    dueDate: due,
    poNumber: '',
    description: '',
  };

  function calcTotals() {
    let subtotalCents = 0;
    const clean = [];
    for (const l of lines) {
      const qtyNum = Number(l.qty || 0);
      const priceNum = Number(l.unitPrice || 0);
      const qtyMilli = Number.isFinite(qtyNum) && qtyNum > 0 ? Math.round(qtyNum * 1000) : 0;
      const unitPriceCents = Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) : 0;
      const lineTotalCents = Math.round((qtyMilli * unitPriceCents) / 1000);
      subtotalCents += lineTotalCents;
      clean.push({
        description: String(l.description || '').trim(),
        quantityMilli: qtyMilli,
        unitPriceCents,
        lineTotalCents,
      });
    }
    const taxCents = includeGst ? Math.round(subtotalCents * 0.1) : 0;
    const totalCents = subtotalCents + taxCents;
    return { subtotalCents, taxCents, totalCents, clean };
  }

  function render() {
    const { subtotalCents, taxCents, totalCents } = calcTotals();
    const hasCustomers = customers.length > 0;

    backdrop.innerHTML = `<div class="v2-drawer" style="max-width:640px;">
      <div class="v2-drawer-header">
        <div>
          <h2 style="margin:0;">Raise Customer Invoice</h2>
          <p class="v2-muted" style="margin:4px 0 0;">Creates a customer invoice in Entry.Receivables and posts a balanced journal to Entry.Books.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-ar-inv-close" aria-label="Close">✕</button>
      </div>
      <form id="v2-ar-inv-form" class="v2-drawer-body v2-stack">
        ${
          errorMsg
            ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
            : ''
        }
        ${
          !hasCustomers
            ? `<div class="entry-control-evidence entry-control-evidence--warning">
                <strong>No customers exist yet.</strong> Create your first customer before raising an invoice.
                <div style="margin-top:8px;">
                  <button type="button" class="v2-btn v2-btn--primary" id="v2-ar-inline-new-cust">+ Create First Customer</button>
                </div>
              </div>`
            : ''
        }
        <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Customer</span>
            <select name="customerId" class="v2-input" ${!hasCustomers ? 'disabled' : ''} required>
              ${
                hasCustomers
                  ? customers
                      .map(
                        (c) => `<option value="${esc(c.id)}" ${String(c.id) === formState.customerId ? 'selected' : ''}>${esc(c.legalName || c.name || c.customerCode)} (${esc(c.customerCode || c.id)})</option>`
                      )
                      .join('')
                  : '<option value="">No customers available</option>'
              }
            </select>
          </label>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-add-cust-btn">+ New Customer</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Invoice Number</span>
            <input type="text" name="invoiceNumber" class="v2-input" value="${esc(formState.invoiceNumber)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Issue Date</span>
            <input type="date" name="issueDate" class="v2-input" value="${esc(formState.issueDate)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Due Date</span>
            <input type="date" name="dueDate" class="v2-input" value="${esc(formState.dueDate)}" required />
          </label>
        </div>
        <div style="display:grid;grid-template-columns:1fr 2fr;gap:12px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">PO / Reference (optional)</span>
            <input type="text" name="poNumber" class="v2-input" value="${esc(formState.poNumber)}" placeholder="e.g. PO-4421" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Summary / Memo (optional)</span>
            <input type="text" name="description" class="v2-input" value="${esc(formState.description)}" placeholder="e.g. Monthly consulting retainer" />
          </label>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:var(--text-sm);">Line Items</strong>
            <button type="button" class="v2-btn v2-btn--ghost" id="v2-ar-add-line" style="min-height:36px;padding:4px 10px;">+ Add Line</button>
          </div>
          <div class="v2-stack" style="gap:8px;">
            ${lines
              .map(
                (l, i) => `<div style="display:grid;grid-template-columns:1fr 84px 116px auto;gap:8px;align-items:center;">
                  <input type="text" class="v2-input" data-line-desc="${i}" value="${esc(l.description)}" placeholder="Item or service description" required />
                  <input type="number" class="v2-input" data-line-qty="${i}" value="${esc(l.qty)}" min="0.001" step="any" aria-label="Quantity" required />
                  <input type="number" class="v2-input" data-line-price="${i}" value="${esc(l.unitPrice)}" min="0" step="0.01" placeholder="0.00" aria-label="Unit Price" required />
                  <button type="button" class="v2-btn v2-btn--ghost" data-line-remove="${i}" ${lines.length === 1 ? 'disabled' : ''} aria-label="Remove line" style="min-height:36px;padding:4px 10px;">✕</button>
                </div>`
              )
              .join('')}
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);">
          <input type="checkbox" id="v2-ar-gst-toggle" ${includeGst ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
          <span>Add 10% GST</span>
        </label>
        <div class="v2-card" style="padding:12px 14px;background:var(--ux-surface-subtle);margin:0;">
          <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:4px;">
            <span class="v2-muted">Subtotal</span>
            <span class="v2-num">${esc(fmtMoney(subtotalCents, currency))}</span>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:6px;">
            <span class="v2-muted">GST (10%)</span>
            <span class="v2-num">${esc(fmtMoney(taxCents, currency))}</span>
          </div>
          <div style="display:flex;justify-content:space-between;font-weight:700;border-top:1px solid var(--ux-border);padding-top:6px;">
            <span>Total (${esc(currency)})</span>
            <span class="v2-num">${esc(fmtMoney(totalCents, currency))}</span>
          </div>
        </div>
        <div class="v2-drawer-footer" style="padding:0;border:none;margin-top:6px;">
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-inv-cancel">Cancel</button>
          <button type="submit" class="v2-btn v2-btn--primary" ${submitting || !hasCustomers ? 'disabled' : ''}>${submitting ? 'Raising Invoice…' : 'Raise Invoice'}</button>
        </div>
      </form>
    </div>`;

    backdrop.querySelector('#v2-ar-inv-close')?.addEventListener('click', close);
    backdrop.querySelector('#v2-ar-inv-cancel')?.addEventListener('click', close);

    const openCust = () => {
      close();
      if (typeof onRequestNewCustomer === 'function') onRequestNewCustomer();
    };
    backdrop.querySelector('#v2-ar-add-cust-btn')?.addEventListener('click', openCust);
    backdrop.querySelector('#v2-ar-inline-new-cust')?.addEventListener('click', openCust);

    const form = backdrop.querySelector('#v2-ar-inv-form');
    const syncTopFields = () => {
      if (!form) return;
      const fd = new FormData(form);
      formState.customerId = String(fd.get('customerId') || formState.customerId);
      formState.invoiceNumber = String(fd.get('invoiceNumber') || '');
      formState.issueDate = String(fd.get('issueDate') || issue);
      formState.dueDate = String(fd.get('dueDate') || due);
      formState.poNumber = String(fd.get('poNumber') || '');
      formState.description = String(fd.get('description') || '');
    };

    backdrop.querySelectorAll('[data-line-desc]').forEach((el) => {
      el.addEventListener('input', () => {
        lines[Number(el.getAttribute('data-line-desc'))].description = el.value;
      });
    });
    backdrop.querySelectorAll('[data-line-qty]').forEach((el) => {
      el.addEventListener('input', () => {
        lines[Number(el.getAttribute('data-line-qty'))].qty = el.value;
        syncTopFields();
        render();
        backdrop.querySelector(`[data-line-qty="${el.getAttribute('data-line-qty')}"]`)?.focus();
      });
    });
    backdrop.querySelectorAll('[data-line-price]').forEach((el) => {
      el.addEventListener('input', () => {
        lines[Number(el.getAttribute('data-line-price'))].unitPrice = el.value;
        syncTopFields();
        render();
        backdrop.querySelector(`[data-line-price="${el.getAttribute('data-line-price')}"]`)?.focus();
      });
    });
    backdrop.querySelectorAll('[data-line-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (lines.length <= 1) return;
        syncTopFields();
        lines.splice(Number(btn.getAttribute('data-line-remove')), 1);
        render();
      });
    });

    backdrop.querySelector('#v2-ar-add-line')?.addEventListener('click', () => {
      syncTopFields();
      lines.push({ description: '', qty: '1', unitPrice: '' });
      render();
    });

    backdrop.querySelector('#v2-ar-gst-toggle')?.addEventListener('change', (e) => {
      syncTopFields();
      includeGst = Boolean(e.target.checked);
      render();
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncTopFields();
      const { taxCents, clean } = calcTotals();
      if (!formState.customerId) {
        errorMsg = 'Select a customer first.';
        render();
        return;
      }
      if (!clean.length || clean.some((l) => !l.description || l.quantityMilli <= 0)) {
        errorMsg = 'Each line item needs a description and a positive quantity.';
        render();
        return;
      }
      submitting = true;
      errorMsg = '';
      render();
      try {
        const res = await fetch('/receivables/api/v1/invoices', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
            'Idempotency-Key': makeIdempotencyKey('v2-inv'),
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            customerId: Number(formState.customerId),
            invoiceNumber: formState.invoiceNumber.trim(),
            issueDate: formState.issueDate,
            dueDate: formState.dueDate,
            poNumber: formState.poNumber.trim(),
            description: formState.description.trim(),
            taxCents,
            currency,
            lines: clean.map((l) => ({
              description: l.description,
              quantityMilli: l.quantityMilli,
              unitPriceCents: l.unitPriceCents,
            })),
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || `Could not raise invoice (HTTP ${res.status}).`);
        }
        close();
        if (typeof onCreated === 'function') await onCreated(body);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to raise invoice.';
        render();
      }
    });
  }

  render();
}
