/**
 * Durable Stock -> Projects project-material cost attribution dispatcher (#1116).
 *
 * Stock persists immutable actual-consumption/return attribution rows in the same
 * transaction as the physical movement and Books intent. Once Books acknowledges
 * the source movement journal, this bridge delivers a signed HTTP cost event to
 * Entry.Projects.
 */

import {
  assertTrustedServiceUrl,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
  CROSS_MODULE_ENVELOPE_HEADER,
} from '../../packages/shared-config/index.js';
import { utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
  validateStockProjectMaterialCostPayload,
} from '../../src/models/shared/cross-module-contracts.js';

export function buildStockProjectMaterialCostPayload(row, booksOutbox) {
  const payload = {
    contractVersion: PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
    eventType: row.event_type,
    sourceSystem: 'entry.stock',
    idempotencyKey: row.idempotency_key,
    entityId: row.entity_id,
    bookId: row.book_id,
    ledgerId: Number(row.ledger_id),
    sourceAllocationId: row.source_allocation_id,
    sourceVersion: 1,
    projectRequestId: Number(row.project_request_id),
    stockRequestId: Number(row.stock_request_id),
    stockRequestLineId: Number(row.stock_request_line_id),
    projectId: Number(row.project_id),
    wbsElementId: Number(row.wbs_element_id),
    projectCode: row.project_code,
    wbsCode: row.wbs_code,
    stockMovementId: Number(row.stock_movement_id),
    stockItemId: Number(row.stock_item_id),
    sku: row.sku,
    quantity: Number(row.quantity),
    unitCostCents: Number(row.unit_cost_cents),
    amountCents: Number(row.amount_cents),
    costingMethod: row.costing_method,
    currency: row.currency || 'AUD',
    warehouseCode: row.warehouse_code,
    effectiveDate: row.effective_date,
    sourceBooksEventId: Number(booksOutbox.ledgerEventId),
    journalEntryId: Number(booksOutbox.journalEntryId),
    ...(row.event_type === 'STOCK_PROJECT_MATERIAL_RETURNED'
      ? { originalMovementId: Number(row.original_movement_id), reason: row.reason }
      : {}),
  };
  const check = validateStockProjectMaterialCostPayload(payload);
  if (!check.valid) {
    const error = new Error(`Invalid Stock-Project material cost payload: ${check.errors.join(' ')}`);
    error.status = 422;
    error.code = 'STOCK_PROJECT_MATERIAL_COST_CONTRACT_INVALID';
    error.details = { errors: check.errors };
    throw error;
  }
  return payload;
}

