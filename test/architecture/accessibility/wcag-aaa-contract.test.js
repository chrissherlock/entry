import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Static accessibility design-token and markup contracts: configured 7:1 contrast target, focus/target hooks, skip links, breadcrumbs, and keyboard separator semantics', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'public', 'styles.css'), 'utf8');

  const extractVars = (blockRegex) => {
    const match = css.match(blockRegex);
    assert.ok(match, `Expected CSS block matching ${blockRegex}`);
    const vars = {};
    for (const m of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
      vars[m[1]] = m[2];
    }
    return vars;
  };

  const lum = (hex) => {
    const [r, g, b] = hex
      .replace('#', '')
      .match(/../g)
      .map((x) => {
        const c = parseInt(x, 16) / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const contrast = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };

  const light = extractVars(/:root\s*\{([^}]+)\}/);
  const dark = extractVars(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/);

  for (const [modeName, v] of [
    ['Light', light],
    ['Dark', dark],
  ]) {
    const pairs = [
      ['text on surface', v['--text'], v['--surface']],
      ['text on bg', v['--text'], v['--bg']],
      ['muted on surface', v['--muted'], v['--surface']],
      ['muted on bg', v['--muted'], v['--bg']],
      ['primary on surface', v['--primary'], v['--surface']],
      ['primary-text on primary', v['--primary-text'], v['--primary']],
      ['primary-text on primary-hover', v['--primary-text'], v['--primary-hover']],
      ['ok-text on ok-bg', v['--ok-text'], v['--ok-bg']],
      ['err-text on err-bg', v['--err-text'], v['--err-bg']],
    ];
    for (const [label, fg, bg] of pairs) {
      assert.ok(fg && bg, `${modeName} missing token for ${label}`);
      const ratio = contrast(fg, bg);
      assert.ok(
        ratio >= 7.0,
        `${modeName} ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)}:1 is below the configured 7.0:1 design-token contrast target`
      );
    }
  }

  // Static CSS hook presence for focus visibility, target sizing, reduced motion and forced-colors support.
  assert.match(css, /scroll-padding-top:\s*96px/);
  assert.match(css, /outline:\s*3px solid var\(--focus-ring\)/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);

  // Static markup contracts for landmarks, skip links, breadcrumbs and keyboard split-resizer semantics.
  const pages = [
    { file: 'index.html', needsBreadcrumb: false },
    { file: 'settings.html', needsBreadcrumb: true },
    { file: 'systems.html', needsBreadcrumb: true },
    { file: 'new-system.html', needsBreadcrumb: true },
    { file: 'tutorial-shell.html', needsBreadcrumb: false },
  ];
  for (const p of pages) {
    const html = fs.readFileSync(path.join(process.cwd(), 'public', p.file), 'utf8');
    assert.match(html, /<html[^>]+lang="en"/i, `${p.file} missing lang="en"`);
    assert.match(html, /href="#main-content"[^>]*class="skip-link"/, `${p.file} missing skip-link`);
    assert.match(html, /<main[^>]+id="main-content"[^>]+tabindex="-1"/, `${p.file} missing main-content landmark`);
    if (p.needsBreadcrumb) {
      assert.match(html, /aria-label="Breadcrumb"/, `${p.file} missing WCAG 2.4.8 breadcrumb`);
    }
  }

  const tutHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'tutorial-shell.html'), 'utf8');
  assert.match(tutHtml, /id="split-resizer"[\s\S]*role="separator"[\s\S]*tabindex="0"/);

  // JavaScript programmatic smooth scrolling must honour prefers-reduced-motion: reduce.
  for (const scriptFile of ['systems.js', 'a11y.js']) {
    const js = fs.readFileSync(path.join(process.cwd(), 'public', scriptFile), 'utf8');
    assert.match(
      js,
      /prefers-reduced-motion:\s*reduce/,
      `public/${scriptFile} must check prefers-reduced-motion before smooth scrolling`
    );
  }
});
