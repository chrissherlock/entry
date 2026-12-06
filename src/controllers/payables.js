/**
 * Express router for accounts payable workflows, managing vendor/customer contacts,
 * purchase orders and bill conversion, bills, bill payments, and AP aging reports.
 */

export function createPayablesRouter(deps) {
  const {
    express,
    ledger,
    reports,
    payables,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/contacts', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const contacts = payables.listContacts(ledgerId, {
      type: req.query.type || null,
      includeArchived: req.query.includeArchived === 'true' || req.query.includeArchived === '1',
    });
    res.json({ contacts });
  });

  router.post('/contacts', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const contact = payables.createContact(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      contact,
      contacts: payables.listContacts(contact.ledgerId),
    });
  });

  router.patch('/contacts/:id', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const contact = payables.updateContact(req.params.id, req.body ?? {}, ledgerId, req.user);
    res.json({
      contact,
      contacts: payables.listContacts(contact.ledgerId),
    });
  });

  router.delete('/contacts/:id', requireAuth, requirePermission('accounts.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = payables.deleteContact(req.params.id, ledgerId, req.user);
    res.json({
      ...result,
      contacts: payables.listContacts(ledgerId),
    });
  });

  router.get('/purchase-orders', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ purchaseOrders: payables.listPurchaseOrders(ledgerId) });
  });

  router.post('/purchase-orders', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const purchaseOrder = payables.createPurchaseOrder(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      purchaseOrder,
      purchaseOrders: payables.listPurchaseOrders(purchaseOrder.ledgerId),
    });
  });

  router.post(
    '/purchase-orders/:id/convert',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = payables.convertPurchaseOrderToBill(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.bill.ledgerId);
      audit.record({
        actor: req.user,
        action: 'ap.bill_create',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: `${activeLedger.name} · ${result.bill.vendorName}`,
        details: {
          billId: result.bill.id,
          billNumber: result.bill.billNumber,
          totalCents: result.bill.totalCents,
          poId: result.purchaseOrder.id,
          journalEntryId: result.journalEntry.id,
        },
      });
      res.status(201).json({
        ...result,
        purchaseOrders: payables.listPurchaseOrders(activeLedger.id),
        bills: payables.listBills(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/purchase-orders/:id/cancel',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const purchaseOrder = payables.cancelPurchaseOrder(req.params.id, ledgerId, req.user);
      res.json({
        purchaseOrder,
        purchaseOrders: payables.listPurchaseOrders(purchaseOrder.ledgerId),
      });
    }
  );

  router.get('/bills', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({
      bills: payables.listBills(ledgerId, {
        status: req.query.status || null,
        vendorId: req.query.vendorId || null,
      }),
    });
  });

  router.post('/bills', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { bill, journalEntry } = payables.createBill(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(bill.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ap.bill_create',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${bill.vendorName}`,
      details: {
        billId: bill.id,
        billNumber: bill.billNumber,
        totalCents: bill.totalCents,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      bill,
      journalEntry,
      bills: payables.listBills(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.post('/bills/:id/void', requireAuth, requirePermission('journal.void'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = payables.voidBill(req.params.id, req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(result.bill.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ap.bill_void',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${result.bill.vendorName}`,
      details: {
        billId: result.bill.id,
        billNumber: result.bill.billNumber,
      },
    });
    res.json({
      ...result,
      bills: payables.listBills(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get('/bill-payments', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ payments: payables.listBillPayments(ledgerId) });
  });

  router.post('/bill-payments', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { payment, journalEntry } = payables.payBills(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(payment.ledgerId);
    audit.record({
      actor: req.user,
      action: 'ap.payment_create',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${payment.vendorName}`,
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
      bills: payables.listBills(activeLedger.id),
      payments: payables.listBillPayments(activeLedger.id),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get('/reports/ap-aging', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(payables.getApAging(ledgerId, { asOf: req.query.asOf || null }));
  });

  return router;
}
