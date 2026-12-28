import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXTERNAL_SUPPORT_REDACTION_PROFILE,
  EXTERNAL_SUPPORT_POLICY_VERSION,
  MAX_EXTERNAL_RELATED_TRACES,
  buildExternalSupportTraceBundle,
} from '../../../src/models/diagnostics/external-support-redactor.js';

function createSeededTraceFixture() {
  const secrets = [
    'Bearer super-secret-bearer-token-999',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.sig',
    'sk_live_51ABCsecretkeyXYZ',
    'session_cookie=abc123secretcookie',
    'alice.customer@acmecorp.example',
    'acme-production-tenant',
    'usr-alice-42',
    'db-acme-prod-01',
    'ledger-98765',
    '$42,500.00',
    '10.24.18.99',
    'https://internal-db.corp.local:5432/admin?token=xyz',
    '/Users/christophersherlock/data/acme-production.db',
    'Database password failed for user alice',
    'UNCLASSIFIED_FREE_TEXT_PAYLOAD',
    'unknownNestedSecretValue',
  ];

  const trace = {
    traceId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    requestId: 'req_1234abcd5678',
    upstreamTraceId: '00112233445566778899aabbccddeeff',
    service: 'entry',
    method: 'POST',
    path: '/api/v1/payables/invoices/987654?email=alice.customer@acmecorp.example&token=sk_live_51ABCsecretkeyXYZ',
    statusCode: 500,
    outcome: 'error',
    startedAt: '2026-12-28T09:00:00.000Z',
    endedAt: '2026-12-28T09:00:00.250Z',
    durationMs: 250,
    unknownTopLevelField: 'UNCLASSIFIED_FREE_TEXT_PAYLOAD',
    headers: {
      authorization: 'Bearer super-secret-bearer-token-999',
      cookie: 'session_cookie=abc123secretcookie',
    },
    context: {
      tenantSlug: 'acme-production-tenant',
      databaseId: 'db-acme-prod-01',
      ledgerId: 'ledger-98765',
      actorId: 'usr-alice-42',
      duty: 'admin',
      module: 'entry.books.ap',
      extraContextSecret: 'unknownNestedSecretValue',
    },
    spans: [
      {
        spanId: '1122334455667788',
        parentSpanId: null,
        name: 'http.request',
        module: 'entry.books.ap',
        status: 'error',
        outcome: 'error',
        startedAt: '2026-12-28T09:00:00.000Z',
        endedAt: '2026-12-28T09:00:00.250Z',
        durationMs: 250,
        sqlQuery: 'SELECT * FROM users WHERE email = alice.customer@acmecorp.example',
      },
    ],
    events: [
      {
        sequence: 1,
        timestamp: '2026-12-28T09:00:00.050Z',
        level: 'info',
        event: 'http.request.started',
        spanId: '1122334455667788',
        parentSpanId: null,
        method: 'POST',
        path: '/api/v1/payables/invoices/987654?token=sk_live_51ABCsecretkeyXYZ',
        statusCode: 200,
        outcome: 'started',
        durationMs: 1.5,
        details: {
          authenticated: true,
          tenantResolved: true,
          sessionMode: 'tenant',
          authorization: 'Bearer super-secret-bearer-token-999',
          jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.sig',
          amountFormatted: '$42,500.00',
          internalHost: '10.24.18.99',
          internalUrl: 'https://internal-db.corp.local:5432/admin?token=xyz',
          dbFile: '/Users/christophersherlock/data/acme-production.db',
          nested: { deep: ['unknownNestedSecretValue'] },
        },
        unexpectedEventKey: 'UNCLASSIFIED_FREE_TEXT_PAYLOAD',
      },
      {
        sequence: 2,
        timestamp: '2026-12-28T09:00:00.240Z',
        level: 'error',
        event: 'http.error',
        spanId: '1122334455667788',
        parentSpanId: null,
        statusCode: 500,
        outcome: 'error',
        code: 'INTERNAL_LEDGER_ERROR',
        durationMs: 240,
        details: {
          code: 'INTERNAL_LEDGER_ERROR',
          statusCode: 500,
          retryable: false,
          errorMessage: 'Database password failed for user alice',
          stack: 'Error: Database password failed at /Users/christophersherlock/data/acme-production.db:42',
        },
      },
    ],
  };

  const relatedTraces = [
    {
      traceId: 'ffeeddccbbaa99887766554433221100',
      requestId: 'req_9999ffff0000',
      upstreamTraceId: trace.traceId,
      service: 'entry',
      method: 'POST',
      path: '/api/v1/ledger/events',
      statusCode: 500,
      outcome: 'error',
      startedAt: '2026-12-28T09:00:00.100Z',
      endedAt: '2026-12-28T09:00:00.200Z',
      durationMs: 100,
      context: {
        tenantSlug: 'acme-production-tenant',
        databaseId: 'db-acme-prod-01',
        ledgerId: 'ledger-98765',
        actorId: 'usr-alice-42',
        duty: 'admin',
        module: 'entry.books',
      },
      spans: [],
      events: [],
    },
  ];

  return { trace, relatedTraces, secrets };
}

