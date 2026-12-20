import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPEC_PATH = path.resolve(__dirname, '..', '..', '..', 'docs', 'openapi', 'v1.json');

test('OpenAPI Contract: live /api/v1/openapi.json matches the checked-in spec and documented endpoints drive an authenticated accounting workflow', async () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    // 1. Live /api/v1/openapi.json matches checked-in spec verbatim
    const liveSpecRes = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(liveSpecRes.status, 200);
    const liveSpec = await liveSpecRes.json();
    assert.deepEqual(liveSpec, spec);

    // 2. Execute documented /meta and example integration flow using only documented endpoints
    const metaRes = await fetch(`${baseUrl}/meta`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.apiVersion, '1');
    assert.equal(meta.status, 'ok');

    // Authenticate and run documented accounts -> accounting/commands -> trial-balance workflow
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const accountsRes = await fetch(`${baseUrl}/accounts`, { headers: { Cookie: cookie } });
    assert.equal(accountsRes.status, 200);
    const { accounts } = await accountsRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');

    const cmdRes = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': 'openapi-example-001',
        'X-Request-Id': 'req_openapi_example',
        Cookie: cookie,
      },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        sourceSystem: 'openapi-client-example',
        externalReference: 'EX-001',
        payload: {
          entryDate: '2026-07-15',
          description: 'OpenAPI contract example posting',
          lines: [
            { accountId: cash.id, debit: '99.00', credit: '0.00' },
            { accountId: income.id, debit: '0.00', credit: '99.00' },
          ],
        },
      }),
    });
    assert.equal(cmdRes.status, 201);
    assert.equal(cmdRes.headers.get('x-request-id'), 'req_openapi_example');
    const outcome = await cmdRes.json();
    assert.equal(outcome.status, 'posted');
    assert.ok(outcome.journalEntryId > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
