/**
 * Express router for ISO-4217 currency management, exchange rate CRUD and
 * CSV import, spot/period-end rate lookup, and deterministic FX conversion.
 */

import {
  computeRealizedFxGainLoss,
  runUnrealizedFxRevaluation,
} from '../models/finance/fx-revaluation.js';

export function createFxRouter(deps) {
  const {
    express,
    ledger,
    fx,
    audit,
    resolveDb,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  router.get('/currencies', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    res.json({ currencies: fx.listCurrencies({ includeInactive }) });
  });

  router.put('/currencies/:code', requireAuth, requirePermission('fx.rates.manage'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const currency = fx.upsertCurrency(
      { ...(req.body ?? {}), code: req.params.code },
      req.user
    );
    audit?.record?.({
      actor: req.user,
      action: 'fx.currency_upsert',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${currency.code}`,
      details: {
        code: currency.code,
        name: currency.name,
        minorUnits: currency.minorUnits,
        isActive: currency.isActive,
      },
    });
    res.json({ currency });
  });

  router.get('/fx/rates', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const rates = fx.listExchangeRates(active.id, {
      baseCurrency: req.query.baseCurrency || null,
      quoteCurrency: req.query.quoteCurrency || null,
      rateType: req.query.rateType || null,
      fromDate: req.query.fromDate || null,
      toDate: req.query.toDate || null,
    });
    res.json({ rates });
  });

  router.post('/fx/rates', requireAuth, requirePermission('fx.rates.manage'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const rate = fx.recordExchangeRate(active.id, req.body ?? {}, req.user);
    audit?.record?.({
      actor: req.user,
      action: 'fx.rate_record',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · ${rate.quoteCurrency}/${rate.baseCurrency} (${rate.rateDate})`,
      details: {
        baseCurrency: rate.baseCurrency,
        quoteCurrency: rate.quoteCurrency,
        rateDate: rate.rateDate,
        rateType: rate.rateType,
        rateNanos: rate.rateNanos,
        source: rate.source,
      },
    });
    res.status(201).json({ rate });
  });

  router.post('/fx/rates/import', requireAuth, requirePermission('fx.rates.manage'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const csvText = typeof req.body === 'string' ? req.body : req.body?.csv;
    const result = fx.importExchangeRatesCsv(active.id, csvText, req.user);
    audit?.record?.({
      actor: req.user,
      action: 'fx.rate_import_csv',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · FX CSV import (${result.importedCount} rates)`,
      details: { importedCount: result.importedCount },
    });
    res.status(201).json(result);
  });

  router.get('/fx/rates/lookup', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const rate = fx.lookupExchangeRate(
      active.id,
      req.query.quoteCurrency,
      req.query.rateDate,
      {
        baseCurrency: req.query.baseCurrency || null,
        rateType: req.query.rateType || 'spot',
        fallbackToPrior: req.query.fallbackToPrior !== 'false',
        allowInverse: req.query.allowInverse !== 'false',
      }
    );
    res.json({ rate });
  });

  router.delete('/fx/rates/:id', requireAuth, requirePermission('fx.rates.manage'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const result = fx.deleteExchangeRate(active.id, req.params.id, req.user);
    audit?.record?.({
      actor: req.user,
      action: 'fx.rate_delete',
      targetType: 'system',
      targetId: active.id,
      targetLabel: `${active.name} · FX rate #${result.id}`,
      details: { id: result.id },
    });
    res.json(result);
  });

  router.post('/fx/realized', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json(computeRealizedFxGainLoss(req.body ?? {}));
  });

  router.post('/fx/revalue', requireAuth, requirePermission('fx.revalue'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const body = req.body ?? {};
    const result = runUnrealizedFxRevaluation(resolveDb(req), ledger, active.id, {
      asOfDate: body.asOfDate,
      baseCurrency: body.baseCurrency || active.currency || 'AUD',
      closingRates: body.closingRates || {},
      fxGainLossAccountId: body.fxGainLossAccountId,
      post: Boolean(body.post),
      actor: req.user,
    });
    if (result.postedJournalEntry) {
      audit?.record?.({
        actor: req.user,
        action: 'fx.revaluation_post',
        targetType: 'journal_entry',
        targetId: result.postedJournalEntry.id,
        targetLabel: result.postedJournalEntry.description,
        details: {
          asOfDate: result.asOfDate,
          totalUnrealizedGainLossCents: result.totalUnrealizedGainLossCents,
        },
      });
    }
    res.status(result.postedJournalEntry ? 201 : 200).json(result);
  });

  router.post('/fx/convert', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    const conversion = fx.convertAmount(active.id, req.body ?? {});
    res.json({ conversion });
  });

  return router;
}
