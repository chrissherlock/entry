import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  createDefaultDeploymentConfig,
  readDeploymentConfig,
  validateDeploymentConfig,
} from '../../scripts/read-deployment-config.mjs';

const schemaPath = fileURLToPath(new URL('../../deploy/entry-deployment.schema.json', import.meta.url));
const examplePath = fileURLToPath(new URL('../../deploy/entry-deployment.example.json', import.meta.url));
const example = JSON.parse(fs.readFileSync(examplePath, 'utf8'));

test('checked-in example validates and matches the versioned JSON schema shape', () => {
  const normalized = validateDeploymentConfig(example);
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.properties.version.const, 1);
  assert.equal(schema.properties.installation.properties.releaseStrategy.const, 'in-place');
  for (const section of ['installation', 'service', 'storage', 'runtime']) {
    assert.equal(schema.properties[section].additionalProperties, false);
    assert.deepEqual([...schema.properties[section].required].sort(), Object.keys(schema.properties[section].properties).sort());
  }
  assert.deepEqual(Object.keys(schema.properties).sort(), ['installation', 'runtime', 'service', 'storage', 'version']);
  assert.deepEqual(Object.keys(normalized.storage).sort(), ['backupDirectory', 'dataDirectory', 'environmentFile']);
  assert.equal(normalized.storage.dataDirectory, '/var/lib/entry');
});

test('default config requires explicit service identity and supplies documented defaults', () => {
  assert.throws(() => createDefaultDeploymentConfig(), /service user and group/);
  const config = createDefaultDeploymentConfig({ serviceUser: 'entrysvc', serviceGroup: 'entry' });
  assert.equal(config.installation.root, '/opt/entry');
  assert.equal(config.installation.releaseStrategy, 'in-place');
  assert.equal(config.storage.dataDirectory, '/var/lib/entry');
  assert.equal(config.storage.environmentFile, '/etc/entry/entry.env');
  assert.equal(config.runtime.port, 3000);
  assert.equal(config.runtime.nodeEnvironment, 'production');
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.storage));
});

test('rejects malformed sections, missing fields and unknown keys', () => {
  for (const candidate of [
    null,
    [],
    { ...example, unexpected: true },
    { ...example, version: 2 },
    { ...example, installation: { ...example.installation, releaseStrategy: 'versioned' } },
    { ...example, installation: { ...example.installation, root: undefined } },
    { ...example, storage: { ...example.storage, surprise: '/tmp' } },
    { ...example, service: { ...example.service, user: 'bad user' } },
    { ...example, service: { ...example.service, group: 'entry\n' } },
    { ...example, runtime: { ...example.runtime, port: 65536 } },
    { ...example, runtime: { ...example.runtime, host: 'bad host' } },
    { ...example, runtime: { ...example.runtime, host: 'a'.repeat(256) } },
    { ...example, runtime: { ...example.runtime, nodeEnvironment: 'staging' } },
  ]) {
    assert.throws(() => validateDeploymentConfig(candidate));
  }
});

test('rejects relative, root and control-character paths', () => {
  for (const value of ['relative/path', '/', '/var/lib/entry\nunsafe', '/var/lib/entry\0unsafe']) {
    const candidate = structuredClone(example);
    candidate.storage.dataDirectory = value;
    assert.throws(() => validateDeploymentConfig(candidate), /absolute path|filesystem root/);
  }
});

test('reader parses and normalizes a valid file', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'entry.json');
  fs.writeFileSync(file, JSON.stringify(example), { mode: 0o640 });
  assert.deepEqual(readDeploymentConfig(file), validateDeploymentConfig(example));
});

test('reader rejects malformed JSON and symlinked config files', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-invalid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const malformed = path.join(directory, 'malformed.json');
  fs.writeFileSync(malformed, '{not json', { mode: 0o640 });
  assert.throws(() => readDeploymentConfig(malformed), /invalid JSON/);

  const target = path.join(directory, 'target.json');
  const link = path.join(directory, 'link.json');
  fs.writeFileSync(target, JSON.stringify(example), { mode: 0o640 });
  fs.symlinkSync(target, link);
  assert.throws(() => readDeploymentConfig(link));
});

test('reader rejects group- or other-writable config files', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-mode-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'entry.json');
  fs.writeFileSync(file, JSON.stringify(example), { mode: 0o666 });
  fs.chmodSync(file, 0o666);
  assert.throws(() => readDeploymentConfig(file), /must not be group- or other-writable/);
});

test('reader can require root ownership for system-wide use', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-owner-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'entry.json');
  fs.writeFileSync(file, JSON.stringify(example), { mode: 0o640 });
  if (process.getuid?.() === 0) {
    assert.doesNotThrow(() => readDeploymentConfig(file, { requireRootOwner: true }));
  } else {
    assert.throws(() => readDeploymentConfig(file, { requireRootOwner: true }), /owned by root/);
  }
});

test('CLI emits normalized JSON and fails closed for unsupported arguments', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-cli-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'entry.json');
  fs.writeFileSync(file, JSON.stringify(example), { mode: 0o640 });
  const script = fileURLToPath(new URL('../../scripts/read-deployment-config.mjs', import.meta.url));
  const good = spawnSync(process.execPath, [script, '--file', file], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), validateDeploymentConfig(example));
  const bad = spawnSync(process.execPath, [script, '--unknown'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
});

test('reader rejects symlinked and writable parent directories', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-parent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const realDirectory = path.join(root, 'real');
  fs.mkdirSync(realDirectory, { mode: 0o700 });
  const file = path.join(realDirectory, 'entry.json');
  fs.writeFileSync(file, JSON.stringify(example), { mode: 0o600 });
  const linkDirectory = path.join(root, 'linked');
  fs.symlinkSync(realDirectory, linkDirectory);
  assert.throws(() => readDeploymentConfig(path.join(linkDirectory, 'entry.json')), /real directory/);

  fs.chmodSync(realDirectory, 0o770);
  assert.throws(() => readDeploymentConfig(file), /group- or other-writable/);
});
