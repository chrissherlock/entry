import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTrustedServiceUrl, resolveTrustedErpBooksBaseUrl, UntrustedServiceUrlError } from '../../../packages/shared-config/index.js';

test('assertTrustedServiceUrl rejects SSRF vectors and embedded credentials', () => {
  assert.throws(
    () => assertTrustedServiceUrl('http://169.254.169.254/latest/meta-data', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('http://evil.example.com', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('file:///etc/passwd', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('http://user:pass@127.0.0.1:3000', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.equal(
    assertTrustedServiceUrl('http://127.0.0.1:3000/ignored/path', { allowLoopback: true }),
    'http://127.0.0.1:3000'
  );
});

test('resolveTrustedErpBooksBaseUrl ignores Host header and rejects untrusted client erpBooksBaseUrl', () => {
  const fakeReq = {
    socket: { localPort: 4123 },
    headers: { host: 'evil.example.com:80' },
    body: {},
  };
  assert.equal(resolveTrustedErpBooksBaseUrl(fakeReq), 'http://127.0.0.1:4123');

  // Matching self origin is permitted
  assert.equal(
    resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://127.0.0.1:4123' } }),
    'http://127.0.0.1:4123'
  );

  // Arbitrary external or cloud metadata URL is rejected
  assert.throws(
    () => resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://169.254.169.254' } }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://127.0.0.1:9999' } }),
    UntrustedServiceUrlError
  );
});
