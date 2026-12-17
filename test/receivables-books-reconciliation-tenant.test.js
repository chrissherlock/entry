import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

async function login(base, owner) {
  const res = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: owner.username, password: owner.password, duty: 'operator', systemSlug: owner.slug }) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function postJson(url, cookie, body) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) });
}

test('Books AR tie-out resolves each tenant Receivables database and module GUID', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ar-recon-tenants-'));
  const catalog = createCatalog(dir, { initialAdmin: { username: 'catalog.admin', password: 'CatalogPassword123!' } });
  const modules = ['leases', 'loans', 'stock', 'payroll', 'receivables'];
  const tenants = [];
  for (const [suffix, amountCents] of [['A', 12500], ['B', 38750]]) {
    const system = catalog.createSystem({ name: 'AR Reconciliation Tenant ' + suffix }, 'catalog.admin');
    catalog.setSystemModules(system.id, modules);
    const owner = { username: 'ar.owner.' + suffix.toLowerCase(), password: 'Tenant' + suffix + '-Password123!', slug: system.slug };
    catalog.getSystemContext(system.slug).auth.createUser({ username: owner.username, givenName: 'AR', familyName: 'Owner ' + suffix, password: owner.password, role: 'owner', allSystemsAccess: true });
    const current = catalog.getSystemBySlug(system.slug);
    const module = current.modules.find((m) => m.moduleType === 'receivables');
    assert.ok(module && module.moduleGuid);
    const ledger = catalog.getSystemContext(system.slug).ledger;
    const flatten = (accounts) => accounts.flatMap((account) => [account, ...flatten(account.children || [])]);
    const existingCodes = new Set(flatten(ledger.listAccounts(1)).map((account) => account.code));
    let controlCode = '9900';
    while (existingCodes.has(controlCode)) controlCode = String(Number(controlCode) + 1);
    ledger.createAccount({ code: controlCode, name: 'Accounts Receivable Control', type: 'asset', isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: module.moduleGuid }, 1);
    tenants.push({ suffix, amountCents, system: current, owner, moduleGuid: module.moduleGuid, controlCode });
  }
  assert.notEqual(tenants[0].moduleGuid, tenants[1].moduleGuid);
  const app = createApp(catalog, { erpDataDir: dir });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const tenant of tenants) {
      const cookie = await login(base, tenant.owner);
      const cr = await postJson(base + '/receivables/api/v1/customers', cookie, { customerCode: 'AR-CUST-' + tenant.suffix, legalName: 'AR Customer ' + tenant.suffix });
      const customer = await cr.json();
      assert.equal(cr.status, 201, JSON.stringify(customer));
      const invoiceNumber = 'AR-RECON-' + tenant.suffix + '-001';
      const ir = await postJson(base + '/receivables/api/v1/invoices', cookie, { customerId: customer.customer.id, invoiceNumber, issueDate: '2026-12-10', lines: [{ description: 'Tenant ' + tenant.suffix + ' receivables', quantityMilli: 1000, unitPriceCents: tenant.amountCents }] });
      const invoice = await ir.json();
      assert.equal(ir.status, 202, JSON.stringify(invoice));
      const db = openReceivablesDatabase(path.join(dir, 'apps', 'receivables', tenant.system.slug + '.db'));
      try {
        const changed = db.prepare("UPDATE ar_invoices SET posting_status = 'POSTED' WHERE invoice_number = ? AND ledger_id = 1").run(invoiceNumber);
        assert.equal(Number(changed.changes), 1);
      } finally { db.close(); }
    }
    for (const tenant of tenants) {
      const cookie = await login(base, tenant.owner);
      const response = await fetch(base + '/api/v1/reports/control-account-tie-out?asOf=2026-12-10', { headers: { Cookie: cookie } });
      const report = await response.json();
      assert.equal(response.status, 200, JSON.stringify(report));
      const ar = report.items.find((item) => item.accountCode === tenant.controlCode);
      assert.ok(ar);
      assert.equal(ar.ownerModuleKey, 'entry.books.ar');
      assert.equal(ar.subledgerModuleKey, 'entry.books.ar');
      assert.equal(ar.subledgerModuleGuid, tenant.moduleGuid);
      assert.equal(ar.subledgerBalanceCents, tenant.amountCents);
      assert.equal(ar.status, 'OUT_OF_BALANCE');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.closeAll();
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
