/**
 * Entry.Payables Express Router (`apps/payables/app.js`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { fileURLToPath } from 'node:url';
import { openPayablesDatabase } from './db.js';
import { createPayablesService, PayablesError } from './service.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';
import {
  resolveTrustedErpBooksBaseUrl,
  resolveTrustedTreasuryBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createPayablesApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
  requireSubrole = null, requireCapabilityNode = null,
  getLedgerId,
  resolveProjectsService = null,
  resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }),
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'payables', `${slug}.db`);
      const payablesDb = openPayablesDatabase(dbPath);
      const service = createPayablesService(payablesDb);
      entry = { payablesDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof PayablesError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    if (Number.isInteger(err?.status) && err?.code) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal payables error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('payables', 'Entry.Payables')
      : (_req, _res, next) => next();
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('payables:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Payables outbox release authorisation is unavailable.',
        code: 'PAYABLES_OUTBOX_GUARD_UNAVAILABLE',
      });
  const batchReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('payables:batch:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Payables payment-batch release authorisation is unavailable.',
        code: 'PAYABLES_BATCH_RELEASE_GUARD_UNAVAILABLE',
      });

  function requireAuthorizedLedgerId(req) {
    let ledgerId;
    try {
      ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
    } catch (err) {
      throw new PayablesError(
        err?.message || 'An authorized ledger context is required for Payables Treasury hand-offs.',
        Number.isInteger(err?.status) ? err.status : 403,
        'PAYABLES_LEDGER_CONTEXT_REQUIRED'
      );
    }
    if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new PayablesError(
        'An authorized ledger context is required for Payables Treasury hand-offs.',
        403,
        'PAYABLES_LEDGER_CONTEXT_REQUIRED'
      );
    }
    return ledgerId;
  }

  function resolveReportScope(req) {
    const ledgerId = requireAuthorizedLedgerId(req);
    const trustedBookId = String(resolveSystemSlug?.(req) || req?.system?.slug || 'default').trim();
    const scopes = [
      req.query.bookId,
      req.query.entityId,
      req.headers['x-book-id'],
      req.headers['x-entity-id'],
    ].map((value) => (value !== null && value !== undefined ? String(value).trim() : '')).filter(Boolean);
    if (scopes.length === 0) throw new PayablesError('An explicit bookId or entityId scope is required.', 400, 'PAYABLES_SCOPE_REQUIRED');
    if (new Set(scopes.map((scope) => scope.toLowerCase())).size > 1) throw new PayablesError('Supplied book and entity scopes do not match.', 422, 'PAYABLES_SCOPE_MISMATCH');
    const requestedBookId = scopes[0];
    if (requestedBookId.toLowerCase() !== trustedBookId.toLowerCase()) {
      throw new PayablesError('The requested Payables book scope is not authorized.', 403, 'PAYABLES_BOOK_SCOPE_FORBIDDEN');
    }
    return { ledgerId, bookId: requestedBookId, entityId: requestedBookId };
  }

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Payables', moduleKey: 'entry.books.ap', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.books.ap',
    getDb: (req) => getContext(req).payablesDb,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.books.ap', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/suppliers', authMw, (req, res) => {
    try {
      const suppliers = getContext(req).payablesDb
        .prepare(`
          SELECT id, supplier_code AS supplierCode, legal_name AS legalName,
                 tax_id_ref AS taxIdRef, default_currency AS defaultCurrency,
                 net_days AS netDays, status, created_at AS createdAt,
                 bank_bsb AS bankBsb, bank_detail_status AS bankDetailStatus,
                 substr(bank_account_number, -4) AS bankAccountLast4,
                 bank_account_name AS bankAccountName, bank_verified_by AS bankVerifiedBy,
                 bank_verified_at AS bankVerifiedAt
          FROM payables_suppliers
          ORDER BY id DESC
        `)
        .all();
      res.json({ suppliers });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/suppliers/:id/bank-details', authMw, (req, res) => {
    try {
      const service = getContext(req).service;
      res.json({
        bankDetails: service.getSupplierBankDetails(req.params.id),
        history: service.listSupplierBankHistory(req.params.id),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/suppliers/:id/bank-details', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.updateSupplierBankDetails({
        supplierId: req.params.id,
        bankBsb: req.body?.bankBsb,
        bankAccountNumber: req.body?.bankAccountNumber,
        bankAccountName: req.body?.bankAccountName || '',
        actorId: req.user?.username || req.user?.id || 'system',
        reason: req.body?.reason || '',
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/suppliers/:id/bank-details/verify', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.verifySupplierBankDetails({
        supplierId: req.params.id,
        verifiedBy: req.user?.username || req.user?.id || '',
        decision: req.body?.decision || 'VERIFIED',
        reason: req.body?.reason || '',
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/suppliers/:id/statement', authMw, (req, res) => {
    try {
      const scope = resolveReportScope(req);
      res.json(getContext(req).service.getSupplierStatement({
        supplierId: req.params.id,
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
        ...scope,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reports/ap-ageing', authMw, (req, res) => {
    try {
      const scope = resolveReportScope(req);
      res.json(getContext(req).service.getApAgeing({
        asOfDate: req.query.asOf,
        ...scope,
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/invoices', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for Payables invoices.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      const invoices = getContext(req).payablesDb
        .prepare(`
          SELECT i.id, i.book_id AS bookId, i.ledger_id AS ledgerId,
                 i.supplier_id AS supplierId, s.legal_name AS supplierName,
                 i.invoice_number_raw AS invoiceNumber, i.invoice_date AS invoiceDate,
                 i.due_date AS dueDate, i.currency, i.subtotal_cents AS subtotalCents,
                 i.tax_cents AS taxCents, i.tax_treatment AS taxTreatment, i.total_cents AS totalCents,
                 i.match_status AS matchStatus, i.approval_status AS status,
                 i.posting_status AS postingStatus, i.books_event_id AS booksEventId,
                 i.journal_entry_id AS journalEntryId,
                 CASE WHEN i.posting_status = 'POSTED' AND i.approval_status = 'APPROVED'
                   AND i.match_status = 'MATCHED' AND i.books_event_id IS NOT NULL
                   AND i.journal_entry_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM payables_payment_items pi
                     WHERE pi.invoice_id = i.id AND pi.status != 'VOIDED')
                   THEN 1 ELSE 0 END AS eligibleForPayment,
                 i.created_at AS createdAt
          FROM payables_invoices i
          LEFT JOIN payables_suppliers s ON s.id = i.supplier_id
          WHERE i.ledger_id = ?
          ORDER BY i.id DESC
          LIMIT 100
        `)
        .all(ledgerId);
      res.json({ invoices });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/payment-batches', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for Payables payment batches.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      const batches = getContext(req).payablesDb
        .prepare(`
          SELECT b.id, b.book_id AS bookId, b.ledger_id AS ledgerId,
                 b.batch_number AS batchNumber, b.payment_date AS paymentDate,
                 b.payment_rail AS paymentRail, b.currency, b.total_cents AS totalCents,
                 (SELECT COUNT(*) FROM payables_payment_items pi WHERE pi.batch_id = b.id AND pi.status != 'VOIDED') AS itemCount,
                 b.status, b.prepared_by AS preparedBy, b.approved_by AS approvedBy,
                 b.created_at AS createdAt
          FROM payables_payment_batches b
          WHERE b.ledger_id = ?
          ORDER BY b.id DESC
          LIMIT 50
        `)
        .all(ledgerId);
      res.json({ batches });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/payment-batches/:id/items', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      const items = getContext(req).service.listPaymentBatchItems(req.params.id, ledgerId);
      res.json({ items });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/purchase-orders/:id/amendments', authMw, (req, res) => {
    try {
      res.json({ amendments: getContext(req).service.listPurchaseOrderAmendments(req.params.id) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/purchase-orders/:id/amend', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      res.json({
        purchaseOrder: getContext(req).service.amendPurchaseOrder({
          purchaseOrderId: req.params.id,
          subtotalCents: body.subtotalCents !== undefined ? body.subtotalCents : null,
          taxCents: body.taxCents !== undefined ? body.taxCents : null,
          orderDate: body.orderDate !== undefined ? body.orderDate : null,
          reason: body.reason || '',
          actorId: req.user?.username || req.user?.id || 'system',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/purchase-orders/:id/cancel', authMw, (req, res) => {
    try {
      res.json({
        purchaseOrder: getContext(req).service.cancelPurchaseOrder({
          purchaseOrderId: req.params.id,
          reason: req.body?.reason || '',
          actorId: req.user?.username || req.user?.id || 'system',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/purchase-orders/:id/close', authMw, (req, res) => {
    try {
      res.json({
        purchaseOrder: getContext(req).service.closePurchaseOrder({
          purchaseOrderId: req.params.id,
          reason: req.body?.reason || '',
          actorId: req.user?.username || req.user?.id || 'system',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/purchase-orders', authMw, (req, res) => {
    try {
      const purchaseOrders = getContext(req).payablesDb
        .prepare(`
          SELECT po.id, po.supplier_id AS supplierId, s.legal_name AS supplierName,
                 po.po_number AS poNumber, po.order_type AS orderType,
                 po.order_date AS orderDate, po.currency,
                 po.subtotal_cents AS subtotalCents, po.tax_cents AS taxCents,
                 po.total_cents AS totalCents, po.status, po.created_at AS createdAt
          FROM payables_purchase_orders po
          LEFT JOIN payables_suppliers s ON s.id = po.supplier_id
          ORDER BY po.id DESC
          LIMIT 100
        `)
        .all();
      res.json({ purchaseOrders });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/receipts', authMw, (req, res) => {
    try {
      const receipts = getContext(req).payablesDb
        .prepare(`
          SELECT r.id, r.purchase_order_id AS purchaseOrderId, po.po_number AS poNumber,
                 r.supplier_id AS supplierId, s.legal_name AS supplierName,
                 r.receipt_number AS receiptNumber, r.receipt_type AS receiptType,
                 r.received_cents AS receivedCents, r.received_by AS receivedBy,
                 r.inspection_status AS inspectionStatus, r.received_at AS receivedAt
          FROM payables_receipts r
          LEFT JOIN payables_purchase_orders po ON po.id = r.purchase_order_id
          LEFT JOIN payables_suppliers s ON s.id = r.supplier_id
          ORDER BY r.id DESC
          LIMIT 100
        `)
        .all();
      res.json({ receipts });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const rawAsOf = req.query.asOf !== undefined && req.query.asOf !== ''
        ? String(req.query.asOf).trim()
        : new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawAsOf)) {
        return res.status(400).json({
          error: 'Query parameter "asOf" must be a valid YYYY-MM-DD date.',
          code: 'PAYABLES_INVALID_AS_OF_DATE',
        });
      }
      const parsedDate = new Date(`${rawAsOf}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== rawAsOf) {
        return res.status(400).json({
          error: 'Query parameter "asOf" is not a calendar-valid date.',
          code: 'PAYABLES_INVALID_AS_OF_DATE',
        });
      }
      const rawGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
      const moduleGuid = rawGuid ? String(rawGuid).trim() : null;
      if (moduleGuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(moduleGuid)) {
        return res.status(400).json({
          error: 'moduleGuid must be a valid UUID when provided.',
          code: 'PAYABLES_INVALID_MODULE_GUID',
        });
      }

      const rawLedger = req.query.ledgerId ?? req.headers['x-ledger-id'] ?? null;
      if (rawLedger === null || rawLedger === undefined || String(rawLedger).trim() === '') {
        return res.status(400).json({
          error: 'An explicit authorized ledgerId is required for Payables reconciliation.',
          code: 'PAYABLES_SCOPE_REQUIRED',
        });
      }
      const parsedLedgerId = Number(rawLedger);
      if (!Number.isSafeInteger(parsedLedgerId) || parsedLedgerId <= 0) {
        return res.status(400).json({
          error: 'ledgerId must be a positive integer.',
          code: 'PAYABLES_SCOPE_REQUIRED',
        });
      }
      let ledgerId;
      try {
        ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : parsedLedgerId;
      } catch (err) {
        return res.status(Number.isInteger(err?.status) ? err.status : 403).json({
          error: err?.message || 'The requested Payables ledger scope is not authorized.',
          code: err?.code || 'PAYABLES_LEDGER_SCOPE_FORBIDDEN',
        });
      }
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0 || ledgerId !== parsedLedgerId) {
        return res.status(403).json({
          error: 'The requested Payables ledger scope is not authorized.',
          code: 'PAYABLES_LEDGER_SCOPE_FORBIDDEN',
        });
      }

      const trustedBookId = String(resolveSystemSlug?.(req) || req?.system?.slug || 'default').trim();
      const queryBookId = req.query.bookId !== undefined && req.query.bookId !== '' ? String(req.query.bookId).trim() : null;
      const queryEntityId = req.query.entityId !== undefined && req.query.entityId !== '' ? String(req.query.entityId).trim() : null;
      const headerBookId = req.headers['x-book-id'] ? String(req.headers['x-book-id']).trim() : null;
      const headerEntityId = req.headers['x-entity-id'] ? String(req.headers['x-entity-id']).trim() : null;
      const suppliedScopes = [queryBookId, queryEntityId, headerBookId, headerEntityId].filter(Boolean);
      if (suppliedScopes.length === 0) {
        return res.status(400).json({
          error: 'An explicit bookId or entityId scope is required for Payables reconciliation.',
          code: 'PAYABLES_SCOPE_REQUIRED',
        });
      }
      if (new Set(suppliedScopes.map((scope) => scope.toLowerCase())).size > 1) {
        return res.status(422).json({
          error: 'Supplied Payables book and entity scopes do not match.',
          code: 'PAYABLES_SCOPE_MISMATCH',
        });
      }
      const requestedBookId = suppliedScopes[0];
      if (requestedBookId.toLowerCase() !== trustedBookId.toLowerCase()) {
        return res.status(403).json({
          error: 'The requested Payables book scope is not authorized.',
          code: 'PAYABLES_BOOK_SCOPE_FORBIDDEN',
        });
      }

      res.json(getContext(req).service.getControlBalances({
        asOfDate: rawAsOf,
        moduleGuid,
        bookId: trustedBookId,
        ledgerId,
        entityId: trustedBookId,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/suppliers', authMw, (req, res) => {
    try {
      const supplier = getContext(req).service.createSupplier({ ...(req.body ?? {}), actor: req.user });
      res.status(201).json({ supplier });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/purchase-orders', authMw, (req, res) => {
    try {
      const po = getContext(req).service.createPurchaseOrder(req.body ?? {});
      res.status(201).json({ purchaseOrder: po });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/receipts', authMw, (req, res) => {
    try {
      const receipt = getContext(req).service.recordReceipt(req.body ?? {});
      res.status(201).json({ receipt });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables invoices.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const result = getContext(req).service.captureAndMatchInvoice({ ...(req.body ?? {}), ledgerId, actor: req.user });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices/:id/waive-match', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables invoices.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      res.json(getContext(req).service.waiveInvoiceMatchException({
        invoiceId: req.params.id,
        waivedBy: req.user?.username || req.user?.id || '',
        reason: req.body?.reason || '',
        ledgerId,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/invoices/:id/lines', authMw, (req, res) => {
    try {
      res.json({ lines: getContext(req).service.listInvoiceLines(req.params.id) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/project-cost-allocations', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : null;
      if (typeof getLedgerId === 'function' && (!Number.isSafeInteger(ledgerId) || ledgerId <= 0)) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables project cost allocations.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      res.json({
        allocations: getContext(req).service.listProjectCostAllocations({
          invoiceId: req.query.invoiceId ?? null,
          status: req.query.status || '',
          ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : null,
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/project-cost-allocations/dispatch', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : 1;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for project cost delivery.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const projectsService = typeof resolveProjectsService === 'function' ? resolveProjectsService(req) : null;
      res.json(getContext(req).service.dispatchProjectCostAllocations(projectsService, {
        actor: req.user,
        ledgerId,
        invoiceId: req.body?.invoiceId ?? req.query.invoiceId ?? null,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices/:id/project-cost-allocations/reverse', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : 1;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for project cost reversal.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const result = getContext(req).service.reverseInvoiceProjectCostAllocations({
        invoiceId: req.params.id,
        reason: req.body?.reason || '',
        actorId: req.user?.username || req.user?.id || 'system',
        effectiveDate: req.body?.effectiveDate || null,
        ledgerId,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches', authMw, (req, res) => {
    try {
      // Strip client-supplied actor fields and derive exclusively from req.user (Issue #71)
      const { preparedBy: _ignoredPrep, approvedBy: _ignoredAppr, approverId: _ignoredApprId, ...safeBody } = req.body ?? {};
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables payment batches.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const batch = getContext(req).service.createPaymentBatch({
        ...safeBody,
        ledgerId,
        preparedBy: req.user?.username || 'ap.processor',
      });
      res.status(201).json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/items', authMw, (req, res) => {
    try {
      const item = getContext(req).service.addPaymentItem({
        batchId: req.params.id,
        invoiceId: req.body?.invoiceId,
        createdBy: req.user?.username || 'ap.processor',
        ledgerId: typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN,
      });
      res.status(201).json({ item });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/submit', authMw, (req, res) => {
    try {
      const batch = getContext(req).service.submitPaymentBatchForApproval({
        batchId: req.params.id,
        actorId: req.user?.username || 'ap.processor',
        ledgerId: typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN,
      });
      res.json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/void', authMw, (req, res) => {
    try {
      const batch = getContext(req).service.voidPaymentBatch({
        batchId: req.params.id,
        actorId: req.user?.username || 'ap.processor',
        reason: req.body?.reason,
        ledgerId: typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN,
      });
      res.json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/approve', authMw, (req, res) => {
    try {
      const batch = getContext(req).service.approvePaymentBatch({
        batchId: req.params.id,
        approverId: req.user?.username || 'ap.approver',
        ledgerId: typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN,
      });
      res.json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });


  router.get('/api/v1/outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables outbox recovery.', code: 'PAYABLES_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      }
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const db = getContext(req).payablesDb;
      const rows = db.prepare(`
        SELECT * FROM payables_events_outbox
        WHERE ledger_id = ? AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT ?
      `).all(ledgerId, status, status, limit);
      const events = mapOutboxRecoveryRows(rows);
      res.json({ events });
    } catch (err) {
      handleError(res, req, err);
    }
  });
  router.post('/api/v1/outbox/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables accounting events.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const moduleGuid = resolveModuleGuid(req, 'payables');
      const out = await getContext(req).service.dispatchPayablesOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId, moduleGuid });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices/:id/capital-purchase-requests', authMw, (req, res) => {
    try {
      const result = getContext(req).service.requestCapitalPurchaseForAsset({
        ...(req.body ?? {}),
        invoiceId: req.params.id,
        actor: req.user,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices/:id/capital-purchase-requests/reverse', authMw, (req, res) => {
    try {
      const result = getContext(req).service.reverseCapitalPurchaseRequest({
        ...(req.body ?? {}),
        invoiceId: req.params.id,
        actor: req.user,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/capital-purchase-outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : null;
      res.json({
        requests: getContext(req).service.listCapitalPurchaseOutbox({
          ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : null,
          status: req.query.status || '',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/capital-purchase-outbox/dispatch', authMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : null;
      const out = await getContext(req).service.dispatchCapitalPurchaseOutbox({
        assetsBaseUrl: baseUrl,
        authHeaders,
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : null,
        actor: req.user,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/treasury-handoffs', authMw, batchReleaseMw, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const rawEntityId = req.headers['x-entity-id'];
      const entityId = rawEntityId ? String(rawEntityId).trim().slice(0, 80) : null;
      const result = getContext(req).service.handoffPaymentBatchToTreasury({
        batchId: req.params.id,
        releaserId: req.user?.username || '',
        entityId,
        ledgerId,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/treasury-handoffs', authMw, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      res.json({
        handoffs: getContext(req).service.listTreasuryHandoffs({
          ledgerId,
          status: req.query.status || '',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/treasury-handoffs/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedTreasuryBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const ledgerId = requireAuthorizedLedgerId(req);
      const moduleGuid = resolveModuleGuid(req, 'payables');
      const out = await getContext(req).service.dispatchPayablesTreasuryHandoffs({
        treasuryBaseUrl: baseUrl,
        authHeaders,
        ledgerId,
        moduleGuid,
        actor: req.user,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/internal/stock-receipt-confirmations', (req, res) => {
    try {
      const idempotencyKey = String(req.headers['idempotency-key'] || req.body?.idempotencyKey || '').trim();
      const moduleGuid = String(req.headers['x-module-guid'] || '').trim().toLowerCase();
      const hmacHeader = req.headers['x-entry-module-auth'];
      const validHmac = verifyModuleDispatchHeader(hmacHeader, {
        moduleKey: 'entry.stock',
        moduleGuid,
        idempotencyKey,
      });
      if (!validHmac) {
        return res.status(403).json({
          error: 'Valid Entry.Stock X-Entry-Module-Auth HMAC proof is required.',
          code: 'UNTRUSTED_STOCK_PRODUCER',
        });
      }
      const decision = evaluateCrossModuleAuthority({
        envelopeHeader: req.headers['x-entry-security-envelope'] || '',
        legacyModuleAuthHeader: '',
        expectedRecipientModule: 'entry.books.ap',
        expectedCapability: 'payables:stock_receipt:confirm',
        producerModule: 'entry.stock',
        producerGuid: moduleGuid,
        idempotencyKey,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || '',
        ledgerId: req.body?.ledgerId === undefined || req.body?.ledgerId === null ? null : Number(req.body.ledgerId),
        transport: 'async',
        allowLegacyV1: false,
      });
      if (!decision.allowed) {
        return res.status(403).json({
          error: decision.reason,
          code: 'UNTRUSTED_STOCK_PRODUCER',
        });
      }
      req.crossModuleAuth = decision;
      const result = getContext(req).service.ingestStockGoodsReceiptConfirmation({
        ...(req.body ?? {}),
        idempotencyKey,
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  router.getServiceForRequest = (req) => getContext(req).service;

  router.closeAll = () => {
    for (const { payablesDb } of dbCache.values()) {
      try { payablesDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
