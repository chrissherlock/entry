/**
 * Regression test for GitHub Issue #39:
 * Verify all tutorial spotlight selectors for Transactions -> Record Transaction
 * match real elements in public/index.html (no stale [data-mode] or #custom-form).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Issue #39: All tutorial Record Transaction spotlight selectors exist in public/index.html', () => {
  const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  assert.ok(indexHtml.includes('data-tx-mode="custom"'), 'index.html must define data-tx-mode="custom"');
  assert.ok(indexHtml.includes('id="custom-tx-form"'), 'index.html must define id="custom-tx-form"');

  for (const file of ['tutorials/mazo-resells-y1.tutorial', 'tutorials/personal-finances-y1.tutorial']) {
    const src = fs.readFileSync(path.resolve(file), 'utf8');
    assert.ok(!src.includes('[data-mode='), `${file} must not contain stale [data-mode=...] selectors`);
    assert.ok(!/#custom-form\b/.test(src), `${file} must not contain stale #custom-form selectors`);
  }
  const mazoSrc = fs.readFileSync(path.resolve('tutorials/mazo-resells-y1.tutorial'), 'utf8');
  assert.ok(mazoSrc.includes('[data-tx-mode=\\"custom\\"]'), 'mazo tutorial must use [data-tx-mode="custom"]');
  assert.ok(mazoSrc.includes('#custom-tx-form button[type=\\"submit\\"]'), 'mazo tutorial must use #custom-tx-form');

  const a11ySrc = fs.readFileSync(path.resolve('public/a11y.js'), 'utf8');
  assert.ok(a11ySrc.includes('normalizeLegacySelector'), 'a11y.js must normalize legacy tutorial selectors');
});
