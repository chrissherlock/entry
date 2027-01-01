import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isNonProductionEnvironment, updatePreAuthEnvStrip } from '../../../packages/shared-ui/auth-shell.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function hslToRgb(h, s, l) {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

function relativeLuminance([r, g, b]) {
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(hslA, hslB) {
  const l1 = relativeLuminance(hslToRgb(...hslA));
  const l2 = relativeLuminance(hslToRgb(...hslB));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('UX Stage 3.1: tokens.css enforces zero #000000, zero em font-size, Light & Dark HSL scales, and prefers-reduced-motion', () => {
  const css = fs.readFileSync(path.join(ROOT, 'packages', 'shared-ui', 'tokens.css'), 'utf8');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripped, /#000000\b/i, 'tokens.css must never use pure black #000000');
  assert.doesNotMatch(stripped, /font-size\s*:\s*[\d.]+em\b/i, 'tokens.css must never use em for font-size');
  assert.match(css, /--space-4:\s*4px/);
  assert.match(css, /--space-768:\s*768px/);
  assert.match(css, /--target-min:\s*44px/);
  assert.match(css, /\[data-theme="dark"\]/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  // Verify >= 7:1 AAA contrast on Light & Dark primary text, env strip, and all 5 status pills
  const pairs = [
    ['Light primary text/surface', [222, 47, 11], [0, 0, 100]],
    ['Light primary text/canvas', [222, 47, 11], [214, 32, 97]],
    ['Light env strip', [24, 88, 18], [42, 95, 91]],
    ['Light pill draft', [222, 47, 11], [214, 28, 92]],
    ['Light pill awaiting', [24, 88, 18], [42, 95, 91]],
    ['Light pill delayed', [220, 76, 24], [214, 90, 95]],
    ['Light pill posted', [148, 72, 18], [145, 65, 94]],
    ['Light pill failed', [0, 78, 24], [0, 86, 95]],
    ['Dark primary text/surface', [210, 40, 96], [222, 36, 13]],
    ['Dark primary text/canvas', [210, 40, 96], [222, 42, 8]],
    ['Dark env strip', [44, 96, 86], [28, 66, 18]],
    ['Dark pill draft', [210, 40, 96], [220, 26, 22]],
    ['Dark pill awaiting', [44, 96, 84], [28, 62, 18]],
    ['Dark pill delayed', [214, 96, 88], [220, 56, 20]],
    ['Dark pill posted', [144, 82, 84], [148, 52, 16]],
    ['Dark pill failed', [0, 92, 88], [0, 56, 20]],
    // User Colour Palettes (Light & Dark AAA >= 7:1)
    ['Daintree Light text/canvas', [164, 46, 11], [152, 26, 96]],
    ['Daintree Light accent btn', [0, 0, 100], [158, 72, 22]],
    ['Daintree Dark text/surface', [148, 32, 95], [162, 30, 13]],
    ['Daintree Dark accent btn', [164, 46, 11], [152, 68, 64]],
    ['Uluru Light text/canvas', [24, 42, 12], [36, 38, 95]],
    ['Uluru Light accent btn', [0, 0, 100], [16, 74, 30]],
    ['Uluru Dark text/surface', [36, 36, 95], [24, 26, 14]],
    ['Uluru Dark accent btn', [24, 42, 11], [24, 88, 68]],
    ['Coral Light text/canvas', [200, 48, 11], [192, 34, 96]],
    ['Coral Light accent btn', [0, 0, 100], [194, 80, 24]],
    ['Coral Dark text/surface', [190, 38, 96], [200, 36, 13]],
    ['Coral Dark accent btn', [200, 48, 11], [188, 80, 64]],
    ['Jacaranda Light text/canvas', [268, 44, 12], [268, 30, 96]],
    ['Jacaranda Light accent btn', [0, 0, 100], [268, 66, 32]],
    ['Jacaranda Dark text/surface', [268, 36, 96], [268, 30, 14]],
    ['Jacaranda Dark accent btn', [268, 46, 11], [266, 90, 79]],
    ['High Contrast Light text/canvas', [222, 60, 8], [0, 0, 98]],
    ['High Contrast Light accent btn', [0, 0, 100], [228, 92, 24]],
    ['High Contrast Dark text/surface', [0, 0, 99], [222, 42, 10]],
    ['High Contrast Dark accent btn', [222, 60, 8], [52, 96, 68]],
    ['Warm Linen Light text/canvas', [84, 34, 12], [44, 36, 95]],
    ['Warm Linen Light accent btn', [0, 0, 100], [88, 46, 24]],
    ['Midnight Harbour Dark text/surface', [44, 38, 96], [226, 40, 12]],
    ['Midnight Harbour Dark accent btn', [226, 52, 10], [42, 96, 68]],
  ];
  for (const [label, fg, bg] of pairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 7.0, `${label} contrast ratio ${ratio.toFixed(2)}:1 must be >= 7.0:1 (AAA)`);
  }
});

test('UX Stage 3.2: components.css enforces 400-440px Auth Shell card and >= 44px password toggle target', () => {
  const css = fs.readFileSync(path.join(ROOT, 'packages', 'shared-ui', 'components.css'), 'utf8');
  const cardMatch = css.match(/\.entry-auth-card\s*\{[^}]*max-width:\s*(\d+)px/);
  assert.ok(cardMatch, '.entry-auth-card must set an explicit pixel max-width');
  const maxWidth = Number(cardMatch[1]);
  assert.ok(maxWidth >= 400 && maxWidth <= 440, `Auth card max-width (${maxWidth}px) must be between 400 and 440px`);
  assert.match(css, /\.entry-password-toggle\s*\{[^}]*min-height:\s*var\(--target-min\)/);
  assert.match(css, /\.entry-status-pill--posted/);
});

test('UX Stage 3.2: auth-shell.js detects non-PROD environments and updates pre-auth amber warning strip', () => {
  assert.equal(isNonProductionEnvironment('dev'), true);
  assert.equal(isNonProductionEnvironment('testing'), true);
  assert.equal(isNonProductionEnvironment('prod'), false);
  assert.equal(isNonProductionEnvironment('production'), false);

  const mockStrip = { hidden: true, textContent: '' };
  updatePreAuthEnvStrip(mockStrip, 'development');
  assert.equal(mockStrip.hidden, false);
  assert.match(mockStrip.textContent, /DEVELOPMENT ENVIRONMENT/);
  assert.match(mockStrip.textContent, /Do not enter production credentials/);

  updatePreAuthEnvStrip(mockStrip, 'test', 'Acme (TEST)');
  assert.equal(mockStrip.hidden, false);
  assert.match(mockStrip.textContent, /TEST SYSTEM/);
  assert.match(mockStrip.textContent, /Do not enter production credentials/);

  updatePreAuthEnvStrip(mockStrip, 'prod', 'Acme (PROD)');
  assert.equal(mockStrip.hidden, true);
  assert.equal(mockStrip.textContent, '');
});

test('UX Stage 3.2: public/index.html and public/systems.html load shared tokens, components, and CSP-safe auth-shell.js', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const systemsHtml = fs.readFileSync(path.join(ROOT, 'public', 'systems.html'), 'utf8');

  for (const [name, html] of [['public/index.html', indexHtml], ['public/systems.html', systemsHtml]]) {
    assert.match(html, /href="\/erp-shared\/tokens\.css"/, `${name} must load /erp-shared/tokens.css`);
    assert.match(html, /href="\/erp-shared\/components\.css"/, `${name} must load /erp-shared/components.css`);
    assert.match(html, /type="module"\s+src="\/erp-shared\/auth-shell\.js"/, `${name} must load /erp-shared/auth-shell.js as ES module`);
  }
  assert.match(indexHtml, /id="auth-env-strip"/);
  assert.match(indexHtml, /id="auth-session-expired"/);
  assert.doesNotMatch(indexHtml, /id="auth-mode-tabs"/);
  assert.doesNotMatch(indexHtml, /data-auth-mode="catalog"/);
  assert.doesNotMatch(indexHtml, /Catalog Admin/);
  assert.match(indexHtml, /class="auth-card entry-auth-card"/);
  assert.match(indexHtml, /src="\/erp-shared\/entry-logo\.svg"/);
  assert.match(systemsHtml, /class="card entry-auth-card"/);
  assert.match(systemsHtml, /src="\/erp-shared\/entry-logo\.svg"/);
  assert.equal(fs.existsSync(path.join(ROOT, 'packages', 'shared-ui', 'entry-logo.svg')), true);

  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(appJs, /e\.g\.\s*matthew,\s*admin/i, 'Auth username placeholder must not suggest generic admin');
});
