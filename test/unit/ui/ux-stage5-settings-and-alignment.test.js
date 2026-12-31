import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('UX Stage 5.1: Onboarding, utility surfaces, and Catalog console load shared v2.0 Daintree tokens', () => {
  const pages = [
    'public/onboarding.html',
    'public/new-system.html',
    'public/tutorials.html',
    'public/tutorial-shell.html',
    'public/settings.html',
    'public/systems.html',
  ];
  for (const rel of pages) {
    const html = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.match(html, /\/erp-shared\/tokens\.css/, `${rel} must load /erp-shared/tokens.css`);
    assert.match(html, /\/erp-shared\/components\.css/, `${rel} must load /erp-shared/components.css`);
  }
});

test('UX Stage 5.2: Tenant Settings /v2/#settings implements 5-tab split with embedded DAG Explorer and zero Catalog Admin bleed', () => {
  const settingsJs = fs.readFileSync(
    path.join(rootDir, 'apps/shell/public/v2/workbenches/settings-workbench.js'),
    'utf8'
  );
  assert.match(settingsJs, /My Preferences/);
  assert.match(settingsJs, /Organisation/);
  assert.match(settingsJs, /People & Access/);
  assert.match(settingsJs, /Accounting Configuration/);
  assert.match(settingsJs, /Tenant Diagnostics/);
  const effectiveAccessJs = fs.readFileSync(
    path.join(rootDir, 'packages/shared-ui/v2-effective-access.js'),
    'utf8'
  );
  assert.match(settingsJs, /renderV2EffectiveAccess/);
  assert.match(effectiveAccessJs, /renderPermissionDagExplorer/);
  assert.doesNotMatch(settingsJs, /onclick=/i);
  assert.doesNotMatch(settingsJs, /\/api\/v1\/catalog\//);
});

test('Settings Per-Module Roles UI warns and disables operational controls for Admin-Duty-only accounts', () => {
  const settingsHtml = fs.readFileSync(path.join(rootDir, 'public/settings.html'), 'utf8');
  const settingsClientJs = fs.readFileSync(path.join(rootDir, 'public/settings.js'), 'utf8');
  assert.match(settingsHtml, /id="blade-roles-admin-only-banner"/);
  assert.match(settingsHtml, /id="blade-roles-goto-profile-btn"/);
  assert.match(settingsClientJs, /const isAdminOnly = targetUser\.hasOperationalDuty === false;/);
  assert.match(settingsClientJs, /blade-roles-admin-only-banner/);
  assert.match(settingsClientJs, /ROLE_CATEGORY_ORDER\.filter\(\(\{ key \}\) => key !== 'administration'\)/);
  assert.match(settingsClientJs, /None \(Admin-Duty Only\)/);
  assert.match(settingsHtml, /id="users-command-bar"/);
  assert.match(settingsHtml, /id="users-cmd-view"/);
  assert.match(settingsHtml, /id="users-cmd-roles"/);
  assert.match(settingsClientJs, /data-select-user/);
  assert.match(settingsHtml, /id="my-ui-version-card"/);
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public/index.html'), 'utf8');
  assert.match(indexHtml, /id="books-try-v2-toggle"/);
});
