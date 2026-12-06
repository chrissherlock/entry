/**
 * Express router for Transactional Event Outbox, Webhook Subscriptions,
 * and Integration Observability / Reconciliation (#21, #25).
 */

export function createIntegrationsRouter(deps) {
  const { express, outbox, requireAuth, requirePermission, getLedgerId } = deps;
  const router = express.Router();

  router.get('/webhooks/subscriptions', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    res.json({ subscriptions: outbox.listSubscriptions(getLedgerId(req)) });
  });

  router.post('/webhooks/subscriptions', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    const subscription = outbox.createSubscription(req.body ?? {}, getLedgerId(req));
    res.status(201).json({ subscription });
  });

  router.post(
    '/webhooks/subscriptions/:id/rotate-secret',
    requireAuth,
    requirePermission('tokens.manage'),
    (req, res) => {
      const subscription = outbox.rotateSubscriptionSecret(req.params.id);
      res.json({ subscription });
    }
  );

  router.get('/outbox/events', requireAuth, requirePermission('audit.view'), (req, res) => {
    const events = outbox.listEvents(getLedgerId(req), {
      eventType: req.query.eventType || '',
      correlationId: req.query.correlationId || '',
      limit: req.query.limit || 50,
    });
    res.json({ events });
  });

  router.get('/outbox/deliveries', requireAuth, requirePermission('audit.view'), (req, res) => {
    const deliveries = outbox.listDeliveries({
      status: req.query.status || '',
      eventId: req.query.eventId || '',
      limit: req.query.limit || 50,
    });
    res.json({ deliveries });
  });

  router.post(
    '/outbox/deliveries/:id/replay',
    requireAuth,
    requirePermission('tokens.manage'),
    (req, res) => {
      const delivery = outbox.replayDelivery(req.params.id, req.user);
      res.json({ delivery });
    }
  );

  router.post('/outbox/dispatch', requireAuth, requirePermission('tokens.manage'), async (_req, res) => {
    const dispatched = await outbox.dispatchPendingDeliveries();
    res.json({ dispatched });
  });

  return router;
}
