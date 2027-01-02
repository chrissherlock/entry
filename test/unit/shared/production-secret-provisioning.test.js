import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  assertCrossModuleKeyDomainSeparation,
  assertProductionSecretProvisioning,
  signCrossModuleEnvelope,
} from '../../../packages/shared-config/index.js';
import { resolveIdentitySigningSecret } from '../../../packages/shared-identity/index.js';

const IDENTITY_SECRET = crypto.randomBytes(32).toString('hex');
const DISPATCH_SECRET = crypto.randomBytes(32).toString('hex');

test('#1132 AC-03.2: production provisioning fails closed on missing, weak, source-known or shared secrets', () => {
  const deterministicFallback = crypto.createHash('sha256').update('entry-erp-local-identity-secret').digest('hex');
  assert.deepEqual(
    assertProductionSecretProvisioning({
      nodeEnv: 'production', identitySecret: IDENTITY_SECRET, dispatchSecret: DISPATCH_SECRET,
    }),
    { ok: true, mode: 'production', separated: true }
  );
  assert.deepEqual(
    assertProductionSecretProvisioning({ nodeEnv: 'development', identitySecret: '', dispatchSecret: '' }),
    { ok: true, mode: 'non-production', separated: false }
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: '', dispatchSecret: DISPATCH_SECRET }),
    /ENTRY_IDENTITY_SECRET is required in production/
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: IDENTITY_SECRET, dispatchSecret: '' }),
    /ENTRY_INTERNAL_DISPATCH_SECRET is required in production/
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: 'short-secret', dispatchSecret: DISPATCH_SECRET }),
    /ENTRY_IDENTITY_SECRET must use high-entropy/
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: deterministicFallback, dispatchSecret: DISPATCH_SECRET }),
    /weak or source-known fallback is forbidden/
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: IDENTITY_SECRET, dispatchSecret: 'entry-erp-local-identity-secret' }),
    /high-entropy provisioned material/
  );
  assert.throws(
    () => assertProductionSecretProvisioning({ nodeEnv: 'production', identitySecret: IDENTITY_SECRET, dispatchSecret: IDENTITY_SECRET }),
    /distinct key material/
  );

  assert.throws(
    () => resolveIdentitySigningSecret({ signingSecret: deterministicFallback, nodeEnv: 'production' }),
    /weak or source-known fallback is forbidden/
  );
  assert.throws(
    () => resolveIdentitySigningSecret({ signingSecret: 'too-short', nodeEnv: 'production' }),
    /ENTRY_IDENTITY_SECRET must use high-entropy/
  );
  assert.equal(resolveIdentitySigningSecret({ signingSecret: IDENTITY_SECRET, nodeEnv: 'production' }), IDENTITY_SECRET);
  assert.equal(resolveIdentitySigningSecret({ nodeEnv: 'test' }).length, 64);

  assert.throws(
    () => signCrossModuleEnvelope({
      producerModule: 'entry.projects',
      recipientModule: 'entry.books',
      capability: 'books:test',
      idempotencyKey: 'secret-gate-test',
      secret: 'short-secret',
      nodeEnv: 'production',
    }),
    /ENTRY_INTERNAL_DISPATCH_SECRET must use distinct high-entropy provisioned material/
  );
  assert.doesNotThrow(() => assertCrossModuleKeyDomainSeparation({
    identitySecret: IDENTITY_SECRET,
    dispatchSecret: DISPATCH_SECRET,
    nodeEnv: 'production',
  }));
});

test('#1132 AC-03.2: standard production bootstrap exits before Catalog open when required secrets are absent', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1132-startup-'));
  const dataDir = path.join(parent, 'data-not-created');
  try {
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      DATA_DIR: dataDir,
      PORT: '0',
      HOST: '127.0.0.1',
    };
    delete env.ENTRY_IDENTITY_SECRET;
    delete env.ENTRY_INTERNAL_DISPATCH_SECRET;
    const result = spawnSync(process.execPath, ['src/index.js'], {
      cwd: process.cwd(),
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.status, 1, `expected fail-closed startup, stderr=${result.stderr}`);
    assert.match(result.stderr, /Unsafe production secret provisioning/);
    assert.match(result.stderr, /ENTRY_IDENTITY_SECRET is required in production/);
    assert.equal(fs.existsSync(dataDir), false, 'bootstrap must fail before opening/creating Catalog data');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
