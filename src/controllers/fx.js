/**
 * Express router exposing ISO-4217 currency management, exchange rate CRUD
 * and CSV import, spot/period-end rate lookup, and deterministic FX
 * conversion endpoints.
 */

import express from 'express';

function sendControllerError(res, err) {
  const status = Number(err?.status) || 500;
  res.status(status).json({ error: err?.message || 'Unexpected FX error.' });
}

export function createFxRouter({
  fx,
  resolveLedgerId = (req) => req.query?.ledgerId || req.body?.ledgerId || req.ledgerId,
  recordAudit = null,
} = {}) {
  const router = express.Router();

  router.get('/currencies', (req, res) => {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      res.json({ currencies: fx.listCurrencies({ includeInactive }) });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.put('/currencies/:code', (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const currency = fx.upsertCurrency(
        { ...req.body, code: req.params.code },
        req.user
      );
      if (typeof recordAudit === 'function') {
        recordAudit(req, 'fx.currency.upsert', { code: currency.code });
      }
      res.json({ currency });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.get('/fx/rates', (req, res) => {
    try {
      const ledgerId = resolveLedgerId(req);
      const rates = fx.listExchangeRates(ledgerId, {
        baseCurrency: req.query.baseCurrency || null,
        quoteCurrency: req.query.quoteCurrency || null,
        rateType: req.query.rateType || null,
        fromDate: req.query.fromDate || null,
        toDate: req.query.toDate || null,
      });
      res.json({ rates });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.post('/fx/rates', (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const ledgerId = resolveLedgerId(req);
      const rate = fx.recordExchangeRate(ledgerId, req.body, req.user);
      if (typeof recordAudit === 'function') {
        recordAudit(req, 'fx.rate.record', {
          baseCurrency: rate.baseCurrency,
          quoteCurrency: rate.quoteCurrency,
          rateDate: rate.rateDate,
          rateType: rate.rateType,
        });
      }
      res.status(201).json({ rate });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.post('/fx/rates/import', (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const ledgerId = resolveLedgerId(req);
      const csvText = typeof req.body === 'string' ? req.body : req.body?.csv;
      const result = fx.importExchangeRatesCsv(ledgerId, csvText, req.user);
      if (typeof recordAudit === 'function') {
        recordAudit(req, 'fx.rate.import_csv', { importedCount: result.importedCount });
      }
      res.status(201).json(result);
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.get('/fx/rates/lookup', (req, res) => {
    try {
      const ledgerId = resolveLedgerId(req);
      const result = fx.lookupExchangeRate(
        ledgerId,
        req.query.quoteCurrency,
        req.query.rateDate,
        {
          baseCurrency: req.query.baseCurrency || null,
          rateType: req.query.rateType || 'spot',
          fallbackToPrior: req.query.fallbackToPrior !== 'false',
          allowInverse: req.query.allowInverse !== 'false',
        }
      );
      res.json({ rate: result });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.delete('/fx/rates/:id', (req, res) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const ledgerId = resolveLedgerId(req);
      const result = fx.deleteExchangeRate(ledgerId, req.params.id, req.user);
      if (typeof recordAudit === 'function') {
        recordAudit(req, 'fx.rate.delete', { id: result.id });
      }
      res.json(result);
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  router.post('/fx/convert', (req, res) => {
    try {
      const ledgerId = resolveLedgerId(req);
      const conversion = fx.convertAmount(ledgerId, req.body);
      res.json({ conversion });
    } catch (err) {
      sendControllerError(res, err);
    }
  });

  return router;
}
