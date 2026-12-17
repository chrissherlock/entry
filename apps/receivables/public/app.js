const API = '/receivables/api/v1';
const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const $ = (id) => document.getElementById(id);

function showMessage(message, isError = false) {
  const node = $('message');
  node.textContent = message;
  node.classList.toggle('error', isError);
}

function cents(value) {
  return money.format(Number(value || 0) / 100);
}

async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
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

function renderInvoices(invoices) {
  $('invoiceCount').textContent = invoices.length;
  const pending = invoices.filter((invoice) => invoice.postingStatus !== 'POSTED').length;
  $('pendingCount').textContent = pending;
  const openBalance = invoices.filter((invoice) => ['OPEN', 'PARTIAL'].includes(invoice.status))
    .reduce((sum, invoice) => sum + Number(invoice.balanceCents || 0), 0);
  $('openBalance').textContent = cents(openBalance);
  $('invoicesTable').innerHTML = invoices.length ? invoices.map((invoice) => `
    <tr>
      <td>${escapeHtml(invoice.invoiceNumber)}</td>
      <td>${escapeHtml(invoice.customerName)}</td>
      <td>${escapeHtml(invoice.issueDate)}</td>
      <td>${escapeHtml(invoice.dueDate)}</td>
      <td>${cents(invoice.totalCents)}</td>
      <td>${cents(invoice.balanceCents)}</td>
      <td><span class="status ${invoice.status === 'OPEN' ? 'open' : 'pending'}">${escapeHtml(invoice.status)}</span></td>
      <td>${escapeHtml(invoice.postingStatus)}</td>
    </tr>`).join('') : '<tr><td class="empty" colspan="8">No invoices have been created.</td></tr>';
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
    showMessage('Receivables data refreshed. New invoices remain pending until Books accepts their ledger event.');
  } catch (error) {
    showMessage(error.message, true);
  }
}

function toggleForm(formId) {
  $(formId).classList.toggle('hidden');
}

$('refreshButton').addEventListener('click', refresh);
$('toggleCustomerForm').addEventListener('click', () => toggleForm('customerForm'));
$('toggleInvoiceForm').addEventListener('click', () => toggleForm('invoiceForm'));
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
  const payload = {
    customerId: Number(form.get('customerId')),
    invoiceNumber: form.get('invoiceNumber'),
    issueDate: form.get('issueDate'),
    dueDate: form.get('dueDate') || null,
    taxCents: Number(form.get('taxCents')),
    lines: [{
      description: form.get('lineDescription'),
      quantityMilli: Number(form.get('quantityMilli')),
      unitPriceCents: Number(form.get('unitPriceCents')),
    }],
  };
  try {
    const result = await request('/invoices', { method: 'POST', body: JSON.stringify(payload) });
    event.currentTarget.reset();
    event.currentTarget.classList.add('hidden');
    showMessage(`Invoice ${result.invoice.invoiceNumber} created and queued for Books posting.`);
    await refresh();
  } catch (error) { showMessage(error.message, true); }
});

$('invoiceForm').elements.issueDate.value = new Date().toISOString().slice(0, 10);
refresh();
