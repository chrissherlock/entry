import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInvestmentsDatabase } from '../../../../apps/investments/db.js';
import { createInvestmentsService, InvestmentsError } from '../../../../apps/investments/service.js';
import { createInvestmentsApp } from '../../../../apps/investments/app.js';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { computeControlAccountTieOut } from '../../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../../src/models/ledger/subledger-balance-client.js';

const MODULE_GUID = '22222222-2222-4222-8222-222222222222';

test('#1126 AC-02.1–AC-02.3: Investments requires book/ledger scope and computes exact scoped cost basis and pending outbox', () => {
  const db = openInvestmentsDatabase(':memory:');
  try {
    const svc = createInvestmentsService(db);
    const secA = svc.createSecurity({ bookId: 'book-a', ticker: 'AAA', name: 'Book A Security' });
    const secA2 = svc.createSecurity({ bookId: 'book-a', ticker: 'AAB', name: 'Book A Second' });
    const secB = svc.createSecurity({ bookId: 'book-b', ticker: 'BBB', name: 'Book B Security' });

    assert.throws(() => svc.getControlBalances({ asOfDate: '2026-12-31' }), (err) => err instanceof InvestmentsError && err.code === 'INVESTMENTS_SCOPE_REQUIRED');
    assert.throws(() => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a' }), (err) => err.code === 'INVESTMENTS_SCOPE_REQUIRED');
    assert.throws(() => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a', ledgerId: 0 }), (err) => err.code === 'INVESTMENTS_SCOPE_REQUIRED');
    assert.throws(() => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a', ledgerId: 1, entityId: 'book-b' }), (err) => err.code === 'INVESTMENTS_SCOPE_MISMATCH');
    assert.throws(() => svc.getControlBalances({ asOfDate: '2026-02-31', bookId: 'book-a', ledgerId: 1 }), (err) => err.code === 'INVESTMENTS_INVALID_AS_OF_DATE');

    svc.recordBuyTrade({ bookId: 'book-a', ledgerId: 1, securityId: secA.id, units: '10', unitPrice: '100', tradeDate: '2026-01-01', settlementDate: '2026-01-01', emitOutbox: false });
    svc.recordBuyTrade({ bookId: 'book-a', ledgerId: 1, securityId: secA2.id, units: '10', unitPrice: '110', tradeDate: '2026-02-01', settlementDate: '2026-02-01', emitOutbox: false });
    svc.recordBuyTrade({ bookId: 'book-a', ledgerId: 2, securityId: secA.id, units: '5', unitPrice: '50', tradeDate: '2026-03-01', settlementDate: '2026-03-01', emitOutbox: false });
    svc.recordBuyTrade({ bookId: 'book-b', ledgerId: 1, securityId: secB.id, units: '7', unitPrice: '20', tradeDate: '2026-01-15', settlementDate: '2026-01-15', emitOutbox: false });
    svc.recordSellTrade({ bookId: 'book-a', ledgerId: 1, securityId: secA.id, units: '4', unitPrice: '125', tradeDate: '2026-04-01', settlementDate: '2026-04-01', emitOutbox: false });

    const scopedA1 = svc.getControlBalances({ asOfDate: '2026-05-01', bookId: 'book-a', ledgerId: 1 });
    assert.equal(scopedA1.bookId, 'book-a');
    assert.equal(scopedA1.entityId, 'book-a');
    assert.equal(scopedA1.ledgerId, 1);
    assert.equal(scopedA1.balances[0].subledgerBalanceCents, 170000);
    assert.equal(scopedA1.balances[0].openLotCount, 2);
    assert.equal(scopedA1.balances[0].pendingOutboxCount, 0);

    const scopedA2 = svc.getControlBalances({ asOfDate: '2026-05-01', bookId: 'book-a', ledgerId: 2 });
    assert.equal(scopedA2.balances[0].subledgerBalanceCents, 25000);
    const scopedB1 = svc.getControlBalances({ asOfDate: '2026-05-01', bookId: 'book-b', ledgerId: 1 });
    assert.equal(scopedB1.balances[0].subledgerBalanceCents, 14000);

    const beforeSell = svc.getControlBalances({ asOfDate: '2026-03-15', bookId: 'book-a', ledgerId: 1 });
    assert.equal(beforeSell.balances[0].subledgerBalanceCents, 210000);
    assert.equal(beforeSell.balances[0].openLotCount, 2);

    // Pending outbox projection is scoped by book/ledger/entity and as-of date.
    const secPending = svc.createSecurity({ bookId: 'book-a', ticker: 'PND', name: 'Pending Security' });
    const pendingBuy = svc.recordBuyTrade({ bookId: 'book-a', ledgerId: 1, securityId: secPending.id, units: '2', unitPrice: '100', tradeDate: '2026-06-01', settlementDate: '2026-06-01' });
    const pending = svc.getControlBalances({ asOfDate: '2026-06-02', bookId: 'book-a', ledgerId: 1 });
    assert.equal(pending.balances[0].pendingOutboxCount, 1);
    assert.equal(pending.balances[0].pendingOutboxNetCents, 20000);
    const pendingAsOfBefore = svc.getControlBalances({ asOfDate: '2026-05-31', bookId: 'book-a', ledgerId: 1 });
    assert.equal(pendingAsOfBefore.balances[0].pendingOutboxCount, 0);
    const pendingOtherLedger = svc.getControlBalances({ asOfDate: '2026-06-02', bookId: 'book-a', ledgerId: 2 });
    assert.equal(pendingOtherLedger.balances[0].pendingOutboxCount, 0);

    // Mark the pending buy posted; it no longer appears in pending outbox net.
    db.prepare("UPDATE investment_events_outbox SET status = 'posted' WHERE id = ?").run(pendingBuy.outboxEvent.outboxEventId);
    const afterPosted = svc.getControlBalances({ asOfDate: '2026-06-02', bookId: 'book-a', ledgerId: 1 });
    assert.equal(afterPosted.balances[0].pendingOutboxCount, 0);
    assert.equal(afterPosted.balances[0].pendingOutboxNetCents, 0);
  } finally {
    db.close();
  }
});

test('#1126 AC-02.1: mounted Investments endpoint validates authorized book/ledger scope and fails closed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-investments-1126-route-'));
  let server = null;
  let router = null;
  try {
    const app = express();
    app.use(express.json());
    router = createInvestmentsApp({
      express,
      dataDir: dir,
      resolveSystemSlug: (req) => String(req.headers['x-entity-id'] || 'default'),
      requireAuth: (req, _res, next) => {
        req.user = { id: 1, username: 'investments.user', role: 'accountant' };
        next();
      },
      requireAppAccess: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      getLedgerId: (req) => {
        const raw = Number(req.query.ledgerId);
        if (raw === 999) {
          const err = new Error('Ledger access denied');
          err.status = 403;
          err.code = 'LEDGER_ACCESS_DENIED';
          throw err;
        }
        return raw;
      },
      resolveModuleGuid: () => MODULE_GUID,
    });
    app.use('/investments', router);
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (urlPath, body, headers = {}) => {
      const res = await fetch(`${base}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...headers },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const get = async (urlPath, headers = {}) => {
      const res = await fetch(`${base}${urlPath}`, { headers: { 'X-Requested-With': 'fetch', ...headers } });
      return { status: res.status, data: await res.json() };
    };

    const sec = await post('/investments/api/v1/securities', { bookId: 'book-a', ticker: 'AAA', name: 'AAA' }, { 'X-Entity-Id': 'book-a' });
    assert.equal(sec.status, 201);
    const buy = await post('/investments/api/v1/trades/buy', { bookId: 'book-a', ledgerId: 1, securityId: sec.data.security.id, units: '10', unitPrice: '100', tradeDate: '2026-01-01' }, { 'X-Entity-Id': 'book-a' });
    assert.equal(buy.status, 201);

    const valid = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a', { 'X-Entity-Id': 'book-a' });
    assert.equal(valid.status, 200, JSON.stringify(valid.data));
    assert.equal(valid.data.bookId, 'book-a');
    assert.equal(valid.data.ledgerId, 1);
    assert.equal(valid.data.balances[0].subledgerBalanceCents, 100000);

    const missingLedger = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&bookId=book-a', { 'X-Entity-Id': 'book-a' });
    assert.equal(missingLedger.status, 400);
    assert.equal(missingLedger.data.code, 'INVESTMENTS_SCOPE_REQUIRED');
    const missingBook = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1');
    assert.equal(missingBook.status, 400);
    assert.equal(missingBook.data.code, 'INVESTMENTS_SCOPE_REQUIRED');
    const wrongBook = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=other-book');
    assert.equal(wrongBook.status, 403);
    assert.equal(wrongBook.data.code, 'INVESTMENTS_BOOK_SCOPE_FORBIDDEN');
    const mismatchedBook = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a&entityId=other-book', { 'X-Entity-Id': 'book-a' });
    assert.equal(mismatchedBook.status, 422);
    assert.equal(mismatchedBook.data.code, 'INVESTMENTS_SCOPE_MISMATCH');
    const deniedLedger = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=999&bookId=book-a', { 'X-Entity-Id': 'book-a' });
    assert.equal(deniedLedger.status, 403);
    const invalidDate = await get('/investments/api/v1/reconciliation/control-balances?asOf=2026-02-31&ledgerId=1&bookId=book-a', { 'X-Entity-Id': 'book-a' });
    assert.equal(invalidDate.status, 400);
    assert.equal(invalidDate.data.code, 'INVESTMENTS_INVALID_AS_OF_DATE');
    const invalidGuid = await get(`/investments/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a&moduleGuid=not-a-uuid`, { 'X-Entity-Id': 'book-a' });
    assert.equal(invalidGuid.status, 400);
    assert.equal(invalidGuid.data.code, 'INVESTMENTS_INVALID_MODULE_GUID');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.closeAll?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1126 AC-03.1 & AC-03.2: Books bridge sends scoped Investments query and rejects wrong scope, stale and unavailable responses', async () => {
  const booksDb = createDatabase(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-investments-1126-books-'));
  let server = null;
  let router = null;
  try {
    const appExpress = express();
    appExpress.use(express.json());
    router = createInvestmentsApp({
      express,
      dataDir: dir,
      resolveSystemSlug: (req) => String(req.headers['x-entity-id'] || 'default'),
      requireAuth: (req, _res, next) => { req.user = { id: 1, username: 'inv.receiver' }; next(); },
      requireAppAccess: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      getLedgerId: (req) => Number(req.query.ledgerId || req.headers['x-ledger-id'] || 1),
      resolveModuleGuid: () => MODULE_GUID,
    });
    appExpress.use('/investments', router);
    server = appExpress.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const invBase = `http://127.0.0.1:${server.address().port}/investments`;
    const seedSecurity = await fetch(`${invBase}/api/v1/securities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Entity-Id': 'book-a' },
      body: JSON.stringify({ bookId: 'book-a', ticker: 'BRIDGE', name: 'Bridge Security' }),
    });
    assert.equal(seedSecurity.status, 201);
    const seededSecurity = (await seedSecurity.json()).security;
    const seedBuy = await fetch(`${invBase}/api/v1/trades/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Entity-Id': 'book-a' },
      body: JSON.stringify({ bookId: 'book-a', ledgerId: 1, securityId: seededSecurity.id, units: '10', unitPrice: '100', tradeDate: '2026-01-01', settlementDate: '2026-01-01' }),
    });
    assert.equal(seedBuy.status, 201);
    const invDb = openInvestmentsDatabase(path.join(dir, 'apps', 'investments', 'book-a.db'));

    const ledger = createLedger(booksDb);
    const ledgerId = ledger.listLedgers()[0].id;
    const invAccount = ledger.createAccount({ code: '1450', name: 'Investment Portfolio Control', type: 'asset' }, ledgerId);
    const cashAccount = ledger.listAccounts(ledgerId).find((a) => a.type === 'asset' && /cash|bank/i.test(a.name));
    assert.ok(cashAccount);
    booksDb.prepare("UPDATE accounts SET is_control_account = 1, owner_module_key = 'entry.investments', owner_module_guid = ? WHERE id = ?").run(MODULE_GUID, invAccount.id);
    const asOfDate = '2026-02-01';

    const fetchInvestments = (overrides = {}) => fetchSubledgerControlBalances({
      moduleKey: 'entry.investments',
      asOfDate,
      ledgerId,
      moduleGuid: MODULE_GUID,
      req: { headers: { cookie: 'test-session', 'x-entity-id': 'book-a' } },
      env: { ENTRY_INTERNAL_SELF_BASE_URL: new URL(invBase).origin },
      ...overrides,
    });

    const response = await fetchInvestments();
    assert.equal(response.moduleKey, 'entry.investments');
    assert.equal(response.bookId, 'book-a');
    assert.equal(response.entityId, 'book-a');
    assert.equal(response.ledgerId, ledgerId);
    assert.equal(response.balances[0].subledgerBalanceCents, 100000);
    assert.equal(response.balances[0].pendingOutboxCount, 1);
    assert.match(response._endpointUrl, /bookId=book-a/);

    // Pending buys: GL 0, subledger 100000, pending +100000 -> TIMING_DIFFERENCE.
    const timing = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => fetchInvestments(),
    });
    assert.equal(timing.items[0].status, 'TIMING_DIFFERENCE');
    assert.equal(timing.items[0].unexplainedVarianceCents, 0);

    // Post one matching GL journal and remove pending status -> IN_BALANCE.
    ledger.createJournalEntry({
      entryDate: asOfDate,
      description: 'Investment buy',
      lines: [
        { accountId: invAccount.id, debitCents: 100000, creditCents: 0 },
        { accountId: cashAccount.id, debitCents: 0, creditCents: 100000 },
      ],
    }, ledgerId, null, { channel: 'SUBLEDGER_API', moduleKey: 'entry.investments', moduleGuid: MODULE_GUID });
    invDb.prepare("UPDATE investment_events_outbox SET status = 'posted'").run();
    const balanced = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => fetchInvestments(),
    });
    assert.equal(balanced.items[0].status, 'IN_BALANCE');
    assert.equal(balanced.items[0].unexplainedVarianceCents, 0);

    const wrongScope = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'other-book',
      fetchSubledgerBalances: async () => fetchInvestments(),
    });
    assert.equal(wrongScope.items[0].status, 'SCOPE_MISMATCH');
    assert.notEqual(wrongScope.summary.overallStatus, 'IN_BALANCE');

    const staleAsOf = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => fetchInvestments({ asOfDate: '2026-01-31' }),
    });
    assert.equal(staleAsOf.items[0].status, 'STALE_DATA');

    const wrongModule = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => fetchInvestments({ moduleGuid: MODULE_GUID }).then((responseBody) => ({ ...responseBody, moduleGuid: '99999999-9999-4999-8999-999999999999' })),
    });
    assert.equal(wrongModule.items[0].status, 'SCOPE_MISMATCH');

    const unavailable = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => { throw new Error('Investments endpoint unavailable'); },
    });
    assert.equal(unavailable.items[0].status, 'SUBLEDGER_UNAVAILABLE');
    assert.notEqual(unavailable.summary.overallStatus, 'IN_BALANCE');

    const malformed = await computeControlAccountTieOut(booksDb, {
      ledgerId,
      asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ({ moduleKey: 'entry.investments', ledgerId, asOfDate, entityId: 'book-a', balances: 'invalid' }),
    });
    assert.notEqual(malformed.items[0].status, 'IN_BALANCE');
    invDb.close();
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.closeAll?.();
    booksDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
