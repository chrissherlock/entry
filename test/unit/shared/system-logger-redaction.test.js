import test from 'node:test';
import assert from 'node:assert/strict';
import { createSystemLogger } from '../../../src/middleware/logger.js';

test('#7: logger redacts secrets, tracks requestId, and builds sanitized diagnostics bundle', () => {
  const logger = createSystemLogger({ service: 'entry-test' });
  const cyclic = { safe: true };
  cyclic.self = cyclic;

  const extra = {
    requestId: 'req_test_1234',
    password: 'SuperSecretPassword!',
    setupToken: 'raw-setup-token',
    headers: {
      Authorization: 'Bearer secret-token',
      Cookie: 'entry_session=abc123',
      'X-Api-Key': 'key-123',
      'Content-Type': 'application/json',
    },
    hmac: 'sig-123',
    nested: { authorization: 'Bearer secret-token', safe: 'ok' },
    cyclic,
  };

  const rec = logger.recordSystemError(
    'http.error',
    new Error('Failed at file:///Users/secret/src/app.js:42'),
    extra
  );
  assert.equal(rec.password, '[REDACTED]');
  assert.equal(rec.setupToken, '[REDACTED]');
  assert.equal(rec.headers.Authorization, '[REDACTED]');
  assert.equal(rec.headers.Cookie, '[REDACTED]');
  assert.equal(rec.headers['X-Api-Key'], '[REDACTED]');
  assert.equal(rec.headers['Content-Type'], 'application/json');
  assert.equal(rec.hmac, '[REDACTED]');
  assert.equal(rec.nested.authorization, '[REDACTED]');
  assert.equal(rec.nested.safe, 'ok');
  assert.equal(rec.cyclic.safe, true);
  assert.equal(rec.cyclic.self, '[Circular]');

  const bundle = logger.buildDiagnosticBundle({ requestId: 'req_test_1234' });
  assert.equal(bundle.recentErrors.length, 1);
  assert.equal(bundle.recentErrors[0].requestId, 'req_test_1234');
  assert.ok(bundle.logPaths.errLog.endsWith('entry.err.log'));
});
