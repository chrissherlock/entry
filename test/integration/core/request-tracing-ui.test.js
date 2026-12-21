import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('request tracing diagnostics UI exposes filters, trace timeline, and protected API integration', () => {
  const html = fs.readFileSync(path.join(root, 'public/request-traces.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/request-traces.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  const settings = fs.readFileSync(path.join(root, 'public/settings.html'), 'utf8');

  for (const id of ['requestId', 'traceId', 'ledgerId', 'module', 'traces', 'detail', 'refresh']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing diagnostics UI control: ' + id);
  }
  assert.ok(html.includes('request-traces.js'));
  assert.ok(js.includes('/api/v1/erp/diagnostics/traces?'));
  assert.ok(js.includes('/api/v1/erp/diagnostics/traces/'));
  assert.ok(js.includes('credentials: "same-origin"'));
  assert.ok(js.includes('audit.view permission or Admin Duty'));
  assert.ok(app.includes("app.get('/diagnostics/traces'"));
  assert.ok(settings.includes('href="/diagnostics/traces"'));
});
