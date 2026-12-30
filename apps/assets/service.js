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
               source_project_id AS sourceProjectId, status,
               disposed_date AS disposedDate, disposal_proceeds_cents AS disposalProceedsCents,
               disposal_gain_loss_cents AS disposalGainLossCents
        FROM fixed_assets WHERE id = ?
      `)
      .get(Number(id));
    if (!row) return null;
    return {
      ...row,
      netBookValueCents: row.status === 'ACTIVE' ? row.costCents - row.accumulatedDepreciationCents : 0,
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
            residual_value_cents, useful_life_months, depreciation_method, source_project_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          sourceProjectId ? Number(sourceProjectId) : null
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
      const depreciableBase = asset.costCents - asset.residualValueCents;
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

  return {
    getAsset,
    capitalizeAsset,
    runMonthlyDepreciation,
    disposeAsset,
    dispatchAssetsOutbox,
  };
}
