import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDatabase,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
} from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';
import { signModuleDispatchHeader } from '../../../packages/shared-config/index.js';

test('HTTP ledger-events requires a matching signed producer and persists replay/rejection evidence', async () => {
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
    server = await startHttpServer(app);
    const baseUrl = `${server.baseUrl}/api/v1`;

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
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const eventType = 'TREASURY_BANK_FEE_POSTED';
    const eventBody = {
      eventType,
      sourceSystem: 'entry.treasury',
      effectiveDate: '2026-12-10',
      externalRef: 'FEE-HTTP-1',
      description: 'Treasury bank fee',
      payload: { amountCents: 1500, reference: 'FEE-HTTP-1', meta: { b: 2, a: 1 } },
    };
    const idempotencyKey = 'treasury-http-event-1';
    const requestId = 'req_treasury_http_event_1';
    const signature = signModuleDispatchHeader({
      moduleKey: 'entry.treasury',
      moduleGuid: '',
      idempotencyKey,
    });
    const signedHeaders = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      'X-Request-Id': requestId,
      'Idempotency-Key': idempotencyKey,
      'X-Entry-Module-Auth': signature,
      Cookie: cookie,
    };

    // A valid Treasury signature, matching event namespace and source identity may post.
    const postedRes = await fetch(`${baseUrl}/ledger-events`, {
      method: 'POST',
      headers: signedHeaders,
      body: JSON.stringify(eventBody),
    });
    assert.equal(postedRes.status, 201);
    assert.equal(postedRes.headers.get('x-request-id'), requestId);
    const posted = await postedRes.json();
    assert.equal(posted.status, 'posted');
    assert.equal(posted.idempotentReplay, false);
    assert.equal(posted.eventType, eventType);
    assert.ok(Number.isInteger(posted.eventId) && posted.eventId > 0);
    assert.ok(Number.isInteger(posted.journalEntryId) && posted.journalEntryId > 0);

    // The same event/key is an idempotent replay, not a second journal.
    const replayRes = await fetch(`${baseUrl}/ledger-events`, {
      method: 'POST',
      headers: signedHeaders,
      body: JSON.stringify(eventBody),
    });
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.headers.get('Idempotent-Replayed'), 'true');
    const replay = await replayRes.json();
    assert.deepEqual(replay, posted);

    // Reusing the HTTP idempotency key with a changed request payload is rejected.
    const conflictRes = await fetch(`${baseUrl}/ledger-events`, {
      method: 'POST',
      headers: signedHeaders,
      body: JSON.stringify({
        ...eventBody,
        payload: { ...eventBody.payload, amountCents: 1600 },
      }),
    });
    assert.equal(conflictRes.status, 422);
    const conflict = await conflictRes.json();
    assert.match(conflict.error, /already used with a different request payload/i);

    const typesRes = await fetch(`${baseUrl}/ledger-events/types`, {
      headers: { Cookie: cookie },
    });
    assert.equal(typesRes.status, 200);
    const { eventTypes } = await typesRes.json();
    assert.ok(eventTypes.includes(eventType));

    const listedRes = await fetch(
      `${baseUrl}/ledger-events?sourceSystem=entry.treasury&requestId=${requestId}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(listedRes.status, 200);
    const { events: listed } = await listedRes.json();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].eventId, posted.eventId);
    assert.equal(listed[0].eventType, eventType);
    assert.equal(listed[0].sourceSystem, 'entry.treasury');
    assert.equal(listed[0].journalEntryId, posted.journalEntryId);
    assert.equal(listed[0].requestId, requestId);

    // A signed-in caller without the module signature is still not a trusted producer.
    const unsignedKey = 'treasury-http-event-unsigned';
    const unsignedRequestId = 'req_treasury_http_unsigned';
    const unsignedRes = await fetch(`${baseUrl}/ledger-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Request-Id': unsignedRequestId,
        'Idempotency-Key': unsignedKey,
        Cookie: cookie,
      },
      body: JSON.stringify({ ...eventBody, externalRef: 'FEE-UNSIGNED' }),
    });
    assert.equal(unsignedRes.status, 403);
    const unsignedError = await unsignedRes.json();
    assert.equal(unsignedError.code, 'UNTRUSTED_EVENT_PRODUCER');
    const unsignedRejections = events.listLedgerEventRejections({ requestId: unsignedRequestId });
    assert.equal(unsignedRejections.length, 1);
    assert.equal(unsignedRejections[0].errorCode, 'UNTRUSTED_EVENT_PRODUCER');
    assert.equal(unsignedRejections[0].httpStatus, 403);

    // A valid signature for another module cannot publish a Treasury-owned event.
    const wrongModuleKey = 'loan-http-event-forbidden';
    const wrongModuleRequestId = 'req_loan_http_wrong_namespace';
    const wrongModuleSource = 'entry.loan';
    const wrongModuleSignature = signModuleDispatchHeader({
      moduleKey: wrongModuleSource,
      moduleGuid: '',
      idempotencyKey: wrongModuleKey,
    });
    const wrongModuleRes = await fetch(`${baseUrl}/ledger-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Request-Id': wrongModuleRequestId,
        'Idempotency-Key': wrongModuleKey,
        'X-Entry-Module-Auth': wrongModuleSignature,
        Cookie: cookie,
      },
      body: JSON.stringify({
        ...eventBody,
        sourceSystem: wrongModuleSource,
        externalRef: 'FEE-WRONG-MODULE',
      }),
    });
    assert.equal(wrongModuleRes.status, 403);
    const wrongModuleError = await wrongModuleRes.json();
    assert.equal(wrongModuleError.code, 'UNTRUSTED_EVENT_PRODUCER');
    const wrongModuleRejections = events.listLedgerEventRejections({
      requestId: wrongModuleRequestId,
    });
    assert.equal(wrongModuleRejections.length, 1);
    assert.equal(wrongModuleRejections[0].errorCode, 'UNTRUSTED_EVENT_PRODUCER');
    assert.equal(wrongModuleRejections[0].httpStatus, 403);

    // Rejected producer attempts must not create another journal or change balances.
    const summary = ledger.getSummary(1);
    assert.equal(summary.totals.totalDebitCents, 1500);
    assert.equal(summary.totals.totalCreditCents, 1500);
    assert.equal(summary.totals.isTrialBalanceBalanced, true);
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
