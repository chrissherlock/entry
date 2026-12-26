import { bootstrapTestLocalErpIdentity } from '../../../helpers/local-erp-identity.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createAuth } from '../../../../src/models/auth/auth.js';
import { createApp } from '../../../../src/app.js';

describe('Issue #29: Projects Job Costing, Dimensional Profitability & Rolling Cash-Flow Forecast', () => {
  it('serves GET /api/v1/reports/dimensional-profitability and GET /api/v1/reports/rolling-cashflow-forecast', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-issue29-'));
      const db = createDatabase(path.join(tmpDir, 'books.db'), {
        initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
      });
      bootstrapTestLocalErpIdentity(db);
      const app = createApp(db);
      const server = app.listen(0);
      const base = `http://127.0.0.1:${server.address().port}`;
  
      try {
        // Seed open AR invoice ($5,000 due in 15 days) and open AP bill ($2,000 due in 45 days)
        const nowIso = new Date().toISOString();
        const custId = db.prepare("INSERT INTO contacts (ledger_id, name, contact_type, created_at) VALUES (1, 'Acme Client', 'customer', ?)").run(nowIso).lastInsertRowid;
        const vendId = db.prepare("INSERT INTO contacts (ledger_id, name, contact_type, created_at) VALUES (1, 'Cloud Host', 'vendor', ?)").run(nowIso).lastInsertRowid;
        const arAccId = db.prepare("SELECT id FROM accounts WHERE type = 'asset' LIMIT 1").get().id;
        const apAccId = db.prepare("SELECT id FROM accounts WHERE type = 'liability' LIMIT 1").get().id;
        db.prepare("INSERT INTO invoices (ledger_id, customer_id, ar_account_id, invoice_number, invoice_date, due_date, total_cents, status, created_at) VALUES (1, ?, ?, 'INV-1', '2026-07-01', '2026-07-16', 500000, 'open', ?)").run(custId, arAccId, nowIso);
        db.prepare("INSERT INTO bills (ledger_id, vendor_id, ap_account_id, bill_number, bill_date, due_date, total_cents, status, created_at) VALUES (1, ?, ?, 'BILL-1', '2026-07-01', '2026-08-15', 200000, 'open', ?)").run(vendId, apAccId, nowIso);
  
        createAuth(db).createUser({
          username: 'owner.op',
          givenName: 'Alex',
          familyName: 'Owner',
          password: 'OwnerPassword123!',
          role: 'owner',
          hasAdminDuty: false,
        });
  
        const login = await fetch(`${base}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'owner.op', password: 'OwnerPassword123!', duty: 'operator' }),
        });
        assert.equal(login.status, 200);
        const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  
        const dimRes = await fetch(`${base}/api/v1/reports/dimensional-profitability?groupBy=customer`, { headers: { Cookie: cookie } });
        assert.equal(dimRes.status, 200);
        const dimBody = await dimRes.json();
        assert.equal(dimBody.rows.length, 1);
        assert.equal(dimBody.rows[0].dimensionName, 'Acme Client');
        assert.equal(dimBody.rows[0].revenueCents, 500000);
  
        const cfRes = await fetch(`${base}/api/v1/reports/rolling-cashflow-forecast?asOf=2026-07-01&horizonDays=90`, { headers: { Cookie: cookie } });
        assert.equal(cfRes.status, 200);
        const cfBody = await cfRes.json();
        assert.equal(cfBody.buckets.length, 3);
        assert.equal(cfBody.buckets[0].expectedInflowsCents, 500000);
        assert.equal(cfBody.buckets[1].expectedOutflowsCents, 200000);
        assert.equal(cfBody.projectedEndCashCents, cfBody.currentCashCents + 300000);
      } finally {
        server.close();
        db.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
});
