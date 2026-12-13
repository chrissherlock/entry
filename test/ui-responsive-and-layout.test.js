import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('#32: Topbar CSS uses container queries, wrapping flex controls, and hides secondary timezone pill at narrow widths', () => {
  const css = fs.readFileSync(path.join(rootDir, 'public', 'styles.css'), 'utf8');

  const topbarBlock = css.match(/\.topbar \{[\s\S]*?\}/);
  assert.ok(topbarBlock, '.topbar rule should exist');
  assert.match(topbarBlock[0], /container-type:\s*inline-size/);
  assert.match(topbarBlock[0], /overflow-x:\s*clip/);

  const topbarControls = css.match(/\.topbar-controls \{[\s\S]*?\}/);
  assert.ok(topbarControls, '.topbar-controls rule should exist');
  assert.match(topbarControls[0], /flex-wrap:\s*wrap/);
  assert.doesNotMatch(topbarControls[0], /flex-shrink:\s*0/);

  const userMenu = css.match(/\.user-menu \{[\s\S]*?\}/);
  assert.ok(userMenu, '.user-menu rule should exist');
  assert.match(userMenu[0], /flex-wrap:\s*wrap/);
  assert.doesNotMatch(userMenu[0], /flex-wrap:\s*nowrap/);

  assert.match(css, /@container topbar \(max-width: 1220px\)/);
  assert.match(css, /@media \(max-width: 1220px\)/);
  assert.match(css, /\.user-profile-link \.tz-pill \{\s*display:\s*none;/);
});
