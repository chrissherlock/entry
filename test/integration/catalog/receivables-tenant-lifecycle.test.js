import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';
import { createApp } from '../../../src/app.js';

function createCatalogWithIdentitySchema(dataDir, options = {}) {
  const catalog = createCatalog(dataDir, options);
  applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
  return catalog;
}

async function loginAsTenantOwner(base, system) {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: system.username, password: system.password,
      duty: 'operator', systemSlug: system.slug,
    }),
  });
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  return response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');
}

async function postJson(url, cookie, body, idempotencyKey = null) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    body: JSON.stringify(body),
  });
}

test('Receivables tenant isolation, module toggling, deletion/recreation and per-tenant outboxes', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-receivables-tenants-'));
  const catalog = createCatalogWithIdentitySchema(dataDir, {
    initialAdmin: { username: 'catalog.admin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const enabledModules = ['leases', 'loans', 'stock', 'payroll', 'receivables'];
  const tenantA = catalog.createSystem({ name: 'Receivables Tenant A' }, 'catalog.admin');
  const tenantB = catalog.createSystem({ name: 'Receivables Tenant B' });
  const normalizedCollision = catalog.createSystem({ name: 'Receivables Tenant A!' });
  assert.notEqual(normalizedCollision.slug, tenantA.slug, 'distinct tenant names that normalize similarly must receive distinct slugs');
  assert.match(normalizedCollision.slug, /^[a-z0-9-]+$/, 'tenant slug must be path-safe');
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

    // Repeated provisioning must be safe and must target the authenticated tenant only.
    for (const cookie of [cookieA, cookieB]) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const provision = await postJson(`${base}/api/v1/erp/provision`, cookie, { modules: ['receivables'] });
        const provisionPayload = await provision.json();
        assert.equal(provision.status, 201, JSON.stringify(provisionPayload));
      }
    }

    // Each tenant must have an explicit Books tax policy before its AR
    // invoice can be accepted. Provisioning the Receivables satellite alone
    // does not establish jurisdictional tax provenance.
    for (const cookie of [cookieA, cookieB]) {
      const taxPreset = await postJson(`${base}/api/v1/tax/preset`, cookie, {
        jurisdiction: 'AU', isTaxRegistered: true,
      });
      const taxPresetPayload = await taxPreset.json();
      assert.equal(taxPreset.status, 200, JSON.stringify(taxPresetPayload));
      const gstFree = taxPresetPayload.taxConfig.codes.find((code) => code.code === 'GST_FREE');
      assert.ok(gstFree?.versionId, 'Books must expose an effective GST-free tax-code version');
      assert.equal(gstFree.appliesTo, 'both');
      assert.equal(gstFree.isActive, true);
      assert.equal(gstFree.provenance, 'jurisdiction_preset', 'The preset must append authoritative policy rather than leave the migration baseline in force');
    }

    for (const [cookie, suffix] of [[cookieA, 'A'], [cookieB, 'B']]) {
      const customerResponse = await postJson(`${base}/receivables/api/v1/customers`, cookie, {
        customerCode: `CUST-${suffix}`, legalName: `Receivables Customer ${suffix}`,
      });
      const customerPayload = await customerResponse.json();
      assert.equal(customerResponse.status, 201, JSON.stringify(customerPayload));
      const customer = customerPayload.customer;

      const invoiceResponse = await postJson(`${base}/receivables/api/v1/invoices`, cookie, {
        customerId: customer.id, invoiceNumber: `AR-${suffix}-001`,
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: `Tenant ${suffix} services`, quantityMilli: 1000, unitPriceCents: 12500, taxCode: 'GST_FREE' }],
      }, `tenant-${suffix}-invoice-001`);
      const invoicePayload = await invoiceResponse.json();
      assert.equal(invoiceResponse.status, 202, JSON.stringify(invoicePayload));

      const receiptResponse = await postJson(`${base}/receivables/api/v1/receipts`, cookie, {
        customerId: customer.id, receiptDate: '2026-12-02',
        method: 'EFT', reference: `REMIT-${suffix}`, totalCents: 5000,
      }, `tenant-${suffix}-receipt-001`);
      const receiptPayload = await receiptResponse.json();
      assert.equal(receiptResponse.status, 202, JSON.stringify(receiptPayload));
    }

    assert.ok(fs.existsSync(dbPathA));
    assert.ok(fs.existsSync(dbPathB));
    assert.notEqual(path.resolve(dbPathA), path.resolve(dbPathB));

    const customersA = await (await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } })).json();
    const customersB = await (await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieB } })).json();
    assert.deepEqual(customersA.customers.map((row) => row.customerCode), ['CUST-A']);
    assert.deepEqual(customersB.customers.map((row) => row.customerCode), ['CUST-B']);

    // Operational audit rows live in the tenant's Receivables database and
    // must never cross the Catalog tenant boundary.
    const auditAResponse = await fetch(`${base}/receivables/api/v1/audit`, { headers: { Cookie: cookieA } });
    const auditBResponse = await fetch(`${base}/receivables/api/v1/audit`, { headers: { Cookie: cookieB } });
    assert.equal(auditAResponse.status, 200);
    assert.equal(auditBResponse.status, 200);
    const auditA = (await auditAResponse.json()).audit;
    const auditB = (await auditBResponse.json()).audit;
    assert.deepEqual(auditA.map((row) => row.action), ['receipt.created']);
    assert.deepEqual(auditB.map((row) => row.action), ['receipt.created']);
    assert.equal(auditA[0].after.totalCents, 5000);
    assert.equal(auditB[0].after.totalCents, 5000);
    assert.notEqual(auditA[0].requestId, auditB[0].requestId);

    // Two overlapping credit-hold changes must each retain their own audit
    // transition, even though both requests target the same customer.
    const customerB = customersB.customers[0];
    const concurrentHolds = await Promise.all([
      postJson(`${base}/receivables/api/v1/customers/${customerB.id}/credit-hold`, cookieB,
        { held: true, reason: 'Concurrent review A' }, 'tenant-b-audit-hold-a'),
      postJson(`${base}/receivables/api/v1/customers/${customerB.id}/credit-hold`, cookieB,
        { held: true, reason: 'Concurrent review B' }, 'tenant-b-audit-hold-b'),
    ]);
    for (const response of concurrentHolds) {
      const payload = await response.json();
      assert.equal(response.status, 200, JSON.stringify(payload));
    }
    const auditBAfterConcurrentHolds = (await (await fetch(
      `${base}/receivables/api/v1/audit?customerId=${customerB.id}`, { headers: { Cookie: cookieB } }
    )).json()).audit;
    const holdAudits = auditBAfterConcurrentHolds.filter((row) => row.action === 'customer.credit_hold.placed');
    assert.equal(holdAudits.length, 2);
    assert.deepEqual(new Set(holdAudits.map((row) => row.reason)), new Set(['Concurrent review A', 'Concurrent review B']));
    assert.ok(holdAudits.every((row) => row.actorType === 'human' && row.actorId));
    const auditAAfterConcurrentHolds = (await (await fetch(
      `${base}/receivables/api/v1/audit`, { headers: { Cookie: cookieA } }
    )).json()).audit;
    assert.deepEqual(auditAAfterConcurrentHolds.map((row) => row.action), ['receipt.created']);


    // Concurrent writes in one tenant must remain isolated and survive SQLite busy handling.
    const concurrentCreates = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      postJson(`${base}/receivables/api/v1/customers`, cookieB, {
        customerCode: `CUST-B-${index}`, legalName: `Concurrent Customer B ${index}`,
      })
    ));
    for (const response of concurrentCreates) {
      const payload = await response.json();
      assert.equal(response.status, 201, JSON.stringify(payload));
    }
    const customersBAfterConcurrentWrites = await (await fetch(
      `${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieB } }
    )).json();
    assert.equal(customersBAfterConcurrentWrites.customers.length, 7);

    for (const [dbPath, suffix] of [[dbPathA, 'A'], [dbPathB, 'B']]) {
      const db = openReceivablesDatabase(dbPath);
      try {
        const events = db.prepare('SELECT event_type AS eventType, external_ref AS externalRef FROM ar_events_outbox ORDER BY id').all();
        assert.deepEqual(events.map((row) => row.eventType), ['AR_INVOICE_POSTED', 'AR_CASH_RECEIVED']);
        assert.ok(events.every((row) => row.externalRef.endsWith(suffix) || row.externalRef === `AR-${suffix}-001`));
        assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
      } finally { db.close(); }
    }

    catalog.setSystemModules(tenantA.id, enabledModules.filter((module) => module !== 'receivables'));
    const disabled = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } });
    assert.equal(disabled.status, 403);
    assert.equal((await disabled.json()).code, 'MODULE_DISABLED');
    catalog.setSystemModules(tenantA.id, enabledModules);
    const reenabled = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieA } });
    assert.equal(reenabled.status, 200);
    assert.equal((await reenabled.json()).customers.length, 1);

    const deletion = catalog.deleteSystem(tenantA.id, 'catalog.admin', {
      actor: {
        kind: 'catalog_admin',
        principalId: 'catalog-admin:1',
        catalogUserId: 1,
        username: 'catalog.admin',
        authMethod: 'test-catalog-session',
      },
      idempotencyKey: 'receivables-tenant-a-delete',
    });
    for (const suffix of ['', '-wal', '-shm']) {
      assert.equal(fs.existsSync(dbPathA + suffix), true, 'tenant A files remain until the durable cleanup worker runs');
    }
    assert.equal(catalog.getSystemById(tenantA.id), null, 'tenant A Catalog registration is retired');
    assert.equal(catalog.catalogDb.prepare(
      "SELECT status FROM catalog_cleanup_jobs WHERE cleanup_job_id = ?"
    ).get(deletion.cleanupJobId).status, 'PENDING');
    assert.ok(fs.existsSync(dbPathB), 'deleting tenant A must not delete tenant B data');

    const tenantBStillWorks = await fetch(`${base}/receivables/api/v1/customers`, { headers: { Cookie: cookieB } });
    assert.equal(tenantBStillWorks.status, 200);
    assert.ok((await tenantBStillWorks.json()).customers.some((customer) => customer.customerCode === 'CUST-B'), 'tenant B original customer must remain after tenant A deletion');

    const recreatedA = catalog.createSystem({ name: 'Receivables Tenant A' }, 'catalog.admin');
    assert.notEqual(recreatedA.slug, tenantA.slug, 'retained path-generation claims prevent reusing a deleted tenant path');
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
