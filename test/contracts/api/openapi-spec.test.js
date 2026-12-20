import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPEC_PATH = path.resolve(__dirname, '..', '..', '..', 'docs', 'openapi', 'v1.json');

test('OpenAPI v1.json declares a valid OpenAPI 3.1 document, required schemas, security scheme and route definitions', async () => {
  const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.info?.title && spec.info?.version);
  assert.ok(spec.components?.securitySchemes?.bearerServiceToken);
  assert.ok(spec.components?.schemas?.ErrorEnvelope);
  assert.ok(spec.components?.schemas?.AccountingCommandRequest);
  assert.ok(spec.paths['/meta']?.get);
  assert.ok(spec.paths['/openapi.json']?.get);
  assert.ok(spec.paths['/accounting/commands']?.post);
  assert.ok(spec.paths['/accounts']?.get);
  assert.ok(spec.paths['/reports/trial-balance']?.get);
});
