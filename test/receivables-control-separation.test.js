test('Entry.Receivables reconciles trade and other receivables to separate control balances', () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: '5', customerCode: 'OTHER-1', legalName: 'Other Receivable Customer' });
    const invoice = service.createInvoice({
      bookId: '5', customerId: customer.id, invoiceNumber: 'OTH-100',
      receivableType: 'OTHER', issueDate: '2026-12-01',
      lines: [{ description: 'Recoverable expense', unitPriceCents: 12000 }],
    });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED', issued_at = '2026-12-01' WHERE id = ?").run(invoice.id);
    const balances = service.getControlBalancesForSlug('system-five', { ledgerId: 5 }).balances;
    assert.equal(balances.find((b) => b.controlAccountRole === 'ACCOUNTS_RECEIVABLE').subledgerBalanceCents, 0);
    assert.equal(balances.find((b) => b.controlAccountRole === 'OTHER_RECEIVABLES').subledgerBalanceCents, 12000);
  } finally {
    db.close();
  }
});
