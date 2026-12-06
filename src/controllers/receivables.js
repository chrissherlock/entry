/**
 * Express router for accounts receivable workflows, covering invoices,
 * invoice voids, customer payments, credit memos, AR aging, bad-debt
 * adjustments, and customer statements.
 */

export function createReceivablesRouter(deps) {
  const {
    express,
    ledger,
    reports,
    receivables,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/invoices', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({
      invoices: receivables.listInvoices(ledgerId, {
        status: req.query.status || null,
        customerId: req.query.customerId || null,
      }),
    });
  });

  router.post('/invoices', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { invoice, journalEntry } = receivables.createInvoice(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(invoice.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ar.invoice_create',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${invoice.customerName}`,
      details: {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        totalCents: invoice.totalCents,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      invoice,
      journalEntry,
      invoices: receivables.listInvoices(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.post('/invoices/:id/void', requireAuth, requirePermission('journal.void'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = receivables.voidInvoice(req.params.id, req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(result.invoice.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ar.invoice_void',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${result.invoice.customerName}`,
      details: {
        invoiceId: result.invoice.id,
        invoiceNumber: result.invoice.invoiceNumber,
      },
    });
    res.json({
      ...result,
      invoices: receivables.listInvoices(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get('/invoice-payments', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ payments: receivables.listInvoicePayments(ledgerId) });
  });

  router.post('/invoice-payments', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { payment, journalEntry } = receivables.receivePayment(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(payment.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ar.payment_receive',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${payment.customerName}`,
      details: {
        paymentId: payment.id,
        paymentMethod: payment.paymentMethod,
        referenceNumber: payment.referenceNumber,
        totalCents: payment.totalCents,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      payment,
      journalEntry,
      invoices: receivables.listInvoices(activeLedger.id),
      payments: receivables.listInvoicePayments(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get('/credit-memos', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ creditMemos: receivables.listCreditMemos(ledgerId) });
  });

  router.post('/credit-memos', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { creditMemo, journalEntry } = receivables.createCreditMemo(
      req.body ?? {},
      ledgerId,
      req.user
    );
    const activeLedger = ledger.resolveLedger(creditMemo.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ar.credit_memo',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${creditMemo.customerName}`,
      details: {
        creditMemoId: creditMemo.id,
        memoNumber: creditMemo.memoNumber,
        amountCents: creditMemo.amountCents,
        invoiceId: creditMemo.invoiceId,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      creditMemo,
      journalEntry,
      creditMemos: receivables.listCreditMemos(activeLedger.id),
      invoices: receivables.listInvoices(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get('/reports/ar-aging', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(receivables.getArAging(ledgerId, { asOf: req.query.asOf || null }));
  });

  router.post(
    '/reports/ar-aging/bad-debt-adjustment',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = receivables.postBadDebtAdjustment(ledgerId, req.body ?? {}, req.user);
      const activeLedger = ledger.resolveLedger(ledgerId);
      if (result.posted) {
        audit.record({
          actor: req.user,
          action: 'ar.bad_debt_adjust',
          targetType: 'system',
          targetId: activeLedger.id,
          targetLabel: activeLedger.name,
          details: {
            existingAllowanceCents: result.existingAllowanceCents,
            targetAllowanceCents: result.targetAllowanceCents,
            deltaCents: result.deltaCents,
            journalEntryId: result.journalEntry.id,
          },
        });
      }
      res.status(result.posted ? 201 : 200).json({
        ...result,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.get(
    '/customers/:id/statement',
    requireAuth,
    requirePermission('ledger.view'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      res.json(
        receivables.getCustomerStatement(req.params.id, ledgerId, {
          startDate: req.query.startDate || null,
          endDate: req.query.endDate || null,
        })
      );
    }
  );

  return router;
}
