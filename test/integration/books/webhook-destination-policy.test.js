import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { createOutbox } from '../../../src/models/integrations/outbox.js';
import {
  isProhibitedWebhookIp,
  validateWebhookDestination,
  WebhookDestinationError,
} from '../../../src/models/integrations/webhook-destination-policy.js';
import { runInTransaction } from '../../../packages/shared-runtime/index.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';

function fakeLookup(map) {
  return async (hostname) => {
    const value = Object.prototype.hasOwnProperty.call(map, hostname) ? map[hostname] : undefined;
    if (!value) {
      const err = new Error('ENOTFOUND');
      err.code = 'ENOTFOUND';
      throw err;
    }
    const list = Array.isArray(value) ? value : [value];
    return list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

function setupOutbox(t, { lookupMap = { 'hooks.example.com': '93.184.216.34' }, policy = { allowedHosts: ['hooks.example.com'] } } = {}) {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ctx = buildSystemContext(db);
  const lookup = fakeLookup(lookupMap);
  const outbox = createOutbox(db, { ledger: ctx.ledger, lookup, webhookPolicy: policy });
  return { db, ctx, outbox, lookup };
}

test('#1122 AC-02/AC-03: destination validator rejects prohibited schemes, credentials, ranges, DNS results and unapproved hosts', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.64.0.1', '198.51.100.10', '224.0.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1']) {
    assert.equal(isProhibitedWebhookIp(ip), true, `${ip} must be prohibited`);
  }
  assert.equal(isProhibitedWebhookIp('93.184.216.34'), false);

  await assert.rejects(
    () => validateWebhookDestination('http://hooks.example.com/x', { lookup: fakeLookup({ 'hooks.example.com': '93.184.216.34' }) }),
    (err) => err instanceof WebhookDestinationError && err.code === 'WEBHOOK_HTTPS_REQUIRED'
  );
  await assert.rejects(
    () => validateWebhookDestination('https://user:pass@hooks.example.com/x', { lookup: fakeLookup({ 'hooks.example.com': '93.184.216.34' }) }),
    (err) => err.code === 'WEBHOOK_CREDENTIALS_FORBIDDEN'
  );
  await assert.rejects(
    () => validateWebhookDestination('https://127.0.0.1/x'),
    (err) => err.code === 'WEBHOOK_DESTINATION_FORBIDDEN'
  );
  await assert.rejects(
    () => validateWebhookDestination('https://hooks.example.com/x', { lookup: fakeLookup({ 'hooks.example.com': ['93.184.216.34', '10.0.0.5'] }) }),
    (err) => err.code === 'WEBHOOK_DESTINATION_FORBIDDEN'
  );
  await assert.rejects(
    () => validateWebhookDestination('https://unresolved.example.com/x', { lookup: fakeLookup({}) }),
    (err) => err.code === 'WEBHOOK_DESTINATION_UNRESOLVED'
  );
  await assert.rejects(
    () => validateWebhookDestination('https://other.example.com/x', {
      lookup: fakeLookup({ 'other.example.com': '93.184.216.34' }),
      policy: { allowedHosts: ['hooks.example.com'] },
    }),
    (err) => err.code === 'WEBHOOK_HOST_NOT_ALLOWED'
  );

  const allowed = await validateWebhookDestination('https://hooks.example.com/webhooks/entry#frag', {
    lookup: fakeLookup({ 'hooks.example.com': '93.184.216.34' }),
  }).catch((err) => err);
  assert.equal(allowed.code, 'INVALID_WEBHOOK_URL');

  const good = await validateWebhookDestination('https://hooks.example.com/webhooks/entry', {
    lookup: fakeLookup({ 'hooks.example.com': '93.184.216.34' }),
  });
  assert.equal(good.canonicalUrl, 'https://hooks.example.com/webhooks/entry');
  assert.equal(good.pinnedAddress, '93.184.216.34');

  const dev = await validateWebhookDestination('http://127.0.0.1:8080/hook', {
    policy: { allowInsecureHttp: true, allowLocalDevelopment: true },
  });
  assert.equal(dev.canonicalUrl, 'http://127.0.0.1:8080/hook');
  await assert.rejects(
    () => validateWebhookDestination('http://example.com/hook', {
      policy: { allowInsecureHttp: true, allowLocalDevelopment: true },
    }),
    (err) => err.code === 'WEBHOOK_HTTPS_REQUIRED'
  );
});

