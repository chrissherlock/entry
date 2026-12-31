import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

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

test('#52: Novated Lease Vehicles & Residual Progress uses a responsive table with progressbar and Unset fallback', () => {
  const html = fs.readFileSync(path.join(rootDir, 'apps', 'leases', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="lease-fleet-list" class="table-wrap"/);
  assert.doesNotMatch(html, /id="lease-fleet-list" class="summary-grid"/);

  const js = fs.readFileSync(path.join(rootDir, 'apps', 'leases', 'public', 'leases-app.js'), 'utf8');
  assert.match(js, /aria-label="Vehicles and Residual Progress"/);
  assert.match(js, /<th>Residual &amp; Progress<\/th>/);
  assert.match(js, /role="progressbar"/);
  assert.match(js, /Unset \/ Estimated/);
  assert.match(js, /data-edit-lease="\$\{l\.id\}"/);
});

test('#44: Tutorial step progress uses full-width vertical stepper without 22-char truncation or chevron pills', () => {
  const shell = fs.readFileSync(path.join(rootDir, 'public', 'tutorial-shell.js'), 'utf8');
  assert.doesNotMatch(shell, /s\.title\.length > 22/, 'Month step titles must not be truncated at 22 characters');
  assert.doesNotMatch(shell, /tut-crumb-sep/, 'Floating chevron separators should be removed');
  assert.match(shell, /class="tut-stepper"/);
  assert.match(shell, /aria-current="step"/);

  const css = fs.readFileSync(path.join(rootDir, 'public', 'styles.css'), 'utf8');
  assert.match(css, /\.tut-stepper-item:not\(:last-child\)::before/);
  assert.match(css, /\.tut-stepper-label \{[\s\S]*?white-space:\s*normal/);
});

test('#1204 AC-03.3: v2 shell implements responsive breakpoints, overlay mobile drawer, and live matchMedia/ResizeObserver adaptation', () => {
  const v2Css = fs.readFileSync(path.join(rootDir, 'apps', 'shell', 'public', 'v2', 'v2-shell.css'), 'utf8');
  const v2Js = fs.readFileSync(path.join(rootDir, 'apps', 'shell', 'public', 'v2', 'v2-shell.js'), 'utf8');

  assert.match(v2Css, /@media \(max-width: 1120px\)/);
  assert.match(v2Css, /@media \(max-width: 960px\)/);
  assert.match(v2Css, /@media \(max-width: 520px\)/);
  assert.match(v2Css, /@media \(max-height: 450px\) and \(orientation: landscape\)/);
  assert.match(v2Css, /\.v2-sidebar-backdrop/);
  assert.match(v2Css, /\.v2-body--compact \.v2-sidebar/);
  assert.match(v2Css, /\.v2-table-wrap[\s\S]*?overflow-x:\s*auto/);

  assert.match(v2Js, /window\.matchMedia\('\(max-width: 960px\)'\)/);
  assert.match(v2Js, /ResizeObserver/);
  assert.match(v2Js, /orientationchange/);
  assert.match(v2Js, /v2-sidebar-backdrop/);
  assert.doesNotMatch(v2Js, /onclick=/i);
});
