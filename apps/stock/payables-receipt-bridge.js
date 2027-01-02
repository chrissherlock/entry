/**
 * Durable Stock -> Payables Goods-Receipt Confirmation Outbox & Signed HTTP Dispatcher (#1120).
 *
 * Enforces ADR-0036 inter-module trust: Stock persists physical receipt confirmations
 * and returns locally in `stock_payables_receipt_outbox` and dispatches them over
 * signed HTTP (`X-Entry-Module-Auth` + `v2` `X-Entry-Security-Envelope`) to Payables.
 */

import crypto from 'node:crypto';
import { HttpError, utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertTrustedServiceUrl,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { getCurrentTraceContext, serializeCurrentTraceContext } from '../../packages/shared-runtime/index.js';
import {
  PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
  validateStockGoodsReceiptConfirmation,
} from '../../src/models/shared/cross-module-contracts.js';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export function enqueueStockGoodsReceiptConfirmation(stockDb, rawPayload = {}) {
  const payload = {
    contractVersion: PAYABLES_STOCK_RECEIPT_CONTRACT_VERSION,
    eventType: rawPayload.eventType || 'STOCK_GOODS_RECEIPT_CONFIRMED',
    sourceSystem: 'entry.stock',
    idempotencyKey: String(rawPayload.idempotencyKey || '').trim(),
    entityId: String(rawPayload.entityId || 'default').trim(),
    ledgerId: Number(rawPayload.ledgerId || 1),
    bookId: String(rawPayload.bookId || 'default').trim(),
    supplierId: Number(rawPayload.supplierId),
    purchaseOrderId: Number(rawPayload.purchaseOrderId),
    poNumber: String(rawPayload.poNumber || '').trim(),
    receiptNumber: String(rawPayload.receiptNumber || '').trim(),
    stockMovementId: Number(rawPayload.stockMovementId),
    sku: String(rawPayload.sku || '').trim(),
    acceptedQuantity: Number(rawPayload.acceptedQuantity ?? 0),
    rejectedQuantity: Number(rawPayload.rejectedQuantity ?? 0),
    uom: String(rawPayload.uom || 'EA').trim(),
    warehouseCode: String(rawPayload.warehouseCode || 'MAIN').trim(),
    unitCostCents: Number(rawPayload.unitCostCents ?? 0),
    landedCostCents: Number(rawPayload.landedCostCents ?? 0),
    confirmedValueCents: Number(
      rawPayload.confirmedValueCents !== undefined
        ? rawPayload.confirmedValueCents
        : Math.round(Number(rawPayload.acceptedQuantity ?? 0) * Number(rawPayload.unitCostCents ?? 0)) +
            Number(rawPayload.landedCostCents ?? 0)
    ),
    inspectionStatus: String(rawPayload.inspectionStatus || 'PASSED').trim().toUpperCase(),
    effectiveDate: String(rawPayload.effectiveDate || utcNowIso().slice(0, 10)).slice(0, 10),
    ...(rawPayload.reason ? { reason: String(rawPayload.reason).trim() } : {}),
  };

  const check = validateStockGoodsReceiptConfirmation(payload);
  if (!check.valid) {
    throw new HttpError(
      `Invalid Stock-Payables receipt confirmation payload: ${check.errors.join(' ')}`,
      422,
      'STOCK_PAYABLES_CONTRACT_INVALID',
      { errors: check.errors }
    );
  }

  const payloadJson = JSON.stringify(payload);
  const payloadHash = sha256Hex(payloadJson);

  const existing = stockDb
    .prepare(
      `SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
              payload_sha256 AS payloadSha256, status, payables_receipt_id AS payablesReceiptId
       FROM stock_payables_receipt_outbox
       WHERE idempotency_key = ?`
    )
    .get(payload.idempotencyKey);

  if (existing) {
    if (existing.payloadSha256 !== payloadHash) {
      throw new HttpError(
        `Idempotency key "${payload.idempotencyKey}" was already used for a different Stock-Payables receipt payload.`,
        409,
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return { ...existing, idempotentReplay: true, payload };
  }

  const info = stockDb
    .prepare(`
      INSERT INTO stock_payables_receipt_outbox (
        idempotency_key, event_type, entity_id, ledger_id, book_id,
        supplier_id, purchase_order_id, po_number, receipt_number, stock_movement_id,
        sku, accepted_quantity, rejected_quantity, uom, warehouse_code,
        unit_cost_cents, landed_cost_cents, confirmed_value_cents,
        inspection_status, effective_date, payload_json, payload_sha256, trace_context_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      payload.idempotencyKey,
      payload.eventType,
      payload.entityId,
      payload.ledgerId,
      payload.bookId,
      payload.supplierId,
      payload.purchaseOrderId,
      payload.poNumber,
      payload.receiptNumber,
      payload.stockMovementId,
      payload.sku,
      payload.acceptedQuantity,
      payload.rejectedQuantity,
      payload.uom,
      payload.warehouseCode,
      payload.unitCostCents,
      payload.landedCostCents,
      payload.confirmedValueCents,
      payload.inspectionStatus,
      payload.effectiveDate,
      payloadJson,
      payloadHash,
      serializeCurrentTraceContext()
    );

  return {
    id: Number(info.lastInsertRowid),
    idempotencyKey: payload.idempotencyKey,
    eventType: payload.eventType,
    status: 'pending',
    payablesReceiptId: null,
    idempotentReplay: false,
    payload,
  };
}

export async function dispatchStockPayablesReceiptOutbox(
  stockDb,
  {
    payablesBaseUrl,
    moduleGuid = null,
    tenantErpGuid = null,
    authHeaders = {},
    fetchImpl = globalThis.fetch,
    limit = 25,
    maxAttempts = 5,
    traceContext = null,
  } = {}
) {
  const cleanOrigin = assertTrustedServiceUrl(payablesBaseUrl, { allowLoopback: true });
  const parsedPath = new URL(String(payablesBaseUrl).trim()).pathname.replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}${parsedPath}/api/v1/internal/stock-receipt-confirmations`;

  const dispatchTrace = getCurrentTraceContext() || (traceContext?.traceId ? traceContext : null);
  const rows = stockDb
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, ledger_id AS ledgerId,
             entity_id AS entityId, payload_json AS payloadJson, trace_context_json AS traceContextJson, attempts
      FROM stock_payables_receipt_outbox
      WHERE status IN ('pending', 'failed') AND attempts < ?
      ORDER BY id ASC
      LIMIT ?
    `)
    .all(Number(maxAttempts), Number(limit));

  let delivered = 0;
  let failed = 0;
  let deadLettered = 0;
  const results = [];

  for (const row of rows) {
    let rowTrace = dispatchTrace;
    try {
      const parsed = row.traceContextJson ? JSON.parse(row.traceContextJson) : null;
      if (parsed && /^[a-f0-9]{32}$/i.test(String(parsed.traceId || ''))) rowTrace = parsed;
    } catch { /* fall back to dispatch trace */ }
    const cleanGuid = moduleGuid ? String(moduleGuid).trim().toLowerCase() : '';
    const hmacHeader = signModuleDispatchHeader({
      moduleKey: 'entry.stock',
      moduleGuid: cleanGuid,
      idempotencyKey: row.idempotencyKey,
    });
    const securityEnvelope = signCrossModuleEnvelope({
      producerModule: 'entry.stock',
      producerGuid: cleanGuid,
      recipientModule: 'entry.books.ap',
      capability: 'payables:stock_receipt:confirm',
      idempotencyKey: row.idempotencyKey,
      tenantErpGuid: String(tenantErpGuid || row.entityId || '').trim().toLowerCase(),
      ledgerId: Number(row.ledgerId),
      transport: 'async',
    });

    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': row.idempotencyKey,
          ...(rowTrace?.traceId ? { 'X-Trace-Id': rowTrace.traceId } : {}),
          'X-Entry-Module-Auth': hmacHeader,
          [CROSS_MODULE_ENVELOPE_HEADER]: securityEnvelope,
          ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
        },
        body: row.payloadJson,
      });

      let body = null;
      try {
        body = await resp.json();
      } catch {
        body = null;
      }

      if (resp.ok && Number.isSafeInteger(Number(body?.receipt?.id || body?.payablesReceiptId))) {
        const payablesReceiptId = Number(body?.receipt?.id || body?.payablesReceiptId);
        stockDb
          .prepare(`
            UPDATE stock_payables_receipt_outbox
            SET status = 'delivered', attempts = attempts + 1,
                payables_receipt_id = ?, last_error = '', delivered_at = ?
            WHERE id = ?
          `)
          .run(payablesReceiptId, utcNowIso(), row.id);
        delivered += 1;
        results.push({ outboxId: row.id, status: 'delivered', payablesReceiptId, idempotentReplay: Boolean(body?.idempotentReplay) });
      } else {
        const errMsg = String(body?.error?.message || body?.error || `HTTP ${resp.status}`);
        const isPermanent = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
        const nextStatus = isPermanent || Number(row.attempts) + 1 >= Number(maxAttempts) ? 'dead_letter' : 'failed';
        stockDb
          .prepare(`
            UPDATE stock_payables_receipt_outbox
            SET status = ?, attempts = attempts + 1, last_error = ?
            WHERE id = ?
          `)
          .run(nextStatus, errMsg, row.id);
        if (nextStatus === 'dead_letter') deadLettered += 1;
        else failed += 1;
        results.push({ outboxId: row.id, status: nextStatus, error: errMsg });
      }
    } catch (err) {
      const errMsg = String(err?.message || err);
      const nextStatus = Number(row.attempts) + 1 >= Number(maxAttempts) ? 'dead_letter' : 'failed';
      stockDb
        .prepare(`
          UPDATE stock_payables_receipt_outbox
          SET status = ?, attempts = attempts + 1, last_error = ?
          WHERE id = ?
        `)
        .run(nextStatus, errMsg, row.id);
      if (nextStatus === 'dead_letter') deadLettered += 1;
      else failed += 1;
      results.push({ outboxId: row.id, status: nextStatus, error: errMsg });
    }
  }

  return {
    processed: rows.length,
    delivered,
    failed,
    deadLettered,
    results,
  };
}
