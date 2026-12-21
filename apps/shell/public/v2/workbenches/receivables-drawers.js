/**
 * Full-Page Inline Raise Invoice & New Customer Views for `/v2/#receivables`
 * (`apps/shell/public/v2/workbenches/receivables-drawers.js`)
 *
 * Renders directly in the main workspace pane (zero cramped modals):
 * - New Customer: Legal name, code, ABN/Tax ID, optional Parent Customer,
 *   Billing/Postal Address (for letters & invoices), repeatable Contacts
 *   (Name, Role, Email, Phone), payment terms & credit limit.
 * - Raise Customer Invoice: Full-width invoice composer with customer picker,
 *   multi-line items, integer-cent totals, 10% GST toggle, and Idempotency-Key.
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

export function renderNewCustomerView(root, { existingCustomers = [], onBack, onCreated } = {}) {
  if (!root) return;

  let contacts = [{ name: '', role: 'Accounts Payable', email: '', phone: '' }];
  let sameAsBilling = true;
  let submitting = false;
  let errorMsg = '';

  const formState = {
    customerCode: '',
    legalName: '',
    taxIdRef: '',
    parentCustomerId: '',
    paymentTermsDays: '30',
    creditLimitDollars: '',
    street1: '',
    street2: '',
    suburb: '',
    state: '',
    postcode: '',
    country: 'Australia',
    shipStreet1: '',
    shipSuburb: '',
    shipState: '',
    shipPostcode: '',
    shipCountry: 'Australia',
  };

  function syncForm(form) {
    if (!form) return;
    const fd = new FormData(form);
    for (const key of Object.keys(formState)) {
      if (fd.has(key)) formState[key] = String(fd.get(key) || '');
    }
  }

  function render() {
    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ar-back-btn" style="padding:4px 10px;min-height:36px;">&larr; Back to Invoices &amp; Customers</button>
        </div>
        <h1 style="margin:0;">New Customer</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Set up a customer record with billing address (for letters &amp; invoices), one or more contacts, and payment terms.</p>
      </div>
    </section>
    <form id="v2-ar-cust-form" class="v2-stack">
      ${
        errorMsg
          ? `<div class="entry-control-evidence entry-control-evidence--danger" role="alert">${esc(errorMsg)}</div>`
          : ''
      }
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Organisation Details</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Customer Code</span>
            <input type="text" name="customerCode" class="v2-input" value="${esc(formState.customerCode)}" required placeholder="e.g. ACME-01" autocomplete="off" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Legal / Trading Name</span>
            <input type="text" name="legalName" class="v2-input" value="${esc(formState.legalName)}" required placeholder="e.g. Acme Services Pty Ltd" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">ABN / Tax ID (optional)</span>
            <input type="text" name="taxIdRef" class="v2-input" value="${esc(formState.taxIdRef)}" placeholder="e.g. 12 345 678 901" />
          </label>
          ${
            existingCustomers.length
              ? `<label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">Parent Customer / Group (optional)</span>
                  <select name="parentCustomerId" class="v2-input">
                    <option value="">None (Standalone Customer)</option>
                    ${existingCustomers
                      .map(
                        (c) => `<option value="${esc(c.id)}" ${String(c.id) === formState.parentCustomerId ? 'selected' : ''}>${esc(c.legalName || c.name || c.customerCode)} (${esc(c.customerCode || c.id)})</option>`
                      )
                      .join('')}
                  </select>
                </label>`
              : ''
          }
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Payment Terms (days)</span>
            <input type="number" name="paymentTermsDays" class="v2-input" min="0" max="365" value="${esc(formState.paymentTermsDays)}" required />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Credit Limit (optional)</span>
            <input type="number" name="creditLimitDollars" class="v2-input" min="0" step="0.01" value="${esc(formState.creditLimitDollars)}" placeholder="0.00 (no limit)" />
          </label>
        </div>
      </section>

      <section class="v2-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
          <div>
            <h2 style="margin:0;">Contacts</h2>
            <p class="v2-muted" style="margin:2px 0 0;">Add one or more contact people for sending invoices, statements, and letters.</p>
          </div>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-add-contact">+ Add Another Contact</button>
        </div>
        <div class="v2-stack" style="gap:10px;">
          ${contacts
            .map(
              (ct, i) => `<div style="display:grid;grid-template-columns:1.2fr 1fr 1.3fr 1fr auto;gap:10px;align-items:end;padding:10px 12px;border:1px solid var(--ux-border);border-radius:8px;background:var(--ux-surface-subtle);">
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-xs);">Contact Name</span>
                  <input type="text" class="v2-input" data-ct-name="${i}" value="${esc(ct.name)}" placeholder="e.g. Jordan Lee" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-xs);">Role / Department</span>
                  <input type="text" class="v2-input" data-ct-role="${i}" value="${esc(ct.role)}" placeholder="Accounts Payable" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-xs);">Email Address</span>
                  <input type="email" class="v2-input" data-ct-email="${i}" value="${esc(ct.email)}" placeholder="accounts@acme.com.au" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-xs);">Phone (optional)</span>
                  <input type="tel" class="v2-input" data-ct-phone="${i}" value="${esc(ct.phone)}" placeholder="02 9000 0000" />
                </label>
                <button type="button" class="v2-btn v2-btn--ghost" data-ct-remove="${i}" ${contacts.length === 1 ? 'disabled' : ''} aria-label="Remove contact" style="min-height:40px;padding:4px 10px;">✕</button>
              </div>`
            )
            .join('')}
        </div>
      </section>

      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Billing &amp; Postal Address (for Letters &amp; Invoices)</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Street Address / PO Box</span>
            <input type="text" name="street1" class="v2-input" value="${esc(formState.street1)}" placeholder="Level 4, 100 George St" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Address Line 2 (optional)</span>
            <input type="text" name="street2" class="v2-input" value="${esc(formState.street2)}" placeholder="Suite / Building" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Suburb / City</span>
            <input type="text" name="suburb" class="v2-input" value="${esc(formState.suburb)}" placeholder="Sydney" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">State / Region</span>
            <input type="text" name="state" class="v2-input" value="${esc(formState.state)}" placeholder="NSW" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Postcode</span>
            <input type="text" name="postcode" class="v2-input" value="${esc(formState.postcode)}" placeholder="2000" />
          </label>
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Country</span>
            <input type="text" name="country" class="v2-input" value="${esc(formState.country)}" placeholder="Australia" />
          </label>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);">
          <input type="checkbox" id="v2-ar-same-addr" ${sameAsBilling ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
          <span>Shipping / Physical address is the same as Billing address</span>
        </label>
        ${
          !sameAsBilling
            ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-top:14px;padding-top:14px;border-top:1px solid var(--ux-border);">
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">Shipping Street</span>
                  <input type="text" name="shipStreet1" class="v2-input" value="${esc(formState.shipStreet1)}" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">Suburb / City</span>
                  <input type="text" name="shipSuburb" class="v2-input" value="${esc(formState.shipSuburb)}" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">State</span>
                  <input type="text" name="shipState" class="v2-input" value="${esc(formState.shipState)}" />
                </label>
                <label class="v2-stack" style="gap:4px;">
                  <span style="font-weight:600;font-size:var(--text-sm);">Postcode</span>
                  <input type="text" name="shipPostcode" class="v2-input" value="${esc(formState.shipPostcode)}" />
                </label>
              </div>`
            : ''
        }
      </section>

      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-cancel-btn">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting ? 'disabled' : ''}>${submitting ? 'Saving Customer…' : 'Save Customer'}</button>
      </div>
    </form>`;

    const form = document.getElementById('v2-ar-cust-form');
    document.getElementById('v2-ar-back-btn')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ar-cancel-btn')?.addEventListener('click', () => onBack?.());

    root.querySelectorAll('[data-ct-name]').forEach((el) => {
      el.addEventListener('input', () => { contacts[Number(el.getAttribute('data-ct-name'))].name = el.value; });
    });
    root.querySelectorAll('[data-ct-role]').forEach((el) => {
      el.addEventListener('input', () => { contacts[Number(el.getAttribute('data-ct-role'))].role = el.value; });
    });
    root.querySelectorAll('[data-ct-email]').forEach((el) => {
      el.addEventListener('input', () => { contacts[Number(el.getAttribute('data-ct-email'))].email = el.value; });
    });
    root.querySelectorAll('[data-ct-phone]').forEach((el) => {
      el.addEventListener('input', () => { contacts[Number(el.getAttribute('data-ct-phone'))].phone = el.value; });
    });
    root.querySelectorAll('[data-ct-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (contacts.length <= 1) return;
        syncForm(form);
        contacts.splice(Number(btn.getAttribute('data-ct-remove')), 1);
        render();
      });
    });

    document.getElementById('v2-ar-add-contact')?.addEventListener('click', () => {
      syncForm(form);
      contacts.push({ name: '', role: '', email: '', phone: '' });
      render();
    });

    document.getElementById('v2-ar-same-addr')?.addEventListener('change', (e) => {
      syncForm(form);
      sameAsBilling = Boolean(e.target.checked);
      render();
    });

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncForm(form);
      submitting = true;
      errorMsg = '';
      render();

      const creditDollars = Number(formState.creditLimitDollars || 0);
      const creditLimitCents =
        Number.isFinite(creditDollars) && creditDollars > 0 ? Math.round(creditDollars * 100) : 0;

      const cleanContacts = contacts
        .map((c) => ({
          name: c.name.trim(),
          role: c.role.trim(),
          email: c.email.trim(),
          phone: c.phone.trim(),
        }))
        .filter((c) => c.name || c.email || c.phone);

      const billingAddress = {
        street1: formState.street1.trim(),
        street2: formState.street2.trim(),
        suburb: formState.suburb.trim(),
        state: formState.state.trim(),
        postcode: formState.postcode.trim(),
        country: formState.country.trim() || 'Australia',
        contacts: cleanContacts,
      };
      const shippingAddress = sameAsBilling
        ? { ...billingAddress }
        : {
            street1: formState.shipStreet1.trim(),
            suburb: formState.shipSuburb.trim(),
            state: formState.shipState.trim(),
            postcode: formState.shipPostcode.trim(),
            country: formState.shipCountry.trim() || 'Australia',
          };

      try {
        const res = await fetch('/receivables/api/v1/customers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            customerCode: formState.customerCode.trim(),
            legalName: formState.legalName.trim(),
            taxIdRef: formState.taxIdRef.trim(),
            parentCustomerId: formState.parentCustomerId ? Number(formState.parentCustomerId) : null,
            paymentTermsDays: Number(formState.paymentTermsDays || 30),
            creditLimitCents,
            billingAddress,
            shippingAddress,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || `Could not create customer (HTTP ${res.status}).`);
        }
        if (typeof onCreated === 'function') await onCreated(body.customer);
      } catch (err) {
        submitting = false;
        errorMsg = err.message || 'Unable to create customer.';
        render();
      }
    });
  }

  render();
}

export function renderRaiseInvoiceView(
  root,
  {
    customers = [],
    existingInvoicesCount = 0,
    currency = 'AUD',
    onBack,
    onCreated,
    onRequestNewCustomer,
  } = {}
) {
  if (!root) return;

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
    const selectedCust = customers.find((c) => String(c.id) === formState.customerId) || null;
    const addr = selectedCust?.billingAddress || null;
    const primaryContact = Array.isArray(addr?.contacts) && addr.contacts.length ? addr.contacts[0] : null;

    root.innerHTML = `<section class="v2-wb-header">
      <div>
        <div style="margin-bottom:8px;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-ar-inv-back" style="padding:4px 10px;min-height:36px;">&larr; Back to Invoices &amp; Customers</button>
        </div>
        <h1 style="margin:0;">Raise Customer Invoice</h1>
        <p class="v2-muted" style="margin:4px 0 0;">Issue a customer invoice and post a balanced Accounts Receivable &amp; Revenue journal to Entry.Books.</p>
      </div>
    </section>
    <form id="v2-ar-inv-form" class="v2-stack">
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
      <section class="v2-card">
        <h2 style="margin:0 0 12px;">Customer &amp; Invoice Details</h2>
        <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;margin-bottom:14px;">
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">Bill To Customer</span>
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
        ${
          selectedCust && (addr?.street1 || primaryContact?.email)
            ? `<div class="entry-control-evidence" style="margin-bottom:14px;">
                ${addr?.street1 ? `<div><strong>Billing Address:</strong> ${esc([addr.street1, addr.street2, addr.suburb, addr.state, addr.postcode, addr.country].filter(Boolean).join(', '))}</div>` : ''}
                ${primaryContact ? `<div><strong>Contact:</strong> ${esc([primaryContact.name, primaryContact.email, primaryContact.phone].filter(Boolean).join(' · '))}</div>` : ''}
              </div>`
            : ''
        }
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;">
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
          <label class="v2-stack" style="gap:4px;">
            <span style="font-weight:600;font-size:var(--text-sm);">PO / Reference (optional)</span>
            <input type="text" name="poNumber" class="v2-input" value="${esc(formState.poNumber)}" placeholder="e.g. PO-4421" />
          </label>
        </div>
        <label class="v2-stack" style="gap:4px;margin-top:14px;">
          <span style="font-weight:600;font-size:var(--text-sm);">Summary / Memo (optional)</span>
          <input type="text" name="description" class="v2-input" value="${esc(formState.description)}" placeholder="e.g. Monthly consulting retainer" />
        </label>
      </section>

      <section class="v2-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <h2 style="margin:0;">Line Items</h2>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-add-line">+ Add Line</button>
        </div>
        <div class="v2-stack" style="gap:10px;margin-bottom:14px;">
          ${lines
            .map(
              (l, i) => `<div style="display:grid;grid-template-columns:1fr 100px 140px auto;gap:10px;align-items:center;">
                <input type="text" class="v2-input" data-line-desc="${i}" value="${esc(l.description)}" placeholder="Item or service description" required />
                <input type="number" class="v2-input" data-line-qty="${i}" value="${esc(l.qty)}" min="0.001" step="any" aria-label="Quantity" required />
                <input type="number" class="v2-input" data-line-price="${i}" value="${esc(l.unitPrice)}" min="0" step="0.01" placeholder="0.00" aria-label="Unit Price" required />
                <button type="button" class="v2-btn v2-btn--ghost" data-line-remove="${i}" ${lines.length === 1 ? 'disabled' : ''} aria-label="Remove line" style="min-height:40px;padding:4px 10px;">✕</button>
              </div>`
            )
            .join('')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--ux-border);">
          <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:var(--text-sm);">
            <input type="checkbox" id="v2-ar-gst-toggle" ${includeGst ? 'checked' : ''} style="min-width:18px;min-height:18px;" />
            <span>Add 10% GST</span>
          </label>
          <div style="min-width:260px;">
            <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:4px;">
              <span class="v2-muted">Subtotal</span>
              <span class="v2-num">${esc(fmtMoney(subtotalCents, currency))}</span>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:var(--text-sm);margin-bottom:6px;">
              <span class="v2-muted">GST (10%)</span>
              <span class="v2-num">${esc(fmtMoney(taxCents, currency))}</span>
            </div>
            <div style="display:flex;justify-content:space-between;font-weight:700;font-size:var(--text-lg);border-top:1px solid var(--ux-border);padding-top:6px;">
              <span>Total (${esc(currency)})</span>
              <span class="v2-num">${esc(fmtMoney(totalCents, currency))}</span>
            </div>
          </div>
        </div>
      </section>

      <div class="v2-wb-actions" style="justify-content:flex-end;">
        <button type="button" class="v2-btn v2-btn--secondary" id="v2-ar-inv-cancel">Cancel</button>
        <button type="submit" class="v2-btn v2-btn--primary" ${submitting || !hasCustomers ? 'disabled' : ''}>${submitting ? 'Raising Invoice…' : 'Raise Invoice'}</button>
      </div>
    </form>`;

    const form = document.getElementById('v2-ar-inv-form');
    document.getElementById('v2-ar-inv-back')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ar-inv-cancel')?.addEventListener('click', () => onBack?.());
    document.getElementById('v2-ar-add-cust-btn')?.addEventListener('click', () => onRequestNewCustomer?.());
    document.getElementById('v2-ar-inline-new-cust')?.addEventListener('click', () => onRequestNewCustomer?.());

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

    form?.querySelector('select[name="customerId"]')?.addEventListener('change', () => {
      syncTopFields();
      render();
    });

    root.querySelectorAll('[data-line-desc]').forEach((el) => {
      el.addEventListener('input', () => { lines[Number(el.getAttribute('data-line-desc'))].description = el.value; });
    });
    root.querySelectorAll('[data-line-qty]').forEach((el) => {
      el.addEventListener('input', () => {
        lines[Number(el.getAttribute('data-line-qty'))].qty = el.value;
        syncTopFields();
        render();
        root.querySelector(`[data-line-qty="${el.getAttribute('data-line-qty')}"]`)?.focus();
      });
    });
    root.querySelectorAll('[data-line-price]').forEach((el) => {
      el.addEventListener('input', () => {
        lines[Number(el.getAttribute('data-line-price'))].unitPrice = el.value;
        syncTopFields();
        render();
        root.querySelector(`[data-line-price="${el.getAttribute('data-line-price')}"]`)?.focus();
      });
    });
    root.querySelectorAll('[data-line-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (lines.length <= 1) return;
        syncTopFields();
        lines.splice(Number(btn.getAttribute('data-line-remove')), 1);
        render();
      });
    });

    document.getElementById('v2-ar-add-line')?.addEventListener('click', () => {
      syncTopFields();
      lines.push({ description: '', qty: '1', unitPrice: '' });
      render();
    });

    document.getElementById('v2-ar-gst-toggle')?.addEventListener('change', (e) => {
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
