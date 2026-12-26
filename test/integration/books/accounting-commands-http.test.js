import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('#18: HTTP POST /api/v1/accounting/commands supports contracts discovery and idempotent replay', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const contractsRes = await fetch(`${baseUrl}/api/v1/accounting/commands/contracts`, {
      headers: { Cookie: cookie },
    });
    assert.equal(contractsRes.status, 200);
    const { contracts } = await contractsRes.json();
    assert.ok(contracts.some((c) => c.commandType === 'invoice.issue' && c.allowsArbitraryPostingLines === false));

    const accountsRes = await fetch(`${baseUrl}/api/v1/accounts`, { headers: { Cookie: cookie } });
    const { accounts } = await accountsRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const revenue = accounts.find((a) => a.type === 'income');

    const body = JSON.stringify({
      commandType: 'journal.post_external',
      sourceSystem: 'pos-http',
      externalReference: 'HTTP-001',
      payload: {
        date: '2026-07-20',
        description: 'HTTP command posting',
        lines: [
          { accountId: cash.id, debit: '42.00', credit: '0.00' },
          { accountId: revenue.id, debit: '0.00', credit: '42.00' },
        ],
      },
    });

    const r1 = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': 'cmd-idem-001',
        Cookie: cookie,
      },
      body,
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();

    const r2 = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': 'cmd-idem-001',
        Cookie: cookie,
      },
      body,
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.headers.get('idempotent-replayed'), 'true');
    const b2 = await r2.json();
    assert.deepEqual(b2, b1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
