import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createLedger, LedgerError } from './ledger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export function createApp(db) {
  const app = express();
  const ledger = createLedger(db);

  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  function getLedgerId(req) {
    const raw = req.query.ledgerId ?? req.body?.ledgerId;
    if (raw === undefined || raw === null || raw === '') {
      return undefined;
    }
    return raw;
  }

  function buildStatePayload(ledgerId) {
    const summary = ledger.getSummary(ledgerId);
    const activeId = summary.activeLedger.id;
    const openingBalances = ledger.getOpeningBalances(activeId);
    const journalEntries = ledger.listJournalEntries(activeId);
    const ledgers = ledger.listLedgers();
    return {
      ledgers,
      ...summary,
      openingBalances,
      journalEntries,
    };
  }

  app.get('/api/ledgers', (_req, res) => {
    res.json({ ledgers: ledger.listLedgers() });
  });

  app.post('/api/ledgers', (req, res) => {
    const created = ledger.createLedgerSystem(req.body ?? {});
    res.status(201).json({
      ledger: created,
      ...buildStatePayload(created.id),
    });
  });

  app.delete('/api/ledgers/:id', (req, res) => {
    const result = ledger.deleteLedgerSystem(req.params.id);
    res.json({
      ...result,
      ...buildStatePayload(undefined),
    });
  });

  app.get('/api/state', (req, res) => {
    res.json(buildStatePayload(getLedgerId(req)));
  });

  app.get('/api/accounts', (req, res) => {
    res.json({ accounts: ledger.listAccounts(getLedgerId(req)) });
  });

  app.post('/api/accounts', (req, res) => {
    const ledgerId = getLedgerId(req);
    const account = ledger.createAccount(req.body ?? {}, ledgerId);
    res.status(201).json({
      account,
      ...buildStatePayload(account.ledgerId),
    });
  });

  app.delete('/api/accounts/:id', (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = ledger.deleteAccount(req.params.id, ledgerId);
    res.json({
      ...result,
      ...buildStatePayload(ledgerId),
    });
  });

  app.get('/api/opening-balances', (req, res) => {
    res.json(ledger.getOpeningBalances(getLedgerId(req)));
  });

  app.put('/api/opening-balances', (req, res) => {
    const ledgerId = getLedgerId(req);
    ledger.saveOpeningBalances(req.body ?? {}, ledgerId);
    res.json(buildStatePayload(ledgerId));
  });

  app.get('/api/journal-entries', (req, res) => {
    res.json({ journalEntries: ledger.listJournalEntries(getLedgerId(req)) });
  });

  app.post('/api/journal-entries', (req, res) => {
    const ledgerId = getLedgerId(req);
    const entry = ledger.createJournalEntry(req.body ?? {}, ledgerId);
    res.status(201).json({
      entry,
      ...buildStatePayload(ledgerId),
    });
  });

  app.delete('/api/journal-entries/:id', (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = ledger.deleteJournalEntry(req.params.id, ledgerId);
    res.json({
      ...result,
      ...buildStatePayload(ledgerId),
    });
  });

  // Error handler for LedgerError, malformed JSON, and unexpected errors
  app.use((err, _req, res, _next) => {
    if (err instanceof LedgerError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
