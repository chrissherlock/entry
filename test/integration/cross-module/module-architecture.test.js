import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';
import { runSamplePosSync } from '../../../examples/sample-pos-module.mjs';
test('#23 Hybrid Module Architecture: registers external module, posts via sample POS integration, and preserves financial history when module is disabled', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'admin' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    // 1. Discover built-in first-party modules
    const listRes = await fetch(`${baseUrl}/api/v1/modules`, { headers: { Cookie: adminCookie } });
    assert.equal(listRes.status, 200);
    const { modules } = await listRes.json();
    assert.ok(modules.some((m) => m.moduleKey === 'novated_leases' && m.deploymentMode === 'first_party'));

    // 2. Register an external POS module
    const regRes = await fetch(`${baseUrl}/api/v1/modules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        moduleKey: 'sample-pos-module',
        name: 'Sample POS External App',
        deploymentMode: 'external',
        version: '1.2.0',
        apiVersion: '1',
        capabilities: ['pos.sales', 'canonical.commands'],
      }),
    });
    assert.equal(regRes.status, 201);

    // 3. Mint a scoped integration identity & run the sample external POS module over HTTP
    const intRes = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Sample POS Runtime',
        reason: 'Module architecture acceptance test requires a scoped POS principal.',
        capabilityTier: 'command',
        permissions: ['ledger.view', 'journal.create'],
        allowedLedgerIds: [1],
      }),
    });
    const { token } = await intRes.json();
    const accRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { accounts } = await accRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');

    const syncOutcome = await runSamplePosSync({
      baseUrl,
      bearerToken: token,
      cashAccountId: cash.id,
      revenueAccountId: income.id,
      orderRef: 'POS-9001',
      amount: '125.00',
    });
    assert.equal(syncOutcome.status, 'posted');
    assert.ok(syncOutcome.journalEntryId > 0);

    // 4. Disable the external module -> posted journal history remains 100% intact!
    const disRes = await fetch(`${baseUrl}/api/v1/modules/sample-pos-module/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(disRes.status, 200);
    assert.equal((await disRes.json()).module.status, 'disabled');

    const traceRes = await fetch(
      `${baseUrl}/api/v1/integrations/trace?externalReference=POS-9001`,
      { headers: { Cookie: adminCookie } }
    );
    const trace = await traceRes.json();
    assert.equal(trace.commands.length, 1);
    assert.equal(trace.commands[0].journalEntryId, syncOutcome.journalEntryId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
