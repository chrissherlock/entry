import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

test('Tax-Deductible Giving & Donations: Australian FY boundaries, DGR defaults, refunds, receipt tracking, and HTTP report', async () => {
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', {
      initialAdmin: { username: 'admin.test', password: 'AdminPassword123!' },
    });
    bootstrapTestLocalErpIdentity(db);
    const ledger = createLedger(db);
    const cashAcc = ledger.listAccounts(1).find((a) => a.type === 'asset');

    const churchAcc = ledger.createAccount({ code: '5710', name: 'Church Giving', type: 'expense' }, 1);
    const dgrAcc = ledger.createAccount({ code: '5720', name: 'Charitable Donations (DGR)', type: 'expense' }, 1);
    const otherAcc = ledger.createAccount({ code: '5730', name: 'Other Gifts & Appeals', type: 'expense' }, 1);

    // 1. Verify Australian FY boundary dates (30 June vs 1 July)
    assert.equal(ledger.getAustralianFinancialYear('2026-06-30').label, 'FY 2025–26');
    assert.equal(ledger.getAustralianFinancialYear('2026-07-01').label, 'FY 2026–27');

    // 2. FY 2025-26 DGR donation on 30 June 2026 (defaults isTaxDeductible=true on 5720)
    const juneGift = ledger.createJournalEntry(
      {
        entryDate: '2026-06-30',
        description: 'EOF Year Red Cross appeal',
        lines: [
          {
            accountId: dgrAcc.id,
            debit: '100.00',
            merchantName: 'Australian Red Cross',
            giftReceiptRef: 'DGR-2026-001',
            giftNotes: 'Receipt saved in email',
          },
          { accountId: cashAcc.id, credit: '100.00' },
        ],
      },
      1
    );
    const juneLine = juneGift.lines.find((l) => l.accountId === dgrAcc.id);
    assert.equal(juneLine.isTaxDeductible, true);
    assert.equal(juneLine.giftReceiptRef, 'DGR-2026-001');

    // 3. FY 2026-27 DGR donations: one with receipt, one missing receipt, plus a partial refund
    ledger.createJournalEntry(
      {
        entryDate: '2026-07-01',
        description: 'Fred Hollows donation',
        lines: [
          {
            accountId: dgrAcc.id,
            debit: '250.00',
            merchantName: 'Fred Hollows Foundation',
            giftReceiptRef: 'FHF-992',
          },
          { accountId: cashAcc.id, credit: '250.00' },
        ],
      },
      1
    );
    // Missing receipt
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-15',
        description: 'Smith Family appeal',
        lines: [
          {
            accountId: dgrAcc.id,
            debit: '50.00',
            merchantName: 'The Smith Family',
          },
          { accountId: cashAcc.id, credit: '50.00' },
        ],
      },
      1
    );
    // Partial refund on Fred Hollows ($50)
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-20',
        description: 'Duplicate donation refund',
        lines: [
          { accountId: cashAcc.id, debit: '50.00' },
          {
            accountId: dgrAcc.id,
            credit: '50.00',
            merchantName: 'Fred Hollows Foundation',
            isTaxDeductible: true,
          },
        ],
      },
      1
    );

    // 4. Non-deductible giving in FY 2026-27 (5710 Church Giving & 5730 Other Gifts)
    ledger.createJournalEntry(
      {
        entryDate: '2026-07-10',
        description: 'Sunday offering',
        lines: [
          { accountId: churchAcc.id, debit: '120.00', merchantName: 'St Marys Parish' },
          { accountId: cashAcc.id, credit: '120.00' },
        ],
      },
      1
    );
    ledger.createJournalEntry(
      {
        entryDate: '2026-07-15',
        description: 'Community fundraiser raffle',
        lines: [
          { accountId: otherAcc.id, debit: '30.00', merchantName: 'Local Club', isTaxDeductible: false },
          { accountId: cashAcc.id, credit: '30.00' },
        ],
      },
      1
    );

    // 5. Verify FY 2026-27 report totals & separation
    const fy2627 = ledger.getTaxDeductibleGivingReport(1, { financialYear: '2026-27' });
    assert.equal(fy2627.financialYear, 'FY 2026–27');
    assert.equal(fy2627.deductibleTotalCents, 25000 + 5000 - 5000); // $250.00 net
    assert.equal(fy2627.nonDeductibleTotalCents, 12000 + 3000); // $150.00
    assert.equal(fy2627.missingReceiptCount, 1); // The Smith Family line

    const byRec = new Map(fy2627.byRecipient.map((r) => [r.recipientName, r]));
    assert.equal(byRec.get('Fred Hollows Foundation').netCents, 20000);
    assert.equal(byRec.get('The Smith Family').missingReceiptCount, 1);

    // Verify FY 2025-26 only has June 30 donation
    const fy2526 = ledger.getTaxDeductibleGivingReport(1, { financialYear: '2025-26' });
    assert.equal(fy2526.deductibleTotalCents, 10000);
    assert.equal(fy2526.missingReceiptCount, 0);

    // 6. Verify HTTP GET /api/v1/reports/giving?fy=2026-27
    const auth = createAuth(db);
    auth.createUser({
      username: 'op.giving',
      givenName: 'Op',
      familyName: 'Giving',
      password: 'OpPassword123!',
      role: 'owner',
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    app = createApp(db);
    server = await startHttpServer(app);
    const base = server.baseUrl;
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'op.giving', password: 'OpPassword123!', duty: 'operator' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const res = await fetch(`${base}/api/v1/reports/giving?fy=2026-27`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.deductibleTotalCents, 25000);
    assert.equal(body.nonDeductibleTotalCents, 15000);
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
