import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSecurityHeadersMiddleware } from '../../../src/middleware/security-headers.js';

test('#12 CSP Hardening: security headers enforce strict script-src, object-src, frame-ancestors, and api-client has zero inline .style. assignments', () => {
  const middleware = createSecurityHeadersMiddleware();
  const headers = new Map();
  const res = {
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
    },
  };
  let calledNext = false;
  middleware({ secure: true }, res, () => {
    calledNext = true;
  });

  assert.equal(calledNext, true);
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.ok(headers.get('strict-transport-security')?.includes('max-age=31536000'));

  const csp = headers.get('content-security-policy');
  assert.ok(csp, 'Content-Security-Policy header must be set');
  assert.ok(csp.includes("script-src 'self'"), 'script-src must be locked to self');
  assert.equal(/script-src[^;]*unsafe-inline/i.test(csp), false, 'script-src must never allow unsafe-inline');
  assert.equal(/script-src[^;]*unsafe-eval/i.test(csp), false, 'script-src must never allow unsafe-eval');
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-ancestors 'self'"));
  assert.ok(csp.includes("base-uri 'self'"));
  assert.ok(csp.includes("form-action 'self'"));

  // Verify api-client.js no longer uses inline .style. assignments
  const apiClientSrc = fs.readFileSync(new URL('../../../public/api-client.js', import.meta.url), 'utf8');
  assert.equal(/\.style\./.test(apiClientSrc), false);
});
