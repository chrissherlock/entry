import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

async function loginAsTenantOwner(base, system) {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: system.username,
      password: system.password,
      duty: 'operator',
      systemSlug: system.slug,
    }),
  });
  assert.equal(response.status, 200, await response.text());
  return response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
}

async function postJson(url, cookie, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  });
}

test('Receivables tenant isolation, module toggling, deletion/recreation and per-tenant outboxes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-receivables-tenants-'));
  const catalog = createCatalog(dataDir, {
    initialAdmin: { username: 'catalog.admin', password: 'CatalogPassword123!' },
  });
  const enabledModules = ['leases', 'loans', 'stock', 'payroll', 'receivables'];
  const tenantA = catalog.createSystem({ name: 'Receivables Tenant A' }, 'catalog.admin');
  const tenantB = catalog.createSystem({ name: 'Receivables Tenant B' });
  catalog.setSystemModules(tenantA.id, enabledModules);
  catalog.setSystemModules(tenantB.id, enabledModules);

  const ownerA = { username: 'owner.a', password: 'TenantA-Password123!', slug: tenantA.slug };
  const ownerB = { username: 'owner.b', password: 'TenantB-Password123!', slug: tenantB.slug };
  catalog.getSystemContext(tenantA.slug).auth.createUser({
    username: ownerA.username, givenName: 'Tenant', familyName: 'A',
    password: ownerA.password, role: 'owner', allSystemsAccess: true,
  });
  catalog.getSystemContext(tenantB.slug).auth.createUser({
    username: ownerB.username, givenName: 'Tenant', familyName: 'B',
    password: ownerB.password, role: 'owner', allSystemsAccess: true,
  });

  const app = createApp(catalog, { erpDataDir: dataDir });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dbPathA = path.join(dataDir, 'apps', 'receivables', `${tenantA.slug}.db`);
  const dbPathB = path.join(dataDir, 'apps', 'receivables', `${tenantB.slug}.db`);

  try {
    const cookieA = await loginAsTenantOwner(base, ownerA);
    const cookieB = await loginAsTenantOwner(base, ownerB);

    for (const [tenant, cookie, suffix] of [
      [tenantA, cookieA, 'A'],
      [tenantB, cookieB, 'B'],
    ]) {
      const customerResponse = await postJson(`${base}/receivables/api/v1/customers`, cookie, {
        customerCode: `CUST-${suffix}`, legalName: `Receivables Customer ${suffix}`,
      });
      assert.equal(customerResponse.status, 201, await customerResponse.text());
      const customer = (await customerResponse.json()).customer;

      const invoiceResponse = await postJson(`${base}/receivables/api/v1/invoices`, cookie, {
        customerId: customer.id, invoiceNumber: `AR-${suffix}-001`,
        issueDate: '2026-12-01',
        lines: [{ description: `Tenant ${suffix} services`, quantityMilli: 1000, unitPriceCents: 12500 }],
      });
      assert.equal(invoiceResponse.status, 202, await invoiceResponse.text());

      const receiptResponse = await postJson(`${base}/receivables/api/v1/receipts`, cookie, {
        customerId: customer.id, receiptDate: '2026-12-02',
        method: 'EFT', reference: `REMIT-${suffix}`, totalCents: 5000,
      });
      assert.equal(receiptResponse.status, 202, await receiptResponse.text());
    }

    assert.ok(fs.existsSync(dbPathA));
    assert.ok(fs.existsSync(dbPathB));
    assert.notEqual(path.resolve(dbPathA), path.resolve(dbPathB));

    const customersA = await (await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } })).json();
    const customersB = await (await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieB } })).json();
    assert.deepEqual(customersA.customers.map((row) => row.customerCode), ['CUST-A']);
    assert.deepEqual(customersB.customers.map((row) => row.customerCode), ['CUST-B']);

    const { DatabaseSync } = await import('node:sqlite');
    for (const [dbPath, suffix] of [[dbPathA, 'A'], [dbPathB, 'B']]) {
      const db = new DatabaseSync(dbPath);
      try {
        const events = db.prepare('SELECT event_type AS eventType, external_ref AS externalRef FROM ar_events_outbox ORDER BY id').all();
        assert.deepEqual(events.map((row) => row.eventType), ['AR_INVOICE_POSTED', 'AR_CASH_RECEIVED']);
        assert.ok(events.every((row) => row.externalRef.endsWith(suffix) || row.externalRef === `AR-${suffix}-001`));
        assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
      } finally { db.close(); }
    }

    // Disabling Receivables blocks the tenant route but preserves its isolated data.
    catalog.setSystemModules(tenantA.id, enabledModules.filter((module) => module !== 'receivables'));
    const disabled = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } });
    assert.equal(disabled.status, 403);
    assert.equal((await disabled.json()).code, 'MODULE_DISABLED');
    catalog.setSystemModules(tenantA.id, enabledModules);
    const reenabled = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } });
    assert.equal(reenabled.status, 200);
    assert.equal((await reenabled.json()).customers.length, 1);

    // Deleting A closes cached satellite handles and removes its DB and WAL sidecars.
    catalog.deleteSystem(tenantA.id, 'catalog.admin');
    for (const suffix of ['', '-wal', '-shm']) assert.equal(fs.existsSync(dbPathA + suffix), false);
    assert.ok(fs.existsSync(dbPathB), 'deleting tenant A must not delete tenant B data');

    // The global cache may be closed on deletion; B must reopen cleanly with its data intact.
    const tenantBStillWorks = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieB } });
    assert.equal(tenantBStillWorks.status, 200);
    assert.equal((await tenantBStillWorks.json()).customers[0].customerCode, 'CUST-B');

    // Recreate A with the same generated slug: no deleted tenant data may reappear.
    const recreatedA = catalog.createSystem({ name: 'Receivables Tenant A' }, 'catalog.admin');
    assert.equal(recreatedA.slug, tenantA.slug);
    catalog.setSystemModules(recreatedA.id, enabledModules);
    const recreatedOwner = { username: 'owner.a2', password: 'TenantA2-Password123!', slug: recreatedA.slug };
    catalog.getSystemContext(recreatedA.slug).auth.createUser({
      username: recreatedOwner.username, givenName: 'Tenant', familyName: 'A2',
      password: recreatedOwner.password, role: 'owner', allSystemsAccess: true,
    });
    const cookieA2 = await loginAsTenantOwner(base, recreatedOwner);
    const freshCustomers = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA2 } });
    assert.equal(freshCustomers.status, 200);
    assert.deepEqual((await freshCustomers.json()).customers, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.closeAll();
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
