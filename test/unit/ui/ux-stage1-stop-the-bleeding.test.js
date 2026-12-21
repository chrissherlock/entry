import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('UX Stage 1: erp-shell renders app.displayName || app.name and gates diagnostic-only controls to Admin Duty', () => {
  const shellSrc = fs.readFileSync(path.join(ROOT, 'packages', 'shared-ui', 'erp-shell.js'), 'utf8');
  assert.match(shellSrc, /const appLabel = app\.displayName \|\| app\.name;/);
  assert.match(shellSrc, /Configure \$\{appLabel\}/);
  assert.match(shellSrc, /escapeHtml\(appLabel\)/);
  assert.match(shellSrc, /querySelectorAll\('\[data-admin-diagnostics-only\]'\)/);
  assert.match(shellSrc, /node\.hidden = !isAdminDuty;/);
});

test('UX Stage 1: Fixed Assets disposal requires explicit user-entered proceeds (no hardcoded proceedsCents: 0)', () => {
  const assetsJs = fs.readFileSync(path.join(ROOT, 'apps', 'assets', 'public', 'assets-app.js'), 'utf8');
  const assetsHtml = fs.readFileSync(path.join(ROOT, 'apps', 'assets', 'public', 'index.html'), 'utf8');

  assert.doesNotMatch(assetsJs, /\{\s*proceedsCents\s*:\s*0\s*\}/, 'Disposal must never hardcode proceedsCents: 0');
  assert.match(assetsHtml, /id="fa-dispose-dialog"/);
  assert.match(assetsHtml, /id="fa-dispose-proceeds"[^>]*required/);
  assert.doesNotMatch(assetsHtml, /id="fa-dispose-proceeds"[^>]*value=/, 'Disposal proceeds must not be pre-filled');
  assert.match(assetsJs, /const proceedsCents = Math\.round\(parsed \* 100\);/);
});

test('UX Stage 1: Satellite operational workbenches hide raw outbox sync buttons behind data-admin-diagnostics-only', () => {
  const pages = [
    ['apps/assets/public/index.html', 'fa-dispatch-btn'],
    ['apps/payables/public/index.html', 'ap-dispatch-btn'],
    ['apps/projects/public/index.html', 'prj-dispatch-btn'],
    ['apps/investments/public/index.html', 'btn-dispatch'],
  ];
  for (const [relPath, btnId] of pages) {
    const html = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const match = html.match(new RegExp(`<button[^>]*id="${btnId}"[^>]*>`));
    assert.ok(match, `${relPath} must contain button #${btnId}`);
    assert.match(match[0], /data-admin-diagnostics-only/, `${relPath} #${btnId} must carry data-admin-diagnostics-only`);
    assert.match(match[0], /\bhidden\b/, `${relPath} #${btnId} must be hidden by default`);
  }
});
