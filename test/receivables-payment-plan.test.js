test('Entry.Receivables links receipt postings to approved payment plan installments', async () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: '4', customerCode: 'PLAN-1', legalName: 'Plan Customer' });
    const invoice = service.createInvoice({
      bookId: '4', customerId: customer.id, invoiceNumber: 'PLAN-100',
      issueDate: '2026-12-01',
      lines: [{ description: 'Plan invoice', unitPriceCents: 5000 }],
    });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED' WHERE id = ?").run(invoice.id);
    const plan = service.createPaymentPlan({
      bookId: '4', customerId: customer.id, totalCents: 5000,
      installments: [{ dueDate: '2026-12-20', amountCents: 5000 }],
    });
    service.approvePaymentPlan({ planId: plan.id, approvalReason: 'Approved documented customer payment plan.' });
    const installment = db.prepare('SELECT * FROM ar_payment_plan_installments WHERE plan_id = ?').get(plan.id);
    const receipt = service.recordReceipt({
      bookId: '4', customerId: customer.id, receiptNumber: 'PLAN-RCPT',
      receiptDate: '2026-12-10', method: 'EFT', totalCents: 5000,
      remittance: [{ invoiceNumber: 'PLAN-100', appliedCents: 5000, paymentPlanInstallmentId: installment.id }],
    });
    let seq = 400;
    const fetchImpl = async (_url, options) => ({
      ok: true, json: async () => ({ journalEntryId: seq++, eventType: JSON.parse(options.body).eventType }),
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    assert.equal(db.prepare('SELECT status FROM ar_payment_plan_installments WHERE id = ?').get(installment.id).status, 'PAID');
    assert.equal(db.prepare('SELECT status FROM ar_payment_plans WHERE id = ?').get(plan.id).status, 'COMPLETED');

    service.reverseReceiptApplication({ applicationId: receipt.applications[0].applicationId, bookId: '4', reason: 'Payment was allocated to an incorrect invoice.' });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    assert.equal(db.prepare('SELECT status FROM ar_payment_plan_installments WHERE id = ?').get(installment.id).status, 'SCHEDULED');
    assert.equal(db.prepare('SELECT status FROM ar_payment_plans WHERE id = ?').get(plan.id).status, 'ACTIVE');
  } finally {
    db.close();
  }
});
