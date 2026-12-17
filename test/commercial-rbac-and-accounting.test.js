import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createCommercialLifecycleService } from '../src/models/commercial/lifecycle.js';

test('#83: Commercial Lifecycle endpoints enforce requirePermission (viewer blocked on all mutations)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-comm-rbac-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'Commercial RBAC Corp',
      slug: 'comm-rbac',
      environment: 'prod',
      adminUser: {
        username: 'admin.c',
        givenName: 'Admin',
        familyName: 'C',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'viewer.c',
    givenName: 'View',
    familyName: 'Only',
    password: 'ViewerPassword123!',
    role: 'viewer',
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer.c', password: 'ViewerPassword123!', duty: 'operator', systemSlug: sys.slug }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const routes = [
      '/api/v1/commercial/quotes',
      '/api/v1/commercial/quotes/1/accept',
      '/api/v1/commercial/sales-orders/1/deliver',
      '/api/v1/commercial/sales-orders/1/invoice',
      '/api/v1/commercial/sales-orders/1/credit-note',
      '/api/v1/commercial/purchase-requests',
      '/api/v1/commercial/purchase-requests/1/approve',
      '/api/v1/commercial/purchase-requests/1/convert-to-po',
      '/api/v1/commercial/purchase-orders/1/receive',
      '/api/v1/commercial/purchase-orders/1/three-way-match',
    ];
    for (const r of routes) {
      const res = await fetch(`${base}${r}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 403, `Expected 403 for viewer on ${r}, got ${res.status}`);
    }
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#92: Commercial Lifecycle invoices only delivered qty, blocks double-invoicing, and reverses proportional GST on credit notes', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const l = ledger.listLedgers()[0];
    const existing = ledger.listAccounts(l.id);
    if (!existing.some((a) => a.code === '1200')) {
      ledger.createAccount({ code: '1200', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' }, l.id);
    }
    const gstAcc =
      existing.find((a) => a.type === 'liability' && /gst|tax/i.test(a.name)) ||
      ledger.createAccount({ code: '2199', name: 'GST Collected', type: 'liability', subtype: 'current_liability' }, l.id);

    const svc = createCommercialLifecycleService(db, ledger);
    const quote = svc.createQuote({
      ledgerId: l.id,
      customerName: 'Acme Buyer',
      quantity: 10,
      unitPriceCents: 10000, // $100 each => $1,000 subtotal
      taxCents: 10000, // $100 GST => $1,100 total
    });
    const { salesOrder } = svc.acceptQuote(quote.id);

    // Partial delivery of 4 out of 10 units => max invoicable is $440 ($400 + $40 GST)
    svc.recordDelivery(salesOrder.id, { deliveredQty: 4, deliveryDate: '2026-07-05' });
    const inv1 = svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-05' });
    assert.equal(inv1.invoicedDeltaCents, 44000);
    assert.equal(inv1.salesOrder.invoiced_cents, 44000);

    // Immediate double-invoice attempt must fail with 409 ALREADY_INVOICED
    assert.throws(
      () => svc.invoiceSalesOrder(salesOrder.id, { entryDate: '2026-07-05' }),
      (err) => err.code === 'ALREADY_INVOICED'
    );

    // Credit note for $220 ($200 revenue + $20 GST Collected) must debit GST Collected by $20
    const cn = svc.issueCreditNote(salesOrder.id, { creditCents: 22000, entryDate: '2026-07-06' });
    assert.equal(cn.creditTaxCents, 2000);
    const gstAfter = ledger.listAccounts(l.id).find((a) => a.id === gstAcc.id);
    assert.equal(gstAfter.balanceCents, 2000, 'GST Collected should be $40 - $20 = $20');
  } finally {
    db.close();
  }
});
