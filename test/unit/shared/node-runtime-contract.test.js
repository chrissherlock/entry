import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import {
  MIN_NODE_VERSION,
  SUPPORTED_NODE_RANGE,
  assertSupportedNodeRuntime,
  compareSemver,
} from '../../../src/utils/node-runtime-contract.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('#689/#690: current Node.js runtime and real node:sqlite satisfy the runtime contract', () => {
  const result = assertSupportedNodeRuntime({
    version: process.versions.node,
    sqliteModule: sqlite,
  });
  assert.equal(result.ok, true);
  assert.equal(result.minimum, MIN_NODE_VERSION);
  assert.equal(result.range, SUPPORTED_NODE_RANGE);
});

test('#689/#690: rejects runtimes older than 22.16.0 or missing node:sqlite.backup()', () => {
  assert.throws(
    () => assertSupportedNodeRuntime({ version: '22.15.9', sqliteModule: { DatabaseSync() {}, backup() {} } }),
    /Unsupported Node\.js runtime v22\.15\.9/i,
  );
  assert.throws(
    () => assertSupportedNodeRuntime({ version: '20.18.1', sqliteModule: { DatabaseSync() {}, backup() {} } }),
    /Unsupported Node\.js runtime v20\.18\.1/i,
  );
  assert.throws(
    () => assertSupportedNodeRuntime({ version: '22.16.0', sqliteModule: { DatabaseSync() {} } }),
    /does not provide required node:sqlite DatabaseSync and backup\(\) APIs/i,
  );
  assert.equal(
    assertSupportedNodeRuntime({ version: '22.16.0', sqliteModule: { DatabaseSync() {}, backup() {} } }).ok,
    true,
  );
});

test('#689/#691: package.json engines.node and .nvmrc agree with SUPPORTED_NODE_RANGE', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines?.node, SUPPORTED_NODE_RANGE);

  const nvmrc = fs.readFileSync(path.join(ROOT, '.nvmrc'), 'utf8').trim();
  assert.ok(
    compareSemver(nvmrc, MIN_NODE_VERSION) >= 0,
    `.nvmrc (${nvmrc}) must satisfy minimum supported Node.js ${MIN_NODE_VERSION}`,
  );
});
