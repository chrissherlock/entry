/**
 * Entry.Investments Stage 1 MVP Service (`apps/investments/service.js`).
 *
 * Uses exact BigInt operational-to-accounting precision from
 * `src/models/investments/precision-boundary.js` (#70):
 * - 8dp units, 6dp prices & FX rates -> single half-away-from-zero conversion to cents
 * - FIFO tax-lot disposal with guaranteed exact multi-lot cent conservation
 * - Standardized `control-reconciliation 1.1` tie-out (`INVESTMENT_PORTFOLIO_COST`)
 * - Transactional outbox dispatch to Entry.Books (`POST /api/v1/ledger-events`)
 */

import crypto from 'node:crypto';
import { dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  PRECISION_SCALES,
  parseScaledDecimal,
  formatScaledDecimal,
  roundHalfAwayFromZero,
  computeTradeSettlementCents,
  allocateDisposalLotsToCents,
} from '../../src/models/investments/precision-boundary.js';

export class InvestmentsError extends Error {
  constructor(message, status = 400, code = 'INVESTMENTS_ERROR', details = null) {
    super(message);
    this.name = 'InvestmentsError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const ALLOWED_INSTRUMENT_TYPES = Object.freeze([
  'EQUITY', 'ETF', 'MANAGED_FUND', 'CASH_TRUST',
  'INTEREST_RATE_SWAP', 'CROSS_CURRENCY_SWAP', 'INTEREST_RATE_CAP', 'INTEREST_RATE_FLOOR', 'OTHER_HEDGE',
]);
const ALLOWED_LIFECYCLE_STATUSES = Object.freeze(['ACTIVE', 'MATURED', 'CANCELLED', 'RETIRED']);
const ALLOWED_ASSET_CLASSES = Object.freeze(['EQUITY', 'ETF', 'MANAGED_FUND', 'CASH_TRUST']);

function mapSecurity(row) {
  if (!row) return null;
  return {
    ...row,
    id: Number(row.id),
    version: Number(row.version || 1),
    instrumentType: row.instrumentType || 'EQUITY',
    lifecycleStatus: row.lifecycleStatus || 'ACTIVE',
    effectiveFrom: row.effectiveFrom || null,
    effectiveTo: row.effectiveTo || null,
  };
}

