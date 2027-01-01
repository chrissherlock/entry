import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { computeControlAccountTieOut } from '../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../src/models/ledger/subledger-balance-client.js';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { createAssetsService } from '../../../apps/assets/service.js';
import { createAssetsApp } from '../../../apps/assets/app.js';

test('#1180: mounted Assets lifecycle posts through Books and reconciles FIXED_ASSETS_NBV including pending and idempotent replay', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-assets-books-1180-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const ledgerId = Number(ledger.resolveLedger(null).id);
  const accounts = ledger.listAccounts(ledgerId);
  const ensure = (code, name, type, match) => accounts.find(match) || ledger.createAccount({ ledgerId, code, name, type });
  const depreciationExpense = ensure('5200', 'Depreciation Expense', 'expense', (a) => a.type === 'expense' && /depreciation/i.test(a.name));
  const impairmentExpense = ensure('5300', 'Asset Impairment Expense', 'expense', (a) => a.type === 'expense' && /impairment/i.test(a.name));
  const disposalLoss = ensure('5400', 'Loss on Asset Disposal', 'expense', (a) => a.type === 'expense' && /loss.*disposal/i.test(a.name));
  ensure('4400', 'Gain on Asset Disposal', 'income', (a) => a.type === 'income' && /gain.*disposal/i.test(a.name));
  const cash = ensure('1110', 'Operating Cash', 'asset', (a) => a.type === 'asset' && /cash|bank/i.test(a.name));
  const wipClearing = ensure('1380', 'WIP Clearing', 'asset', (a) => a.type === 'asset' && /wip|clearing/i.test(a.name));
  let fixedAssetControl = accounts.find((a) => a.type === 'asset' && /^fixed assets?$/i.test(a.name));
  if (!fixedAssetControl) fixedAssetControl = ledger.createAccount({ ledgerId, code: '1300', name: 'Fixed Assets', type: 'asset' });
  const assetsGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  booksDb.prepare('UPDATE accounts SET is_control_account = 1, is_active = 1, owner_module_key = ?, owner_module_guid = ? WHERE id = ?')
    .run('entry.assets', assetsGuid, fixedAssetControl.id);

  const dataDir = path.join(dir, 'assets-data');
  const assetsDbPath = path.join(dataDir, 'apps', 'assets', 'default.db');
  const assetsDb = openAssetsDatabase(assetsDbPath);
  const service = createAssetsService(assetsDb);
  const app = express();
  app.use(express.json());
  app.use('/assets', createAssetsApp({ express, dataDir, requireAuth: (req, _res, next) => { req.user = { username: 'assets.operator' }; next(); }, getLedgerId: () => ledgerId }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const localPort = server.address().port;
  const base = `http://127.0.0.1:${localPort}/assets/api/v1`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    assetsDb.close();
    booksDb.close();
  });
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const realFetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    try {
      const result = ledgerEvents.processLedgerEvent({
        idempotencyKey: init.headers['Idempotency-Key'], eventType: request.eventType,
        eventVersion: request.eventVersion, sourceSystem: request.sourceSystem,
        sourceModuleGuid: request.sourceModuleGuid || assetsGuid, ledgerId: request.ledgerId,
        entityId: request.entityId, effectiveDate: request.effectiveDate, externalRef: request.externalRef,
        description: request.description, payload: request.payload, verifiedModuleProducer: true,
        verifiedProvenance: true, provenance: request.provenance ?? null,
      });
      return { ok: true, status: 200, json: async () => result };
    } catch (error) {
      return { ok: false, status: error.status || 400, json: async () => ({ code: error.code, error: error.message, details: error.details }) };
    }
  };

  const created = await call('POST', '/assets', {
    assetCode: 'FA-1180-1', name: 'Lifecycle Machine', assetClass: 'EQUIPMENT', acquisitionDate: '2026-01-01',
    costCents: 300000, residualValueCents: 0, usefulLifeMonths: 12, depreciationMethod: 'STRAIGHT_LINE', ledgerId,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const assetId = created.body.asset.id;
  const dep = await call('POST', `/assets/${assetId}/depreciate`, { periodDate: '2026-01-31', ledgerId });
  assert.equal(dep.status, 201, JSON.stringify(dep.body));
  assert.equal(dep.body.depreciationCents, 25000);
  const depReplay = await call('POST', `/assets/${assetId}/depreciate`, { periodDate: '2026-01-31', ledgerId });
  assert.equal(depReplay.body.idempotentReplay, true);
  const impair = await call('POST', `/assets/${assetId}/impair`, { periodDate: '2026-02-01', amountCents: 50000, ledgerId, reason: 'Recoverable amount decline' });
  assert.equal(impair.status, 201, JSON.stringify(impair.body));
  const impairReplay = await call('POST', `/assets/${assetId}/impair`, { periodDate: '2026-02-01', amountCents: 50000, ledgerId });
  assert.equal(impairReplay.body.idempotentReplay, true);
  assert.equal((await call('GET', `/assets`)).body.assets[0].netBookValueCents, 225000);
  const disposed = await call('POST', `/assets/${assetId}/dispose`, { disposedDate: '2026-03-01', proceedsCents: 180000, ledgerId });
  assert.equal(disposed.status, 200, JSON.stringify(disposed.body));
  assert.equal(disposed.body.gainLossCents, -45000);

  const outboxBeforeDispatch = Number(assetsDb.prepare('SELECT COUNT(*) AS c FROM asset_events_outbox').get().c);
  assert.equal(outboxBeforeDispatch, 4);
  const dispatched = await service.dispatchAssetsOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl: realFetch, ledgerId, moduleGuid: assetsGuid });
  assert.equal(dispatched.results.every((r) => r.status === 'posted'), true, JSON.stringify(dispatched));

  const posted = assetsDb.prepare("SELECT event_type AS eventType, journal_entry_id AS journalEntryId, ledger_event_id AS ledgerEventId FROM asset_events_outbox WHERE status = 'posted'").all();
  assert.equal(posted.length, 4);
  assert.ok(posted.every((r) => Number(r.journalEntryId) > 0 && Number(r.ledgerEventId) > 0));

  const fetchBalances = () => fetchSubledgerControlBalances({
    moduleKey: 'entry.assets', asOfDate: '2026-03-31', ledgerId,
    req: { socket: { localPort }, ctx: { system: { modules: [{ moduleType: 'assets', moduleGuid: assetsGuid }] } } },
    env: {},
  });
  const tieOut = () => computeControlAccountTieOut(booksDb, { ledgerId, asOfDate: '2026-03-31', fetchSubledgerBalances: async () => fetchBalances() });
  const normal = await tieOut();
  const normalAssets = normal.items.find((i) => i.ownerModuleKey === 'entry.assets');
  assert.equal(normalAssets.glBalanceCents, 0);
  assert.equal(normalAssets.subledgerBalanceCents, 0);
  assert.equal(normalAssets.status, 'IN_BALANCE');

  // Pending second asset: Projects... Assets subledger includes NBV, GL lags, pending net explains variance.
  const second = await call('POST', '/assets', {
    assetCode: 'FA-1180-2', name: 'Pending Asset', assetClass: 'EQUIPMENT', acquisitionDate: '2026-03-10',
    costCents: 120000, residualValueCents: 0, usefulLifeMonths: 12, depreciationMethod: 'STRAIGHT_LINE', ledgerId,
  });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const pending = await tieOut();
  const pendingAssets = pending.items.find((i) => i.ownerModuleKey === 'entry.assets');
  assert.equal(pendingAssets.subledgerBalanceCents, 120000);
  assert.equal(pendingAssets.pendingOutboxNetCents, 120000);
  assert.equal(pendingAssets.unexplainedVarianceCents, 0);
  assert.equal(pendingAssets.status, 'TIMING_DIFFERENCE');

  // Wrong producer scope is rejected by Books at the receiver boundary.
  assert.throws(() => ledgerEvents.processLedgerEvent({
    idempotencyKey: 'asset-wrong-scope', eventType: 'ASSET_CAPITALIZED', sourceSystem: 'entry.projects',
    verifiedModuleProducer: true, ledgerId, effectiveDate: '2026-01-01',
    payload: { assetId, amountCents: 1000 },
  }), (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER');
});
