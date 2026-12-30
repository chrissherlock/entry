import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('#1209 AC-02.1: v2-roles-manager.js is CSP-safe, has zero inline handlers, and is mounted in settings-workbench.js', () => {
  const rolesMgrPath = path.join(REPO_ROOT, 'packages/shared-ui/v2-roles-manager.js');
  const settingsPath = path.join(REPO_ROOT, 'apps/shell/public/v2/workbenches/settings-workbench.js');

  const rolesMgrSrc = fs.readFileSync(rolesMgrPath, 'utf8');
  const settingsSrc = fs.readFileSync(settingsPath, 'utf8');

  assert.match(rolesMgrSrc, /export async function renderV2RolesManager/);
  assert.match(rolesMgrSrc, /\/api\/v1\/erp\/roles/);
  assert.match(rolesMgrSrc, /computeClientClosure/);
  assert.match(rolesMgrSrc, /computeClientSodConflicts/);
  assert.match(rolesMgrSrc, /data-grant-prereq/);
  assert.match(rolesMgrSrc, /data-row-sod-conflict/);
  assert.match(rolesMgrSrc, /data-subrole-select/);
  assert.match(rolesMgrSrc, /v2-role-show-sod/);
  assert.match(rolesMgrSrc, /buildResourceSubroles/);
  assert.match(rolesMgrSrc, /data-access-tier-toggle/);
  assert.match(rolesMgrSrc, /data-field-scope-toggle/);
  assert.equal(/\bon(?:click|change|input|submit)=/i.test(rolesMgrSrc), false, 'Zero inline event handlers allowed');

  assert.match(settingsSrc, /import \{ renderV2RolesManager \} from '\/erp-shared\/v2-roles-manager\.js'/);
  assert.match(settingsSrc, /data-people-subtab="roles"/);
  assert.match(settingsSrc, /v2-settings-roles-mount/);
});