test('#1122 AC-03/AC-04: creation and dispatch enforce policy, refuse redirects and block DNS rebinding without losing dead-letter state', async (t) => {
  const { db, outbox, lookup } = setupOutbox(t);
  await assert.rejects(
    () => outbox.createSubscription({ name: 'bad private', targetUrl: 'https://127.0.0.1/hook' }, 1),
    (err) => err.code === 'WEBHOOK_DESTINATION_FORBIDDEN'
  );
  const sub = await outbox.createSubscription(
    { name: 'Approved webhook', targetUrl: 'https://hooks.example.com/hook', eventTypes: ['journal.posted'] },
    1
  );
  assert.equal(sub.targetUrl, 'https://hooks.example.com/hook');

  runInTransaction(db, () => {
    ctxEvent(outbox, 1);
  });
  const calls = [];
  const tracing = createRequestTracing();
  const delivered = await tracing.runWithContext({ traceId: 'c'.repeat(32), context: {} }, () =>
    outbox.dispatchPendingDeliveries({
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return { status: 200 };
      },
      nowMs: Date.now(),
    })
  );
  assert.equal(delivered[0].status, 'delivered');
  assert.equal(calls[0].url, 'https://hooks.example.com/hook');
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers['X-Trace-Id'], 'c'.repeat(32));
  assert.ok(calls[0].options.headers['X-Entry-Signature']);

  // Redirect response must fail closed to dead_letter and never follow.
  const redirectBox = setupOutbox(t, { lookupMap: { 'hooks.example.com': '93.184.216.34' } });
  await redirectBox.outbox.createSubscription(
    { name: 'Redirect target', targetUrl: 'https://hooks.example.com/hook' },
    1
  );
  runInTransaction(redirectBox.db, () => {
    ctxEvent(redirectBox.outbox, 1);
  });
  const redirectResult = await redirectBox.outbox.dispatchPendingDeliveries({
    fetchImpl: async () => ({ status: 302 }),
    nowMs: Date.now(),
  });
  assert.equal(redirectResult[0].status, 'dead_letter');
  assert.match(redirectResult[0].error, /WEBHOOK_REDIRECT_FORBIDDEN/);

  // DNS change after creation must be revalidated at dispatch and fail closed.
  const rebinding = setupOutbox(t, { lookupMap: { 'hooks.example.com': '93.184.216.34' } });
  await rebinding.outbox.createSubscription(
    { name: 'Rebind target', targetUrl: 'https://hooks.example.com/hook' },
    1
  );
  runInTransaction(rebinding.db, () => {
    ctxEvent(rebinding.outbox, 1);
  });
  let fetchCalled = false;
  const reboundResult = await rebinding.outbox.dispatchPendingDeliveries({
    fetchImpl: async () => {
      fetchCalled = true;
      return { status: 200 };
    },
    lookup: fakeLookup({ 'hooks.example.com': '127.0.0.1' }),
    nowMs: Date.now(),
  });
  assert.equal(reboundResult[0].status, 'dead_letter');
  assert.equal(fetchCalled, false);
  assert.match(reboundResult[0].error, /WEBHOOK_DESTINATION_FORBIDDEN/);
  assert.equal(rebinding.outbox.listDeliveries({ status: 'dead_letter' }).length, 1);
});

function ctxEvent(outbox, ledgerId) {
  outbox.recordEvent({
    ledgerId,
    eventType: 'journal.posted',
    correlationId: 'req-webhook-policy',
    payload: { journalEntryId: 1, amount: '10.00' },
  });
}

test('#1122 AC-03: default production transport uses pinned address and does not follow redirects', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ headers: req.headers, url: req.url });
    res.statusCode = 302;
    res.setHeader('Location', 'http://127.0.0.1:9/redirected');
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ctx = buildSystemContext(db);
  const outbox = createOutbox(db, {
    ledger: ctx.ledger,
    webhookPolicy: { allowInsecureHttp: true, allowLocalDevelopment: true },
  });
  await outbox.createSubscription(
    { name: 'Loopback redirect test', targetUrl: `http://127.0.0.1:${port}/hook`, eventTypes: ['journal.posted'] },
    1
  );
  runInTransaction(db, () => {
    ctxEvent(outbox, 1);
  });
  const results = await outbox.dispatchPendingDeliveries({ nowMs: Date.now() });
  assert.equal(requests.length, 1, 'redirect must not be followed');
  assert.equal(requests[0].url, '/hook');
  assert.ok(requests[0].headers['x-entry-signature']);
  assert.equal(results[0].status, 'dead_letter');
  assert.match(results[0].error, /WEBHOOK_REDIRECT_FORBIDDEN/);
});
