/**
 * Express router for inventory items and stock movements, supporting item
 * creation and listing alongside purchase, sale, and physical count endpoints.
 */

export function createInventoryRouter(deps) {
  const {
    express,
    ledger,
    inventory,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/inventory/items', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ items: inventory.listInventoryItems(ledgerId) });
  });

  router.post('/inventory/items', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const item = inventory.createInventoryItem(req.body ?? {}, ledgerId, req.user);
    res.status(201).json({
      item,
      items: inventory.listInventoryItems(item.ledgerId),
    });
  });

  router.post(
    '/inventory/items/:id/purchase',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = inventory.recordInventoryPurchase(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(201).json({
        ...result,
        items: inventory.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/inventory/items/:id/sale',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = inventory.recordInventorySale(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(201).json({
        ...result,
        items: inventory.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  router.post(
    '/inventory/items/:id/count',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = inventory.recordPhysicalCount(
        req.params.id,
        req.body ?? {},
        ledgerId,
        req.user
      );
      const activeLedger = ledger.resolveLedger(result.item.ledgerId);
      res.status(result.journalEntry ? 201 : 200).json({
        ...result,
        items: inventory.listInventoryItems(activeLedger.id),
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  return router;
}
