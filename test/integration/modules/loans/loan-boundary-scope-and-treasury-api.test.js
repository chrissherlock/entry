import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openLoanDatabase } from '../../../../apps/loans/db.js';
import { getLoanControlBalances, enqueueLoanOutboxEvent } from '../../../../apps/loans/outbox-dispatcher.js';
import { createLoanApp } from '../../../../apps/loans/app.js';
import {
  fetchTreasuryDailyBalances,
  LoanTreasuryFeedError,
} from '../../../../apps/loans/treasury-api-client.js';
import {
  fetchLoanBooksData,
  LoanBooksApiError,
} from '../../../../apps/loans/books-api-client.js';
import fs from 'node:fs';
import { createRequestTracing } from '../../../../src/middleware/request-tracing.js';
import { CROSS_MODULE_ENVELOPE_HEADER } from '../../../../packages/shared-config/index.js';

function invokeRoute(router, method, routePath, req) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method.toLowerCase()]
  );
  assert.ok(layer, `Route ${method} ${routePath} not found on Loans router`);
  const handlers = layer.route.stack.map((s) => s.handle);
  return new Promise((resolve, reject) => {
    const out = { statusCode: 200, body: null };
    const res = {
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; resolve(out); return this; },
    };
    let idx = 0;
    const next = (err) => {
      if (err) return reject(err);
      const fn = handlers[idx++];
      if (!fn) return resolve(out);
      Promise.resolve(fn(req, res, next)).catch(reject);
    };
    next();
  });
}

test('#1033 AC-08.1: Loan control balances scope principal and pending outbox amounts to ledger and entity', (t) => {
  const db = openLoanDatabase(':memory:');
  t.after(() => db.close());
  const now = '2026-11-01T00:00:00Z';
  const insertFacility = db.prepare(`
    INSERT INTO loan_facilities (
      ledger_id, entity_id, name, loan_account_id, interest_expense_account_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, 101, 102, ?, ?)
  `);
  const fA = Number(insertFacility.run(1, 'entity-a', 'Facility A', now, now).lastInsertRowid);
  const fB = Number(insertFacility.run(1, 'entity-b', 'Facility B', now, now).lastInsertRowid);
  const fL2 = Number(insertFacility.run(2, 'entity-a', 'Facility Ledger 2', now, now).lastInsertRowid);
  const insertSchedule = db.prepare(`
    INSERT INTO loan_daily_schedules (
      facility_id, schedule_date, annual_rate_pct, opening_loan_balance,
      loan_movements, closing_loan_balance, opening_offset_balance,
      offset_movements, closing_offset_balance, qualifying_offset_balance,
      net_principal, day_divisor, daily_factor, expected_interest,
      cumulative_period_interest, computed_at
    ) VALUES (?, '2026-11-30', 6.0, 1000, 0, ?, 0, 0, 0, 0, ?, 365, 0.000164, 0, 0, ?)
  `);
  insertSchedule.run(fA, 1000, 1000, now);
  insertSchedule.run(fB, 2000, 2000, now);
  insertSchedule.run(fL2, 4000, 4000, now);

  enqueueLoanOutboxEvent(db, {
    eventType: 'LOAN_REPAYMENT_POSTED',
    facilityId: fA,
    entityId: 'entity-a',
    ledgerId: 1,
    effectiveDate: '2026-11-15',
    payload: { amountCents: 111 },
  });
  enqueueLoanOutboxEvent(db, {
    eventType: 'LOAN_REPAYMENT_POSTED',
    facilityId: fB,
    entityId: 'entity-b',
    ledgerId: 1,
    effectiveDate: '2026-11-15',
    payload: { amountCents: 222 },
  });
  enqueueLoanOutboxEvent(db, {
    eventType: 'LOAN_REPAYMENT_POSTED',
    facilityId: fL2,
    entityId: 'entity-a',
    ledgerId: 2,
    effectiveDate: '2026-11-15',
    payload: { amountCents: 444 },
  });

  const scopedA = getLoanControlBalances(db, {
    asOfDate: '2026-11-30',
    ledgerId: 1,
    entityId: 'entity-a',
  });
  assert.equal(scopedA.ledgerId, 1);
  assert.equal(scopedA.entityId, 'entity-a');
  assert.equal(scopedA.balances[0].subledgerBalanceCents, 100000);
  assert.equal(scopedA.balances[0].activeFacilityCount, 1);
  assert.equal(scopedA.balances[0].pendingOutboxCount, 1);
  assert.equal(scopedA.balances[0].pendingOutboxNetCents, 111);

  const scopedB = getLoanControlBalances(db, {
    asOfDate: '2026-11-30',
    ledgerId: 1,
    entityId: 'entity-b',
  });
  assert.equal(scopedB.balances[0].subledgerBalanceCents, 200000);
  assert.equal(scopedB.balances[0].pendingOutboxNetCents, 222);

  const scopedLedger2 = getLoanControlBalances(db, {
    asOfDate: '2026-11-30',
    ledgerId: 2,
    entityId: 'entity-a',
  });
  assert.equal(scopedLedger2.balances[0].subledgerBalanceCents, 400000);
  assert.equal(scopedLedger2.balances[0].pendingOutboxNetCents, 444);

  assert.throws(
    () => getLoanControlBalances(db, { asOfDate: '2026-11-30', ledgerId: 0, entityId: 'entity-a' }),
    (err) => err.code === 'LEDGER_ID_REQUIRED'
  );
});

