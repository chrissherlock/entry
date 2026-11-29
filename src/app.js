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

  app.get('/api/state', (_req, res) => {
    const summary = ledger.getSummary();
    const openingBalances = ledger.getOpeningBalances();
    const journalEntries = ledger.listJournalEntries();
    res.json({
      ...summary,
      openingBalances,
      journalEntries,
    });
  });

  app.get('/api/accounts', (_req, res) => {
    res.json({ accounts: ledger.listAccounts() });
  });

  app.post('/api/accounts', (req, res) => {
    const account = ledger.createAccount(req.body ?? {});
    res.status(201).json({ account });
  });

  app.delete('/api/accounts/:id', (req, res) => {
    const result = ledger.deleteAccount(req.params.id);
    res.json(result);
  });

  app.get('/api/opening-balances', (_req, res) => {
    res.json(ledger.getOpeningBalances());
  });

  app.put('/api/opening-balances', (req, res) => {
    const openingBalances = ledger.saveOpeningBalances(req.body ?? {});
    const summary = ledger.getSummary();
    const journalEntries = ledger.listJournalEntries();
    res.json({
      openingBalances,
      ...summary,
      journalEntries,
    });
  });

  app.get('/api/journal-entries', (_req, res) => {
    res.json({ journalEntries: ledger.listJournalEntries() });
  });

  app.post('/api/journal-entries', (req, res) => {
    const entry = ledger.createJournalEntry(req.body ?? {});
    const summary = ledger.getSummary();
    const openingBalances = ledger.getOpeningBalances();
    const journalEntries = ledger.listJournalEntries();
    res.status(201).json({
      entry,
      ...summary,
      openingBalances,
      journalEntries,
    });
  });

  app.delete('/api/journal-entries/:id', (req, res) => {
    const result = ledger.deleteJournalEntry(req.params.id);
    const summary = ledger.getSummary();
    const openingBalances = ledger.getOpeningBalances();
    const journalEntries = ledger.listJournalEntries();
    res.json({
      ...result,
      ...summary,
      openingBalances,
      journalEntries,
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
