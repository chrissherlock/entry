import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCookieHeader, startHttpServer } from '../../helpers/http.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('Express API serves state, accounts, and opening balances end-to-end', async () => {
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
    app = createApp(db);

    server = await startHttpServer(app);

    const base = server.baseUrl;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Opening Balances/);

    // Unauthenticated API access and public self-registration are blocked
    const unauthRes = await fetch(`${base}/api/v1/state`);
    assert.equal(unauthRes.status, 401);
    const noSelfRegRes = await fetch(`${base}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'Ledger-Pass-91!' }),
    });
    assert.equal(noSelfRegRes.status, 404);

    // Log in as default admin in operator duty and capture HttpOnly session cookie
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieHeader(loginRes);
    const authHeaders = { 'Content-Type': 'application/json', Cookie: cookie };

    const createRes = await fetch(`${base}/api/v1/accounts?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ code: '1300', name: 'Investment Account', type: 'asset' }),
    });
    assert.equal(createRes.status, 201);
    const { account } = await createRes.json();

    const saveRes = await fetch(`${base}/api/v1/opening-balances?include=state`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Opening Balances',
        balances: [{ accountId: account.id, amount: '2500.75' }],
      }),
    });
    assert.equal(saveRes.status, 200);
    const updated = await saveRes.json();
    assert.equal(updated.state.totals.assetsCents, 250075);
    assert.equal(updated.state.totals.equityCents, 250075);
    assert.equal(updated.state.totals.isTrialBalanceBalanced, true);
    assert.equal(updated.state.journalEntries.length, 1);

    // Post an income entry via API
    const allAccounts = updated.state.accounts;
    const checking = allAccounts.find((a) => a.code === '1100');
    const income = allAccounts.find((a) => a.code === '4000');
    const expense = allAccounts.find((a) => a.code === '5000');

    const incRes = await fetch(`${base}/api/v1/journal-entries?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Client Invoice #101',
        lines: [
          { accountId: checking.id, debitCents: 100000, creditCents: 0 },
          { accountId: income.id, debitCents: 0, creditCents: 100000 },
        ],
      }),
    });
    assert.equal(incRes.status, 201);
    const afterIncome = await incRes.json();
    assert.equal(afterIncome.state.totals.netIncomeCents, 100000);
    assert.equal(afterIncome.state.totals.isAccountingEquationBalanced, true);

    // Post an expense entry via API
    const expRes = await fetch(`${base}/api/v1/journal-entries?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Office Supplies',
        lines: [
          { accountId: expense.id, debitCents: 15025, creditCents: 0 },
          { accountId: checking.id, debitCents: 0, creditCents: 15025 },
        ],
      }),
    });
    assert.equal(expRes.status, 201);
    const afterExpense = await expRes.json();
    assert.equal(afterExpense.state.totals.incomeCents, 100000);
    assert.equal(afterExpense.state.totals.expensesCents, 15025);
    assert.equal(afterExpense.state.totals.netIncomeCents, 84975);
    assert.equal(afterExpense.state.totals.isAccountingEquationBalanced, true);

    // Hard-delete is rejected (posted entries are immutable)
    const delRes = await fetch(`${base}/api/v1/journal-entries/${afterExpense.entry.id}?include=state`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 405);

    // Void the expense entry via API -> posts an equal & opposite reversing entry
    const voidRes = await fetch(`${base}/api/v1/journal-entries/${afterExpense.entry.id}/void?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Entered by mistake' }),
    });
    assert.equal(voidRes.status, 201);
    const afterVoid = await voidRes.json();
    assert.equal(afterVoid.state.totals.expensesCents, 0);
    assert.equal(afterVoid.state.totals.netIncomeCents, 100000);
    assert.equal(afterVoid.state.totals.isTrialBalanceBalanced, true);
    assert.equal(afterVoid.originalEntry.isVoided, true);
    assert.equal(afterVoid.originalEntry.voidedByEntryId, afterVoid.reversalEntry.id);
    assert.equal(afterVoid.reversalEntry.entryType, 'reversal');
    assert.equal(afterVoid.reversalEntry.reversesEntryId, afterVoid.originalEntry.id);
    assert.equal(afterVoid.reversalEntry.voidReason, 'Entered by mistake');
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await app?.closeAll?.();
      } finally {
        db?.close();
      }
    }
  }
});test('Express API supports creating, querying, and deleting bookkeeping systems', async () => {
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
    app = createApp(db);

    server = await startHttpServer(app);

    const base = server.baseUrl;

    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieHeader(loginRes);
    const authHeaders = { 'Content-Type': 'application/json', Cookie: cookie };

    const createRes = await fetch(`${base}/api/v1/ledgers?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Side Hustle' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.state.activeLedger.name, 'Side Hustle');
    assert.equal(created.state.ledgers.length, 2);
    assert.equal(created.state.accounts.length, 10);

    const opLoginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    assert.equal(opLoginRes.status, 200);
    const opCookie = extractCookieHeader(opLoginRes);
    const opHeaders = { 'Content-Type': 'application/json', Cookie: opCookie };

    const checking = created.state.accounts.find((a) => a.code === '1100');
    const saveRes = await fetch(
      `${base}/api/v1/opening-balances?ledgerId=${created.state.activeLedger.id}&include=state`,
      {
        method: 'PUT',
        headers: opHeaders,
        body: JSON.stringify({
          entryDate: '2026-11-29',
          balances: [{ accountId: checking.id, amount: '400.00' }],
        }),
      }
    );
    assert.equal(saveRes.status, 200);
    const afterSave = await saveRes.json();
    assert.equal(afterSave.state.totals.assetsCents, 40000);

    // Default system still has $0.00
    const defaultState = await (
      await fetch(`${base}/api/v1/state`, { headers: { Cookie: opCookie } })
    ).json();
    assert.equal(defaultState.totals.assetsCents, 0);

    // Currency is immutable through the ordinary ledger update API.
    const ledgerId = created.state.activeLedger.id;
    const originalCurrency = db.prepare('SELECT currency FROM ledgers WHERE id = ?').get(ledgerId).currency;
    const currencyMutationRes = await fetch(`${base}/api/v1/ledgers/${ledgerId}/archive`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ isArchived: false, currency: originalCurrency === 'AUD' ? 'USD' : 'AUD' }),
    });
    assert.equal(currencyMutationRes.status, 409);
    const currencyMutationError = await currencyMutationRes.json();
    assert.equal(currencyMutationError.code, 'LEDGER_CURRENCY_IMMUTABLE');
    assert.equal(db.prepare('SELECT currency FROM ledgers WHERE id = ?').get(ledgerId).currency, originalCurrency);

    // Posted opening-balance history is retained; deletion returns a domain conflict.
    const delRes = await fetch(`${base}/api/v1/ledgers/${created.state.activeLedger.id}?include=state`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 409);
    const delError = await delRes.json();
    assert.equal(delError.code, 'LEDGER_HAS_POSTED_HISTORY');

    // An empty ledger remains deletable.
    const disposableRes = await fetch(`${base}/api/v1/ledgers?include=state`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Disposable' }),
    });
    assert.equal(disposableRes.status, 201);
    const disposable = await disposableRes.json();
    const emptyDeleteRes = await fetch(`${base}/api/v1/ledgers/${disposable.state.activeLedger.id}?include=state`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(emptyDeleteRes.status, 200);
    const afterDel = await emptyDeleteRes.json();
    assert.equal(afterDel.state.ledgers.length, 2);
    assert.ok(afterDel.state.ledgers.some((system) => system.id === created.state.activeLedger.id));
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await app?.closeAll?.();
      } finally {
        db?.close();
      }
    }
  }
});