test('#178: fail-closed external-support redactor eliminates all seeded secrets and unknown fields without mutating source', () => {
  const { trace, relatedTraces, secrets } = createSeededTraceFixture();
  const traceBefore = structuredClone(trace);
  const relatedBefore = structuredClone(relatedTraces);

  const bundle = buildExternalSupportTraceBundle({
    trace,
    relatedTraces,
    exportedAt: '2026-12-28T09:05:00.000Z',
  });

  // 1. Source objects are never mutated
  assert.deepEqual(trace, traceBefore);
  assert.deepEqual(relatedTraces, relatedBefore);

  // 2. Redaction metadata is explicit and versioned
  assert.equal(bundle.format, 'entry.request-trace-bundle');
  assert.equal(bundle.redaction.profile, EXTERNAL_SUPPORT_REDACTION_PROFILE);
  assert.equal(bundle.redaction.policyVersion, EXTERNAL_SUPPORT_POLICY_VERSION);
  assert.equal(bundle.redaction.mode, 'fail-closed-allowlist');
  assert.equal(bundle.redaction.externalSharingIntended, true);
  assert.ok(bundle.redaction.omittedFieldCount > 0);

  // 3. Leakage scan: ZERO seeded sensitive values appear anywhere in the serialized bundle
  const serialized = JSON.stringify(bundle);
  for (const secret of secrets) {
    assert.equal(
      serialized.includes(secret),
      false,
      `Seeded sensitive value leaked into external-support bundle: ${secret}`
    );
  }

  // 4. Diagnostic usefulness is preserved
  assert.equal(bundle.trace.traceId, trace.traceId);
  assert.equal(bundle.trace.upstreamTraceId, trace.upstreamTraceId);
  assert.equal(bundle.trace.path, '/api/v1/payables/invoices/:id');
  assert.equal(bundle.trace.statusCode, 500);
  assert.equal(bundle.trace.durationMs, 250);
  assert.equal(bundle.trace.spans.length, 1);
  assert.equal(bundle.trace.spans[0].spanId, '1122334455667788');
  assert.equal(bundle.trace.events.length, 2);
  assert.equal(bundle.trace.events[0].event, 'http.request.started');
  assert.equal(bundle.trace.events[0].details.authenticated, true);
  assert.equal(bundle.trace.events[1].code, 'INTERNAL_LEDGER_ERROR');
  assert.equal(bundle.trace.events[1].details.retryable, false);
  assert.equal(bundle.relatedTraces.length, 1);
  assert.equal(bundle.relatedTraces[0].upstreamTraceId, trace.traceId);
});

test('#178: pseudonymised identifiers are consistent within one bundle and non-correlatable across bundles', () => {
  const { trace, relatedTraces } = createSeededTraceFixture();
  const bundle1 = buildExternalSupportTraceBundle({ trace, relatedTraces });
  const bundle2 = buildExternalSupportTraceBundle({ trace, relatedTraces });

  // Consistent within bundle 1 across trace and relatedTraces
  assert.match(bundle1.trace.context.tenantSlug, /^tenant_[a-f0-9]{12}$/);
  assert.equal(bundle1.trace.context.tenantSlug, bundle1.relatedTraces[0].context.tenantSlug);
  assert.equal(bundle1.trace.context.actorId, bundle1.relatedTraces[0].context.actorId);
  assert.equal(bundle1.trace.context.databaseId, bundle1.relatedTraces[0].context.databaseId);
  assert.equal(bundle1.trace.context.ledgerId, bundle1.relatedTraces[0].context.ledgerId);

  // Distinct per-bundle salt prevents cross-bundle correlation or reversal
  assert.notEqual(bundle1.trace.context.tenantSlug, bundle2.trace.context.tenantSlug);
  assert.notEqual(bundle1.trace.context.actorId, bundle2.trace.context.actorId);
});

test('#178: relatedTraces expansion is bounded by MAX_EXTERNAL_RELATED_TRACES', () => {
  const { trace, relatedTraces } = createSeededTraceFixture();
  const manyRelated = Array.from({ length: MAX_EXTERNAL_RELATED_TRACES + 5 }, (_, i) => ({
    ...relatedTraces[0],
    traceId: String(i + 1).padStart(32, '0'),
  }));
  const bundle = buildExternalSupportTraceBundle({ trace, relatedTraces: manyRelated });
  assert.equal(bundle.relatedTraces.length, MAX_EXTERNAL_RELATED_TRACES);
  assert.equal(bundle.redaction.truncatedRelatedTraces, 5);
});
