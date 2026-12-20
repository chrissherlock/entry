import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MODULE_MANIFESTS } from '../../../src/models/shared/compatibility.js';

test('Issue #98: MODULE_MANIFESTS includes all Layer 2-4 modules and OpenAPI v1.json documents /ledger-events', () => {
  for (const mod of ['treasury', 'payables', 'tax', 'assets', 'projects', 'investments']) {
    assert.ok(MODULE_MANIFESTS[mod], `MODULE_MANIFESTS should define ${mod}`);
    assert.equal(MODULE_MANIFESTS[mod].moduleType, mod);
  }
  const spec = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'docs/openapi/v1.json'), 'utf8')
  );
  assert.ok(spec.paths['/ledger-events']?.post?.parameters?.some((p) => p.name === 'Idempotency-Key'));
  assert.ok(spec.paths['/ledger-events/types']?.get);
});
