import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const mazoPath = path.join(rootDir, 'tutorials', 'mazo-resells-y1.tutorial');
const shellPath = path.join(rootDir, 'public', 'tutorial-shell.js');

test('#34: Step 0.2 uses Entry.ERP / Entry.Books terminology and has no duplicate concept block', () => {
  const mazo = fs.readFileSync(mazoPath, 'utf8');
  const step02Match = mazo.match(/SETUP 0\.2[\s\S]*?(?=\nSETUP 0\.3)/);
  assert.ok(step02Match, 'SETUP 0.2 block should exist');
  const step02 = step02Match[0];

  assert.doesNotMatch(step02, /bookkeeping system database/i);
  assert.doesNotMatch(step02, /operational bookkeeping/i);
  assert.match(step02, /ERP system/i);
  assert.match(step02, /Entry\.Books/);
  assert.match(step02, /erp\.db/);

  const conceptLines = step02.split('\n').filter((l) => /^\s*concept:/.test(l));
  assert.equal(conceptLines.length, 1, 'SETUP 0.2 should define exactly one concept callout');

  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.doesNotMatch(shell, /New Bookkeeping System Wizard/);
  assert.match(shell, /New ERP System Wizard/);
});

test('#31: Sign Into Mazo Resells step uses Step 0.2b, ERP System tab, 4 sub-steps, Do it for me, and Admin Duty auto-advance', () => {
  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.doesNotMatch(shell, /Step 0\.3 · Sign Into Mazo Resells/);
  assert.doesNotMatch(shell, /Step 0\.3 of 5 · Sign Into Mazo Resells/);
  assert.match(shell, /Step 0\.2b · Sign Into Mazo Resells/);

  const adminSignInBlock = shell.match(/renderInteractiveSubSteps\('signedout-mazo-admin', \[[\s\S]*?\]\)/);
  assert.ok(adminSignInBlock, 'signedout-mazo-admin interactive substeps should exist');
  const subStepCount = (adminSignInBlock[0].match(/targets:\s*\[/g) || []).length;
  assert.equal(subStepCount, 4, 'Sign Into Mazo Resells should have 4 distinct sub-steps');
  assert.match(adminSignInBlock[0], /\*\*ERP System\*\*/);
  assert.doesNotMatch(adminSignInBlock[0], /Bookkeeping System/);
  assert.match(adminSignInBlock[0], /#auth-system/);
  assert.match(adminSignInBlock[0], /#auth-duty-admin-btn/);

  assert.match(shell, /id="tut-auto-signin-admin-btn"/);
  assert.match(shell, /Do it for me/);

  const appJs = fs.readFileSync(path.join(rootDir, 'public', 'app.js'), 'utf8');
  const adminRedirectBlock = appJs.match(/!state\.user\.permissions\.includes\('ledger\.view'\)[\s\S]*?window\.location\.assign\('\/settings'\)/);
  assert.ok(adminRedirectBlock, 'Admin Duty redirect to /settings should exist');
  assert.match(
    adminRedirectBlock[0],
    /ENTRY_AUTH_CHANGED/,
    'Admin Duty sign-in must post ENTRY_AUTH_CHANGED to tutorial parent before redirecting to /settings'
  );
});

test('#35: System Settings step matches Entry.ERP Administration UI, Edit Settings, DMY_TEXT, and Auto-Run button label', () => {
  const mazo = fs.readFileSync(mazoPath, 'utf8');
  const step02Match = mazo.match(/SETUP 0\.2[\s\S]*?(?=\nSETUP 0\.3)/);
  assert.ok(step02Match, 'SETUP 0.2 block should exist');
  const step02 = step02Match[0];

  assert.doesNotMatch(step02, /Settings → System/);
  assert.match(step02, /Entry\.ERP Administration → System Settings/);
  assert.match(step02, /Edit Settings/);
  assert.match(step02, /#sys-toggle-edit-btn/);
  assert.match(step02, /DMY_TEXT/);
  assert.match(step02, /expect setting dateFormat == "DMY_TEXT"/);
  assert.match(step02, /Auto-Run: Auto-Configure Australia Defaults/);

  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.match(shell, /selector: '#sys-toggle-edit-btn', action: 'click'/);
});

test('#36: Step 0.5 uses ERP System sign-in copy, ERP Username or Email, Operator Password, and guides through Entry.ERP App Launcher to Entry.Books', () => {
  const shell = fs.readFileSync(shellPath, 'utf8');
  const matthewSignIn = shell.match(/renderInteractiveSubSteps\('signedout-matthew', \[[\s\S]*?\]\)/);
  assert.ok(matthewSignIn, 'signedout-matthew substeps should exist');
  assert.doesNotMatch(matthewSignIn[0], /Bookkeeping System/i);
  assert.match(matthewSignIn[0], /\*\*ERP System\*\*/);
  assert.match(matthewSignIn[0], /ERP Username or Email/);
  assert.match(matthewSignIn[0], /Operator Password/);
  assert.doesNotMatch(shell, /Bookkeeping System →/);

  const mazo = fs.readFileSync(mazoPath, 'utf8');
  const step05Match = mazo.match(/SETUP 0\.5[\s\S]*?(?=\nMONTH 1)/);
  assert.ok(step05Match, 'SETUP 0.5 block should exist');
  assert.match(step05Match[0], /open \/erp/);
  assert.match(step05Match[0], /Open Entry\.Books/);
  assert.match(step05Match[0], /data-erp-app/);
});

test('#38: Step 1.1 does not auto-reload iframe to Transactions tab and all Journal steps use Journal (not General Journal)', () => {
  const mazo = fs.readFileSync(mazoPath, 'utf8');
  assert.doesNotMatch(mazo, /General Journal/i, 'mazo-resells-y1.tutorial should use Journal, not General Journal');
  assert.match(mazo, /Open the \*\*Transactions\*\* tab and select \*\*Journal\*\* mode/);

  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.doesNotMatch(shell, /General Journal/i, 'tutorial-shell.js should use Journal, not General Journal');

  const phaseHandlers = [...shell.matchAll(/const phaseBtn = e\.target\.closest\('\[data-tut-phase\]'\);[\s\S]*?return;/g)];
  assert.ok(phaseHandlers.length >= 1, 'data-tut-phase handler should exist');
  for (const h of phaseHandlers) {
    assert.match(
      h[0],
      /if \(framePath !== '\/'\)/,
      'Switching to Month 1 should not reload / when the iframe is already on /'
    );
  }
});
