import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestLedger } from '../src/controllers/ledger-events.js';
import { EventEmitter } from 'node:events';
import { createRequestTracing } from '../src/middleware/request-tracing.js';

test('ledger-event controller refuses to reuse a request ledger bound to another database', () => {
  const databaseA = { name: 'tenant-a' };
  const databaseB = { name: 'tenant-b' };
  const ledgerA = { database: databaseA };
  let factoryCalls = 0;

  const selected = resolveRequestLedger(
    databaseB,
    { db: databaseA, ledger: ledgerA },
    (database) => {
      factoryCalls += 1;
      return { database };
    }
  );

  assert.equal(factoryCalls, 1, 'mismatched request context must use a database-local ledger');
  assert.equal(selected.database, databaseB);
  assert.notEqual(selected, ledgerA);
});

test('ledger-event controller reuses a request ledger only when its database handle is identical', () => {
  const database = { name: 'tenant-a' };
  const ledger = { database };
  let factoryCalls = 0;

  const selected = resolveRequestLedger(
    database,
    { db: database, ledger },
    () => {
      factoryCalls += 1;
      return {};
    }
  );

  assert.equal(selected, ledger);
  assert.equal(factoryCalls, 0);
});

test('account update, read-back and ledger posting retain one trace context and expose a mismatched database binding', () => {
  const tracing = createRequestTracing();
  const req = { requestId: 'req-context-regression', headers: {}, method: 'POST', path: '/api/v1/ledger-events' };
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  let traceId;
  tracing.middleware(req, res, () => {
    traceId = res.headers['X-Trace-Id'];
    tracing.setContext({ tenantSlug: 'tenant-a', databaseId: 'tenant:tenant-a', ledgerId: 7, module: 'entry.books' });
    tracing.record('account.update.completed', { accountId: 91, databaseBinding: 'tenant:tenant-a' });
    tracing.record('account.readback.completed', { accountId: 91, databaseBinding: 'tenant:tenant-a' });

    const databaseA = { tenant: 'tenant-a' };
    const databaseB = { tenant: 'tenant-b' };
    const wrongTenantLedger = { database: databaseB };
    const selectedLedger = resolveRequestLedger(
      databaseA,
      { db: databaseB, ledger: wrongTenantLedger },
      (database) => ({ database })
    );
    assert.equal(selectedLedger.database, databaseA);
    assert.notEqual(selectedLedger, wrongTenantLedger);

    tracing.record('ledger_event.execution_context.resolved', {
      requestDatabaseMatched: false,
      requestLedgerBoundToDatabase: false,
      ledgerResolution: 'database_local_fallback',
      ledgerId: 7,
    });
    tracing.record('ledger_event.posted', { eventType: 'AR_INVOICE_POSTED', journalEntryId: 501 });
  });
  res.emit('finish');

  const trace = tracing.getTrace(traceId);
  const events = trace.events.filter((event) => [
    'account.update.completed',
    'account.readback.completed',
    'ledger_event.execution_context.resolved',
    'ledger_event.posted',
  ].includes(event.event));
  assert.equal(events.length, 4);
  assert.ok(events.every((event) => event.traceId === traceId));
  assert.ok(events.every((event) => event.context.tenantSlug === 'tenant-a'));
  assert.ok(events.every((event) => event.context.databaseId === 'tenant:tenant-a'));
  assert.ok(events.every((event) => String(event.context.ledgerId) === '7'));
  const mismatch = events.find((event) => event.event === 'ledger_event.execution_context.resolved');
  assert.equal(mismatch.requestDatabaseMatched, false);
  assert.equal(mismatch.ledgerResolution, 'database_local_fallback');
});
