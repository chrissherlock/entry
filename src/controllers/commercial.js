/**
 * Express Router for Industry-Neutral Commercial Transaction Lifecycle (#27):
 * `/api/v1/commercial/*` (Quotes, Sales Orders, Deliveries, Credit Notes,
 * Purchase Requests, POs, Partial Goods Receipts & 3-Way Match).
 */

import { createCommercialLifecycleService, CommercialError } from '../models/commercial/lifecycle.js';

export function createCommercialRouter(deps) {
  const { express, ledger, resolveDb, requireAuth, getLedgerId } = deps;
  const router = express.Router();

  function getService(req) {
    const db = typeof resolveDb === 'function' ? resolveDb(req) : req.ctx?.db;
    return createCommercialLifecycleService(db, ledger);
  }

  function handleError(res, err) {
    if (err instanceof CommercialError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return res.status(err?.status || 500).json({ error: err?.message || 'Commercial lifecycle error' });
  }

  router.post('/commercial/quotes', requireAuth, (req, res) => {
    try {
      const quote = getService(req).createQuote({ ...(req.body ?? {}), ledgerId: getLedgerId(req) });
      res.status(201).json({ quote });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/quotes/:id/accept', requireAuth, (req, res) => {
    try {
      res.json(getService(req).acceptQuote(req.params.id, req.body ?? {}));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/sales-orders/:id/deliver', requireAuth, (req, res) => {
    try {
      res.status(201).json(getService(req).recordDelivery(req.params.id, req.body ?? {}));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/sales-orders/:id/invoice', requireAuth, (req, res) => {
    try {
      res.status(201).json(getService(req).invoiceSalesOrder(req.params.id, { ...(req.body ?? {}), actor: req.user }));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/sales-orders/:id/credit-note', requireAuth, (req, res) => {
    try {
      res.status(201).json(getService(req).issueCreditNote(req.params.id, { ...(req.body ?? {}), actor: req.user }));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/purchase-requests', requireAuth, (req, res) => {
    try {
      // Strip client-supplied actor fields and derive exclusively from req.user (Issue #71)
      const { requester: _ignoredReq, approver: _ignoredAppr, ...safeBody } = req.body ?? {};
      const purchaseRequest = getService(req).createPurchaseRequest({
        ...safeBody,
        ledgerId: getLedgerId(req),
        requester: req.user?.username || 'buyer',
      });
      res.status(201).json({ purchaseRequest });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/purchase-requests/:id/approve', requireAuth, (req, res) => {
    try {
      const purchaseRequest = getService(req).approvePurchaseRequest(req.params.id, {
        approver: req.user?.username,
      });
      res.json({ purchaseRequest });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/purchase-requests/:id/convert-to-po', requireAuth, (req, res) => {
    try {
      const purchaseOrder = getService(req).convertPurchaseRequestToPo(req.params.id, req.body ?? {});
      res.status(201).json({ purchaseOrder });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/purchase-orders/:id/receive', requireAuth, (req, res) => {
    try {
      res.status(201).json(getService(req).receiveGoods(req.params.id, req.body ?? {}));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/commercial/purchase-orders/:id/three-way-match', requireAuth, (req, res) => {
    try {
      res.json(getService(req).performThreeWayMatch(req.params.id, req.body ?? {}));
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
