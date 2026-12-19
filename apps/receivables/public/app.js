const API = '/receivables/api/v1';
const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const $ = (id) => document.getElementById(id);
let taxCodes = [];
let taxCodesLoading = false;
let taxConfigRequestId = 0;
let creditMemoSource = null;
let creditMemoSubmitting = false;
const pendingIdempotencyKeys = new Map();
const IDEMPOTENCY_STORAGE_PREFIX = 'entry:receivables:idempotency:';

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
  const method = String(options.method || 'GET').toUpperCase();
  const headers = {
    ...(options.body ? { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' } : {}),
    ...(options.headers || {}),
  };
  let pendingKey = null;
  let fingerprint = null;
  if (method === 'POST' && !headers['Idempotency-Key'] && !headers['idempotency-key']) {
    // Hash the payload so browser storage contains no invoice/receipt content.
    // Keep the operation key across reloads and failed acknowledgements.
    const source = method + ':' + url + ':' + String(options.body || '');
    if (globalThis.crypto?.subtle && globalThis.TextEncoder) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
      fingerprint = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    } else {
      fingerprint = source;
    }
    pendingKey = pendingIdempotencyKeys.get(fingerprint);
    if (!pendingKey) {
      try {
        pendingKey = localStorage.getItem(IDEMPOTENCY_STORAGE_PREFIX + fingerprint);
      } catch { /* use the in-memory retry cache when storage is unavailable */ }
    }
    if (!pendingKey) {
      pendingKey = globalThis.crypto?.randomUUID?.() ||
        ('ar-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
      pendingIdempotencyKeys.set(fingerprint, pendingKey);
      try {
        if (fingerprint !== source) localStorage.setItem(IDEMPOTENCY_STORAGE_PREFIX + fingerprint, pendingKey);
      } catch { /* browser storage may be disabled or quota-limited */ }
    } else {
      pendingIdempotencyKeys.set(fingerprint, pendingKey);
    }
    headers['Idempotency-Key'] = pendingKey;
  }
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers,
  });
  const body = await response.json().catch(() => ({}));
  if (response.ok && pendingKey && fingerprint) {
    if (pendingIdempotencyKeys.get(fingerprint) === pendingKey) pendingIdempotencyKeys.delete(fingerprint);
    try { localStorage.removeItem(IDEMPOTENCY_STORAGE_PREFIX + fingerprint); }
    catch { /* best-effort cleanup; successful replay remains safe if retained */ }
  }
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
  $('issueInvoiceButton').disabled = Boolean(draft.error) || taxCodes.length === 0 || taxCodesLoading;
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

function creditMemoMoney(value) {
  const currency = creditMemoSource?.invoice?.currency || 'AUD';
  try { return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(Number(value || 0) / 100); }
  catch { return cents(value); }
}