export async function dispatchStockProjectMaterialCosts(
  stockDb,
  {
    projectsBaseUrl,
    moduleGuid = null,
    tenantErpGuid = null,
    authHeaders = {},
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    maxAttempts = 5,
  } = {}
) {
  const cleanOrigin = assertTrustedServiceUrl(projectsBaseUrl, { allowLoopback: true });
  const parsedPath = new URL(String(projectsBaseUrl).trim()).pathname.replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}${parsedPath}/api/v1/internal/stock-material-costs`;
  const rows = stockDb.prepare(`
    SELECT * FROM stock_project_material_attributions
    WHERE status IN ('pending', 'failed') AND attempts < ?
      AND (? IS NULL OR ledger_id = ?)
    ORDER BY id ASC LIMIT ?
  `).all(
    Number(maxAttempts),
    ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
    ledgerId === null || ledgerId === undefined ? null : Number(ledgerId),
    Number(limit)
  );

  let delivered = 0;
  let failed = 0;
  let deadLettered = 0;
  let pendingBooks = 0;
  const results = [];

  for (const row of rows) {
    const booksOutbox = stockDb.prepare(`
      SELECT id, event_type AS eventType, ledger_event_id AS ledgerEventId, journal_entry_id AS journalEntryId
      FROM stock_inventory_outbox
      WHERE ledger_id = ? AND aggregate_id = ? AND status = 'posted'
        AND ledger_event_id IS NOT NULL AND ledger_event_id > 0
        AND journal_entry_id IS NOT NULL AND journal_entry_id > 0
      ORDER BY id DESC LIMIT 1
    `).get(Number(row.ledger_id), Number(row.stock_movement_id));
    if (!booksOutbox) {
      stockDb.prepare(`
        UPDATE stock_project_material_attributions
        SET last_error = 'STOCK_BOOKS_EVENT_NOT_POSTED'
        WHERE id = ? AND status IN ('pending', 'failed')
      `).run(Number(row.id));
      pendingBooks += 1;
      results.push({ attributionId: Number(row.id), status: 'pending_books' });
      continue;
    }

    let payload;
    try {
      payload = buildStockProjectMaterialCostPayload(row, booksOutbox);
    } catch (error) {
      const message = String(error?.message || error).slice(0, 1000);
      stockDb.prepare(`
        UPDATE stock_project_material_attributions
        SET status = 'dead_letter', attempts = attempts + 1, last_error = ?
        WHERE id = ?
      `).run(message, Number(row.id));
      deadLettered += 1;
      results.push({ attributionId: Number(row.id), status: 'dead_letter', error: message });
      continue;
    }

    const cleanGuid = moduleGuid ? String(moduleGuid).trim().toLowerCase() : '';
    const hmacHeader = signModuleDispatchHeader({
      moduleKey: 'entry.stock',
      moduleGuid: cleanGuid,
      idempotencyKey: row.idempotency_key,
    });
    const securityEnvelope = signCrossModuleEnvelope({
      producerModule: 'entry.stock',
      producerGuid: cleanGuid,
      recipientModule: 'entry.projects',
      capability: 'projects:cost:attribute',
      idempotencyKey: row.idempotency_key,
      tenantErpGuid: String(tenantErpGuid || row.entity_id || 'default').trim().toLowerCase(),
      ledgerId: Number(row.ledger_id),
      transport: 'async',
    });

    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': row.idempotency_key,
          'X-Entry-Module-Auth': hmacHeader,
          [CROSS_MODULE_ENVELOPE_HEADER]: securityEnvelope,
          ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
        },
        body: JSON.stringify(payload),
      });
      let body = null;
      try { body = await resp.json(); } catch { body = null; }
      const costEntryId = Number(body?.costEntryId || body?.link?.costEntryId);
      const outboxEventId = Number(body?.outboxEvent?.outboxEventId || body?.link?.outboxEventId);
      if (resp.ok && Number.isSafeInteger(costEntryId) && costEntryId > 0 && Number.isSafeInteger(outboxEventId) && outboxEventId > 0) {
        stockDb.prepare(`
          UPDATE stock_project_material_attributions
          SET status = 'delivered', attempts = attempts + 1, last_error = '',
              source_books_event_id = ?, journal_entry_id = ?,
              project_cost_entry_id = ?, project_cost_outbox_event_id = ?, delivered_at = ?
          WHERE id = ?
        `).run(
          Number(booksOutbox.ledgerEventId),
          Number(booksOutbox.journalEntryId),
          costEntryId,
          outboxEventId,
          utcNowIso(),
          Number(row.id)
        );
        delivered += 1;
        results.push({
          attributionId: Number(row.id),
          status: 'delivered',
          projectCostEntryId: costEntryId,
          projectCostOutboxEventId: outboxEventId,
          idempotentReplay: Boolean(body?.idempotentReplay),
        });
      } else {
        const message = String(body?.error?.message || body?.error || `HTTP ${resp.status}`).slice(0, 1000);
        const permanent = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
        const nextStatus = permanent || Number(row.attempts) + 1 >= Number(maxAttempts) ? 'dead_letter' : 'failed';
        stockDb.prepare(`
          UPDATE stock_project_material_attributions
          SET status = ?, attempts = attempts + 1, last_error = ?
          WHERE id = ?
        `).run(nextStatus, message, Number(row.id));
        if (nextStatus === 'dead_letter') deadLettered += 1; else failed += 1;
        results.push({ attributionId: Number(row.id), status: nextStatus, error: message });
      }
    } catch (error) {
      const message = String(error?.message || error).slice(0, 1000);
      const nextStatus = Number(row.attempts) + 1 >= Number(maxAttempts) ? 'dead_letter' : 'failed';
      stockDb.prepare(`
        UPDATE stock_project_material_attributions
        SET status = ?, attempts = attempts + 1, last_error = ?
        WHERE id = ?
      `).run(nextStatus, message, Number(row.id));
      if (nextStatus === 'dead_letter') deadLettered += 1; else failed += 1;
      results.push({ attributionId: Number(row.id), status: nextStatus, error: message });
    }
  }

  return {
    processed: rows.length,
    delivered,
    failed,
    deadLettered,
    pendingBooks,
    results,
  };
}
