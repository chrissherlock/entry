/**
 * Entry.Stock Express Sub-App (mounted at `/stock`, or runnable standalone).
 *
 * Owns operational inventory items, quantities, FIFO layers, and movements in
 * its isolated SQLite database (`<dataDir>/apps/stock/<slug>.db`), migrates
 * legacy inventory rows losslessly on first open, and delegates all financial
 * postings (purchases, COGS, shrinkage) to Entry's authoritative ledger.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInventory } from '../../src/models/operations/inventory.js';
import { openStockDatabase } from './db.js';
import { createConsumablesService } from './consumables.js';
import { migrateStockFromEntryDb } from './migrate.js';
import { mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createStockApp({
  express,
  dataDir,
  resolveSystemSlug,
  resolveSourceEntryDb,
  resolveEntryLedger,
  resolveAudit,
  requireAuth,
  requirePermission,
  requireAppAccess,
  getLedgerId,
  inMemory = false,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('stock', 'Entry.Stock')
    : (_req, _res, next) => next();

  function getStockContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir), 'apps', 'stock', `${slug}.db`);
      const stockDb = openStockDatabase(dbPath);
      const migration = migrateStockFromEntryDb(sourceEntryDb, stockDb);
      entry = { slug, stockDb, migration };
      dbCache.set(slug, entry);
    }

    const entryLedger = resolveEntryLedger?.(req);
    const service = createInventory(entry.stockDb, entryLedger, { entryDb: sourceEntryDb });
    return { ...entry, service, ledger: entryLedger };
  }

  router.use(express.static(PUBLIC_DIR));

  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.use('/api/v1', requireAuth, checkAppAccess);

  mountStandardModuleEndpoints(router, {
    appKey: 'stock',
    appName: 'Entry.Stock',
    getContext: getStockContext,
    getDb: (ctx) => ctx.stockDb,
    defaults: { defaultCostingMethod: 'weighted_average', defaultCurrency: 'AUD', allowNegativeStock: false },
    allowedKeys: ['defaultCostingMethod', 'defaultCurrency', 'allowNegativeStock', 'erpBooksBaseUrl'],
    requireAuth,
    requirePermission,
  });

  router.get('/api/v1/status', (req, res) => {
    const ctx = getStockContext(req);
    res.json({
      app: 'Entry.Stock',
      systemSlug: ctx.slug,
      isolatedDatabase: true,
      migration: ctx.migration,
    });
  });

  router.get('/api/v1/items', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({
      app: 'Entry.Stock',
      items: ctx.service.listInventoryItems(active.id),
    });
  });

  router.post('/api/v1/items', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const item = ctx.service.createInventoryItem(req.body ?? {}, active.id, req.user);
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'inventory.item_create',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${item.sku} · ${item.name}`,
      details: { app: 'Entry.Stock', itemId: item.id, costingMethod: item.costingMethod },
    });
    res.status(201).json({ item });
  });

  router.post('/api/v1/items/:id/purchase', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.recordInventoryPurchase(req.params.id, req.body ?? {}, active.id, req.user);
    res.status(201).json(result);
  });

  router.post('/api/v1/items/:id/sale', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.recordInventorySale(req.params.id, req.body ?? {}, active.id, req.user);
    res.status(201).json(result);
  });

  router.post('/api/v1/items/:id/count', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    const result = ctx.service.recordPhysicalCountAdjustment(req.params.id, req.body ?? {}, active.id, req.user);
    res.status(201).json(result);
  });

  router.get('/api/v1/items/:id/movements', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ctx = getStockContext(req);
    const active = ctx.ledger.resolveLedger(getLedgerId(req));
    res.json({ movements: ctx.service.listInventoryMovements(req.params.id, active.id) });
  });

  // Layer 3: Consumables & Supplies (BUSINESS & PERSONAL)
  router.post('/api/v1/consumables', requireAuth, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const item = svc.createConsumableItem(req.body ?? {});
    res.status(201).json({ item });
  });

  router.post('/api/v1/consumables/:id/purchase', requireAuth, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const result = svc.recordPackPurchase({ itemId: req.params.id, ...(req.body ?? {}) });
    res.status(201).json(result);
  });

  router.post('/api/v1/consumables/:id/consume', requireAuth, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const result = svc.recordConsumptionOrWaste({ itemId: req.params.id, ...(req.body ?? {}) });
    res.status(201).json(result);
  });

  router.get('/api/v1/consumables/alerts', requireAuth, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    res.json({
      runningLow: svc.getRunningLowAlerts({ bookId: req.query.bookId || null }),
      expiringSoon: svc.getExpiringSoonAlerts({
        bookId: req.query.bookId || null,
        asOfDate: req.query.asOfDate,
        horizonDays: Number(req.query.horizonDays || 14),
      }),
    });
  });

  router.closeAll = () => {
    for (const { stockDb } of dbCache.values()) {
      try {
        stockDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
