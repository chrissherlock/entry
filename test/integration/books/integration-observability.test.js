import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('#25 Integration Observability: end-to-end correlation tracing, external-reference reconciliation, and operational metrics', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  bootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    const adminLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'admin' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    // Create a webhook subscription & integration principal
    const subRes = await fetch(`${baseUrl}/webhooks/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'ERP Ops Monitor',
        targetUrl: 'https://ops.example.test/hook',
        eventTypes: ['journal.posted'],
      }),
    });
    assert.equal(subRes.status, 201);

    const intRes = await fetch(`${baseUrl}/integrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'POS Bridge',
        reason: 'Integration observability acceptance test requires a scoped POS principal.',
        capabilityTier: 'command',
        permissions: ['ledger.view', 'journal.create'],
        allowedLedgerIds: [1],
      }),
    });
    assert.equal(intRes.status, 201);
    const { token } = await intRes.json();

    const accRes = await fetch(`${baseUrl}/accounts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { accounts } = await accRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');

    // Submit command with explicit X-Request-Id correlation ID
    const cmdRes = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Request-Id': 'corr_pos_batch_99',
        'Idempotency-Key': 'obs-idem-001',
      },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        sourceSystem: 'pos-bridge',
        externalReference: 'POS-BATCH-01',
        payload: {
          entryDate: '2026-07-15',
          description: 'POS batch 01',
          lines: [
            { accountId: cash.id, debit: '300.00', credit: '0.00' },
            { accountId: income.id, debit: '0.00', credit: '300.00' },
          ],
        },
      }),
    });
    assert.equal(cmdRes.status, 201);
    const posted = await cmdRes.json();

    // 1. Trace end-to-end by correlationId -> returns command, outbox event, and pending delivery
    const traceRes = await fetch(
      `${baseUrl}/integrations/trace?correlationId=corr_pos_batch_99`,
      { headers: { Cookie: adminCookie } }
    );
    assert.equal(traceRes.status, 200);
    const trace = await traceRes.json();
    assert.equal(trace.commands.length, 1);
    assert.equal(trace.commands[0].journalEntryId, posted.journalEntryId);
    assert.equal(trace.events.length, 1);
    assert.equal(trace.events[0].eventId, posted.eventId);
    assert.equal(trace.deliveries.length, 1);
    assert.equal(trace.deliveries[0].status, 'pending');

    // 2. External-reference reconciliation detects matched vs missing references cleanly
    const recRes = await fetch(`${baseUrl}/integrations/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: adminCookie },
      body: JSON.stringify({
        sourceSystem: 'pos-bridge',
        externalReferences: ['POS-BATCH-01', 'POS-BATCH-02-MISSING'],
      }),
    });
    assert.equal(recRes.status, 200);
    const rec = await recRes.json();
    assert.equal(rec.matchedCount, 1);
    assert.equal(rec.missingCount, 1);
    assert.equal(rec.reconciled, false);
    assert.deepEqual(rec.missingInEntry, ['POS-BATCH-02-MISSING']);

    // 3. Operational metrics expose queue depth & counts without leaking secrets
    const metricsRes = await fetch(`${baseUrl}/integrations/metrics`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(metricsRes.status, 200);
    const metrics = await metricsRes.json();
    assert.equal(metrics.commandsByStatus.posted, 1);
    assert.equal(metrics.outboxTotalEvents, 1);
    assert.equal(metrics.queueDepth, 1);
    assert.equal(metrics.activeSubscriptions, 1);
    assert.equal(JSON.stringify(metrics).includes('whsec_'), false);
    assert.equal(JSON.stringify(metrics).includes(token), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
