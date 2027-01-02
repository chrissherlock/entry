/**
 * Express router for Transactional Event Outbox, Webhook Subscriptions,
 * and Integration Observability / Reconciliation (#21, #25).
 */

export function createIntegrationsRouter(deps) {
  const {
    express,
    outbox,
    integrationObservability,
    moduleRegistry,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  router.get('/modules', requireAuth, (req, res) => {
    res.json({ modules: moduleRegistry.listModules(getLedgerId(req)) });
  });

  router.post('/modules', requireAuth, requirePermission('settings.system'), (req, res) => {
    const mod = moduleRegistry.registerModule(req.body ?? {}, getLedgerId(req), req.user);
    res.status(201).json({ module: mod });
  });

  router.patch('/modules/:moduleKey/status', requireAuth, requirePermission('settings.system'), (req, res) => {
    const mod = moduleRegistry.setModuleStatus(
      req.params.moduleKey,
      req.body?.status,
      getLedgerId(req),
      req.user
    );
    res.json({ module: mod });
  });

  router.get('/integrations/trace', requireAuth, requirePermission('audit.view'), (req, res) => {
    const trace = integrationObservability.trace(getLedgerId(req), {
      correlationId: req.query.correlationId || '',
      externalReference: req.query.externalReference || '',
      sourceSystem: req.query.sourceSystem || '',
      journalEntryId: req.query.journalEntryId || null,
    });
    res.json(trace);
  });

  router.post('/integrations/reconcile', requireAuth, requirePermission('audit.view'), (req, res) => {
    const result = integrationObservability.reconcileExternalReferences(getLedgerId(req), req.body ?? {});
    res.json(result);
  });

  router.get('/integrations/metrics', requireAuth, requirePermission('audit.view'), (req, res) => {
    const metrics = integrationObservability.getMetrics(getLedgerId(req));
    res.json(metrics);
  });

  router.get('/webhooks/subscriptions', requireAuth, requirePermission('tokens.manage'), (req, res) => {
    res.json({ subscriptions: outbox.listSubscriptions(getLedgerId(req)) });
  });

  router.post('/webhooks/subscriptions', requireAuth, requirePermission('tokens.manage'), async (req, res, next) => {
    try {
      const subscription = await outbox.createSubscription(req.body ?? {}, getLedgerId(req));
      res.status(201).json({ subscription });
    } catch (err) {
      if (next) return next(err);
      return res.status(err?.status || 400).json({ error: err?.message || 'Invalid webhook subscription.', code: err?.code });
    }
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
