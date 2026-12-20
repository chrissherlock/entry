import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { verifyWebhookSignature } from '../../../src/models/integrations/outbox.js';

test('#21 Transactional Outbox: commits atomically with financial command, rolls back on failure, signs webhooks, retries transient errors to dead-letter, and replays cleanly', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ctx = buildSystemContext(db);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator', requestId: 'req_outbox_01' };

    const accounts = ctx.ledger.listAccounts(1);
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');

    // Subscribe to journal.posted
    const sub = ctx.outbox.createSubscription(
      {
        name: 'Warehouse ERP Webhook',
        targetUrl: 'https://consumer.example.test/webhooks/entry',
        eventTypes: ['journal.posted'],
      },
      1
    );
    const initialSecret = sub.signingSecret;
    assert.ok(initialSecret.startsWith('whsec_'));

    // 1. Failed command rolls back completely -> ZERO outbox events and ZERO deliveries!
    assert.throws(() => {
      ctx.accountingCommands.executeCommand(
        {
          commandType: 'journal.post_external',
          sourceSystem: 'wms',
          externalReference: 'FAIL-1',
          payload: {
            entryDate: '2026-07-15',
            description: 'Unbalanced failure',
            lines: [{ accountId: cash.id, debit: '50.00', credit: '0.00' }],
          },
        },
        1,
        admin
      );
    });
    assert.equal(ctx.outbox.listEvents(1).length, 0);
    assert.equal(ctx.outbox.listDeliveries().length, 0);

    // 2. Successful command atomically persists outbox event + pending delivery with correlationId
    const outcome = ctx.accountingCommands.executeCommand(
      {
        commandType: 'journal.post_external',
        sourceSystem: 'wms',
        externalReference: 'WMS-100',
        payload: {
          entryDate: '2026-07-15',
          description: 'Inventory shipment settled',
          lines: [
            { accountId: cash.id, debit: '200.00', credit: '0.00' },
            { accountId: income.id, debit: '0.00', credit: '200.00' },
          ],
        },
      },
      1,
      admin
    );
    assert.ok(outcome.eventId?.startsWith('evt_'));
    const events = ctx.outbox.listEvents(1);
    assert.equal(events.length, 1);
    assert.equal(events[0].correlationId, 'req_outbox_01');

    // 3. Transient failures trigger bounded retries -> dead_letter after maxAttempts (5)
    let now = Date.now();
    const failingFetch = async () => ({ status: 503 });
    for (let i = 0; i < 5; i += 1) {
      const res = await ctx.outbox.dispatchPendingDeliveries({
        fetchImpl: failingFetch,
        nowMs: now,
        baseBackoffMs: 1000,
      });
      assert.equal(res.length, 1);
      if (i < 4) {
        assert.equal(res[0].status, 'retrying');
        now += 60_000;
      } else {
        assert.equal(res[0].status, 'dead_letter');
      }
    }
    const dead = ctx.outbox.listDeliveries({ status: 'dead_letter' });
    assert.equal(dead.length, 1);

    // 4. Secret rotation + audited operator replay succeeds with verifiable HMAC signature
    const rotated = ctx.outbox.rotateSubscriptionSecret(sub.id);
    assert.notEqual(rotated.signingSecret, initialSecret);
    assert.equal(rotated.hasPreviousSecret, true);

    const replayed = ctx.outbox.replayDelivery(dead[0].id, admin);
    assert.equal(replayed.status, 'pending');

    const received = [];
    const okFetch = async (_url, opts) => {
      received.push(opts);
      return { status: 200 };
    };
    const delivered = await ctx.outbox.dispatchPendingDeliveries({
      fetchImpl: okFetch,
      nowMs: Date.now() + 5000,
    });
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].status, 'delivered');
    assert.equal(received.length, 1);
    assert.equal(received[0].headers['X-Entry-Event-Id'], outcome.eventId);
    assert.equal(received[0].headers['X-Entry-Correlation-Id'], 'req_outbox_01');
    assert.equal(
      verifyWebhookSignature(
        received[0].body,
        received[0].headers['X-Entry-Signature'],
        [rotated.signingSecret, initialSecret]
      ),
      true
    );
  } finally {
    db.close();
  }
});
