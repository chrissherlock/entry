/**
 * Entry.Assets Core Service (`apps/assets/service.js`).
 *
 * Implements asset capitalization (including CIP commissioning from Entry.Projects),
 * exact integer-cent Straight-Line & Diminishing Value depreciation, disposals,
 * `control-reconciliation 1.1` NBV tie-out, and transactional outbox dispatch.
 */

import crypto from 'node:crypto';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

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
      }
      return { asset: getAsset(assetId), outboxEvent };
    });
  }

  function runMonthlyDepreciation({ assetId, periodDate = utcNowIso().slice(0, 10), emitOutbox = true, ledgerId = 1 } = {}) {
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
      const nextAccum = asset.accumulatedDepreciationCents + depCents;
      const closingNbv = asset.costCents - nextAccum;
      db.prepare('UPDATE fixed_assets SET accumulated_depreciation_cents = ? WHERE id = ?').run(nextAccum, asset.id);
      const rInfo = db
        .prepare('INSERT INTO asset_depreciation_runs (asset_id, period_date, depreciation_cents, closing_nbv_cents) VALUES (?, ?, ?, ?)')
        .run(asset.id, cleanDate, depCents, closingNbv);

      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `fa_dep_${asset.id}_${cleanDate}_${Number(rInfo.lastInsertRowid)}`;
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
            JSON.stringify({ assetId: asset.id, amountCents: depCents })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
      }
      return { asset: getAsset(asset.id), depreciationCents: depCents, outboxEvent };
    });
  }

  function disposeAsset({ assetId, disposedDate = utcNowIso().slice(0, 10), proceedsCents = 0 } = {}) {
    const asset = getAsset(assetId);
    if (!asset) throw new AssetsError(`Asset #${assetId} not found.`, 404, 'ASSET_NOT_FOUND');
    if (asset.status !== 'ACTIVE') throw new AssetsError('Asset is already disposed.', 409, 'ASSET_ALREADY_DISPOSED');
    const proceeds = Math.max(0, Math.round(Number(proceedsCents || 0)));
    const gainLoss = proceeds - asset.netBookValueCents;
    db.prepare(`
      UPDATE fixed_assets
      SET status = 'DISPOSED', disposed_date = ?, disposal_proceeds_cents = ?, disposal_gain_loss_cents = ?
      WHERE id = ?
    `).run(String(disposedDate).slice(0, 10), proceeds, gainLoss, asset.id);
    return { asset: getAsset(asset.id), netBookValueAtDisposalCents: asset.netBookValueCents, gainLossCents: gainLoss };
  }

  async function dispatchAssetsOutbox({ erpBooksBaseUrl, authHeaders = {}, fetchImpl = globalThis.fetch, limit = 25 } = {}) {
    const rows = db
      .prepare("SELECT * FROM asset_events_outbox WHERE status IN ('pending', 'failed') ORDER BY id ASC LIMIT ?")
      .all(Math.min(100, Math.max(1, Number(limit || 25))));
    const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
    const results = [];
    for (const evt of rows) {
      const requestId = `req_fa_${crypto.randomBytes(6).toString('hex')}`;
      const payload = JSON.parse(evt.payload_json || '{}');
      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': evt.idempotency_key,
            'X-Request-Id': requestId,
            'X-Entity-Id': String(evt.entity_id || 'default'),
            'X-Ledger-Id': String(evt.ledger_id || 1),
            'X-Entry-Module-Auth': signModuleDispatchHeader({
              moduleKey: 'entry.assets',
              idempotencyKey: evt.idempotency_key,
            }),
            ...authHeaders,
          },
          body: JSON.stringify({
            eventType: evt.event_type,
            sourceSystem: 'entry.assets',
            entityId: evt.entity_id,
            ledgerId: Number(evt.ledger_id),
            effectiveDate: evt.effective_date,
            externalRef: evt.external_ref,
            description: evt.description,
            payload,
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        db.prepare("UPDATE asset_events_outbox SET status = 'posted', attempts = attempts + 1, request_id = ?, journal_entry_id = ?, posted_at = ? WHERE id = ?")
          .run(requestId, Number(body.journalEntryId || 0), utcNowIso(), evt.id);
        results.push({ outboxEventId: evt.id, status: 'posted', journalEntryId: Number(body.journalEntryId || 0) });
      } catch (err) {
        db.prepare("UPDATE asset_events_outbox SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?")
          .run(String(err.message || err).slice(0, 500), evt.id);
        results.push({ outboxEventId: evt.id, status: 'failed', error: String(err.message || err) });
      }
    }
    return {
      processed: results.length,
      postedCount: results.filter((r) => r.status === 'posted').length,
      results,
    };
  }

  return {
    getAsset,
    capitalizeAsset,
    runMonthlyDepreciation,
    disposeAsset,
    dispatchAssetsOutbox,
  };
}