export function createInvestmentsService(db) {
  function validateSecurityFields({ instrumentType, lifecycleStatus, effectiveFrom, effectiveTo, assetClass }) {
    const cleanType = String(instrumentType || 'EQUITY').trim().toUpperCase();
    if (!ALLOWED_INSTRUMENT_TYPES.includes(cleanType)) {
      throw new InvestmentsError(`Unsupported instrumentType "${instrumentType}".`, 422, 'INVESTMENT_INSTRUMENT_TYPE_INVALID');
    }
    const cleanStatus = String(lifecycleStatus || 'ACTIVE').trim().toUpperCase();
    if (!ALLOWED_LIFECYCLE_STATUSES.includes(cleanStatus)) {
      throw new InvestmentsError(`Unsupported lifecycleStatus "${lifecycleStatus}".`, 422, 'INVESTMENT_LIFECYCLE_STATUS_INVALID');
    }
    const cleanAssetClass = String(assetClass || 'EQUITY').trim().toUpperCase();
    if (!ALLOWED_ASSET_CLASSES.includes(cleanAssetClass)) {
      throw new InvestmentsError(`Unsupported assetClass "${assetClass}".`, 422, 'INVESTMENT_ASSET_CLASS_INVALID');
    }
    const from = effectiveFrom ? String(effectiveFrom).slice(0, 10) : null;
    const to = effectiveTo ? String(effectiveTo).slice(0, 10) : null;
    for (const [label, value] of [['effectiveFrom', from], ['effectiveTo', to]]) {
      if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))) {
        throw new InvestmentsError(`${label} must be a valid YYYY-MM-DD date.`, 400, 'INVESTMENT_EFFECTIVE_DATE_INVALID');
      }
    }
    if (from && to && from > to) throw new InvestmentsError('effectiveFrom must not be after effectiveTo.', 422, 'INVESTMENT_EFFECTIVE_DATE_RANGE_INVALID');
    return { cleanType, cleanStatus, cleanAssetClass, from, to };
  }

  function createSecurity({
    bookId = 'default',
    ticker,
    name,
    assetClass = 'EQUITY',
    exchangeCode = 'ASX',
    currency = 'AUD',
    instrumentType = 'EQUITY',
    lifecycleStatus = 'ACTIVE',
    effectiveFrom = null,
    effectiveTo = null,
  } = {}) {
    const cleanTicker = String(ticker || '').trim().toUpperCase();
    if (!cleanTicker) throw new InvestmentsError('Security ticker is required.', 400, 'TICKER_REQUIRED');
    const checked = validateSecurityFields({ instrumentType, lifecycleStatus, effectiveFrom, effectiveTo, assetClass });
    const now = utcNowIso();
    const info = db
      .prepare(`
        INSERT INTO investment_securities (
          book_id, ticker, name, asset_class, exchange_code, currency,
          instrument_type, lifecycle_status, effective_from, effective_to, version, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `)
      .run(
        String(bookId),
        cleanTicker,
        String(name || cleanTicker).trim(),
        checked.cleanAssetClass,
        String(exchangeCode || 'ASX').toUpperCase(),
        String(currency || 'AUD').toUpperCase(),
        checked.cleanType,
        checked.cleanStatus,
        checked.from,
        checked.to,
        now
      );
    return getSecurity(Number(info.lastInsertRowid));
  }

  function getSecurity(securityId) {
    const row = db.prepare(`
      SELECT id, book_id AS bookId, ticker, name, asset_class AS assetClass,
             exchange_code AS exchangeCode, currency, instrument_type AS instrumentType,
             lifecycle_status AS lifecycleStatus, effective_from AS effectiveFrom,
             effective_to AS effectiveTo, version, created_at AS createdAt, updated_at AS updatedAt
      FROM investment_securities WHERE id = ?
    `).get(Number(securityId));
    if (!row) throw new InvestmentsError(`Security #${securityId} not found.`, 404, 'SECURITY_NOT_FOUND');
    return mapSecurity(row);
  }

  function updateSecurityLifecycle(securityId, changes = {}) {
    const existing = db.prepare('SELECT * FROM investment_securities WHERE id = ?').get(Number(securityId));
    if (!existing) throw new InvestmentsError(`Security #${securityId} not found.`, 404, 'SECURITY_NOT_FOUND');
    const checked = validateSecurityFields({
      instrumentType: changes.instrumentType !== undefined ? changes.instrumentType : existing.instrument_type,
      lifecycleStatus: changes.lifecycleStatus !== undefined ? changes.lifecycleStatus : existing.lifecycle_status,
      effectiveFrom: changes.effectiveFrom !== undefined ? changes.effectiveFrom : existing.effective_from,
      effectiveTo: changes.effectiveTo !== undefined ? changes.effectiveTo : existing.effective_to,
      assetClass: changes.assetClass !== undefined ? changes.assetClass : existing.asset_class,
    });
    const nextVersion = Number(existing.version || 1) + 1;
    const now = utcNowIso();
    db.prepare(`
      UPDATE investment_securities
      SET name = ?, asset_class = ?, currency = ?, instrument_type = ?, lifecycle_status = ?,
          effective_from = ?, effective_to = ?, version = ?, updated_at = ?
      WHERE id = ?
    `).run(
      String(changes.name !== undefined ? changes.name : existing.name).trim(),
      checked.cleanAssetClass,
      String(changes.currency !== undefined ? changes.currency : existing.currency).trim().toUpperCase(),
      checked.cleanType,
      checked.cleanStatus,
      checked.from,
      checked.to,
      nextVersion,
      now,
      Number(securityId)
    );
    return getSecurity(Number(securityId));
  }

  function recordBuyTrade({
    bookId = 'default',
    securityId,
    units,
    unitPrice,
    fxRate = '1',
    feeCents = 0,
    tradeDate = utcNowIso().slice(0, 10),
    settlementDate = null,
    emitOutbox = true,
    ledgerId = 1,
    actor = null,
  } = {}) {
    const sec = db.prepare('SELECT id, ticker FROM investment_securities WHERE id = ?').get(Number(securityId));
    if (!sec) throw new InvestmentsError(`Security #${securityId} not found.`, 404, 'SECURITY_NOT_FOUND');

    const settle = computeTradeSettlementCents({
      side: 'BUY',
      units,
      unitPrice,
      fxRate,
      feeCents,
    });
    const tDate = String(tradeDate).slice(0, 10);
    const sDate = String(settlementDate || tDate).slice(0, 10);
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new InvestmentsError('A positive integer ledgerId is required to record an investment trade.', 400, 'INVESTMENTS_SCOPE_REQUIRED');
    }

    return withTransaction(db, () => {
      const tInfo = db
        .prepare(`
          INSERT INTO investment_trades (
            book_id, ledger_id, security_id, side, trade_date, settlement_date,
            units_scaled, unit_price_scaled, fx_rate_scaled,
            gross_cents, fee_cents, net_settlement_cents, realized_gain_cents
          ) VALUES (?, ?, ?, 'BUY', ?, ?, ?, ?, ?, ?, ?, ?, 0)
        `)
        .run(
          String(bookId),
          cleanLedgerId,
          sec.id,
          tDate,
          sDate,
          settle.unitsScaled,
          settle.priceScaled,
          settle.fxRateScaled,
          settle.grossCents,
          settle.feeCents,
          settle.netSettlementCents
        );
      const tradeId = Number(tInfo.lastInsertRowid);

      const lotInfo = db
        .prepare(`
          INSERT INTO investment_tax_lots (
            book_id, security_id, buy_trade_id, acquired_date,
            original_units_scaled, remaining_units_scaled,
            original_cost_cents, remaining_cost_cents, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')
        `)
        .run(
          String(bookId),
          sec.id,
          tradeId,
          tDate,
          settle.unitsScaled,
          settle.unitsScaled,
          settle.netSettlementCents,
          settle.netSettlementCents
        );
      const lotId = Number(lotInfo.lastInsertRowid);

      let outboxEvent = null;
      if (emitOutbox) {
        const idem = `inv_buy_${tradeId}_${crypto.randomBytes(3).toString('hex')}`;
        const oInfo = db
          .prepare(`
            INSERT INTO investment_events_outbox (
              idempotency_key, event_type, trade_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'INVESTMENT_TRADE_BUY', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            tradeId,
            String(bookId),
            Number(ledgerId),
            sDate,
            `BUY-${sec.ticker}-${tradeId}`,
            `Buy ${units} ${sec.ticker}`,
            JSON.stringify({
              tradeId,
              securityId: sec.id,
              side: 'BUY',
              amountCents: settle.netSettlementCents,
              costBasisCents: settle.netSettlementCents,
            })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'investment_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'investments.trade.buy',
          sourceRecordRef: `investment_trades:${tradeId}`,
          sourceEventRef: `investment_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:investments.internal',
        });
      }

      return { tradeId, taxLotId: lotId, settlement: settle, outboxEvent };
    });
  }

  /**
   * Record SELL trade using FIFO tax-lot matching and exact multi-lot cent conservation.
   */
  function recordSellTrade({
    bookId = 'default',
    securityId,
    units,
    unitPrice,
    fxRate = '1',
    feeCents = 0,
    tradeDate = utcNowIso().slice(0, 10),
    settlementDate = null,
    emitOutbox = true,
    ledgerId = 1,
    actor = null,
  } = {}) {
    const sec = db.prepare('SELECT id, ticker FROM investment_securities WHERE id = ?').get(Number(securityId));
    if (!sec) throw new InvestmentsError(`Security #${securityId} not found.`, 404, 'SECURITY_NOT_FOUND');

    const sellUnitsBig = parseScaledDecimal(units, PRECISION_SCALES.UNITS);
    if (sellUnitsBig <= 0n) throw new InvestmentsError('Sell units must be positive.', 400, 'INVALID_UNITS');

    const settle = computeTradeSettlementCents({
      side: 'SELL',
      units,
      unitPrice,
      fxRate,
      feeCents,
    });
    const tDate = String(tradeDate).slice(0, 10);
    const sDate = String(settlementDate || tDate).slice(0, 10);
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new InvestmentsError('A positive integer ledgerId is required to record an investment trade.', 400, 'INVESTMENTS_SCOPE_REQUIRED');
    }

    return withTransaction(db, () => {
      const openLots = db
        .prepare(`
          SELECT id, remaining_units_scaled AS remainingUnitsScaled,
                 remaining_cost_cents AS remainingCostCents
          FROM investment_tax_lots
          WHERE book_id = ? AND security_id = ? AND status = 'OPEN'
            AND buy_trade_id IN (SELECT id FROM investment_trades WHERE book_id = ? AND ledger_id = ?)
          ORDER BY acquired_date ASC, id ASC
        `)
        .all(String(bookId), sec.id, String(bookId), cleanLedgerId);

      const totalOpenUnits = openLots.reduce((acc, l) => acc + BigInt(l.remainingUnitsScaled), 0n);
      if (sellUnitsBig > totalOpenUnits) {
        throw new InvestmentsError(
          `Insufficient open units to sell ${units} ${sec.ticker}.`,
          422,
          'INSUFFICIENT_UNITS'
        );
      }

      // Build FIFO lot consumption slices inside the IMMEDIATE write transaction (#933)
      let remainingToSell = sellUnitsBig;
      const lotSlices = [];
      for (const lot of openLots) {
        if (remainingToSell <= 0n) break;
        const lotUnits = BigInt(lot.remainingUnitsScaled);
        const takeUnits = remainingToSell < lotUnits ? remainingToSell : lotUnits;
        const lotCost = BigInt(lot.remainingCostCents);
        const allocatedCost =
          takeUnits === lotUnits
            ? Number(lotCost)
            : Number(roundHalfAwayFromZero(lotCost * takeUnits, lotUnits));
        lotSlices.push({
          lotId: lot.id,
          expectedRemainingUnits: String(lot.remainingUnitsScaled),
          takeUnitsBig: takeUnits,
          newRemainingUnitsBig: lotUnits - takeUnits,
          newRemainingCostCents: Number(lotCost) - allocatedCost,
          unitsDisposed: formatScaledDecimal(takeUnits, PRECISION_SCALES.UNITS),
          costBasisCents: allocatedCost,
        });
        remainingToSell -= takeUnits;
      }

      const allocated = allocateDisposalLotsToCents({
        totalProceedsCents: settle.netSettlementCents,
        lots: lotSlices.map((s) => ({
          lotId: s.lotId,
          unitsDisposed: s.unitsDisposed,
          costBasisCents: s.costBasisCents,
        })),
      });

      const totalRealizedGainCents = allocated.allocations.reduce((s, a) => s + a.realizedGainLossCents, 0);

      const tInfo = db
        .prepare(`
          INSERT INTO investment_trades (
            book_id, ledger_id, security_id, side, trade_date, settlement_date,
            units_scaled, unit_price_scaled, fx_rate_scaled,
            gross_cents, fee_cents, net_settlement_cents, realized_gain_cents
          ) VALUES (?, ?, ?, 'SELL', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(bookId),
          cleanLedgerId,
          sec.id,
          tDate,
          sDate,
          settle.unitsScaled,
          settle.priceScaled,
          settle.fxRateScaled,
          settle.grossCents,
          settle.feeCents,
          settle.netSettlementCents,
          totalRealizedGainCents
        );
      const tradeId = Number(tInfo.lastInsertRowid);

      for (let i = 0; i < lotSlices.length; i += 1) {
        const slice = lotSlices[i];
        const alloc = allocated.allocations[i];
        const updated = db.prepare(`
          UPDATE investment_tax_lots
          SET remaining_units_scaled = ?, remaining_cost_cents = ?,
              status = CASE WHEN ? = '0' THEN 'CLOSED' ELSE 'OPEN' END
          WHERE id = ? AND remaining_units_scaled = ? AND status = 'OPEN'
        `).run(
          slice.newRemainingUnitsBig.toString(),
          slice.newRemainingCostCents,
          slice.newRemainingUnitsBig.toString(),
          slice.lotId,
          slice.expectedRemainingUnits
        );
        if (Number(updated.changes) !== 1) {
          throw new InvestmentsError(
            `Concurrent FIFO tax-lot modification detected for lot #${slice.lotId}; retry the sell trade.`,
            409,
            'CONCURRENT_LOT_CONFLICT'
          );
        }
        db.prepare(`
          INSERT INTO investment_disposals (
            sell_trade_id, tax_lot_id, disposed_units_scaled,
            allocated_cost_cents, allocated_proceeds_cents, realized_gain_cents
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          tradeId,
          slice.lotId,
          slice.takeUnitsBig.toString(),
          alloc.costBasisCents,
          alloc.proceedsCents,
          alloc.realizedGainLossCents
        );
      }

      let outboxEvent = null;
      const totalCostBasisCents = allocated.allocations.reduce((s, a) => s + Number(a.costBasisCents || 0), 0);
      if (emitOutbox) {
        const idem = `inv_sell_${tradeId}_${crypto.randomBytes(3).toString('hex')}`;
        const oInfo = db
          .prepare(`
            INSERT INTO investment_events_outbox (
              idempotency_key, event_type, trade_id, entity_id, ledger_id,
              effective_date, external_ref, description, payload_json
            ) VALUES (?, 'INVESTMENT_TRADE_SELL', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            idem,
            tradeId,
            String(bookId),
            Number(ledgerId),
            sDate,
            `SELL-${sec.ticker}-${tradeId}`,
            `Sell ${units} ${sec.ticker}`,
            JSON.stringify({
              tradeId,
              securityId: sec.id,
              side: 'SELL',
              amountCents: Math.max(1, settle.netSettlementCents > 0 ? settle.netSettlementCents : Math.abs(settle.netSettlementCents) + totalCostBasisCents),
              netSettlementCents: settle.netSettlementCents,
              grossProceedsCents: settle.grossCents,
              feeCents: settle.feeCents,
              costBasisCents: totalCostBasisCents,
              realizedGainCents: totalRealizedGainCents,
            })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
        attachOutboxProvenance(db, 'investment_events_outbox', outboxEvent.outboxEventId, actor, {
          sourceActionRef: 'investments.trade.sell',
          sourceRecordRef: `investment_trades:${tradeId}`,
          sourceEventRef: `investment_events_outbox:${outboxEvent.outboxEventId}`,
          fallbackSystemActorId: 'system:investments.internal',
        });
      }

      return {
        tradeId,
        settlement: settle,
        realizedGainCents: totalRealizedGainCents,
        disposals: allocated.allocations,
        roundingResidualCents: allocated.roundingResidualCents,
        outboxEvent,
      };
    });
  }

  function getControlBalances({
    asOfDate = utcNowIso().slice(0, 10),
    moduleGuid = null,
    bookId = null,
    ledgerId = null,
    entityId = null,
  } = {}) {
    const cleanDate = String(asOfDate || '').trim().slice(0, 10);
    const parsedDate = new Date(`${cleanDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== cleanDate) {
      throw new InvestmentsError('asOfDate must be a valid YYYY-MM-DD date.', 400, 'INVESTMENTS_INVALID_AS_OF_DATE');
    }
    const cleanBookId = String(bookId || '').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!cleanBookId || !Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) {
      throw new InvestmentsError(
        'An authorized bookId and positive integer ledgerId are required for Investments control-balance reconciliation.',
        400,
        'INVESTMENTS_SCOPE_REQUIRED'
      );
    }
    const cleanEntityId = entityId ? String(entityId).trim() : cleanBookId;
    if (cleanEntityId !== cleanBookId) {
      throw new InvestmentsError(
        'Investments entityId must match the selected bookId.',
        422,
        'INVESTMENTS_SCOPE_MISMATCH'
      );
    }

    // Reconstruct scoped historical cost basis as of cleanDate (original acquired <= asOfDate minus disposed <= asOfDate, #78)
    const acquiredCostCents = Number(
      db
        .prepare(`
          SELECT COALESCE(SUM(l.original_cost_cents), 0) AS s
          FROM investment_tax_lots l
          JOIN investment_trades bt ON bt.id = l.buy_trade_id
          WHERE l.book_id = ? AND bt.ledger_id = ? AND l.acquired_date <= ?
        `)
        .get(cleanBookId, cleanLedgerId, cleanDate).s
    );
    const disposedCostCents = Number(
      db
        .prepare(`
          SELECT COALESCE(SUM(d.allocated_cost_cents), 0) AS s
          FROM investment_disposals d
          JOIN investment_trades st ON st.id = d.sell_trade_id
          JOIN investment_tax_lots l ON l.id = d.tax_lot_id
          JOIN investment_trades bt ON bt.id = l.buy_trade_id
          WHERE l.book_id = ? AND bt.ledger_id = ? AND st.ledger_id = ?
            AND st.trade_date <= ?
        `)
        .get(cleanBookId, cleanLedgerId, cleanLedgerId, cleanDate).s
    );
    const openCostCents = acquiredCostCents - disposedCostCents;
    const openCount = Number(
      db
        .prepare(`
          SELECT COUNT(*) AS c FROM investment_tax_lots l
          JOIN investment_trades bt ON bt.id = l.buy_trade_id
          WHERE l.book_id = ? AND bt.ledger_id = ? AND l.acquired_date <= ?
            AND l.original_cost_cents > COALESCE((
              SELECT SUM(d.allocated_cost_cents)
              FROM investment_disposals d
              JOIN investment_trades st ON st.id = d.sell_trade_id
              WHERE d.tax_lot_id = l.id AND st.ledger_id = ? AND st.trade_date <= ?
            ), 0)
        `)
        .get(cleanBookId, cleanLedgerId, cleanDate, cleanLedgerId, cleanDate).c
    );
    const pendingRows = db
      .prepare(`
        SELECT o.event_type AS eventType, o.payload_json AS payloadJson
        FROM investment_events_outbox o
        JOIN investment_trades t ON t.id = o.trade_id
        WHERE o.status IN ('pending', 'failed')
          AND o.effective_date <= ?
          AND o.entity_id = ?
          AND o.ledger_id = ?
          AND t.book_id = ?
          AND t.ledger_id = ?
      `)
      .all(cleanDate, cleanBookId, cleanLedgerId, cleanBookId, cleanLedgerId);
    let pendingNetCents = 0;
    for (const r of pendingRows) {
      try {
        const p = JSON.parse(r.payloadJson || '{}');
        const isSell = String(p.side || '').toUpperCase() === 'SELL'
          || ['investment.trade_sell', 'INVESTMENT_TRADE_SELL'].includes(String(r.eventType || ''));
        if (isSell) {
          pendingNetCents -= Number(p.costBasisCents ?? p.amountCents ?? 0);
        } else {
          pendingNetCents += Number(p.costBasisCents ?? p.amountCents ?? 0);
        }
      } catch {
        // ignore
      }
    }
    return {
      asOfDate: cleanDate,
      ledgerId: cleanLedgerId,
      bookId: cleanBookId,
      entityId: cleanEntityId,
      moduleKey: 'entry.investments',
      moduleGuid: moduleGuid || null,
      balances: [
        {
          controlAccountRole: 'INVESTMENT_PORTFOLIO_COST',
          subledgerBalanceCents: openCostCents,
          subledgerBalance: Number((openCostCents / 100).toFixed(2)),
          openLotCount: openCount,
          pendingOutboxCount: pendingRows.length,
          pendingOutboxNetCents: pendingNetCents,
        },
      ],
    };
  }

  async function dispatchInvestmentsOutbox({ erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, fetchImpl = globalThis.fetch, limit = 25, requestTracing = null, traceContext = null, ledgerId = null } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'investment_events_outbox',
      sourceSystem: 'entry.investments',
      requestPrefix: 'req_inv',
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
    createSecurity,
    getSecurity,
    updateSecurityLifecycle,
    recordBuyTrade,
    recordSellTrade,
    getControlBalances,
    dispatchInvestmentsOutbox,
  };
}