test('#1033 AC-08.3: Loan hydrates Books ledger/account/journal data through published HTTP APIs and has no direct Books runtime handles', async (t) => {
  const previousBase = process.env.ENTRY_BOOKS_BASE_URL;
  process.env.ENTRY_BOOKS_BASE_URL = 'http://127.0.0.1:45679';
  t.after(() => {
    if (previousBase === undefined) delete process.env.ENTRY_BOOKS_BASE_URL;
    else process.env.ENTRY_BOOKS_BASE_URL = previousBase;
  });

  const urls = [];
  const capturedHeaders = [];
  const fetchImpl = async (url, init) => {
    urls.push(url);
    capturedHeaders.push(init.headers);
    if (url.includes('/api/v1/ledgers')) {
      return { ok: true, status: 200, async json() { return { ledgers: [{ id: 1, name: 'Primary', currency: 'AUD' }] }; } };
    }
    if (url.includes('/api/v1/accounts')) {
      return { ok: true, status: 200, async json() { return { accounts: [{ id: 11, ledgerId: 1, code: '2200', name: 'Loan', type: 'liability' }] }; } };
    }
    if (url.includes('/api/v1/journal-entries')) {
      return { ok: true, status: 200, async json() { return { journalEntries: [{ id: 1, entryDate: '2026-11-01', lines: [] }] }; } };
    }
    return { ok: false, status: 404, async json() { return { error: 'not found' }; } };
  };

  const booksTracing = createRequestTracing();
  const data = await booksTracing.runWithContext({ traceId: 'd'.repeat(32), context: {} }, () =>
    fetchLoanBooksData({
      req: { headers: { cookie: 'session=loan' } },
      ledgerId: 1,
      fetchImpl,
    })
  );
  assert.equal(capturedHeaders.every((h) => h['X-Trace-Id'] === 'd'.repeat(32)), true);
  assert.equal(data.ledgers[0].id, 1);
  assert.equal(data.accounts[0].code, '2200');
  assert.equal(data.journalEntries.length, 1);
  assert.equal(urls.length, 3);
  assert.ok(urls.some((u) => u === 'http://127.0.0.1:45679/api/v1/ledgers?ledgerId=1'));
  assert.ok(urls.some((u) => u === 'http://127.0.0.1:45679/api/v1/accounts?ledgerId=1'));
  assert.ok(urls.some((u) => u === 'http://127.0.0.1:45679/api/v1/journal-entries?ledgerId=1'));
  assert.ok(capturedHeaders.every((h) => h.Cookie === 'session=loan'));

  await assert.rejects(
    () =>
      fetchLoanBooksData({
        req: { headers: {} },
        ledgerId: 1,
        fetchImpl: async () => ({ ok: false, status: 403, async json() { return { error: 'forbidden', code: 'LEDGER_FORBIDDEN' }; } }),
      }),
    (err) => err instanceof LoanBooksApiError && err.status === 403 && err.code === 'LEDGER_FORBIDDEN'
  );

  const loanAppSource = fs.readFileSync(
    new URL('../../../../apps/loans/app.js', import.meta.url),
    'utf8'
  );
  const loanAuditSource = fs.readFileSync(
    new URL('../../../../apps/loans/loan-audit-service.js', import.meta.url),
    'utf8'
  );
  assert.doesNotMatch(loanAppSource, /resolveEntryLedger|treasuryApp\b|entryDb\s*:/);
  assert.doesNotMatch(loanAuditSource, /entryDb/);
  assert.doesNotMatch(loanAppSource, /getDailyClearedBalanceFeed/);
});

