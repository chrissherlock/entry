import test from 'node:test';
import assert from 'node:assert/strict';
import { createSystemLogger, resolveLogDestination } from '../../../src/middleware/logger.js';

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
  assert.ok(['journald', 'files', 'console'].includes(bundle.logging.destination));
});


test('logging diagnostics describe the configured service-manager destination', () => {
  const launchd = resolveLogDestination({
    platform: 'darwin',
    home: '/Users/example',
    env: {
      ENTRY_LOG_MODE: 'file',
      ENTRY_LOG_MANAGER: 'launchd',
      ENTRY_ERR_LOG: '/Users/example/Library/Logs/entry.err.log',
      ENTRY_OUT_LOG: '/Users/example/Library/Logs/entry.out.log',
    },
  });
  assert.deepEqual(launchd, {
    manager: 'launchd',
    destination: 'files',
    errorLog: '/Users/example/Library/Logs/entry.err.log',
    outputLog: '/Users/example/Library/Logs/entry.out.log',
  });

  const systemdUser = resolveLogDestination({
    platform: 'linux',
    home: '/home/example',
    env: {
      ENTRY_LOG_MODE: 'journald',
      ENTRY_LOG_MANAGER: 'systemd',
      ENTRY_LOG_SCOPE: 'user',
      ENTRY_LOG_UNIT: 'entry.service',
    },
  });
  assert.equal(systemdUser.destination, 'journald');
  assert.equal(systemdUser.command, 'journalctl --user -u entry.service -f');

  const systemdSystem = resolveLogDestination({
    platform: 'linux',
    home: '/home/example',
    env: { JOURNAL_STREAM: '8:1234', INVOCATION_ID: 'test-invocation' },
  });
  assert.equal(systemdSystem.destination, 'journald');
  assert.equal(systemdSystem.command, 'journalctl -u entry.service -f');

  const standaloneLinux = resolveLogDestination({
    platform: 'linux',
    home: '/home/example',
    env: { ENTRY_LOG_MODE: 'file', XDG_STATE_HOME: '/state' },
  });
  assert.deepEqual(standaloneLinux, {
    manager: 'entry-ctl',
    destination: 'files',
    errorLog: '/state/entry/logs/entry.err.log',
    outputLog: '/state/entry/logs/entry.out.log',
  });

  const foreground = resolveLogDestination({
    platform: 'darwin',
    home: '/Users/example',
    env: {},
  });
  assert.deepEqual(foreground, {
    manager: 'foreground',
    destination: 'console',
    stdout: 'process stdout',
    stderr: 'process stderr',
  });
});
