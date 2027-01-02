/**
 * Entry.Assets Core Service (`apps/assets/service.js`).
 *
 * Implements asset capitalization and persists an optional sourceProjectId reference for manual/target Projects CIP commissioning. The automatic Projects-to-Assets producer/receiver hand-off is not wired (#1114).
 * exact integer-cent Straight-Line & Diminishing Value depreciation, disposals,
 * `control-reconciliation 1.1` NBV tie-out, and transactional outbox dispatch.
 */

import crypto from 'node:crypto';
import { dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import { validatePayablesCapitalPurchaseRequest } from '../../src/models/shared/cross-module-contracts.js';
import { deriveAuthenticatedActorContext, recordModuleAuditEvent } from '../../src/models/shared/module-audit-adapter.js';

export class AssetsError extends Error {
  constructor(message, status = 400, code = 'ASSETS_ERROR') {
    super(message);
    this.name = 'AssetsError';
    this.status = status;
    this.code = code;
  }
}

function roundHalfUpBigInt(num, den) {
  const q = num / den;
  const r = num % den;
  return r * 2n >= den ? q + 1n : q;
}

export function createAssetsService(db) {
  function getAsset(id) {
    const row = db
      .prepare(`
        SELECT id, book_id AS bookId, asset_code AS assetCode, name, asset_class AS assetClass,
               acquisition_date AS acquisitionDate, cost_cents AS costCents,
               residual_value_cents AS residualValueCents, useful_life_months AS usefulLifeMonths,
               depreciation_method AS depreciationMethod,
               accumulated_depreciation_cents AS accumulatedDepreciationCents,
               accumulated_impairment_cents AS accumulatedImpairmentCents,
               ledger_id AS ledgerId,
               source_project_id AS sourceProjectId, status,
               source_system AS sourceSystem, source_record_id AS sourceRecordId,
               source_version AS sourceVersion, source_event_id AS sourceEventId,
               depreciation_basis_cents AS depreciationBasisCents,
               disposed_date AS disposedDate, disposal_proceeds_cents AS disposalProceedsCents,
               disposal_gain_loss_cents AS disposalGainLossCents
        FROM fixed_assets WHERE id = ?
      `)
      .get(Number(id));
    if (!row) return null;
    return {
      ...row,
      netBookValueCents: row.status === 'ACTIVE'
        ? row.costCents - row.accumulatedDepreciationCents - row.accumulatedImpairmentCents
        : 0,
    };
  }

  function capitalizeAsset({
    bookId = 'default',
    assetCode,
    name,
    assetClass = 'EQUIPMENT',
    acquisitionDate = utcNowIso().slice(0, 10),
    costCents,
    residualValueCents = 0,
    usefulLifeMonths = 60,
    depreciationMethod = 'STRAIGHT_LINE',
    sourceProjectId = null,
    emitOutbox = true,
    ledgerId = 1,
    actor = null,
  } = {}) {
    const cost = Math.round(Number(costCents || 0));
    const residual = Math.max(0, Math.round(Number(residualValueCents || 0)));
    if (cost <= 0) throw new AssetsError('Asset costCents must be positive.', 400, 'INVALID_COST');
    if (residual > cost) throw new AssetsError('Residual value cannot exceed cost.', 400, 'INVALID_RESIDUAL');
    const code = String(assetCode || `FA-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();
    const acqDate = String(acquisitionDate).slice(0, 10);

    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO fixed_assets (
            book_id, asset_code, name, asset_class, acquisition_date, cost_cents,
            residual_value_cents, useful_life_months, depreciation_method, source_project_id, ledger_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(bookId),
          code,
          String(name || code).trim(),
          String(assetClass).toUpperCase(),
          acqDate,
          cost,
          residual,
          Math.max(1, Math.round(Number(usefulLifeMonths || 60))),
          String(depreciationMethod || 'STRAIGHT_LINE').toUpperCase(),
          sourceProjectId ? Number(sourceProjectId) : null,
          Number(ledgerId) || 1
        );
      const assetId = Number(info.lastInsertRowid);
      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `fa_cap_${assetId}_${code}`;
        const oInfo = db
          .prepare(`
            INSERT INTO asset_events_outbox (
              idempotency_key, event_type, asset_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'ASSET_CAPITALIZED', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            assetId,
            String(bookId),
            Number(ledgerId),
            acqDate,
            code,
            `Capitalize fixed asset ${name || code}`,
            JSON.stringify({ assetId, sourceProjectId, amountCents: cost })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'asset_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'assets.asset.capitalize',
          sourceRecordRef: `fixed_assets:${assetId}`,
          sourceEventRef: `asset_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:assets.internal',
        });
      }
      return { asset: getAsset(assetId), outboxEvent };
    });
  }

  function runMonthlyDepreciation({ assetId, periodDate = utcNowIso().slice(0, 10), emitOutbox = true, ledgerId = 1, actor = null, reason = '' } = {}) {
    const asset = getAsset(assetId);
    if (!asset) throw new AssetsError(`Asset #${assetId} not found.`, 404, 'ASSET_NOT_FOUND');
    if (asset.status !== 'ACTIVE') throw new AssetsError('Cannot depreciate non-active asset.', 409, 'ASSET_NOT_ACTIVE');

    const depreciableRemaining = Math.max(0, asset.netBookValueCents - asset.residualValueCents);
    if (depreciableRemaining === 0) {
      return { asset, depreciationCents: 0, outboxEvent: null };
    }

    let depCents;
    if (asset.depreciationMethod === 'DIMINISHING_VALUE') {
      // AU 200% diminishing value: (NBV * 2 / usefulLifeYears) / 12 = NBV * 2 / usefulLifeMonths
      depCents = Number(roundHalfUpBigInt(BigInt(asset.netBookValueCents) * 2n, BigInt(asset.usefulLifeMonths)));
    } else {
      const depreciableBase = (asset.depreciationBasisCents ?? asset.costCents) - asset.residualValueCents;
      depCents = Number(roundHalfUpBigInt(BigInt(depreciableBase), BigInt(asset.usefulLifeMonths)));
    }
    depCents = Math.min(depreciableRemaining, Math.max(1, depCents));

    const cleanDate = String(periodDate).slice(0, 10);
    return withTransaction(db, () => {
      // #247: Enforce idempotency per (asset_id, period_date)
      const existingRun = db
        .prepare('SELECT id, depreciation_cents AS depreciationCents, closing_nbv_cents AS closingNbvCents FROM asset_depreciation_runs WHERE asset_id = ? AND period_date = ?')
        .get(asset.id, cleanDate);
      if (existingRun) {
        const existingOutbox = db
          .prepare('SELECT id AS outboxEventId, idempotency_key AS idempotencyKey FROM asset_events_outbox WHERE idempotency_key = ?')
          .get(`fa_dep_${asset.id}_${cleanDate}`);
        return {
          asset: getAsset(asset.id),
          depreciationCents: existingRun.depreciationCents,
          outboxEvent: existingOutbox || null,
          idempotentReplay: true,
        };
      }

      const nextAccum = asset.accumulatedDepreciationCents + depCents;
      const closingNbv = asset.costCents - nextAccum;
      db.prepare('UPDATE fixed_assets SET accumulated_depreciation_cents = ? WHERE id = ?').run(nextAccum, asset.id);
      db.prepare('INSERT INTO asset_depreciation_runs (asset_id, period_date, depreciation_cents, closing_nbv_cents) VALUES (?, ?, ?, ?)')
        .run(asset.id, cleanDate, depCents, closingNbv);

      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `fa_dep_${asset.id}_${cleanDate}`;
        const oInfo = db
          .prepare(`
            INSERT INTO asset_events_outbox (
              idempotency_key, event_type, asset_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'ASSET_DEPRECIATION_POSTED', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            asset.id,
            asset.bookId,
            Number(ledgerId),
            cleanDate,
            `${asset.assetCode}-${cleanDate}`,
            `Monthly depreciation for ${asset.name}`,
            JSON.stringify({ assetId: asset.id, periodDate: cleanDate, amountCents: depCents })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'asset_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'assets.depreciation.run',
          sourceRecordRef: `fixed_assets:${asset.id}:${cleanDate}`,
          sourceEventRef: `asset_events_outbox:${outboxEvent.outboxEventId}`,
          reason: reason || (actor ? '' : 'Scheduled monthly depreciation run'),
          fallbackSystemActorId: 'system:assets.depreciation',
          fallbackSystemLabel: 'Assets Scheduled Depreciation',
        });
      }
      return { asset: getAsset(asset.id), depreciationCents: depCents, outboxEvent, idempotentReplay: false };
    });
  }

  function impairAsset({ assetId, periodDate = utcNowIso().slice(0, 10), amountCents = null, recoverableAmountCents = null, emitOutbox = true, ledgerId = 1, actor = null, reason = '' } = {}) {
    const asset = getAsset(assetId);
    if (!asset) throw new AssetsError(`Asset #${assetId} not found.`, 404, 'ASSET_NOT_FOUND');
    if (asset.status !== 'ACTIVE') throw new AssetsError('Cannot impair a non-active asset.', 409, 'ASSET_NOT_ACTIVE');
    const carrying = asset.netBookValueCents;
    const impairment = amountCents !== null
      ? Math.round(Number(amountCents))
      : carrying - Math.round(Number(recoverableAmountCents));
    if (!Number.isSafeInteger(impairment) || impairment <= 0) throw new AssetsError('Impairment amount must be positive.', 400, 'INVALID_IMPAIRMENT_AMOUNT');
    if (impairment > carrying) throw new AssetsError('Impairment cannot exceed carrying amount.', 422, 'IMPAIRMENT_EXCEEDS_CARRYING_AMOUNT');
    const cleanDate = String(periodDate).slice(0, 10);
    return withTransaction(db, () => {
      const idem = `fa_imp_${asset.id}_${cleanDate}`;
      const existing = db.prepare('SELECT id AS outboxEventId, idempotency_key AS idempotencyKey FROM asset_events_outbox WHERE idempotency_key = ?').get(idem);
      if (existing) return { asset, impairmentCents: impairment, outboxEvent: existing, idempotentReplay: true };
      db.prepare('UPDATE fixed_assets SET accumulated_impairment_cents = accumulated_impairment_cents + ? WHERE id = ?').run(impairment, asset.id);
      let outboxEvent = null;
      if (emitOutbox) {
        const oInfo = db.prepare(`
          INSERT INTO asset_events_outbox (
            idempotency_key, event_type, asset_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json
          ) VALUES (?, 'ASSET_IMPAIRED', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          idem, asset.id, asset.bookId, Number(ledgerId), cleanDate, `${asset.assetCode}-IMP`,
          `Impair fixed asset ${asset.name}`,
          JSON.stringify({ assetId: asset.id, periodDate: cleanDate, amountCents: impairment, carryingAmountBeforeCents: carrying, carryingAmountAfterCents: carrying - impairment })
        );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'asset_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'assets.asset.impair', sourceRecordRef: `fixed_assets:${asset.id}`,
          sourceEventRef: `asset_events_outbox:${outboxEvent.outboxEventId}`,
          reason: reason || '', fallbackSystemActorId: 'system:assets.internal',
        });
      }
      return { asset: getAsset(asset.id), impairmentCents: impairment, outboxEvent, idempotentReplay: false };
    });
  }

  function reverseAssetEvent({ outboxEventId, reversalDate = utcNowIso().slice(0, 10), reason = '', emitOutbox = true, ledgerId = 1, actor = null } = {}) {
    const original = db.prepare('SELECT * FROM asset_events_outbox WHERE id = ?').get(Number(outboxEventId));
    if (!original) throw new AssetsError('Assets outbox event not found.', 404, 'ASSET_EVENT_NOT_FOUND');
    if (original.status !== 'posted' || !original.ledger_event_id) throw new AssetsError('Only a posted Assets event with a Books acknowledgement can be reversed.', 409, 'ASSET_EVENT_NOT_POSTED');
    if (original.reversal_of_outbox_id) throw new AssetsError('A reversal event cannot itself be reversed here.', 409, 'ASSET_REVERSAL_CHAIN_NOT_SUPPORTED');
    const existing = db.prepare('SELECT id AS outboxEventId, idempotency_key AS idempotencyKey FROM asset_events_outbox WHERE reversal_of_outbox_id = ?').get(original.id);
    if (existing) return { outboxEvent: existing, idempotentReplay: true, originalOutboxEventId: Number(original.id) };
    if (original.event_type === 'ASSET_CAPITALIZED') throw new AssetsError('Capitalisation reversal is not supported while the asset register entry stands.', 409, 'ASSET_CAPITALISATION_REVERSAL_NOT_SUPPORTED');
    const asset = getAsset(original.asset_id);
    if (!asset) throw new AssetsError('Asset not found.', 404, 'ASSET_NOT_FOUND');
    const payload = JSON.parse(original.payload_json || '{}');
    const cleanDate = String(reversalDate).slice(0, 10);
    const idem = `fa_rev_${original.id}`;
    return withTransaction(db, () => {
      if (original.event_type === 'ASSET_DEPRECIATION_POSTED') {
        if (asset.status !== 'ACTIVE') throw new AssetsError('Cannot reverse depreciation on a non-active asset.', 409, 'ASSET_NOT_ACTIVE');
        const amount = Number(payload.amountCents || 0);
        if (amount > asset.accumulatedDepreciationCents) throw new AssetsError('Reversal exceeds accumulated depreciation.', 422, 'ASSET_REVERSAL_EXCEEDS_CARRYING_FACT');
        db.prepare('UPDATE fixed_assets SET accumulated_depreciation_cents = accumulated_depreciation_cents - ? WHERE id = ?').run(amount, asset.id);
      } else if (original.event_type === 'ASSET_IMPAIRED') {
        if (asset.status !== 'ACTIVE') throw new AssetsError('Cannot reverse impairment on a non-active asset.', 409, 'ASSET_NOT_ACTIVE');
        const amount = Number(payload.amountCents || 0);
        if (amount > asset.accumulatedImpairmentCents) throw new AssetsError('Reversal exceeds accumulated impairment.', 422, 'ASSET_REVERSAL_EXCEEDS_CARRYING_FACT');
        db.prepare('UPDATE fixed_assets SET accumulated_impairment_cents = accumulated_impairment_cents - ? WHERE id = ?').run(amount, asset.id);
      } else if (original.event_type === 'ASSET_DISPOSED') {
        if (asset.status !== 'DISPOSED') throw new AssetsError('Asset is not in disposed state.', 409, 'ASSET_NOT_DISPOSED');
        db.prepare("UPDATE fixed_assets SET status = 'ACTIVE', disposed_date = NULL WHERE id = ?").run(asset.id);
      } else {
        throw new AssetsError(`Unsupported Assets reversal event type "${original.event_type}".`, 422, 'ASSET_EVENT_TYPE_NOT_REVERSIBLE');
      }
      let outboxEvent = null;
      if (emitOutbox) {
        const reversalPayload = {
          ...payload,
          originalEventId: String(original.id),
          reversalOfLedgerEventId: String(original.ledger_event_id),
          correctionSequence: 1,
        };
        const info = db.prepare(`
          INSERT INTO asset_events_outbox (
            idempotency_key, event_type, event_version, asset_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json, reversal_of_outbox_id
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          idem, original.event_type, asset.id, asset.bookId, Number(ledgerId) || original.ledger_id,
          cleanDate, `${asset.assetCode}-REV-${original.id}`,
          `Reversal of ${original.event_type} #${original.id}${reason ? `: ${reason}` : ''}`,
          JSON.stringify(reversalPayload), original.id
        );
        outboxEvent = { outboxEventId: Number(info.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'asset_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'assets.asset.reverse', sourceRecordRef: `asset_events_outbox:${original.id}`,
          sourceEventRef: `asset_events_outbox:${outboxEvent.outboxEventId}`,
          reason: reason || '', fallbackSystemActorId: 'system:assets.internal',
        });
      }
      return { outboxEvent, idempotentReplay: false, originalOutboxEventId: Number(original.id) };
    });
  }

  function disposeAsset({ assetId, disposedDate = utcNowIso().slice(0, 10), proceedsCents = 0, disposalCostsCents = 0, emitOutbox = true, ledgerId = 1, actor = null } = {}) {
    const asset = getAsset(assetId);
    if (!asset) throw new AssetsError(`Asset #${assetId} not found.`, 404, 'ASSET_NOT_FOUND');
    if (asset.status !== 'ACTIVE') throw new AssetsError('Asset is already disposed.', 409, 'ASSET_ALREADY_DISPOSED');
    const proceeds = Math.max(0, Math.round(Number(proceedsCents || 0)));
    const disposalCosts = Math.max(0, Math.round(Number(disposalCostsCents || 0)));
    const gainLoss = proceeds - disposalCosts - asset.netBookValueCents;
    const cleanDate = String(disposedDate).slice(0, 10);
    return withTransaction(db, () => {
      db.prepare(`
        UPDATE fixed_assets
        SET status = 'DISPOSED', disposed_date = ?, disposal_proceeds_cents = ?, disposal_gain_loss_cents = ?
        WHERE id = ?
      `).run(cleanDate, proceeds, gainLoss, asset.id);

      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `fa_disp_${asset.id}_${cleanDate}`;
        const amountCents = Math.max(asset.costCents, proceeds, asset.netBookValueCents, 1);
        const oInfo = db
          .prepare(`
            INSERT INTO asset_events_outbox (
              idempotency_key, event_type, asset_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'ASSET_DISPOSED', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            asset.id,
            asset.bookId,
            Number(ledgerId),
            cleanDate,
            `${asset.assetCode}-DISP`,
            `Dispose fixed asset ${asset.name}`,
            JSON.stringify({
              assetId: asset.id,
              costCents: asset.costCents,
              accumulatedDepreciationCents: asset.accumulatedDepreciationCents,
              proceedsCents: proceeds,
              disposalCostsCents: disposalCosts,
              netBookValueCents: asset.netBookValueCents,
              gainLossCents: gainLoss,
              amountCents,
            })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'asset_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'assets.asset.dispose',
          sourceRecordRef: `fixed_assets:${asset.id}`,
          sourceEventRef: `asset_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:assets.internal',
        });
      }

      return {
        asset: getAsset(asset.id),
        netBookValueAtDisposalCents: asset.netBookValueCents,
        gainLossCents: gainLoss,
        outboxEvent,
      };
    });
  }

  async function dispatchAssetsOutbox({ erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, fetchImpl = globalThis.fetch, limit = 25, requestTracing = null, traceContext = null, ledgerId = null } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'asset_events_outbox',
      sourceSystem: 'entry.assets',
      requestPrefix: 'req_fa',
      erpBooksBaseUrl,
      authHeaders,
      moduleGuid,
      fetchImpl,
      limit,
      requestTracing,
      traceContext,
      ledgerId,
    });
  }

  function getAcquisitionRequest(id) {
    const row = db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, source_system AS sourceSystem,
               source_invoice_id AS sourceInvoiceId, source_invoice_line_id AS sourceInvoiceLineId,
               supplier_id AS supplierId, supplier_name AS supplierName, invoice_number AS invoiceNumber,
               entity_id AS entityId, ledger_id AS ledgerId, effective_date AS effectiveDate,
               currency, net_amount_cents AS netAmountCents, tax_cents AS taxCents,
               tax_treatment AS taxTreatment, asset_class AS assetClass,
               allocation_mode AS allocationMode, payload_json AS payloadJson,
               initiating_provenance_json AS initiatingProvenanceJson,
               status, rejection_reason AS rejectionReason,
               asset_ids_json AS assetIdsJson, books_outbox_ids_json AS booksOutboxIdsJson,
               created_at AS createdAt, updated_at AS updatedAt
        FROM asset_acquisition_requests WHERE id = ?
      `)
      .get(Number(id));
    if (!row) return null;
    const sourceLinks = db
      .prepare(`
        SELECT id, asset_id AS assetId, source_invoice_id AS sourceInvoiceId,
               source_invoice_line_id AS sourceInvoiceLineId, allocated_cents AS allocatedCents,
               status, created_at AS createdAt
        FROM asset_source_links WHERE acquisition_request_id = ? ORDER BY id ASC
      `)
      .all(row.id);
    return {
      ...row,
      payload: JSON.parse(row.payloadJson || '{}'),
      initiatingProvenance: JSON.parse(row.initiatingProvenanceJson || '{}'),
      assetIds: JSON.parse(row.assetIdsJson || '[]'),
      booksOutboxIds: JSON.parse(row.booksOutboxIdsJson || '[]'),
      sourceLinks,
    };
  }

  function listAcquisitionRequests({ status = '' } = {}) {
    const clean = String(status || '').trim();
    const rows = db
      .prepare(`
        SELECT id FROM asset_acquisition_requests
        WHERE (? = '' OR status = ?)
        ORDER BY id DESC LIMIT 100
      `)
      .all(clean, clean);
    return rows.map((r) => getAcquisitionRequest(r.id));
  }

  /**
   * Authenticated receiver for Payables-originated capital purchase requests and
   * reversals (#1183 AC-03.1). Enforces fail-closed producer authentication and
   * Assets-owned acquisition lifecycle decisions.
   */
  function receiveCapitalPurchaseRequest(payload, { trustedProducer = false, actor = null } = {}) {
    if (trustedProducer !== true) {
      throw new AssetsError(
        'Untrusted capital-purchase producer; valid signed inter-module authentication is required.',
        403,
        'UNTRUSTED_CAPITAL_PURCHASE_PRODUCER',
      );
    }

    const validation = validatePayablesCapitalPurchaseRequest(payload);
    if (!validation.valid) {
      throw new AssetsError(validation.errors.join(' '), 400, 'INVALID_CAPITAL_PURCHASE_PAYLOAD');
    }

    if (payload.eventType === 'PAYABLES_CAPITAL_PURCHASE_REVERSED') {
      return withTransaction(db, () => {
        const target = db
          .prepare(`
            SELECT id, status FROM asset_acquisition_requests
            WHERE source_system = ? AND source_invoice_id = ? AND source_invoice_line_id = ?
            ORDER BY id DESC LIMIT 1
          `)
          .get(payload.sourceSystem, Number(payload.sourceInvoiceId), String(payload.sourceInvoiceLineId));
        if (!target) {
          throw new AssetsError(
            `No acquisition request found for ${payload.sourceInvoiceLineId}.`,
            404,
            'ACQUISITION_REQUEST_NOT_FOUND',
          );
        }
        if (target.status === 'REVERSED') {
          return { idempotentReplay: true, request: getAcquisitionRequest(target.id) };
        }
        db.prepare(`
          UPDATE asset_acquisition_requests
          SET status = 'REVERSED', rejection_reason = ?, updated_at = ?
          WHERE id = ?
        `).run(String(payload.reason || 'Reversed by Payables'), utcNowIso(), target.id);
        db.prepare(`
          UPDATE asset_source_links SET status = 'REVERSED' WHERE acquisition_request_id = ?
        `).run(target.id);

        recordModuleAuditEvent(db, {
          moduleKey: 'entry.assets',
          category: 'operational.mutation',
          action: 'entry.assets.acquisition_request.reversed',
          outcome: 'success',
          tenantScope: { entityId: payload.entityId, ledgerId: Number(payload.ledgerId) },
          identities: {
            initiatingPrincipal: payload.initiatingPrincipal,
            technicalProducer: 'entry.books.ap',
            postingAuthority: 'entry.assets.capital_purchase_receiver',
          },
          links: {
            sourceActionRef: 'entry.assets.acquisition_request.reversed',
            sourceRecordRef: `asset_acquisition_requests:${target.id}`,
            idempotencyKey: payload.idempotencyKey,
          },
          details: { sourceInvoiceId: payload.sourceInvoiceId, sourceInvoiceLineId: payload.sourceInvoiceLineId, reason: payload.reason },
        });

        return { idempotentReplay: false, request: getAcquisitionRequest(target.id) };
      });
    }

    return withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id FROM asset_acquisition_requests WHERE idempotency_key = ?')
        .get(String(payload.idempotencyKey));
      if (existing) {
        return { idempotentReplay: true, request: getAcquisitionRequest(existing.id) };
      }

      const info = db
        .prepare(`
          INSERT INTO asset_acquisition_requests (
            idempotency_key, source_system, source_invoice_id, source_invoice_line_id,
            supplier_id, supplier_name, invoice_number, entity_id, ledger_id,
            effective_date, currency, net_amount_cents, tax_cents, tax_treatment,
            asset_class, allocation_mode, payload_json, initiating_provenance_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(payload.idempotencyKey),
          String(payload.sourceSystem),
          Number(payload.sourceInvoiceId),
          String(payload.sourceInvoiceLineId),
          Number(payload.supplierId),
          String(payload.supplierName || ''),
          String(payload.invoiceNumber || ''),
          String(payload.entityId),
          Number(payload.ledgerId),
          String(payload.effectiveDate).slice(0, 10),
          String(payload.currency).toUpperCase(),
          Math.round(Number(payload.netAmountCents)),
          Math.round(Number(payload.taxCents || 0)),
          String(payload.taxTreatment || 'NONE').toUpperCase(),
          String(payload.assetClass || 'EQUIPMENT').toUpperCase(),
          String(payload.allocationMode || 'SINGLE_ASSET').toUpperCase(),
          JSON.stringify(payload),
          JSON.stringify(payload.initiatingPrincipal || {}),
        );
      const reqId = Number(info.lastInsertRowid);

      recordModuleAuditEvent(db, {
        moduleKey: 'entry.assets',
        category: 'operational.mutation',
        action: 'entry.assets.acquisition_request.received',
        outcome: 'success',
        tenantScope: { entityId: payload.entityId, ledgerId: Number(payload.ledgerId) },
        identities: {
          initiatingPrincipal: payload.initiatingPrincipal,
          technicalProducer: 'entry.books.ap',
          dispatcherActorId: actor?.id ? String(actor.id) : null,
          postingAuthority: 'entry.assets.capital_purchase_receiver',
        },
        links: {
          sourceActionRef: 'entry.assets.acquisition_request.received',
          sourceRecordRef: `asset_acquisition_requests:${reqId}`,
          idempotencyKey: payload.idempotencyKey,
        },
        details: {
          sourceInvoiceId: payload.sourceInvoiceId,
          sourceInvoiceLineId: payload.sourceInvoiceLineId,
          netAmountCents: payload.netAmountCents,
          allocationMode: payload.allocationMode,
        },
      });

      return { idempotentReplay: false, request: getAcquisitionRequest(reqId) };
    });
  }

  /**
   * Assets-owned capitalisation of a Payables-originated acquisition request.
   * Supports SINGLE_ASSET, SPLIT_ASSETS (1 line -> N assets), and APPEND_TO_ASSET
   * (N lines -> 1 asset), preserving durable source-to-asset and Books outbox links.
   */
  function capitalizeAcquisitionRequest({
    requestId,
    assetCode = null,
    name = null,
    usefulLifeMonths = null,
    depreciationMethod = null,
    residualValueCents = null,
    emitOutbox = true,
    actor = null,
  } = {}) {
    const reqRec = getAcquisitionRequest(requestId);
    if (!reqRec) throw new AssetsError(`Acquisition request #${requestId} not found.`, 404, 'ACQUISITION_REQUEST_NOT_FOUND');
    if (reqRec.status === 'CAPITALIZED') {
      return { idempotentReplay: true, request: reqRec, assets: reqRec.assetIds.map((id) => getAsset(id)) };
    }
    if (reqRec.status !== 'PENDING_REVIEW') {
      throw new AssetsError(`Cannot capitalise acquisition request in status "${reqRec.status}".`, 409, 'INVALID_REQUEST_STATUS');
    }

    const p = reqRec.payload || {};
    const actorCtx = deriveAuthenticatedActorContext({ user: actor }, { moduleKey: 'entry.assets', allowSystem: true });

    return withTransaction(db, () => {
      const createdAssetIds = [];
      const createdOutboxIds = [];

      const linkAndEmit = (assetId, amountCents, descSuffix = '') => {
        db.prepare(`
          INSERT INTO asset_source_links (
            asset_id, acquisition_request_id, source_system, source_invoice_id,
            source_invoice_line_id, allocated_cents
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(assetId, reqRec.id, reqRec.sourceSystem, reqRec.sourceInvoiceId, reqRec.sourceInvoiceLineId, amountCents);

        if (emitOutbox) {
          const asset = getAsset(assetId);
          const idem = `fa_ap_cap_${reqRec.id}_${assetId}_${amountCents}`;
          const oInfo = db
            .prepare(`
              INSERT INTO asset_events_outbox (
                idempotency_key, event_type, asset_id, entity_id, ledger_id,
                effective_date, external_ref, description, payload_json
              ) VALUES (?, 'ASSET_CAPITALIZED', ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
              idem,
              assetId,
              reqRec.entityId,
              reqRec.ledgerId,
              reqRec.effectiveDate,
              asset.assetCode,
              `Capitalize fixed asset ${asset.name}${descSuffix}`,
              JSON.stringify({
                assetId,
                amountCents,
                acquisitionRequestId: reqRec.id,
                sourceSystem: reqRec.sourceSystem,
                sourceInvoiceId: reqRec.sourceInvoiceId,
                sourceInvoiceLineId: reqRec.sourceInvoiceLineId,
                invoiceNumber: reqRec.invoiceNumber,
              }),
            );
          const outboxId = Number(oInfo.lastInsertRowid);
          createdOutboxIds.push(outboxId);
          attachOutboxProvenance(db, 'asset_events_outbox', outboxId, actor || reqRec.initiatingProvenance, {
            sourceActionRef: 'assets.acquisition_request.capitalize',
            sourceRecordRef: `fixed_assets:${assetId}`,
            sourceEventRef: `asset_events_outbox:${outboxId}`,
            fallbackSystemActorId: 'system:assets.internal',
          });
        }
      };

      if (reqRec.allocationMode === 'APPEND_TO_ASSET') {
        const target = p.targetAssetId
          ? getAsset(p.targetAssetId)
          : db.prepare('SELECT id FROM fixed_assets WHERE book_id = ? AND asset_code = ?').get(reqRec.entityId, String(p.targetAssetCode || ''));
        if (!target) {
          throw new AssetsError('Target fixed asset for APPEND_TO_ASSET not found.', 404, 'TARGET_ASSET_NOT_FOUND');
        }
        const targetId = target.id;
        db.prepare('UPDATE fixed_assets SET cost_cents = cost_cents + ? WHERE id = ?').run(reqRec.netAmountCents, targetId);
        createdAssetIds.push(targetId);
        linkAndEmit(targetId, reqRec.netAmountCents, ` (additional capital invoice line ${reqRec.sourceInvoiceLineId})`);
      } else if (reqRec.allocationMode === 'SPLIT_ASSETS') {
        const allocs = Array.isArray(p.assetAllocations) ? p.assetAllocations : [];
        for (let idx = 0; idx < allocs.length; idx += 1) {
          const a = allocs[idx];
          const code = String(a.assetCode || `FA-${reqRec.id}-${idx + 1}`).trim();
          const res = capitalizeAsset({
            bookId: reqRec.entityId,
            assetCode: code,
            name: a.name || `${p.description || code} (${idx + 1})`,
            assetClass: a.assetClass || reqRec.assetClass,
            acquisitionDate: reqRec.effectiveDate,
            costCents: a.amountCents,
            residualValueCents: a.residualValueCents ?? p.residualValueCents ?? 0,
            usefulLifeMonths: a.usefulLifeMonths ?? p.usefulLifeMonths ?? 60,
            depreciationMethod: a.depreciationMethod || p.depreciationMethod || 'STRAIGHT_LINE',
            emitOutbox: false,
            ledgerId: reqRec.ledgerId,
            actor,
          });
          createdAssetIds.push(res.asset.id);
          linkAndEmit(res.asset.id, a.amountCents, ` (split ${idx + 1}/${allocs.length})`);
        }
      } else {
        const code = String(assetCode || `FA-AP-${reqRec.id}`).trim();
        const res = capitalizeAsset({
          bookId: reqRec.entityId,
          assetCode: code,
          name: name || p.description || code,
          assetClass: reqRec.assetClass,
          acquisitionDate: reqRec.effectiveDate,
          costCents: reqRec.netAmountCents,
          residualValueCents: residualValueCents ?? p.residualValueCents ?? 0,
          usefulLifeMonths: usefulLifeMonths ?? p.usefulLifeMonths ?? 60,
          depreciationMethod: depreciationMethod || p.depreciationMethod || 'STRAIGHT_LINE',
          emitOutbox: false,
          ledgerId: reqRec.ledgerId,
          actor,
        });
        createdAssetIds.push(res.asset.id);
        linkAndEmit(res.asset.id, reqRec.netAmountCents);
      }

      db.prepare(`
        UPDATE asset_acquisition_requests
        SET status = 'CAPITALIZED', asset_ids_json = ?, books_outbox_ids_json = ?, updated_at = ?
        WHERE id = ?
      `).run(JSON.stringify(createdAssetIds), JSON.stringify(createdOutboxIds), utcNowIso(), reqRec.id);

      recordModuleAuditEvent(db, {
        moduleKey: 'entry.assets',
        category: 'operational.mutation',
        action: 'entry.assets.acquisition_request.capitalized',
        outcome: 'success',
        tenantScope: { entityId: reqRec.entityId, ledgerId: reqRec.ledgerId },
        identities: actorCtx,
        links: {
          sourceActionRef: 'entry.assets.acquisition_request.capitalized',
          sourceRecordRef: `asset_acquisition_requests:${reqRec.id}`,
          idempotencyKey: `fa_cap_req_${reqRec.id}`,
        },
        details: { assetIds: createdAssetIds, booksOutboxIds: createdOutboxIds },
      });

      return {
        idempotentReplay: false,
        request: getAcquisitionRequest(reqRec.id),
        assets: createdAssetIds.map((id) => getAsset(id)),
      };
    });
  }

  function rejectAcquisitionRequest({ requestId, reason, actor = null } = {}) {
    const reqRec = getAcquisitionRequest(requestId);
    if (!reqRec) throw new AssetsError(`Acquisition request #${requestId} not found.`, 404, 'ACQUISITION_REQUEST_NOT_FOUND');
    if (reqRec.status !== 'PENDING_REVIEW') {
      throw new AssetsError(`Cannot reject acquisition request in status "${reqRec.status}".`, 409, 'INVALID_REQUEST_STATUS');
    }
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new AssetsError('A rejection reason is required.', 400, 'REJECTION_REASON_REQUIRED');
    const actorCtx = deriveAuthenticatedActorContext({ user: actor }, { moduleKey: 'entry.assets', allowSystem: true });

    return withTransaction(db, () => {
      db.prepare(`
        UPDATE asset_acquisition_requests
        SET status = 'REJECTED', rejection_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanReason, utcNowIso(), reqRec.id);

      recordModuleAuditEvent(db, {
        moduleKey: 'entry.assets',
        category: 'operational.mutation',
        action: 'entry.assets.acquisition_request.rejected',
        outcome: 'rejected',
        tenantScope: { entityId: reqRec.entityId, ledgerId: reqRec.ledgerId },
        identities: actorCtx,
        links: {
          sourceActionRef: 'entry.assets.acquisition_request.rejected',
          sourceRecordRef: `asset_acquisition_requests:${reqRec.id}`,
          idempotencyKey: `fa_rej_req_${reqRec.id}`,
        },
        details: { reason: cleanReason },
      });

      return { request: getAcquisitionRequest(reqRec.id) };
    });
  }

  function syncRouAsset({
    eventType,
    sourceSystem = 'entry.lease',
    sourceRecordId,
    sourceEventId = null,
    sourceVersion = null,
    bookId = 'default',
    ledgerId = 1,
    assetCode = null,
    name = null,
    assetClass = 'ROU_ASSET',
    effectiveDate,
    carryingAmountCents,
    usefulLifeMonths = 36,
  } = {}) {
    const supported = new Set(['lease.activated', 'lease.modified', 'lease.terminated']);
    if (!supported.has(eventType)) {
      throw new AssetsError(`Unsupported Leasing ROU sync event type "${eventType}".`, 400, 'INVALID_ROU_SYNC_EVENT_TYPE');
    }
    const cleanSourceSystem = String(sourceSystem || 'entry.lease').trim();
    const cleanSourceRecordId = String(sourceRecordId || '').trim();
    if (!cleanSourceSystem || !cleanSourceRecordId) {
      throw new AssetsError('A stable source_system and source_record_id are required for ROU asset sync.', 400, 'ROU_SOURCE_ID_REQUIRED');
    }
    const version = Number(sourceVersion);
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new AssetsError('A positive integer source version is required for ROU asset sync.', 400, 'ROU_SOURCE_VERSION_REQUIRED');
    }
    const cleanBookId = String(bookId || 'default').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new AssetsError('A positive ledgerId is required for ROU asset sync.', 400, 'INVALID_ROU_LEDGER_SCOPE');
    }
    const cleanDate = String(effectiveDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new AssetsError('A YYYY-MM-DD effectiveDate is required for ROU asset sync.', 400, 'INVALID_ROU_EFFECTIVE_DATE');
    }
    const carrying = Number(carryingAmountCents);
    if (!Number.isSafeInteger(carrying) || carrying < 0) {
      throw new AssetsError('ROU carryingAmountCents must be a non-negative integer.', 422, 'INVALID_ROU_CARRYING_AMOUNT');
    }
    const life = Math.max(1, Math.round(Number(usefulLifeMonths || 36)));

    return withTransaction(db, () => {
      const existing = db.prepare(
        'SELECT * FROM fixed_assets WHERE source_system = ? AND source_record_id = ?'
      ).get(cleanSourceSystem, cleanSourceRecordId);
      if (existing) {
        if (String(existing.book_id) !== cleanBookId || Number(existing.ledger_id) !== cleanLedgerId) {
          throw new AssetsError('The existing sourced ROU asset has a different book or ledger scope.', 409, 'ASSET_SOURCE_SCOPE_MISMATCH');
        }
        const currentVersion = Number(existing.source_version || 0);
        if (version < currentVersion) {
          throw new AssetsError(
            `Source version ${version} is stale; current version is ${currentVersion}.`,
            409,
            'ASSET_SOURCE_VERSION_STALE'
          );
        }
        if (version === currentVersion) {
          return { asset: getAsset(existing.id), outboxEvent: null, idempotentReplay: true, appliedVersion: version };
        }
        if (eventType === 'lease.activated') {
          throw new AssetsError('A sourced ROU asset already exists for this lease contract.', 409, 'ASSET_SOURCE_ALREADY_EXISTS');
        }
        if (eventType === 'lease.modified') {
          if (existing.status !== 'ACTIVE') {
            throw new AssetsError('Cannot synchronise a modification for a non-active sourced ROU asset.', 409, 'ASSET_SOURCE_STATE_CONFLICT');
          }
          if (carrying <= 0) {
            throw new AssetsError('ROU carrying amount must be positive for a modification.', 422, 'INVALID_ROU_CARRYING_AMOUNT');
          }
          const newCost = carrying + Number(existing.accumulated_depreciation_cents || 0) + Number(existing.accumulated_impairment_cents || 0);
          db.prepare(`
            UPDATE fixed_assets
            SET name = ?, asset_class = ?, cost_cents = ?, residual_value_cents = 0,
                useful_life_months = ?, depreciation_method = 'STRAIGHT_LINE',
                depreciation_basis_cents = ?, source_version = ?, source_event_id = ?
            WHERE id = ?
          `).run(
            String(name || existing.name),
            String(assetClass || existing.asset_class || 'ROU_ASSET'),
            newCost,
            life,
            carrying,
            version,
            sourceEventId,
            existing.id
          );
          return { asset: getAsset(existing.id), outboxEvent: null, idempotentReplay: false, appliedVersion: version };
        }
        if (eventType === 'lease.terminated') {
          if (existing.status === 'DISPOSED') {
            db.prepare(`
              UPDATE fixed_assets
              SET source_version = ?, source_event_id = ?, disposed_date = COALESCE(disposed_date, ?)
              WHERE id = ?
            `).run(version, sourceEventId, cleanDate, existing.id);
            return { asset: getAsset(existing.id), outboxEvent: null, idempotentReplay: true, appliedVersion: version };
          }
          const nbv = Math.max(0, Number(existing.cost_cents) - Number(existing.accumulated_depreciation_cents || 0) - Number(existing.accumulated_impairment_cents || 0));
          db.prepare(`
            UPDATE fixed_assets
            SET status = 'DISPOSED', disposed_date = ?, disposal_proceeds_cents = 0,
                disposal_gain_loss_cents = ?, source_version = ?, source_event_id = ?
            WHERE id = ?
          `).run(cleanDate, -nbv, version, sourceEventId, existing.id);
          return { asset: getAsset(existing.id), outboxEvent: null, idempotentReplay: false, appliedVersion: version };
        }
      }

      if (eventType !== 'lease.activated') {
        throw new AssetsError('No sourced fixed asset exists for this Leasing ROU lifecycle event.', 404, 'ASSET_SOURCE_ASSET_MISSING');
      }
      if (carrying <= 0) {
        throw new AssetsError('ROU carrying amount must be positive on activation.', 422, 'INVALID_ROU_CARRYING_AMOUNT');
      }
      const cleanAssetCode = String(assetCode || `ROU-${cleanSourceRecordId}`).trim();
      const cleanName = String(name || `ROU Asset ${cleanSourceRecordId}`).trim();
      const conflict = db.prepare('SELECT id FROM fixed_assets WHERE book_id = ? AND asset_code = ?').get(cleanBookId, cleanAssetCode);
      if (conflict) {
        throw new AssetsError('An unrelated asset already uses this ROU asset code in the book.', 409, 'ASSET_CODE_CONFLICT');
      }
      const info = db.prepare(`
        INSERT INTO fixed_assets (
          book_id, asset_code, name, asset_class, acquisition_date, cost_cents,
          residual_value_cents, useful_life_months, depreciation_method,
          accumulated_depreciation_cents, accumulated_impairment_cents, ledger_id,
          status, source_system, source_record_id, source_version, source_event_id,
          depreciation_basis_cents
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'STRAIGHT_LINE', 0, 0, ?, 'ACTIVE', ?, ?, ?, ?, ?)
      `).run(
        cleanBookId,
        cleanAssetCode,
        cleanName,
        String(assetClass || 'ROU_ASSET'),
        cleanDate,
        carrying,
        life,
        cleanLedgerId,
        cleanSourceSystem,
        cleanSourceRecordId,
        version,
        sourceEventId,
        carrying
      );
      return {
        asset: getAsset(Number(info.lastInsertRowid)),
        outboxEvent: null,
        idempotentReplay: false,
        appliedVersion: version,
      };
    });
  }

  function capitalizeProjectCipAsset({
    sourceSystem = 'entry.projects',
    sourceRecordId,
    sourceVersion = null,
    sourceEventId = null,
    bookId = 'default',
    ledgerId = 1,
    assetCode,
    name,
    assetClass = 'PPE',
    acquisitionDate,
    costCents,
    residualValueCents = 0,
    usefulLifeMonths = 60,
    sourceProjectId = null,
  } = {}) {
    const cleanSourceSystem = String(sourceSystem || 'entry.projects').trim();
    const cleanSourceRecordId = String(sourceRecordId || '').trim();
    if (!cleanSourceRecordId) {
      throw new AssetsError('A stable project_cip:<projectId> source_record_id is required.', 400, 'ROU_SOURCE_ID_REQUIRED');
    }
    const version = Number(sourceVersion);
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new AssetsError('A positive integer source version is required for project CIP capitalisation.', 400, 'ROU_SOURCE_VERSION_REQUIRED');
    }
    const cost = Math.round(Number(costCents || 0));
    const residual = Math.max(0, Math.round(Number(residualValueCents || 0)));
    if (cost <= 0) throw new AssetsError('Asset costCents must be positive.', 400, 'INVALID_COST');
    if (residual > cost) throw new AssetsError('Residual value cannot exceed cost.', 422, 'INVALID_RESIDUAL');
    const cleanBookId = String(bookId || 'default').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new AssetsError('A positive ledgerId is required for project CIP capitalisation.', 400, 'INVALID_LEDGER_ID');
    }
    const acqDate = String(acquisitionDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(acqDate)) {
      throw new AssetsError('A YYYY-MM-DD acquisitionDate is required for project CIP capitalisation.', 400, 'INVALID_ACQUISITION_DATE');
    }
    const cleanCode = String(assetCode || `CIP-${cleanSourceRecordId}`).trim().toUpperCase();
    if (!cleanCode) throw new AssetsError('assetCode is required.', 400, 'ASSET_CODE_REQUIRED');
    const cleanName = String(name || cleanCode).trim();
    const life = Math.max(1, Math.round(Number(usefulLifeMonths || 60)));

    return withTransaction(db, () => {
      const existing = db.prepare(
        'SELECT * FROM fixed_assets WHERE source_system = ? AND source_record_id = ?'
      ).get(cleanSourceSystem, cleanSourceRecordId);
      if (existing) {
        if (String(existing.book_id) !== cleanBookId || Number(existing.ledger_id) !== cleanLedgerId) {
          throw new AssetsError('The existing sourced fixed asset has a different book or ledger scope.', 409, 'ASSET_SOURCE_SCOPE_MISMATCH');
        }
        const currentVersion = Number(existing.source_version || 0);
        if (version < currentVersion) {
          throw new AssetsError(`Source version ${version} is stale; current version is ${currentVersion}.`, 409, 'ASSET_SOURCE_VERSION_STALE');
        }
        if (version === currentVersion) {
          return { asset: getAsset(existing.id), outboxEvent: null, idempotentReplay: true, appliedVersion: version };
        }
        throw new AssetsError('A sourced project fixed asset already exists at another version.', 409, 'ASSET_SOURCE_VERSION_CONFLICT');
      }
      const codeConflict = db.prepare('SELECT id FROM fixed_assets WHERE book_id = ? AND asset_code = ?').get(cleanBookId, cleanCode);
      if (codeConflict) {
        throw new AssetsError('An unrelated asset already uses this project asset code in the book.', 409, 'ASSET_CODE_CONFLICT');
      }
      const info = db.prepare(`
        INSERT INTO fixed_assets (
          book_id, asset_code, name, asset_class, acquisition_date, cost_cents,
          residual_value_cents, useful_life_months, depreciation_method,
          accumulated_depreciation_cents, accumulated_impairment_cents,
          source_project_id, ledger_id, status, source_system, source_record_id,
          source_version, source_event_id, depreciation_basis_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'STRAIGHT_LINE', 0, 0, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)
      `).run(
        cleanBookId,
        cleanCode,
        cleanName,
        String(assetClass || 'PPE').trim().toUpperCase(),
        acqDate,
        cost,
        residual,
        life,
        sourceProjectId ? Number(sourceProjectId) : null,
        cleanLedgerId,
        cleanSourceSystem,
        cleanSourceRecordId,
        version,
        sourceEventId,
        cost
      );
      return {
        asset: getAsset(Number(info.lastInsertRowid)),
        outboxEvent: null,
        idempotentReplay: false,
        appliedVersion: version,
      };
    });
  }

  return {
    getAsset,
    capitalizeAsset,
    syncRouAsset,
    capitalizeProjectCipAsset,
    runMonthlyDepreciation,
    impairAsset,
    reverseAssetEvent,
    disposeAsset,
    dispatchAssetsOutbox,
    getAcquisitionRequest,
    listAcquisitionRequests,
    receiveCapitalPurchaseRequest,
    capitalizeAcquisitionRequest,
    rejectAcquisitionRequest,
  };
}
