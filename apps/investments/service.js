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
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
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

export function createInvestmentsService(db) {
  function createSecurity({
    bookId = 'default',
    ticker,
    name,
    assetClass = 'EQUITY',
    exchangeCode = 'ASX',
    currency = 'AUD',
  } = {}) {
    const cleanTicker = String(ticker || '').trim().toUpperCase();
    if (!cleanTicker) throw new InvestmentsError('Security ticker is required.', 400, 'TICKER_REQUIRED');
    const info = db
      .prepare(`
        INSERT INTO investment_securities (book_id, ticker, name, asset_class, exchange_code, currency)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        cleanTicker,
        String(name || cleanTicker).trim(),
        String(assetClass || 'EQUITY').toUpperCase(),
        String(exchangeCode || 'ASX').toUpperCase(),
        String(currency || 'AUD').toUpperCase()
      );
    return db
      .prepare(`
        SELECT id, book_id AS bookId, ticker, name, asset_class AS assetClass,
               exchange_code AS exchangeCode, currency
        FROM investment_securities WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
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

    return withTransaction(db, () => {
      const tInfo = db
        .prepare(`
          INSERT INTO investment_trades (
            book_id, security_id, side, trade_date, settlement_date,
            units_scaled, unit_price_scaled, fx_rate_scaled,
            gross_cents, fee_cents, net_settlement_cents, realized_gain_cents
          ) VALUES (?, ?, 'BUY', ?, ?, ?, ?, ?, ?, ?, ?, 0)
        `)
        .run(
          String(bookId),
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
            ) VALUES (?, 'investment.trade_buy', ?, ?, ?, ?, ?, ?, ?)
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
  } = {}) {
    const sec = db.prepare('SELECT id, ticker FROM investment_securities WHERE id = ?').get(Number(securityId));
    if (!sec) throw new InvestmentsError(`Security #${securityId} not found.`, 404, 'SECURITY_NOT_FOUND');

    const sellUnitsBig = parseScaledDecimal(units, PRECISION_SCALES.UNITS);
    if (sellUnitsBig <= 0n) throw new InvestmentsError('Sell units must be positive.', 400, 'INVALID_UNITS');

    const openLots = db
      .prepare(`
        SELECT id, remaining_units_scaled AS remainingUnitsScaled,
               remaining_cost_cents AS remainingCostCents
        FROM investment_tax_lots
        WHERE book_id = ? AND security_id = ? AND status = 'OPEN'
        ORDER BY acquired_date ASC, id ASC
      `)
      .all(String(bookId), sec.id);

    const totalOpenUnits = openLots.reduce((acc, l) => acc + BigInt(l.remainingUnitsScaled), 0n);
    if (sellUnitsBig > totalOpenUnits) {
      throw new InvestmentsError(
        `Insufficient open units to sell ${units} ${sec.ticker}.`,
        422,
        'INSUFFICIENT_UNITS'
      );
    }

    const settle = computeTradeSettlementCents({
      side: 'SELL',
      units,
      unitPrice,
      fxRate,
      feeCents,
    });
    const tDate = String(tradeDate).slice(0, 10);
    const sDate = String(settlementDate || tDate).slice(0, 10);

    // Build FIFO lot consumption slices
    let remainingToSell = sellUnitsBig;
    const lotSlices = [];
    for (const lot of openLots) {
      if (remainingToSell <= 0n) break;
      const lotUnits = BigInt(lot.remainingUnitsScaled);
      const takeUnits = remainingToSell < lotUnits ? remainingToSell : lotUnits;
      const lotCost = BigInt(lot.remainingCostCents);
      // Full lot consumes exact remainingCostCents; partial lot rounds half-away-from-zero
      const allocatedCost =
        takeUnits === lotUnits
          ? Number(lotCost)
          : Number(roundHalfAwayFromZero(lotCost * takeUnits, lotUnits));
      lotSlices.push({
        lotId: lot.id,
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

    return withTransaction(db, () => {
      const tInfo = db
        .prepare(`
          INSERT INTO investment_trades (
            book_id, security_id, side, trade_date, settlement_date,
            units_scaled, unit_price_scaled, fx_rate_scaled,
            gross_cents, fee_cents, net_settlement_cents, realized_gain_cents
          ) VALUES (?, ?, 'SELL', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(bookId),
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
        db.prepare(`
          UPDATE investment_tax_lots
          SET remaining_units_scaled = ?, remaining_cost_cents = ?,
              status = CASE WHEN ? = '0' THEN 'CLOSED' ELSE 'OPEN' END
          WHERE id = ?
        `).run(
          slice.newRemainingUnitsBig.toString(),
          slice.newRemainingCostCents,
          slice.newRemainingUnitsBig.toString(),
          slice.lotId
        );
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
            ) VALUES (?, 'investment.trade_sell', ?, ?, ?, ?, ?, ?, ?)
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
              amountCents: settle.netSettlementCents,
              costBasisCents: totalCostBasisCents,
              realizedGainCents: totalRealizedGainCents,
            })
          );
        outboxEvent = { outboxEventId: Number(oInfo.lastInsertRowid), idempotencyKey: idem };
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

  function getControlBalances({ asOfDate = utcNowIso().slice(0, 10), moduleGuid = null } = {}) {
    const cleanDate = String(asOfDate).slice(0, 10);
    // Reconstruct historical cost basis as of cleanDate (original acquired <= asOfDate minus disposed <= asOfDate, #78)
    const acquiredCostCents = Number(
      db
        .prepare('SELECT COALESCE(SUM(original_cost_cents), 0) AS s FROM investment_tax_lots WHERE acquired_date <= ?')
        .get(cleanDate).s
    );
    const disposedCostCents = Number(
      db
        .prepare(`
          SELECT COALESCE(SUM(d.allocated_cost_cents), 0) AS s
          FROM investment_disposals d
          JOIN investment_trades t ON t.id = d.sell_trade_id
          WHERE t.trade_date <= ?
        `)
        .get(cleanDate).s
    );
    const openCostCents = acquiredCostCents - disposedCostCents;
    const openCount = Number(
      db
        .prepare(`
          SELECT COUNT(*) AS c FROM investment_tax_lots l
          WHERE l.acquired_date <= ?
            AND l.original_cost_cents > COALESCE((
              SELECT SUM(d.allocated_cost_cents)
              FROM investment_disposals d
              JOIN investment_trades t ON t.id = d.sell_trade_id
              WHERE d.tax_lot_id = l.id AND t.trade_date <= ?
            ), 0)
        `)
        .get(cleanDate, cleanDate).c
    );
    const pendingRows = db
      .prepare("SELECT event_type AS eventType, payload_json AS payloadJson FROM investment_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
      .all(cleanDate);
    let pendingNetCents = 0;
    for (const r of pendingRows) {
      try {
        const p = JSON.parse(r.payloadJson || '{}');
        const isSell = String(p.side || '').toUpperCase() === 'SELL' || String(r.eventType || '').toLowerCase() === 'investment.trade_sell';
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

  async function dispatchInvestmentsOutbox({ erpBooksBaseUrl, authHeaders = {}, fetchImpl = globalThis.fetch, limit = 25 } = {}) {
    const rows = db
      .prepare("SELECT * FROM investment_events_outbox WHERE status IN ('pending', 'failed') ORDER BY id ASC LIMIT ?")
      .all(Math.min(100, Math.max(1, Number(limit || 25))));
    const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
    const results = [];
    for (const evt of rows) {
      const requestId = `req_inv_${crypto.randomBytes(6).toString('hex')}`;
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
              moduleKey: 'entry.investments',
              idempotencyKey: evt.idempotency_key,
            }),
            ...authHeaders,
          },
          body: JSON.stringify({
            eventType: evt.event_type,
            sourceSystem: 'entry.investments',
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
        db.prepare("UPDATE investment_events_outbox SET status = 'posted', attempts = attempts + 1, request_id = ?, journal_entry_id = ?, posted_at = ? WHERE id = ?")
          .run(requestId, Number(body.journalEntryId || 0), utcNowIso(), evt.id);
        results.push({ outboxEventId: evt.id, status: 'posted', journalEntryId: Number(body.journalEntryId || 0) });
      } catch (err) {
        db.prepare("UPDATE investment_events_outbox SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?")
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
    createSecurity,
    recordBuyTrade,
    recordSellTrade,
    getControlBalances,
    dispatchInvestmentsOutbox,
  };
}
