const API = '/receivables/api/v1';
const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const $ = (id) => document.getElementById(id);
let taxCodes = [];
let creditMemoSource = null;
let creditMemoSubmitting = false;

function showMessage(message, isError = false) {
  const node = $('message');
  node.textContent = message;
  node.classList.toggle('error', isError);
}

function cents(value) {
  return money.format(Number(value || 0) / 100);
}

async function request(path, options = {}) {
  return requestAt(`${API}${path}`, options);
}

async function requestBooks(path, options = {}) {
  return requestAt(`/api/v1${path}`, options);
}

async function requestAt(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = body.code;
    throw error;
  }
  return body;
}

function renderCustomers(customers) {
  $('customerCount').textContent = customers.length;
  $('customersTable').innerHTML = customers.length ? customers.map((customer) => `
    <tr>
      <td>${escapeHtml(customer.customerCode)}</td>
      <td>${escapeHtml(customer.legalName)}</td>
      <td>Net ${Number(customer.paymentTermsDays)} days</td>
      <td>${cents(customer.creditLimitCents)}</td>
      <td>${escapeHtml(customer.riskClass)}</td>
      <td>${Number(customer.creditHoldFlag) ? '<span class="status pending">On hold</span>' : '<span class="status open">Clear</span>'}</td>
    </tr>`).join('') : '<tr><td class="empty" colspan="6">No customers have been created.</td></tr>';
  $('invoiceCustomer').innerHTML = '<option value="">Select customer</option>' + customers.map((c) =>
    `<option value="${Number(c.id)}">${escapeHtml(c.customerCode)} — ${escapeHtml(c.legalName)}</option>`).join('');
}

function renderTaxCodes(codes) {
  taxCodes = (Array.isArray(codes) ? codes : []).filter((code) =>
    code.isActive && ['both', 'sales'].includes(String(code.appliesTo || '').toLowerCase())
  );
  const defaultCode = taxCodes.find((code) => code.isDefaultSales) ||
    taxCodes.find((code) => code.code === 'GST') || taxCodes[0] || null;
  $('invoiceLines').querySelectorAll('[data-line-field="taxCode"]').forEach((select) => {
    const previous = select.value;
    select.innerHTML = '<option value="">Select tax code</option>' + taxCodes.map((code) =>
      `<option value="${escapeHtml(code.code)}">${escapeHtml(code.code)} — ${escapeHtml(code.name)} (${(Number(code.rateBps) / 100).toFixed(2)}%)</option>`
    ).join('');
    select.value = taxCodes.some((code) => code.code === previous) ? previous : (defaultCode?.code || '');
  });
  $('invoiceTaxWarning').textContent = taxCodes.length
    ? ''
    : 'No active sales tax codes are configured in Books. Configure tax codes before issuing invoices.';
  $('issueInvoiceButton').disabled = taxCodes.length === 0;
  updateInvoiceTotals();
}

function addInvoiceLine() {
  const row = document.createElement('div');
  row.className = 'invoice-line-row';
  row.dataset.invoiceLine = 'true';
  row.innerHTML = `
    <label>Description<input data-line-field="description" required maxlength="500"></label>
    <label>Quantity (thousandths)<input data-line-field="quantityMilli" type="number" min="1" step="1" value="1000" required></label>
    <label>Unit price (cents)<input data-line-field="unitPriceCents" type="number" min="0" step="1" required></label>
    <label>Tax code<select data-line-field="taxCode" required><option value="">Select tax code</option></select></label>
    <button type="button" class="secondary remove-invoice-line" data-remove-line>Remove</button>`;
  $('invoiceLines').append(row);
  renderTaxCodes(taxCodes);
  updateInvoiceTotals();
}

