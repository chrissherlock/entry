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
import { createInventory } from './inventory-service.js';
import { openStockDatabase } from './db.js';
import { createConsumablesService } from './consumables.js';
import { createWarehouseEngine, WarehouseError } from './warehouse-engine.js';
import { migrateStockFromEntryDb } from './migrate.js';
import {
  mountStandardModuleEndpoints,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';
import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';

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
    const result = svc.recordPackPurchase({ ...(req.body ?? {}), itemId: req.params.id, actor: req.user });
    res.status(201).json(result);
  });

  router.post('/api/v1/consumables/:id/consume', requireAuth, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const result = svc.recordConsumptionOrWaste({ ...(req.body ?? {}), itemId: req.params.id, actor: req.user });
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

  // Issue #28: Multi-Location Warehouses, UoM Conversions, Transfers, Adjustments & Landed Costs
  const handleWhErr = (res, err) =>
    res.status(err instanceof WarehouseError ? err.status : 500).json({ error: err.message, code: err.code || 'WAREHOUSE_ERROR' });

  router.post('/api/v1/locations', requireAuth, (req, res) => {
    try {
      const location = createWarehouseEngine(getStockContext(req).stockDb).createLocation(req.body ?? {});
      res.status(201).json({ location });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/uoms', requireAuth, (req, res) => {
    try {
      const uom = createWarehouseEngine(getStockContext(req).stockDb).registerUom(req.body ?? {});
      res.status(201).json({ uom });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/locations/receive', requireAuth, (req, res) => {
    try {
      const balance = createWarehouseEngine(getStockContext(req).stockDb).receiveAtLocation(req.body ?? {});
      res.status(201).json({ balance });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/transfers', requireAuth, (req, res) => {
    try {
      const transfer = createWarehouseEngine(getStockContext(req).stockDb).dispatchTransfer(req.body ?? {});
      res.status(201).json({ transfer });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/transfers/:id/receive', requireAuth, (req, res) => {
    try {
      const transfer = createWarehouseEngine(getStockContext(req).stockDb).receiveTransfer(req.params.id);
      res.json({ transfer });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/adjustments', requireAuth, (req, res) => {
    try {
      const adjustment = createWarehouseEngine(getStockContext(req).stockDb).recordReasonAdjustment(req.body ?? {});
      res.status(201).json({ adjustment });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/landed-costs', requireAuth, (req, res) => {
    try {
      const allocation = createWarehouseEngine(getStockContext(req).stockDb).allocateLandedCost(req.body ?? {});
      res.status(201).json({ allocation });
    } catch (err) { handleWhErr(res, err); }
  });

  router.get('/api/v1/reorder-alerts', requireAuth, (req, res) => {
    try {
      const eng = createWarehouseEngine(getStockContext(req).stockDb);
      res.json({ alerts: eng.getReorderAlerts(), valuation: eng.getTotalValuationSummary() });
    } catch (err) { handleWhErr(res, err); }
  });

  router.get('/api/v1/outbox', requireAuth, (req, res) => {
    const { stockDb } = getStockContext(req);
    const rows = stockDb.prepare('SELECT * FROM stock_outbox ORDER BY id DESC LIMIT 100').all();
    res.json({ events: mapOutboxRecoveryRows(rows) });
  });

  router.post('/api/v1/outbox/dispatch', requireAuth, async (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for Stock accounting events.', code: 'STOCK_LEDGER_CONTEXT_REQUIRED' });
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await dispatchSharedOutbox(stockDb, {
        tableName: 'stock_outbox',
        sourceSystem: 'entry.stock',
        requestPrefix: 'req_stk',
        erpBooksBaseUrl: baseUrl,
        authHeaders,
        moduleGuid: req.headers['x-module-guid'] || req.body?.moduleGuid || null,
        limit: req.body?.limit || 25,
        ledgerId,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleWhErr(res, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', requireAuth, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const { stockDb } = getStockContext(req);
      const eng = createWarehouseEngine(stockDb);
      const summary = eng.getTotalValuationSummary();
      const pendRow = stockDb
        .prepare("SELECT COUNT(*) AS cnt FROM stock_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
        .get(asOfDate);
      const valCents = Number(summary?.totalValueCents || 0);
      res.json({
        asOfDate,
        moduleKey: 'entry.stock',
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
        balances: [
          {
            controlAccountRole: 'INVENTORY_ASSET',
            subledgerBalanceCents: valCents,
            subledgerBalance: Number((valCents / 100).toFixed(2)),
            activeContractCount: Number(summary?.itemCount || 0),
            pendingOutboxCount: Number(pendRow?.cnt || 0),
            pendingOutboxNetCents: 0,
            pendingOutboxNetAmount: 0,
          },
        ],
      });
    } catch (err) {
      handleWhErr(res, err);
    }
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
