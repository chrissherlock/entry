import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createApp } from '../../../src/app.js';
test('Optional Business / Merchant Metadata: normalization, merchant suggestions, and expenses-by-business aggregation', async () => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.test', password: 'AdminPassword123!' },
  });
  bootstrapTestLocalErpIdentity(db);
  const ledger = createLedger(db);
  const accounts = ledger.listAccounts(1);
  const cashAcc = accounts.find((a) => a.type === 'asset');
  const expenseAcc = accounts.find((a) => a.type === 'expense');
  assert.ok(cashAcc && expenseAcc, 'Expected default asset and expense accounts');

  // 1. Entry without business metadata (defaults to null)
  const plain = ledger.createJournalEntry(
    {
      entryDate: '2026-08-01',
      description: 'Plain expense without merchant',
      lines: [
        { accountId: expenseAcc.id, debit: '25.00' },
        { accountId: cashAcc.id, credit: '25.00' },
      ],
    },
    1
  );
  const plainExpLine = plain.lines.find((l) => l.accountId === expenseAcc.id);
  assert.equal(plainExpLine.merchantName, null);
  assert.equal(plainExpLine.merchantCategory, null);
  assert.equal(plainExpLine.receiptRef, null);

  // 2. Entry with whitespace-only strings (normalizes to null) and camelCase/snake_case inputs
  const woolies1 = ledger.createJournalEntry(
    {
      entryDate: '2026-08-05',
      description: 'Weekly groceries',
      lines: [
        {
          accountId: expenseAcc.id,
          debit: '120.50',
          merchantName: '  Woolworths  ',
          merchantCategory: '  Supermarket ',
          receiptRef: '  RCP-1001  ',
        },
        {
          accountId: cashAcc.id,
          credit: '120.50',
          merchant_name: '   ',
          merchant_category: '',
          receipt_ref: '   ',
        },
      ],
    },
    1
  );
  const w1Exp = woolies1.lines.find((l) => l.accountId === expenseAcc.id);
  const w1Cash = woolies1.lines.find((l) => l.accountId === cashAcc.id);
  assert.equal(w1Exp.merchantName, 'Woolworths');
  assert.equal(w1Exp.merchantCategory, 'Supermarket');
  assert.equal(w1Exp.receiptRef, 'RCP-1001');
  assert.equal(w1Cash.merchantName, null);
  assert.equal(w1Cash.merchantCategory, null);
  assert.equal(w1Cash.receiptRef, null);

  // 3. Second Woolworths + AGL using snake_case
  ledger.createJournalEntry(
    {
      entryDate: '2026-08-12',
      description: 'Top-up groceries',
      lines: [
        {
          accountId: expenseAcc.id,
          debit: '45.00',
          merchant_name: 'Woolworths',
          merchant_category: 'Supermarket',
          receipt_ref: 'RCP-1002',
        },
        { accountId: cashAcc.id, credit: '45.00' },
      ],
    },
    1
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-09-02',
      description: 'Electricity bill',
      lines: [
        {
          accountId: expenseAcc.id,
          debit: '210.00',
          merchantName: 'AGL Energy',
          merchantCategory: 'Utility',
          receiptRef: 'INV-99',
        },
        { accountId: cashAcc.id, credit: '210.00' },
      ],
    },
    1
  );

  // 4. Merchant suggestions ordering (usageCount DESC) & prefix filter
  const allSug = ledger.listMerchantSuggestions(1);
  assert.equal(allSug[0].merchantName, 'Woolworths');
  assert.equal(allSug[0].usageCount, 2);
  assert.equal(allSug[1].merchantName, 'AGL Energy');
  assert.equal(allSug[1].usageCount, 1);

  const prefSug = ledger.listMerchantSuggestions(1, { prefix: 'ag' });
  assert.equal(prefSug.length, 1);
  assert.equal(prefSug[0].merchantName, 'AGL Energy');

  // 5. Expenses by business aggregation + date range & category filter
  const report = ledger.getExpensesByBusiness(1);
  assert.equal(report.totalNetCents, 2500 + 12050 + 4500 + 21000);
  const byName = new Map(report.businesses.map((b) => [b.merchantName, b]));
  assert.equal(byName.get('AGL Energy').netCents, 21000);
  assert.equal(byName.get('Woolworths').netCents, 16550);
  assert.equal(byName.get('Woolworths').lineCount, 2);
  assert.equal(byName.get('Unspecified Business').netCents, 2500);

  const augOnly = ledger.getExpensesByBusiness(1, { startDate: '2026-08-01', endDate: '2026-08-31' });
  assert.equal(augOnly.totalNetCents, 2500 + 12050 + 4500);

  const utilOnly = ledger.getExpensesByBusiness(1, { merchantCategory: 'utility' });
  assert.equal(utilOnly.businesses.length, 1);
  assert.equal(utilOnly.businesses[0].merchantName, 'AGL Energy');

  // 6. Verify HTTP endpoints GET /api/v1/merchants & GET /api/v1/reports/expenses-by-business
  const auth = createAuth(db);
  auth.createUser({
    username: 'op.test',
    givenName: 'Op',
    familyName: 'Tester',
    password: 'OpPassword123!',
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess: true,
  });
  const app = createApp(db);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'op.test', password: 'OpPassword123!', duty: 'operator' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const mRes = await fetch(`${base}/api/v1/merchants?q=woo`, { headers: { Cookie: cookie } });
    assert.equal(mRes.status, 200);
    const mBody = await mRes.json();
    assert.equal(mBody.merchants.length, 1);
    assert.equal(mBody.merchants[0].merchantName, 'Woolworths');

    const rRes = await fetch(`${base}/api/v1/reports/expenses-by-business`, { headers: { Cookie: cookie } });
    assert.equal(rRes.status, 200);
    const rBody = await rRes.json();
    assert.equal(rBody.totalNetCents, 40050);
  } finally {
    server.close();
    app.erpApps?.closeIdentityDb?.();
    db.close();
  }
});