function readInvoiceLines() {
  const rows = [...$('invoiceLines').querySelectorAll('[data-invoice-line]')];
  const lines = rows.map((row) => {
    const value = (field) => row.querySelector(`[data-line-field="${field}"]`).value;
    const quantityMilli = Number(value('quantityMilli'));
    const unitPriceCents = Number(value('unitPriceCents'));
    const taxCode = taxCodes.find((code) => code.code === value('taxCode'));
    const lineTotalCents = Number.isSafeInteger(quantityMilli) && quantityMilli > 0 &&
      Number.isSafeInteger(unitPriceCents) && unitPriceCents >= 0
      ? Number((BigInt(quantityMilli) * BigInt(unitPriceCents) + 500n) / 1000n)
      : Number.NaN;
    return {
      description: value('description').trim(),
      quantityMilli,
      unitPriceCents,
      taxCode: taxCode?.code || '',
      rateBps: Number(taxCode?.rateBps || 0),
      lineTotalCents,
    };
  });
  if (lines.some((line) => !line.description || !Number.isSafeInteger(line.quantityMilli) ||
      line.quantityMilli <= 0 || !Number.isSafeInteger(line.unitPriceCents) ||
      line.unitPriceCents < 0 || !line.taxCode || !Number.isSafeInteger(line.lineTotalCents))) {
    return { error: 'Complete every invoice line and select a tax code.' };
  }
  const rates = [...new Set(lines.map((line) => line.rateBps).filter((rate) => rate > 0))];
  if (rates.length > 1) return { error: 'This invoice contains different positive tax rates. Use one positive tax rate per invoice; zero-rate classifications can still be mixed with it.' };
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
  const taxableSubtotalCents = lines.reduce((sum, line) => sum + (line.rateBps > 0 ? line.lineTotalCents : 0), 0);
  if (!Number.isSafeInteger(subtotalCents) || !Number.isSafeInteger(taxableSubtotalCents)) {
    return { error: 'Invoice totals exceed the supported integer-cent range.' };
  }
  const taxCents = Number((BigInt(taxableSubtotalCents) * BigInt(rates[0] || 0) * 2n + 10000n) / 20000n);
  if (!Number.isSafeInteger(taxCents) || !Number.isSafeInteger(subtotalCents + taxCents)) {
    return { error: 'Invoice totals exceed the supported integer-cent range.' };
  }
  return { lines: lines.map(({ description, quantityMilli, unitPriceCents, taxCode }) =>
    ({ description, quantityMilli, unitPriceCents, taxCode })), subtotalCents, taxableSubtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

function updateInvoiceTotals() {
  const draft = readInvoiceLines();
  $('invoiceSubtotal').textContent = draft.error ? '—' : cents(draft.subtotalCents);
  $('invoiceTax').textContent = draft.error ? '—' : cents(draft.taxCents);
  $('invoiceTotal').textContent = draft.error ? '—' : cents(draft.totalCents);
  $('invoiceTaxWarning').textContent = draft.error || (taxCodes.length ? '' : 'No active sales tax codes are configured in Books.');
  const rows = $('invoiceLines').querySelectorAll('[data-invoice-line]');
  rows.forEach((row) => {
    const remove = row.querySelector('[data-remove-line]');
    remove.disabled = rows.length <= 1;
  });
  $('issueInvoiceButton').disabled = Boolean(draft.error) || taxCodes.length === 0;
}

function renderInvoices(invoices) {
  $('invoiceCount').textContent = invoices.length;
  const pending = invoices.filter((invoice) => invoice.postingStatus !== 'POSTED').length;
  $('pendingCount').textContent = pending;
  const openBalance = invoices.filter((invoice) => invoice.invoiceType === 'INVOICE' && ['OPEN', 'PARTIAL'].includes(invoice.status))
    .reduce((sum, invoice) => sum + Number(invoice.balanceCents || 0), 0);
  $('openBalance').textContent = cents(openBalance);
  $('invoicesTable').innerHTML = invoices.length ? invoices.map((invoice) => {
    const action = invoice.invoiceType === 'INVOICE'
      ? '<button type="button" class="secondary credit-memo-action" data-credit-memo="' + Number(invoice.id) + '">Create credit memo</button>'
      : '—';
    return '<tr>' +
      '<td>' + escapeHtml(invoice.invoiceNumber) + '</td>' +
      '<td>' + escapeHtml(invoice.customerName) + '</td>' +
      '<td>' + escapeHtml(invoice.issueDate) + '</td>' +
      '<td>' + escapeHtml(invoice.dueDate) + '</td>' +
      '<td>' + cents(invoice.totalCents) + '</td>' +
      '<td>' + cents(invoice.balanceCents) + '</td>' +
      '<td><span class="status ' + (invoice.status === 'OPEN' ? 'open' : 'pending') + '">' + escapeHtml(invoice.status) + '</span></td>' +
      '<td>' + escapeHtml(invoice.approvalStatus || '—') + '</td>' +
      '<td>' + escapeHtml(invoice.postingStatus) + '</td>' +
      '<td>' + action + '</td>' +
    '</tr>';
  }).join('') : '<tr><td class="empty" colspan="10">No invoices have been created.</td></tr>';
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

async function refresh() {
  showMessage('Refreshing customer and invoice data…');
  try {
    const [customerResult, invoiceResult] = await Promise.all([
      request('/customers'),
      request('/invoices'),
    ]);
    renderCustomers(customerResult.customers || []);
    renderInvoices(invoiceResult.invoices || []);
    try {
      const taxResult = await requestBooks('/tax/config');
      renderTaxCodes(taxResult.taxConfig?.codes || []);
      showMessage('Receivables data refreshed. New invoices remain pending until Books accepts their ledger event.');
    } catch (taxError) {
      taxCodes = [];
      $('invoiceTaxWarning').textContent = 'Books tax configuration is unavailable. You can review Receivables data, but cannot issue invoices until active sales tax codes can be loaded.';
      $('issueInvoiceButton').disabled = true;
      showMessage(`Receivables data loaded, but Books tax codes could not be retrieved: ${taxError.message}`, true);
    }
  } catch (error) {
    showMessage(error.message, true);
  }
}

function toggleForm(formId) {
  $(formId).classList.toggle('hidden');
}

$('refreshButton').addEventListener('click', refresh);

$('invoicesTable').addEventListener('click', (event) => {
  const button = event.target.closest('[data-credit-memo]');
  if (button) openCreditMemo(button.dataset.creditMemo);
});
$('creditMemoLines').addEventListener('input', updateCreditMemoTotals);
$('creditMemoForm').addEventListener('input', updateCreditMemoTotals);
$('reviewCreditMemoButton').addEventListener('click', reviewCreditMemo);
$('editCreditMemoButton').addEventListener('click', editCreditMemo);
$('submitCreditMemoButton').addEventListener('click', submitCreditMemo);
$('cancelCreditMemoButton').addEventListener('click', closeCreditMemoComposer);

$('toggleCustomerForm').addEventListener('click', () => toggleForm('customerForm'));
$('toggleInvoiceForm').addEventListener('click', () => toggleForm('invoiceForm'));
$('addInvoiceLine').addEventListener('click', addInvoiceLine);
$('invoiceLines').addEventListener('input', updateInvoiceTotals);
$('invoiceLines').addEventListener('change', updateInvoiceTotals);
$('invoiceLines').addEventListener('click', (event) => {
  if (!event.target.closest('[data-remove-line]')) return;
  const rows = $('invoiceLines').querySelectorAll('[data-invoice-line]');
  if (rows.length <= 1) return;
  event.target.closest('[data-invoice-line]').remove();
  updateInvoiceTotals();
});
document.querySelectorAll('[data-cancel]').forEach((button) => {
  button.addEventListener('click', () => $(button.dataset.cancel).classList.add('hidden'));
});

$('customerForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = Object.fromEntries(form.entries());
  for (const key of ['paymentTermsDays', 'creditLimitCents']) payload[key] = Number(payload[key]);
  if (payload.creditReviewDueDate === '') delete payload.creditReviewDueDate;
  try {
    await request('/customers', { method: 'POST', body: JSON.stringify(payload) });
    event.currentTarget.reset();
    event.currentTarget.classList.add('hidden');
    showMessage('Customer created.');
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});

$('invoiceForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const draft = readInvoiceLines();
  if (draft.error) { showMessage(draft.error, true); return; }
  const payload = {
    customerId: Number(form.get('customerId')),
    invoiceNumber: form.get('invoiceNumber'),
    issueDate: form.get('issueDate'),
    dueDate: form.get('dueDate') || null,
    taxCents: draft.taxCents,
    lines: draft.lines,
  };
  try {
    const result = await request('/invoices', { method: 'POST', body: JSON.stringify(payload) });
    event.currentTarget.reset();
    $('invoiceLines').innerHTML = '';
    addInvoiceLine();
    event.currentTarget.classList.add('hidden');
    $('invoiceForm').elements.issueDate.value = new Date().toISOString().slice(0, 10);
    showMessage(`Invoice ${result.invoice.invoiceNumber} created and queued for Books posting.`);
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});

$('invoiceForm').elements.issueDate.value = new Date().toISOString().slice(0, 10);
addInvoiceLine();
refresh();
