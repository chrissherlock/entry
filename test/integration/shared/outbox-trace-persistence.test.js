import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { createPayrollAcknowledgementPersistenceAdapter } from '../../../apps/payroll/acknowledgement-dispatcher.js';
import { createLeasingOutboxPersistenceAdapter } from '../../../apps/leasing/outbox-dispatcher.js';
import {
  attachOutboxProvenance,
  dispatchSharedOutbox,
} from '../../../packages/shared-outbox/index.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';

test('#1129 AC-03: outbox trace context is captured at enqueue and restored across retry and new dispatcher process', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const info = db.prepare(`
      INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json, status)
      VALUES ('trace_persist_1', 'STOCK_TEST', 1, '2026-12-20', '{"amountCents":100}', 'pending')
    `).run();
    const rowId = Number(info.lastInsertRowid);
    const originTraceId = '1'.repeat(32);
    const originTracer = createRequestTracing();
    originTracer.runWithContext({ traceId: originTraceId, context: { tenantSlug: 'tenant-origin', module: 'entry.stock' } }, () => {
      attachOutboxProvenance(db, 'stock_outbox', rowId, { id: 1, username: 'admin', role: 'admin' }, {
        sourceActionRef: 'stock:trace-test',
        sourceEventRef: 'stock_outbox:trace_persist_1',
      });
    });
    const stored = db.prepare('SELECT trace_context_json FROM stock_outbox WHERE id = ?').get(rowId);
    assert.equal(JSON.parse(stored.trace_context_json).traceId, originTraceId);

    const seenTraceHeaders = [];
    const deliveryAdapter = {
      name: 'trace-test-adapter',
      async deliver(context) {
        seenTraceHeaders.push(context.traceContext?.traceId || null);
        if (seenTraceHeaders.length === 1) {
          return { ok: false, status: 503, body: { error: 'Temporary outage' } };
        }
        return { ok: true, status: 200, body: { eventId: 9001, journalEntryId: 7001 } };
      },
      validateAcknowledgement(body) {
        return { eventId: Number(body.eventId), journalEntryId: Number(body.journalEntryId) };
      },
      isPermanentRejection() {
        return false;
      },
    };
    const retryPolicy = {
      maxAttempts: 3,
      nextRetryAt: ({ now }) => new Date(now.getTime()).toISOString(),
    };

    const firstTracer = createRequestTracing();
    const first = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_trace_1',
      deliveryAdapter,
      retryPolicy,
      requestTracing: firstTracer,
      nowProvider: () => Date.now(),
      fetchImpl: async () => ({}),
    });
    assert.equal(first.failed, 1);
    assert.equal(seenTraceHeaders[0], originTraceId);
    const afterFailure = db.prepare('SELECT status, trace_context_json FROM stock_outbox WHERE id = ?').get(rowId);
    assert.equal(afterFailure.status, 'failed');
    assert.equal(JSON.parse(afterFailure.trace_context_json).traceId, originTraceId);

    // A new dispatcher instance simulates process restart and retry delivery.
    const secondTracer = createRequestTracing();
    const second = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_trace_2',
      deliveryAdapter,
      retryPolicy,
      requestTracing: secondTracer,
      nowProvider: () => Date.now() + 1000,
      fetchImpl: async () => ({}),
    });
    assert.equal(second.posted, 1);
    assert.equal(seenTraceHeaders[1], originTraceId);
    const restored = secondTracer.getTrace(originTraceId);
    assert.ok(restored, 'restored trace should be recorded under the original trace ID');
    assert.ok(restored.events.some((event) => event.event === 'background.operation.started'));
    assert.ok(restored.events.some((event) => event.event === 'outbox.event.dispatch.completed'));
    assert.equal(db.prepare('SELECT status FROM stock_outbox WHERE id = ?').get(rowId).status, 'posted');
  } finally {
    db.close();
  }
});

test('#1129 AC-03: custom Payroll and Leasing persistence adapters add trace context storage', () => {
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const payrollAdapter = createPayrollAcknowledgementPersistenceAdapter(payrollDb);
    const cols = payrollAdapter.initialize();
    assert.equal(cols.has('trace_context_json'), true);
  } finally {
    payrollDb.close();
  }
  const leasingDb = openLeasingDatabase(':memory:');
  try {
    const leasingAdapter = createLeasingOutboxPersistenceAdapter(leasingDb);
    const cols = leasingAdapter.initialize();
    assert.equal(cols.has('trace_context_json'), true);
  } finally {
    leasingDb.close();
  }
});

test('#1129 AC-01/AC-04: every browser HTML entry page with scripts loads the global trace fetch wrapper', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const files = [
    ...fs.readdirSync(path.join(root, 'apps')).flatMap((app) => {
      const file = path.join(root, 'apps', app, 'public', 'index.html');
      return fs.existsSync(file) ? [file] : [];
    }),
    ...fs.readdirSync(path.join(root, 'public')).filter((name) => name.endsWith('.html')).map((name) => path.join(root, 'public', name)),
  ];
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    if (!html.includes('<script')) continue;
    let loaded = html.includes('/api-client.js');
    if (!loaded) {
      const dir = path.dirname(file);
      for (const jsName of fs.readdirSync(dir).filter((name) => name.endsWith('app.js'))) {
        const js = fs.readFileSync(path.join(dir, jsName), 'utf8');
        if (/import\s+['"]\/api-client\.js['"]/.test(js)) loaded = true;
      }
    }
    assert.ok(loaded, `${path.relative(root, file)} must load /api-client.js for trace propagation`);
  }
});
