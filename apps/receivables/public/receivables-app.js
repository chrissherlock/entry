(() => {
  const $ = (id) => document.getElementById(id);
  const status = $('status');
  const money = (cents) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'AUD' }).format(Number(cents || 0) / 100);
  const dateToday = new Date().toISOString().slice(0, 10);
  const monthToday = dateToday.slice(0, 7);
  $('invoice-date').value = dateToday;
  $('receipt-date').value = dateToday;
  $('metrics-start').value = `${monthToday}-01`;
  $('metrics-end').value = dateToday;
  $('reserve-period').value = monthToday;

  const state = {
    customers: [], invoices: [], unapplied: [], collections: [], dunning: [],
    disputes: [], creditReview: [], securityExpiry: [], writeoffs: [], paymentPlans: [], missedPlans: [], portfolio: null, clutter: null,
  };

  async function api(path, options = {}) {
    const response = await fetch(`/receivables/api/v1${path}`, {
      credentials: 'same-origin',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' } : {}),
        ...(options.headers || {}),
      },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || body.message || `Request failed (${response.status})`);
    return body;
  }

  async function optional(path, fallback = {}) {
    try { return await api(path); } catch { return fallback; }
  }

  function cell(row, value) {
    const td = document.createElement('td');
    td.textContent = value == null ? '' : String(value);
    row.append(td);
    return td;
  }

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('error', Boolean(error));
  }

  function fillCustomerSelect(id, firstLabel = 'Select customer') {
    const select = $(id);
    if (!select) return;
    const previous = select.value;
    select.replaceChildren(new Option(firstLabel, ''));
    for (const customer of state.customers) select.add(new Option(customer.legal_name, customer.id));
    if ([...select.options].some((o) => o.value === previous)) select.value = previous;
  }

  function fillInvoiceSelect(id, customerId = '') {
    const select = $(id);
    if (!select) return;
    select.replaceChildren(new Option('Select invoice', ''));
    for (const invoice of state.invoices.filter((i) => !customerId || Number(i.customer_id) === Number(customerId))) {
      if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) || Number(invoice.balance_cents) <= 0 || invoice.invoice_type === 'CREDIT_MEMO') continue;
      select.add(new Option(`${invoice.invoice_number} · ${money(invoice.balance_cents)}`, invoice.id));
    }
  }

  function renderCustomers() {
    const body = $('customers');
    body.replaceChildren();
    for (const customer of state.customers) {
      const row = document.createElement('tr');
      cell(row, customer.customer_code);
      cell(row, customer.legal_name);
      cell(row, `Net ${customer.payment_terms_days}`);
      cell(row, money(customer.credit_limit_cents));
      cell(row, Number(customer.credit_hold_flag) ? `On hold: ${customer.hold_reason || ''}` : customer.status);
      body.append(row);
    }
    if (!state.customers.length) cell(body.insertRow(), 'No customers yet.');
    for (const id of ['invoice-customer', 'receipt-customer', 'activity-customer', 'dispute-customer', 'security-customer', 'plan-customer']) fillCustomerSelect(id);
  }

  function renderInvoices() {
    const body = $('invoices');
    body.replaceChildren();
    for (const invoice of state.invoices) {
      const customer = state.customers.find((c) => Number(c.id) === Number(invoice.customer_id));
      const row = document.createElement('tr');
      cell(row, invoice.invoice_number);
      cell(row, customer?.legal_name || `Customer #${invoice.customer_id}`);
      cell(row, invoice.due_date);
      cell(row, money(invoice.total_cents));
      cell(row, money(invoice.balance_cents));
      cell(row, invoice.status);
      const action = cell(row, '');
      if (invoice.status === 'DRAFT') {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Issue & post';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api(`/invoices/${invoice.id}/issue`, { method: 'POST', body: '{}' });
            const result = await api('/outbox/dispatch', { method: 'POST', body: '{}' });
            setStatus(result.posted ? 'Invoice issued and Books posting dispatched.' : 'Invoice queued; Books posting is awaiting dispatch/retry.');
            await load();
          } catch (error) { setStatus(error.message, true); button.disabled = false; }
        });
        action.append(button);
      } else if (invoice.status === 'PENDING_POSTING') action.textContent = 'Awaiting Books';
      else action.textContent = '—';
      body.append(row);
    }
    if (!state.invoices.length) cell(body.insertRow(), 'No invoices yet.');
    fillInvoiceSelect('activity-invoice');
    fillInvoiceSelect('dispute-invoice');
    fillInvoiceSelect('writeoff-invoice');
  }

  function renderAging(aging) {
    const host = $('aging');
    host.replaceChildren();
    for (const [key, label] of [['CURRENT', 'Current'], ['1_30', '1–30 days'], ['31_60', '31–60 days'], ['61_90', '61–90 days'], ['91_PLUS', '91+ days']]) {
      const card = document.createElement('div');
      card.className = 'metric';
      const caption = document.createElement('span');
      caption.className = 'muted';
      caption.textContent = label;
      const value = document.createElement('strong');
      value.textContent = money(aging.totalsCents?.[key] || 0);
      card.append(caption, value);
      host.append(card);
    }
  }

  function renderSimpleTable(id, rows, columns, emptyMessage = 'No records.') {
    const body = $(id);
    if (!body) return;
    body.replaceChildren();
    for (const item of rows || []) {
      const row = document.createElement('tr');
      for (const col of columns) cell(row, typeof col.value === 'function' ? col.value(item) : item[col.key]);
      if (columns.action) columns.action(item, row);
      body.append(row);
    }
    if (!rows?.length) cell(body.insertRow(), emptyMessage);
  }

  function renderDisputes() {
    const body = $('disputes');
    body.replaceChildren();
    for (const dispute of state.disputes) {
      const row = document.createElement('tr');
      cell(row, dispute.customer_name);
      cell(row, dispute.invoice_number);
      cell(row, dispute.reason_code);
      cell(row, money(dispute.amount_cents));
      cell(row, dispute.sla_due_date);
      cell(row, dispute.status);
      const action = cell(row, '');
      if (['OPEN', 'IN_REVIEW'].includes(dispute.status)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Resolve / no adjustment';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api(`/disputes/${dispute.id}/resolve`, {
              method: 'POST', body: JSON.stringify({ resolutionType: 'NO_ADJUSTMENT', resolutionNote: 'Reviewed; no billing adjustment required.' }),
            });
            setStatus('Dispute reviewed. It remains resolved, not closed, while AR is still outstanding.');
            await load();
          } catch (error) { setStatus(error.message, true); button.disabled = false; }
        });
        action.append(button);
      }
      body.append(row);
    }
    if (!state.disputes.length) cell(body.insertRow(), 'No disputes.');
  }

  function renderWriteoffs() {
    const body = $('writeoffs');
    body.replaceChildren();
    for (const request of state.writeoffs) {
      const row = document.createElement('tr');
      cell(row, request.invoice_number);
      cell(row, money(request.amount_cents));
      cell(row, request.reason);
      cell(row, request.status);
      const action = cell(row, '');
      if (request.status === 'REQUESTED') {
        const reason = document.createElement('input');
        reason.placeholder = 'Approval reason (10+ chars)';
        reason.setAttribute('aria-label', 'Write-off approval reason');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Approve & post';
        button.addEventListener('click', async () => {
          if (reason.value.trim().length < 10) { setStatus('Enter a documented approval reason of at least 10 characters.', true); return; }
          button.disabled = true;
          try {
            await api(`/write-offs/${request.id}/approve`, { method: 'POST', body: JSON.stringify({ approvalReason: reason.value.trim() }) });
            await api('/outbox/dispatch', { method: 'POST', body: '{}' });
            setStatus('Approved write-off dispatched to Books.');
            await load();
          } catch (error) { setStatus(error.message, true); button.disabled = false; }
        });
        action.append(reason, button);
      }
    }
    if (!state.writeoffs.length) cell(body.insertRow(), 'No write-off requests.');
  }

  function renderInstallmentSelect() {
    const select = $('receipt-installment');
    if (!select) return;
    const previous = select.value;
    select.replaceChildren(new Option('No payment plan', ''));
    for (const plan of state.paymentPlans.filter((p) => p.status === 'ACTIVE')) {
      for (const installment of plan.installments || []) {
        if (['PAID', 'MISSED'].includes(installment.status)) continue;
        const remaining = Number(installment.amount_cents) - Number(installment.paid_cents);
        if (remaining <= 0) continue;
        select.add(new Option(`${plan.customer_name} · ${installment.due_date} · ${money(remaining)}`, installment.id));
      }
    }
    if ([...select.options].some((o) => o.value === previous)) select.value = previous;
  }

  function renderPaymentPlans() {
    const body = $('payment-plans');
    body.replaceChildren();
    for (const plan of state.paymentPlans) {
      const row = document.createElement('tr');
      cell(row, plan.customer_name);
      cell(row, money(plan.total_cents));
      cell(row, plan.installment_count);
      cell(row, `${plan.paid_installment_count}/${plan.installment_count}`);
      cell(row, plan.status);
      const action = cell(row, '');
      if (plan.status === 'PROPOSED') {
        const reason = document.createElement('input');
        reason.placeholder = 'Approval reason (10+ chars)';
        reason.setAttribute('aria-label', 'Payment plan approval reason');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Approve plan';
        button.addEventListener('click', async () => {
          if (reason.value.trim().length < 10) { setStatus('Enter a documented payment-plan approval reason.', true); return; }
          button.disabled = true;
          try {
            await api(`/collections/payment-plans/${plan.id}/approve`, { method: 'POST', body: JSON.stringify({ approvalReason: reason.value.trim() }) });
            setStatus('Payment plan approved.');
            await load();
          } catch (error) { setStatus(error.message, true); button.disabled = false; }
        });
        action.append(reason, button);
      }
    }
    if (!state.paymentPlans.length) cell(body.insertRow(), 'No payment plans.');
  }

  function renderPortfolio() {
    const host = $('portfolio');
    host.replaceChildren();
    const portfolio = state.portfolio;
    if (!portfolio) return;
    const items = [
      ['Open AR', money(portfolio.totalOpenArCents)],
      ...((portfolio.segments || []).map((s) => [`Segment ${s.segment}`, `${s.customerCount} customers · ${money(s.exposureCents)}`])),
    ];
    for (const [label, value] of items) {
      const card = document.createElement('div');
      card.className = 'metric';
      const caption = document.createElement('span');
      caption.className = 'muted';
      caption.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = value;
      card.append(caption, strong);
      host.append(card);
    }
  }

  function renderMetrics(data) {
    const host = $('metrics');
    host.replaceChildren();
    if (!data) return;
    const items = [
      ['DSO', data.dsoDays == null ? '—' : `${data.dsoDays} days`],
      ['BPDSO', data.bpdsoDays == null ? '—' : `${data.bpdsoDays} days`],
      ['CEI', data.ceiPercent == null ? '—' : `${data.ceiPercent}%`],
      ['BQI', data.bqiPercent == null ? '—' : `${data.bqiPercent}%`],
      ['Credit sales', money(data.creditSalesCents)],
      ['Bad debt', data.badDebtPercent == null ? '—' : `${data.badDebtPercent}%`],
    ];
    for (const [label, value] of items) {
      const card = document.createElement('div');
      card.className = 'metric';
      const caption = document.createElement('span');
      caption.className = 'muted';
      caption.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = value;
      card.append(caption, strong);
      host.append(card);
    }
  }

  function renderClutter(data) {
    const host = $('clutter');
    host.replaceChildren();
    if (!data) return;
    const items = [
      ['Unapplied cash >15d', data.unappliedCashOver15Days],
      ['Unapplied cash >90d', data.agedUnappliedCashOver90Days],
      ['Open credit memos', data.openCreditMemos],
      ['Open disputes', data.openDisputes],
    ];
    for (const [label, item] of items) {
      const card = document.createElement('div');
      card.className = 'metric';
      const caption = document.createElement('span');
      caption.className = 'muted';
      caption.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = `${item?.count || 0} · ${money(item?.cents || 0)}`;
      card.append(caption, strong);
      host.append(card);
    }
  }

  async function load() {
    const [customers, invoices, aging, unapplied, collections, dunning, disputes, portfolio, creditReview, securityExpiry, clutter, writeoffs, paymentPlans, missedPlans] = await Promise.all([
      api('/customers'), api('/invoices'), api('/reports/aging'),
      optional('/receipts/unapplied', { receipts: [] }),
      optional('/collections/queue', { queue: [] }),
      optional('/collections/dunning', { queue: [] }),
      optional('/disputes', { disputes: [] }),
      optional('/portfolio/analysis', null),
      optional('/credit/review-queue', { customers: [] }),
      optional('/credit/security-expiry', { instruments: [] }),
      optional('/maintenance/clutter', null),
      optional('/write-offs', { requests: [] }),
      optional('/collections/payment-plans', { plans: [] }),
      optional('/collections/payment-plans/missed', { installments: [] }),
    ]);
    state.customers = customers.customers || [];
    state.invoices = invoices.invoices || [];
    state.unapplied = unapplied.receipts || [];
    state.collections = collections.queue || [];
    state.dunning = dunning.queue || [];
    state.disputes = disputes.disputes || [];
    state.portfolio = portfolio;
    state.creditReview = creditReview.customers || [];
    state.securityExpiry = securityExpiry.instruments || [];
    state.clutter = clutter;
    state.writeoffs = writeoffs.requests || [];
    state.paymentPlans = paymentPlans.plans || [];
    state.missedPlans = missedPlans.installments || [];
    renderCustomers();
    renderInvoices();
    renderAging(aging);
    renderSimpleTable('unapplied', state.unapplied, [
      { key: 'receipt_number' }, { key: 'customer_name' }, { key: 'receipt_date' },
      { value: (r) => money(r.total_cents) }, { value: (r) => money(r.unapplied_cents) }, { key: 'status' },
    ]);
    renderSimpleTable('collections-queue', state.collections, [
      { key: 'customer_name' }, { key: 'invoice_number' }, { key: 'due_date' }, { key: 'daysPastDue' },
      { value: (r) => money(r.balance_cents) }, { key: 'priorityScore' },
    ]);
    renderSimpleTable('dunning-queue', state.dunning, [
      { key: 'customer_name' }, { key: 'invoice_number' }, { key: 'channel' }, { key: 'template_key' }, { key: 'status' },
    ]);
    renderDisputes();
    renderSimpleTable('credit-review', state.creditReview, [
      { key: 'legal_name' }, { key: 'risk_class' }, { value: (r) => money(r.credit_limit_cents) },
      { key: 'credit_review_due_date' }, { key: 'status' },
    ]);
    renderSimpleTable('security-expiry', state.securityExpiry, [
      { key: 'customer_name' }, { key: 'instrument_type' }, { key: 'reference' },
      { value: (r) => money(r.amount_cents) }, { key: 'expiry_date' },
    ]);
    renderPortfolio();
    renderWriteoffs();
    renderPaymentPlans();
    renderInstallmentSelect();
    renderSimpleTable('missed-plans', state.missedPlans, [
      { key: 'customer_name' }, { key: 'due_date' }, { value: (r) => money(r.amount_cents) },
      { value: (r) => money(r.paid_cents) }, { key: 'status' },
    ]);
    renderClutter(state.clutter);
  }

  $('customer-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/customers', { method: 'POST', body: JSON.stringify({
        customerCode: $('customer-code').value.trim() || undefined,
        legalName: $('customer-name').value.trim(),
        paymentTermsDays: Number($('customer-terms').value),
        creditLimitCents: Math.round(Number($('customer-limit').value || 0) * 100),
        requiresPoNumber: Boolean($('customer-po-required')?.checked),
        currency: 'AUD',
      }) });
      event.target.reset();
      $('customer-terms').value = '30';
      $('customer-limit').value = '0';
      setStatus('Customer created.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('invoice-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/invoices', { method: 'POST', body: JSON.stringify({
        customerId: Number($('invoice-customer').value),
        invoiceNumber: $('invoice-number').value.trim(),
        issueDate: $('invoice-date').value,
        poNumber: $('invoice-po')?.value.trim() || '',
        receivableType: $('invoice-receivable-type')?.value || 'TRADE',
        lines: [{
          description: $('invoice-description').value.trim(),
          quantityMilli: Math.round(Number($('invoice-quantity').value) * 1000),
          unitPriceCents: Math.round(Number($('invoice-price').value) * 100),
          taxCents: Math.round(Number($('invoice-tax').value || 0) * 100),
        }],
      }) });
      event.target.reset();
      $('invoice-date').value = dateToday;
      setStatus('Invoice draft saved. Issue it from the invoice list when ready.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('receipt-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      const invoiceNumber = $('receipt-invoice').value.trim();
      const appliedCents = Math.round(Number($('receipt-applied').value || 0) * 100);
      const totalCents = Math.round(Number($('receipt-total').value) * 100);
      const remittance = invoiceNumber && appliedCents > 0 ? [{
        invoiceNumber, appliedCents, reasonCode: $('receipt-reason').value || undefined,
        paymentPlanInstallmentId: $('receipt-installment').value ? Number($('receipt-installment').value) : undefined,
      }] : [];
      const result = await api('/receipts', { method: 'POST', body: JSON.stringify({
        customerId: Number($('receipt-customer').value),
        receiptNumber: $('receipt-number').value.trim(),
        receiptDate: $('receipt-date').value,
        method: $('receipt-method').value,
        totalCents, remittance,
      }) });
      await api('/outbox/dispatch', { method: 'POST', body: '{}' });
      event.target.reset();
      $('receipt-date').value = dateToday;
      setStatus(result.autoApplied ? 'Receipt recorded; remittance application sent to Books.' : 'Receipt recorded as unapplied cash.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('dispatch-cash').addEventListener('click', async () => {
    try {
      const result = await api('/outbox/dispatch', { method: 'POST', body: '{}' });
      setStatus(`Books outbox: ${result.posted || 0} posted, ${result.failed || 0} failed.`);
      await load();
    } catch (error) { setStatus(error.message, true); }
  });

  $('activity-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/collections/activities', { method: 'POST', body: JSON.stringify({
        customerId: Number($('activity-customer').value),
        invoiceId: $('activity-invoice').value ? Number($('activity-invoice').value) : null,
        activityType: $('activity-type').value,
        promiseAmountCents: Math.round(Number($('activity-promise').value || 0) * 100),
        promiseDate: $('activity-promise-date').value || null,
        nextActionDate: $('activity-next-date').value || null,
        notes: $('activity-notes').value.trim(),
      }) });
      event.target.reset();
      setStatus('Collection activity recorded.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('run-dunning').addEventListener('click', async () => {
    try {
      const result = await api('/collections/dunning/run', { method: 'POST', body: JSON.stringify({ asOfDate: dateToday }) });
      setStatus(`Dunning scan complete: ${result.scannedInvoices} invoices scanned, ${result.queued} actions queued.`);
      await load();
    } catch (error) { setStatus(error.message, true); }
  });

  $('activity-customer').addEventListener('change', () => fillInvoiceSelect('activity-invoice', $('activity-customer').value));
  $('dispute-customer').addEventListener('change', () => fillInvoiceSelect('dispute-invoice', $('dispute-customer').value));

  $('dispute-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/disputes', { method: 'POST', body: JSON.stringify({
        customerId: Number($('dispute-customer').value), invoiceId: Number($('dispute-invoice').value),
        reasonCode: $('dispute-reason').value, amountCents: Math.round(Number($('dispute-amount').value) * 100),
      }) });
      event.target.reset();
      setStatus('Dispute opened and assigned for investigation.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('resegment').addEventListener('click', async () => {
    try {
      state.portfolio = await api('/portfolio/resegment', { method: 'POST', body: JSON.stringify({ asOfDate: dateToday }) });
      renderPortfolio();
      setStatus('Portfolio segmentation recalculated.');
      await load();
    } catch (error) { setStatus(error.message, true); }
  });

  $('metrics-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const data = await api(`/reports/metrics?startDate=${encodeURIComponent($('metrics-start').value)}&endDate=${encodeURIComponent($('metrics-end').value)}`);
      renderMetrics(data);
      setStatus('Portfolio metrics calculated.');
    } catch (error) { setStatus(error.message, true); }
  });

  $('payment-plan-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/collections/payment-plans', { method: 'POST', body: JSON.stringify({
        customerId: Number($('plan-customer').value),
        totalCents: Math.round(Number($('plan-total').value) * 100),
        installments: [
          { dueDate: $('plan-date-1').value, amountCents: Math.round(Number($('plan-amount-1').value) * 100) },
          { dueDate: $('plan-date-2').value, amountCents: Math.round(Number($('plan-amount-2').value) * 100) },
        ],
      }) });
      event.target.reset();
      setStatus('Payment plan proposed; an AR approver must approve it before collection.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('writeoff-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/write-offs', { method: 'POST', body: JSON.stringify({
        invoiceId: Number($('writeoff-invoice').value),
        amountCents: Math.round(Number($('writeoff-amount').value) * 100),
        reason: $('writeoff-reason').value.trim(),
      }) });
      event.target.reset();
      setStatus('Write-off request submitted for independent AR approval.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('security-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api('/security-instruments', { method: 'POST', body: JSON.stringify({
        customerId: Number($('security-customer').value),
        instrumentType: $('security-type').value,
        reference: $('security-reference').value.trim(),
        provider: $('security-provider').value.trim(),
        amountCents: Math.round(Number($('security-amount').value || 0) * 100),
        expiryDate: $('security-expiry').value || null,
      }) });
      event.target.reset();
      setStatus('Credit security instrument recorded.');
      await load();
    } catch (error) { setStatus(error.message, true); }
    finally { button.disabled = false; }
  });

  $('reserve-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const period = $('reserve-period').value;
      const high = Math.round(Number($('reserve-high-rate').value) * 100);
      const result = await api('/reserves/calculate', { method: 'POST', body: JSON.stringify({ period, riskRatesBps: { HIGH: high } }) });
      $('reserve-result').textContent = JSON.stringify(result, null, 2);
      const actions = $('reserve-actions');
      actions.replaceChildren();
      for (const provision of result.provisions || []) {
        if (!Number(provision.reserve_cents)) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `Post ${provision.risk_class} reserve ${money(provision.reserve_cents)}`;
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await api(`/reserves/${provision.id}/post`, { method: 'POST', body: '{}' });
            const dispatched = await api('/outbox/dispatch', { method: 'POST', body: '{}' });
            setStatus(`Reserve posting dispatched to Books (${dispatched.posted || 0} event(s)).`);
          } catch (error) { setStatus(error.message, true); button.disabled = false; }
        });
        actions.append(button);
      }
      setStatus(`Reserve calculated: ${money(result.totalReserveCents)}.`);
    } catch (error) { setStatus(error.message, true); }
  });

  load().then(() => setStatus('Receivables loaded.')).catch((error) => setStatus(error.message, true));
})();