async function openCreditMemo(invoiceId) {
  creditMemoSource = null;
  $('creditMemoComposer').classList.remove('hidden');
  $('creditMemoSourceSummary').textContent = 'Loading original invoice and creditable line balances…';
  $('creditMemoForm').classList.add('hidden');
  $('creditMemoReview').classList.add('hidden');
  $('creditMemoStatus').textContent = '';
  try {
    const result = await request('/invoices/' + encodeURIComponent(invoiceId) + '/credit-memo-source');
    creditMemoSource = result.source;
    renderCreditMemoSource();
    $('creditMemoComposer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    $('creditMemoSourceSummary').textContent = error.message;
    showMessage('Could not load the original invoice for credit: ' + error.message, true);
  }
}

function renderCreditMemoSource() {
  const source = creditMemoSource;
  const invoice = source.invoice;
  $('creditMemoSourceSummary').innerHTML =
    '<div class="credit-source-grid">' +
      '<div><span>Original invoice</span><strong>' + escapeHtml(invoice.invoiceNumber) + '</strong></div>' +
      '<div><span>Customer</span><strong>' + escapeHtml(invoice.customerName) + '</strong></div>' +
      '<div><span>Invoice date</span><strong>' + escapeHtml(invoice.issueDate) + '</strong></div>' +
      '<div><span>Currency</span><strong>' + escapeHtml(invoice.currency) + '</strong></div>' +
      '<div><span>Invoice total</span><strong>' + creditMemoMoney(invoice.totalCents) + '</strong></div>' +
      '<div><span>Current balance</span><strong>' + creditMemoMoney(invoice.balanceCents) + '</strong></div>' +
      '<div><span>Posting</span><strong>' + escapeHtml(invoice.postingStatus) + '</strong></div>' +
      '<div><span>Invoice status</span><strong>' + escapeHtml(invoice.status) + '</strong></div>' +
      '<div><span>Available to credit</span><strong>' + creditMemoMoney(source.availableToCreditCents) + '</strong></div>' +
    '</div>' +
    (source.eligible ? '' : '<p class="credit-unavailable" role="alert">' + escapeHtml(source.unavailableReason) + '</p>');
  $('creditMemoLines').innerHTML = source.lines.length ? source.lines.map((line) => {
    const code = taxCodes.find((item) => item.code === line.taxCode);
    const taxLabel = code
      ? escapeHtml(code.code + ' — ' + code.name + ' (' + (Number(code.rateBps) / 100).toFixed(2) + '%)')
      : escapeHtml(line.taxCode) + ' — not available in current Books tax configuration';
    return '<tr data-credit-line data-source-line-id="' + Number(line.id) + '">' +
      '<td>' + Number(line.lineNumber) + '</td><td>' + escapeHtml(line.description) + '</td>' +
      '<td>' + creditMemoMoney(line.lineTotalCents) + '</td><td>' + taxLabel + '</td>' +
      '<td>' + creditMemoMoney(line.creditedCents) + '</td><td>' + creditMemoMoney(line.remainingCents) + '</td>' +
      '<td><label class="credit-amount-label">Credit amount (cents)' +
      '<input data-credit-amount type="number" min="0" max="' + Number(line.remainingCents) + '" step="1" value="0" ' +
      (source.eligible && line.remainingCents > 0 && !line.pendingCredit ? '' : 'disabled') + '></label>' +
      (line.pendingCredit ? '<small>Another credit for this line is awaiting Books posting.</small>' : '') + '</td></tr>';
  }).join('') : '<tr><td colspan="7" class="empty">No persisted invoice lines are available.</td></tr>';
  $('creditMemoForm').classList.toggle('hidden', !source.eligible);
  $('creditMemoReview').classList.add('hidden');
  $('creditMemoForm').elements.memoDate.min = invoice.issueDate;
  const today = new Date().toISOString().slice(0, 10);
  $('creditMemoForm').elements.memoDate.value = today < invoice.issueDate ? invoice.issueDate : today;
  $('creditMemoForm').elements.creditMemoNumber.value = '';
  $('creditMemoForm').elements.reason.value = '';
  $('creditMemoForm').elements.creditMemoNumber.disabled = !source.eligible;
  $('creditMemoForm').elements.memoDate.disabled = !source.eligible;
  $('creditMemoForm').elements.reason.disabled = !source.eligible;
  updateCreditMemoTotals();
}

function readCreditMemoDraft() {
  if (!creditMemoSource?.eligible) return { error: creditMemoSource?.unavailableReason || 'Select an eligible posted invoice.' };
  const rows = [...$('creditMemoLines').querySelectorAll('[data-credit-line]')];
  const lines = [];
  const rates = new Set();
  let subtotalCents = 0;
  let taxCents = 0;
  for (const row of rows) {
    const amount = Number(row.querySelector('[data-credit-amount]').value || 0);
    if (!Number.isSafeInteger(amount) || amount < 0) return { error: 'Credit allocations must be positive integer cents.' };
    if (amount === 0) continue;
    const sourceLineId = Number(row.dataset.sourceLineId);
    const sourceLine = creditMemoSource.lines.find((line) => Number(line.id) === sourceLineId);
    if (!sourceLine || amount > Number(sourceLine.remainingCents)) return { error: 'A credit allocation exceeds the remaining amount on its original invoice line.' };
    // Credit memos inherit the original Books allocation; current tax-code state is irrelevant.
    rates.add(Number(sourceLine.taxRateBps || 0));
    const originalNetCents = Number(sourceLine.lineTotalCents);
    const originalTaxCents = Number(sourceLine.taxAmountCents);
    const previouslyCreditedCents = Number(sourceLine.creditedCents || 0);
    const previouslyCreditedTaxCents = Number(sourceLine.creditedTaxCents || 0);
    if (!Number.isSafeInteger(originalNetCents) || originalNetCents <= 0 || !Number.isSafeInteger(originalTaxCents) || originalTaxCents < 0) {
      return { error: 'The original Books invoice-line tax allocation is incomplete.' };
    }
    const cumulativeNetCents = previouslyCreditedCents + amount;
    const cumulativeTaxCents = Number((BigInt(originalTaxCents) * BigInt(cumulativeNetCents) * 2n + BigInt(originalNetCents)) / (2n * BigInt(originalNetCents)));
    const taxDeltaCents = cumulativeTaxCents - previouslyCreditedTaxCents;
    if (!Number.isSafeInteger(taxDeltaCents) || taxDeltaCents < 0 || cumulativeTaxCents > originalTaxCents) {
      return { error: 'The cumulative source-line tax reversal is inconsistent with the original invoice.' };
    }
    subtotalCents += amount;
    taxCents += taxDeltaCents;
    lines.push({ originalLineId: sourceLineId, amountCents: amount, taxCode: sourceLine.taxCode, taxAmountCents: taxDeltaCents });
  }
  if (!lines.length || subtotalCents <= 0) return { error: 'Enter a positive credit amount for at least one original invoice line.' };
  if (!Number.isSafeInteger(subtotalCents) || !Number.isSafeInteger(taxCents)) return { error: 'Credit memo totals exceed the supported integer-cent range.' };
  const positiveRates = [...rates].filter((rate) => rate > 0);
  if (positiveRates.length > 1) return { error: 'The original invoice contains multiple positive tax rates. This credit cannot be previewed safely; contact an administrator.' };
  const totalCents = subtotalCents + taxCents;
  if (!Number.isSafeInteger(totalCents) || totalCents > Number(creditMemoSource.availableToCreditCents)) {
    return { error: 'Credit memo total exceeds the available invoice balance after pending applications, credit memos and write-offs.' };
  }
  const form = $('creditMemoForm');
  const memoNumber = form.elements.creditMemoNumber.value.trim();
  const memoDate = form.elements.memoDate.value;
  const reason = form.elements.reason.value.trim();
  if (!memoNumber || !memoDate || !reason) return { error: 'Enter a credit-memo number, date and reason before reviewing.' };
  if (memoDate < creditMemoSource.invoice.issueDate) return { error: 'Credit memo date cannot be earlier than the original invoice date.' };
  return { lines, subtotalCents, taxCents, totalCents, memoNumber, memoDate, reason };
}
function updateCreditMemoTotals() {
  if (!creditMemoSource?.eligible) return;
  const draft = readCreditMemoDraft();
  $('creditMemoSubtotal').textContent = draft.error ? '—' : creditMemoMoney(draft.subtotalCents);
  $('creditMemoTax').textContent = draft.error ? '—' : creditMemoMoney(draft.taxCents);
  $('creditMemoTotal').textContent = draft.error ? '—' : creditMemoMoney(draft.totalCents);
  $('creditMemoWarning').textContent = draft.error || 'Tax classifications are inherited from the original persisted invoice lines. Books performs final validation.';
  $('reviewCreditMemoButton').disabled = Boolean(draft.error) || creditMemoSubmitting;
}

function reviewCreditMemo() {
  const draft = readCreditMemoDraft();
  if (draft.error) {
    $('creditMemoWarning').textContent = draft.error;
    showMessage(draft.error, true);
    return;
  }
  const selected = draft.lines.map((allocation) => {
    const original = creditMemoSource.lines.find((line) => Number(line.id) === allocation.originalLineId);
    return '<tr><td>' + escapeHtml(original.description) + '</td><td>' + escapeHtml(original.taxCode) +
      '</td><td>' + creditMemoMoney(allocation.amountCents) + '</td></tr>';
  }).join('');
  $('creditMemoReviewSummary').innerHTML =
    '<p><strong>Credit memo:</strong> ' + escapeHtml(draft.memoNumber) + ' · ' + escapeHtml(draft.memoDate) + '</p>' +
    '<p><strong>Customer:</strong> ' + escapeHtml(creditMemoSource.invoice.customerName) +
    ' · <strong>Original invoice:</strong> ' + escapeHtml(creditMemoSource.invoice.invoiceNumber) + '</p>' +
    '<p><strong>Reason:</strong> ' + escapeHtml(draft.reason) + '</p>' +
    '<div class="table-wrap"><table><thead><tr><th>Original line</th><th>Inherited tax code</th><th>Credit</th></tr></thead><tbody>' +
    selected + '</tbody></table></div>' +
    '<div class="invoice-totals"><span>Subtotal <strong>' + creditMemoMoney(draft.subtotalCents) +
    '</strong></span><span>Tax <strong>' + creditMemoMoney(draft.taxCents) +
    '</strong></span><span>Total <strong>' + creditMemoMoney(draft.totalCents) + '</strong></span></div>';
  $('creditMemoForm').classList.add('hidden');
  $('creditMemoReview').classList.remove('hidden');
  $('submitCreditMemoButton').disabled = false;
}

function editCreditMemo() {
  $('creditMemoReview').classList.add('hidden');
  $('creditMemoForm').classList.remove('hidden');
  updateCreditMemoTotals();
}

async function submitCreditMemo() {
  if (creditMemoSubmitting || !creditMemoSource?.eligible) return;
  const draft = readCreditMemoDraft();
  if (draft.error) {
    showMessage(draft.error, true);
    editCreditMemo();
    return;
  }
  creditMemoSubmitting = true;
  $('submitCreditMemoButton').disabled = true;
  $('creditMemoStatus').textContent = 'Submitting credit memo…';
  try {
    const result = await request('/invoices/' + encodeURIComponent(creditMemoSource.invoice.id) + '/credit-memos', {
      method: 'POST',
      body: JSON.stringify({
        creditMemoNumber: draft.memoNumber, memoDate: draft.memoDate, reason: draft.reason,
        subtotalCents: draft.subtotalCents, taxCents: draft.taxCents,
        lines: draft.lines.map((line) => ({ originalLineId: line.originalLineId, amountCents: line.amountCents })),
      }),
    });
    const memo = result.creditMemo || {};
    $('creditMemoStatus').textContent = 'Credit memo ' + (memo.invoiceNumber || draft.memoNumber) +
      ' submitted. Approval: ' + (memo.approvalStatus || result.approvalStatus || 'PENDING_APPROVAL') +
      '; Books posting: ' + (memo.postingStatus || 'PENDING') + '.';
    $('creditMemoForm').classList.add('hidden');
    $('creditMemoReview').classList.add('hidden');
    showMessage($('creditMemoStatus').textContent);
    await refresh();
  } catch (error) {
    try {
      const latest = await request('/invoices?invoiceNumber=' + encodeURIComponent(draft.memoNumber) + '&limit=5');
      const existing = (latest.invoices || []).find((memo) =>
        memo.invoiceType === 'CREDIT_MEMO' &&
        Number(memo.relatedInvoiceId) === Number(creditMemoSource.invoice.id) &&
        String(memo.invoiceNumber).toUpperCase() === draft.memoNumber.toUpperCase()
      );
      if (existing) {
        $('creditMemoStatus').textContent = 'Credit memo ' + existing.invoiceNumber +
          ' was already submitted. Approval: ' + (existing.approvalStatus || 'PENDING_APPROVAL') +
          '; Books posting: ' + existing.postingStatus + '.';
        $('creditMemoForm').classList.add('hidden');
        $('creditMemoReview').classList.add('hidden');
        showMessage($('creditMemoStatus').textContent);
        await refresh();
        return;
      }
    } catch { /* retain the original submission error and entered draft */ }
    $('creditMemoStatus').textContent = error.message;
    showMessage('Credit memo was not confirmed: ' + error.message + '. Your entries have been retained; refresh before retrying.', true);
  } finally {
    creditMemoSubmitting = false;
    $('submitCreditMemoButton').disabled = false;
    updateCreditMemoTotals();
  }
}

function closeCreditMemoComposer() {
  creditMemoSource = null;
  $('creditMemoComposer').classList.add('hidden');
  $('creditMemoForm').reset();
  $('creditMemoReview').classList.add('hidden');
  $('creditMemoStatus').textContent = '';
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
    await loadTaxCodesForDate($('invoiceForm').elements.issueDate.value);
    if (taxCodes.length) showMessage('Receivables data refreshed. New invoices remain pending until Books accepts their ledger event.');
  } catch (error) {
    showMessage(error.message, true);
  }
}

async function loadTaxCodesForDate(effectiveDate) {
  const requestId = ++taxConfigRequestId;
  taxCodesLoading = true;
  $('issueInvoiceButton').disabled = true;
  try {
    const query = effectiveDate ? '?effectiveDate=' + encodeURIComponent(effectiveDate) : '';
    const result = await requestBooks('/tax/config' + query);
    if (requestId !== taxConfigRequestId) return;
    renderTaxCodes(result.taxConfig?.codes || []);
  } catch (error) {
    if (requestId !== taxConfigRequestId) return;
    taxCodes = [];
    $('invoiceTaxWarning').textContent = 'Books tax configuration is unavailable for this invoice date. You cannot issue the invoice until the effective tax codes can be loaded.';
    $('issueInvoiceButton').disabled = true;
    showMessage(`Books tax configuration could not be loaded for ${effectiveDate || 'today'}: ${error.message}`, true);
  } finally {
    if (requestId === taxConfigRequestId) {
      taxCodesLoading = false;
      updateInvoiceTotals();
    }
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
$('invoiceForm').elements.issueDate.addEventListener('change', () => {
  void loadTaxCodesForDate($('invoiceForm').elements.issueDate.value);
});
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
