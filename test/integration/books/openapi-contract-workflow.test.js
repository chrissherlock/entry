import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
} from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPEC_PATH = path.resolve(__dirname, '..', '..', '..', 'docs', 'openapi', 'v1.json');

test('#19 OpenAPI Contract: live contract, authenticated command, idempotent replay and trial-balance workflow', async () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
    const ledger = createLedger(db);
    app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
    server = await startHttpServer(app);
    const baseUrl = `${server.baseUrl}/api/v1`;

    // 1. The live OpenAPI endpoint must exactly match the checked-in contract.
    const liveSpecRes = await fetch(`${baseUrl}/openapi.json`);
    assert.equal(liveSpecRes.status, 200);
    const liveSpec = await liveSpecRes.json();
    assert.deepEqual(liveSpec, spec);

    // 2. Public metadata is available, but protected Books resources require authentication.
    const metaRes = await fetch(`${baseUrl}/meta`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.apiVersion, '1');
    assert.equal(meta.status, 'ok');

    const unauthenticatedAccountsRes = await fetch(`${baseUrl}/accounts`);
    assert.equal(unauthenticatedAccountsRes.status, 401);

    // 3. Authenticate and execute the documented accounts -> command -> trial-balance flow.
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: DEFAULT_ADMIN_USERNAME,
        password: DEFAULT_ADMIN_PASSWORD,
        duty: 'operator',
      }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie);
    const cookie = setCookie.split(';')[0];

    const accountsRes = await fetch(`${baseUrl}/accounts`, { headers: { Cookie: cookie } });
    assert.equal(accountsRes.status, 200);
    const { accounts } = await accountsRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');
    assert.ok(cash);
    assert.ok(income);

    const commandBody = {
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
    };
    const commandHeaders = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      'Idempotency-Key': 'openapi-example-001',
      'X-Request-Id': 'req_openapi_example',
      Cookie: cookie,
    };
    const cmdRes = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: commandHeaders,
      body: JSON.stringify(commandBody),
    });
    assert.equal(cmdRes.status, 201);
    assert.equal(cmdRes.headers.get('x-request-id'), 'req_openapi_example');
    const outcome = await cmdRes.json();
    assert.equal(outcome.commandType, 'journal.post_external');
    assert.equal(outcome.status, 'posted');
    assert.equal(outcome.ledgerId, 1);
    assert.equal(outcome.sourceSystem, 'openapi-client-example');
    assert.equal(outcome.externalReference, 'EX-001');
    assert.ok(Number.isInteger(outcome.commandId) && outcome.commandId > 0);
    assert.ok(Number.isInteger(outcome.journalEntryId) && outcome.journalEntryId > 0);
    assert.ok(Number.isFinite(Date.parse(outcome.postedAt)));

    // 4. The same actor/key/payload is replayed from the idempotency store, not posted twice.
    const replayRes = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: commandHeaders,
      body: JSON.stringify(commandBody),
    });
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.headers.get('Idempotent-Replayed'), 'true');
    assert.deepEqual(await replayRes.json(), outcome);

    // Reusing the same key with a different payload must be rejected before command execution.
    const mismatchedReplayRes = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: commandHeaders,
      body: JSON.stringify({
        ...commandBody,
        payload: { ...commandBody.payload, description: 'Changed payload must not post' },
      }),
    });
    assert.equal(mismatchedReplayRes.status, 422);

    // 5. The command log and financial report prove the durable posting effect.
    const commandLogRes = await fetch(
      `${baseUrl}/accounting/commands?sourceSystem=openapi-client-example&externalReference=EX-001`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(commandLogRes.status, 200);
    const { commands } = await commandLogRes.json();
    assert.equal(commands.length, 1);
    assert.equal(commands[0].id, outcome.commandId);
    assert.equal(commands[0].journalEntryId, outcome.journalEntryId);

    const trialBalanceRes = await fetch(
      `${baseUrl}/reports/trial-balance?asOf=2026-07-15`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(trialBalanceRes.status, 200);
    const trialBalance = await trialBalanceRes.json();
    assert.equal(trialBalance.reportType, 'trial_balance');
    const cashRow = trialBalance.rows.find((row) => row.accountId === cash.id);
    const incomeRow = trialBalance.rows.find((row) => row.accountId === income.id);
    assert.ok(cashRow);
    assert.ok(incomeRow);
    assert.equal(cashRow.debitCents, 9900);
    assert.equal(cashRow.creditCents, 0);
    assert.equal(incomeRow.debitCents, 0);
    assert.equal(incomeRow.creditCents, 9900);
    assert.equal(trialBalance.totals.totalDebitCents, 9900);
    assert.equal(trialBalance.totals.totalCreditCents, 9900);
    assert.equal(trialBalance.totals.isBalanced, true);

    // Independently inspect the same database-backed ledger state after HTTP execution.
    const summary = ledger.getSummary(1);
    assert.equal(summary.totals.isTrialBalanceBalanced, true);
    assert.equal(summary.totals.totalDebitCents, 9900);
    assert.equal(summary.totals.totalCreditCents, 9900);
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
