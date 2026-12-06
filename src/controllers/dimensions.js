/**
 * Express router for Shared Business Dimensions & External-Reference
 * Master-Data Registry (#22).
 */

export function createDimensionsRouter(deps) {
  const { express, dimensions, requireAuth, requirePermission, getLedgerId } = deps;
  const router = express.Router();

  router.get('/dimensions/projects', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({
      projects: dimensions.listProjects(getLedgerId(req), {
        includeArchived: req.query.includeArchived !== '0',
      }),
    });
  });

  router.post('/dimensions/projects', requireAuth, requirePermission('journal.create'), (req, res) => {
    const project = dimensions.createProject(req.body ?? {}, getLedgerId(req));
    res.status(201).json({ project });
  });

  router.patch('/dimensions/projects/:id', requireAuth, requirePermission('journal.create'), (req, res) => {
    const project = dimensions.updateProject(req.params.id, req.body ?? {}, getLedgerId(req));
    res.json({ project });
  });

  router.get('/dimensions/locations', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({
      locations: dimensions.listLocations(getLedgerId(req), {
        includeInactive: req.query.includeInactive !== '0',
      }),
    });
  });

  router.post('/dimensions/locations', requireAuth, requirePermission('journal.create'), (req, res) => {
    const location = dimensions.createLocation(req.body ?? {}, getLedgerId(req));
    res.status(201).json({ location });
  });

  router.patch('/dimensions/locations/:id', requireAuth, requirePermission('journal.create'), (req, res) => {
    const location = dimensions.updateLocation(req.params.id, req.body ?? {}, getLedgerId(req));
    res.json({ location });
  });

  router.get('/dimensions/external-references', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const references = dimensions.resolveExternalReferences(getLedgerId(req), {
      entityType: req.query.entityType || '',
      sourceSystem: req.query.sourceSystem || '',
      externalId: req.query.externalId || '',
      entryEntityId: req.query.entryEntityId || null,
    });
    res.json({ references });
  });

  router.post('/dimensions/external-references', requireAuth, requirePermission('journal.create'), (req, res) => {
    const reference = dimensions.upsertExternalReference(req.body ?? {}, getLedgerId(req));
    res.status(201).json({ reference });
  });

  router.get('/dimensions/summary', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const summary = dimensions.getDimensionalSummary(getLedgerId(req), {
      dimension: req.query.dimension || 'project',
      startDate: req.query.startDate || '',
      endDate: req.query.endDate || '',
    });
    res.json(summary);
  });

  return router;
}
