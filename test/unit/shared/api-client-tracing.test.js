import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clientSource = fs.readFileSync(path.join(root, 'public/api-client.js'), 'utf8');

function loadApiClient(fetchImpl) {
  const window = {
    location: { origin: 'https://entry.test' },
    fetch: fetchImpl,
  };
  const context = {
    window,
    Headers,
    URL,
    Uint8Array,
    Date,
    Math,
    JSON,
    Promise,
    crypto: {
      getRandomValues(bytes) {
        bytes.fill(0x11);
        return bytes;
      },
      randomUUID: () => 'idem-test-key',
    },
    localStorage: { getItem: () => null },
    setTimeout,
  };
  vm.runInNewContext(clientSource, context, { filename: 'public/api-client.js' });
  return window;
}

function response({ status = 200, body = {}, traceId = 'b'.repeat(32), requestId = 'req-server' } = {}) {
  const headers = new Headers({
    'X-Trace-Id': traceId,
    'X-Request-Id': requestId,
  });
  return {
    status,
    ok: status >= 200 && status < 300,
    headers,
    clone() { return response({ status, body, traceId, requestId }); },
    async json() { return body; },
  };
}

test('browser API requests send a bounded client correlation ID and capture the authoritative server trace ID', async () => {
  let sentHeaders;
  const window = loadApiClient(async (_input, init) => {
    sentHeaders = init.headers;
    return response();
  });

  await window.fetch('/api/v1/example');
  const [diagnostic] = window.entryGetRequestDiagnostics();
  assert.match(sentHeaders.get('X-Trace-Id'), /^[a-f0-9]{32}$/);
  assert.equal(diagnostic.clientTraceId, sentHeaders.get('X-Trace-Id'));
  assert.equal(diagnostic.serverTraceId, 'b'.repeat(32));
  assert.equal(diagnostic.traceId, 'b'.repeat(32));
  assert.equal(diagnostic.requestId, 'req-server');
  assert.equal(diagnostic.status, 200);
});

test('browser API errors retain both correlation IDs and server request ID', async () => {
  let sentHeaders;
  const window = loadApiClient(async (_input, init) => {
    sentHeaders = init.headers;
    return response({
      status: 403,
      body: { error: 'Denied', code: 'FORBIDDEN', requestId: 'req-denied', traceId: 'c'.repeat(32) },
      traceId: 'c'.repeat(32),
      requestId: 'req-denied',
    });
  });

  await assert.rejects(window.entryFetchJson('/api/v1/forbidden'), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.requestId, 'req-denied');
    assert.equal(error.traceId, 'c'.repeat(32));
    assert.equal(error.serverTraceId, 'c'.repeat(32));
    assert.equal(error.clientTraceId, sentHeaders.get('X-Trace-Id'));
    return true;
  });
});

test('invalid caller correlation IDs are replaced while valid upstream IDs are preserved', async () => {
  const seen = [];
  const window = loadApiClient(async (_input, init) => {
    seen.push(init.headers.get('X-Trace-Id'));
    return response();
  });

  await window.fetch('/api/v1/invalid', { headers: { 'X-Trace-Id': 'not-valid' } });
  await window.fetch('/api/v1/valid', { headers: { 'X-Trace-Id': 'd'.repeat(32) } });
  assert.match(seen[0], /^[a-f0-9]{32}$/);
  assert.notEqual(seen[0], 'not-valid');
  assert.equal(seen[1], 'd'.repeat(32));
  const diagnostics = window.entryGetRequestDiagnostics();
  assert.equal(diagnostics[0].clientTraceId, seen[0]);
  assert.equal(diagnostics[1].clientTraceId, 'd'.repeat(32));
});

test('network failures are recorded as browser-only diagnostics without inventing a server trace', async () => {
  const window = loadApiClient(async () => {
    throw new TypeError('Failed to fetch');
  });

  await assert.rejects(window.fetch('/api/v1/unreachable'), /Failed to fetch/);
  const [diagnostic] = window.entryGetRequestDiagnostics();
  assert.equal(diagnostic.outcome, 'network_error');
  assert.match(diagnostic.clientTraceId, /^[a-f0-9]{32}$/);
  assert.equal(diagnostic.serverTraceId, '');
  assert.equal(diagnostic.traceId, '');
  assert.equal(diagnostic.requestId, '');
});

test('concurrent API failures retain the correlation IDs from their own responses', async () => {
  const window = loadApiClient(async (url) => {
    const isSlow = url.endsWith('/slow');
    const traceId = isSlow ? 'e'.repeat(32) : 'f'.repeat(32);
    const body = { error: 'Denied', code: 'FORBIDDEN', traceId, requestId: isSlow ? 'req-slow' : 'req-fast' };
    const res = response({ status: 403, body, traceId, requestId: body.requestId });
    res.json = async () => {
      if (isSlow) await new Promise((resolve) => setTimeout(resolve, 20));
      return body;
    };
    return res;
  });

  const results = await Promise.allSettled([
    window.entryFetchJson('/api/v1/slow'),
    window.entryFetchJson('/api/v1/fast'),
  ]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[0].reason.traceId, 'e'.repeat(32));
  assert.equal(results[0].reason.requestId, 'req-slow');
  assert.equal(results[1].reason.traceId, 'f'.repeat(32));
  assert.equal(results[1].reason.requestId, 'req-fast');
});