test('#1033 AC-08.2: interest-cycle rejects body balances, requires a trusted Treasury HTTP endpoint, and sends a signed read envelope', async (t) => {
  const previousBase = process.env.ENTRY_TREASURY_BASE_URL;
  process.env.ENTRY_TREASURY_BASE_URL = 'http://127.0.0.1:45678';

  const captured = [];
  const fetchImpl = async (url, init) => {
    captured.push({ url, headers: init.headers });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          accountId: 7,
          bookId: 'default',
          glAccountId: 31,
          currency: 'AUD',
          fromDate: '2026-11-01',
          toDate: '2026-11-02',
          daily: [
            { balanceDate: '2026-11-01', closingClearedCents: 500000 },
            { balanceDate: '2026-11-02', closingClearedCents: 500000 },
          ],
        };
      },
    };
  };

  const router = createLoanApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    resolveModuleGuid: () => '11111111-2222-4333-8444-555555555555',
    fetchImpl,
    requireAuth: (req, res, next) => {
      if (!req.user) return res.status(401).json({ error: 'Auth required', code: 'AUTH_REQUIRED' });
      return next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
  });
  t.after(() => {
    router.closeAll?.();
    if (previousBase === undefined) delete process.env.ENTRY_TREASURY_BASE_URL;
    else process.env.ENTRY_TREASURY_BASE_URL = previousBase;
  });

  const baseReq = {
    user: { id: 7, username: 'loan-op', role: 'owner' },
    identityContext: { tenantErpGuid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    system: { erpGuid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    headers: { cookie: 'session=test' },
    query: {},
  };

  const rejected = await invokeRoute(router, 'POST', '/api/v1/audits/interest-cycle', {
    ...baseReq,
    body: {
      facilityId: 1,
      treasuryAccountId: 7,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-02',
      treasuryDailyBalances: [{ balanceDate: '2026-11-01', closingClearedCents: 1 }],
    },
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.body.code, 'TREASURY_BODY_BALANCES_FORBIDDEN');
  assert.equal(captured.length, 0);

  const feedTracing = createRequestTracing();
  const feed = await feedTracing.runWithContext({ traceId: 'e'.repeat(32), context: {} }, () =>
    fetchTreasuryDailyBalances({
      req: baseReq,
      accountId: 7,
      fromDate: '2026-11-01',
      toDate: '2026-11-02',
      glAccountId: 31,
      ledgerId: 1,
      entityId: 'entity-a',
      facilityId: 12,
      moduleGuid: '11111111-2222-4333-8444-555555555555',
      fetchImpl,
    })
  );
  assert.equal(feed.daily.length, 2);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].headers['X-Trace-Id'], 'e'.repeat(32));
  assert.match(captured[0].url, /^http:\/\/127\.0\.0\.1:45678\/treasury\/api\/v1\/accounts\/7\/daily-balances\?/);
  assert.match(String(captured[0].headers[CROSS_MODULE_ENVELOPE_HEADER]), /^v2\./);
  assert.equal(captured[0].headers['X-Entry-Module-Key'], 'entry.loans');
  assert.equal(captured[0].headers['X-Ledger-Id'], '1');
  assert.equal(captured[0].headers['X-Entity-Id'], 'entity-a');
  assert.equal(captured[0].headers.Cookie, 'session=test');

  const mismatch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        accountId: 7,
        glAccountId: 99,
        currency: 'AUD',
        daily: [],
      };
    },
  });
  await assert.rejects(
    () =>
      fetchTreasuryDailyBalances({
        req: baseReq,
        accountId: 7,
        fromDate: '2026-11-01',
        toDate: '2026-11-02',
        glAccountId: 31,
        ledgerId: 1,
        facilityId: 12,
        fetchImpl: mismatch,
      }),
    (err) => err instanceof LoanTreasuryFeedError && err.code === 'TREASURY_ACCOUNT_OWNERSHIP_MISMATCH' && err.status === 403
  );

  await assert.rejects(
    () =>
      fetchTreasuryDailyBalances({
        req: baseReq,
        accountId: 7,
        fromDate: '2026-11-01',
        toDate: '2026-11-02',
        ledgerId: 1,
        fetchImpl: async () => {
          throw new Error('connection refused');
        },
      }),
    (err) => err instanceof LoanTreasuryFeedError && err.code === 'TREASURY_FEED_UNAVAILABLE' && err.status === 503
  );
});
