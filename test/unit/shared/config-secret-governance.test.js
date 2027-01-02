import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import {
  LocalConfigSecretError,
  containsSensitiveConfigValue,
  ensureLocalConfigTable,
  getLocalConfig,
  isSensitiveConfigKey,
  mountStandardModuleEndpoints,
  saveLocalConfig,
} from '../../../packages/shared-config/index.js';

function openConfigDb() {
  const db = new DatabaseSync(':memory:');
  ensureLocalConfigTable(db);
  return db;
}

test('#1132 AC-04.1: saveLocalConfig rejects secret-like keys and credential values without writing rows', () => {
  const db = openConfigDb();
  try {
    for (const key of [
      'password', 'apiKey', 'webhookSecret', 'private_key', 'accessToken',
      'authorization', 'client-secret', 'hmacSecret', 'x-api-key', 'pwd',
    ]) {
      assert.equal(isSensitiveConfigKey(key), true, `${key} must be classified secret-like`);
    }
    for (const key of ['mode', 'locale', 'receiptPrefix', 'maxRetries', 'warehouseCode']) {
      assert.equal(isSensitiveConfigKey(key), false, `${key} must remain ordinary configuration`);
    }
    for (const value of [
      '-----BEGIN PRIVATE KEY-----\nMIIB...',
      'Bearer abcdefghijklmnop',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signaturevalue123456',
      'sk_live_1234567890abcdef',
      'ent_abcdefghijklmnopqrstuvwx',
    ]) {
      assert.equal(containsSensitiveConfigValue(value), true, `secret value pattern must match: ${value.slice(0, 20)}`);
    }
    assert.equal(containsSensitiveConfigValue({ mode: 'strict', retries: 3 }), false);

    saveLocalConfig(db, { mode: 'strict', locale: 'en-AU' }, { allowedKeys: ['mode', 'locale'] });
    assert.equal(getLocalConfig(db).mode, 'strict');
    const before = Number(db.prepare('SELECT COUNT(*) AS c FROM app_config').get().c);

    const rejects = [
      [{ password: 'hunter2' }, 'password'],
      [{ apiKey: 'abc123' }, 'apiKey'],
      [{ nested: { webhookSecret: 'abc' } }, 'nested'],
      [{ note: 'Bearer abcdefghijklmnop' }, 'note'],
      [{ certificate: '-----BEGIN PRIVATE KEY-----\nabc' }, 'certificate'],
      [{ integrationToken: 'ent_abcdefghijklmnopqrstuvwx' }, 'integrationToken'],
    ];
    for (const [patch, label] of rejects) {
      assert.throws(
        () => saveLocalConfig(db, patch, { allowedKeys: Object.keys(patch) }),
        (error) => error instanceof LocalConfigSecretError &&
          error.status === 400 &&
          error.code === 'CONFIG_SECRET_FORBIDDEN',
        `secret patch ${label} must fail closed`
      );
    }
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM app_config').get().c), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM app_config WHERE key LIKE '%secret%' OR key LIKE '%token%' OR key LIKE '%password%' OR key LIKE '%apiKey%'").get().c, 0);
  } finally {
    db.close();
  }
});

test('#1132 AC-04.1: getLocalConfig redacts legacy secret-like rows and preserves ordinary values', () => {
  const db = openConfigDb();
  try {
    const stmt = db.prepare('INSERT INTO app_config (key, value_json) VALUES (?, ?)');
    stmt.run('mode', JSON.stringify('strict'));
    stmt.run('apiKey', JSON.stringify('legacy-secret-value'));
    stmt.run('webhook', JSON.stringify({ url: 'https://example.test/hook', token: 'nested-secret' }));
    stmt.run('certificateText', JSON.stringify('-----BEGIN PRIVATE KEY-----\nabc'));
    const config = getLocalConfig(db, { defaultMode: 'normal' });
    assert.equal(config.mode, 'strict');
    assert.equal(config.defaultMode, 'normal');
    assert.equal(config.apiKey, '[REDACTED]');
    assert.equal(config.webhook.url, 'https://example.test/hook');
    assert.equal(config.webhook.token, '[REDACTED]');
    assert.equal(config.certificateText, '[REDACTED]');
    const serialized = JSON.stringify(config);
    for (const raw of ['legacy-secret-value', 'nested-secret', 'BEGIN PRIVATE KEY']) {
      assert.equal(serialized.includes(raw), false, `GET config must not expose ${raw}`);
    }
  } finally {
    db.close();
  }
});

test('#1132 AC-04.1: mounted config endpoints reject secret PUT and isolate module/tenant databases', async (t) => {
  const dbA1 = openConfigDb();
  const dbA2 = openConfigDb();
  const dbB = openConfigDb();
  let activeDb = dbA1;
  const router = express.Router();
  mountStandardModuleEndpoints(router, {
    appKey: 'module-a',
    appName: 'Module A',
    getContext: () => ({ slug: 'tenant-a' }),
    getDb: () => activeDb,
    defaults: { mode: 'standard' },
    allowedKeys: ['mode', 'locale'],
    requireAuth: (req, _res, next) => {
      req.user = { role: 'admin', activeDuty: 'admin' };
      next();
    },
    requirePermission: (_req, _res, next) => next(),
  });
  const app = express();
  app.use(express.json());
  app.use('/module-a', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/module-a`;
  try {
    let res = await fetch(`${base}/api/v1/config`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'must-not-persist' }),
    });
    assert.equal(res.status, 400);
    let body = await res.json();
    assert.equal(body.code, 'CONFIG_SECRET_FORBIDDEN');
    assert.equal(dbA1.prepare("SELECT COUNT(*) AS c FROM app_config WHERE key = 'password'").get().c, 0);

    res = await fetch(`${base}/api/v1/config`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'strict', locale: 'en-AU' }),
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.config.mode, 'strict');
    assert.equal(body.systemSlug, 'tenant-a');

    dbA1.prepare('INSERT INTO app_config (key, value_json) VALUES (?, ?)').run('apiKey', JSON.stringify('raw-secret'));
    res = await fetch(`${base}/api/v1/config`);
    body = await res.json();
    assert.equal(body.config.apiKey, '[REDACTED]');
    assert.equal(JSON.stringify(body).includes('raw-secret'), false);

    // Different module/tenant database handle sees none of module A's settings.
    activeDb = dbA2;
    res = await fetch(`${base}/api/v1/config`);
    body = await res.json();
    assert.equal(body.config.mode, 'standard');
    assert.equal(Object.hasOwn(body.config, 'locale'), false);
    activeDb = dbB;
    saveLocalConfig(dbB, { mode: 'module-b-only' }, { allowedKeys: ['mode'] });
    res = await fetch(`${base}/api/v1/config`);
    body = await res.json();
    assert.equal(body.config.mode, 'module-b-only');
    assert.notEqual(body.config.mode, 'strict');
    assert.equal(Object.hasOwn(body.config, 'locale'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    dbA1.close();
    dbA2.close();
    dbB.close();
  }
});
