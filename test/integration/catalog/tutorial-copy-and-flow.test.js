import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');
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

test('#40: All Mazo Resells Journal steps provide explicit line-by-line Debit/Credit amounts and + Add Line for 3+ rows', () => {
  const mazo = fs.readFileSync(mazoPath, 'utf8');
  assert.doesNotMatch(
    mazo,
    /Record the \d+ balanced lines/,
    'No compressed "Record the N balanced lines" instructions should remain'
  );

  // Verify Step 1.3 (3-line GST equipment purchase) has exact line-by-line instructions + Add Line
  const step13 = mazo.match(/STEP 1\.3[\s\S]*?(?=\n\s*STEP 1\.4)/);
  assert.ok(step13, 'STEP 1.3 should exist');
  assert.match(step13[0], /\*\*Line 1:\*\* Select `1500 Store & Studio Equipment` and enter `2000\.00` in \*\*Debit \(\$\)\*\*/);
  assert.match(step13[0], /\*\*Line 2:\*\* Select `2210 GST Paid \(Clearing\) \[Contra\]` and enter `200\.00` in \*\*Debit \(\$\)\*\*/);
  assert.match(step13[0], /\+ Add Line.*#add-custom-line/);
  assert.match(step13[0], /\*\*Line 3:\*\* Select `1000 Cash at Bank` and enter `2200\.00` in \*\*Credit \(\$\)\*\*/);

  // Verify every 3+ line STEP includes + Add Line targeting #add-custom-line
  const stepBlocks = mazo.split(/\n(?=\s*STEP\s+)/).slice(1);
  let multiLineCount = 0;
  for (const blk of stepBlocks) {
    const dcLines = blk.match(/^\s+(?:DR|CR)\s+\d+/gm) || [];
    if (dcLines.length >= 3) {
      multiLineCount += 1;
      assert.match(blk, /\+ Add Line/, `Multi-line step must mention + Add Line:\n${blk.slice(0, 120)}`);
      assert.match(blk, /#add-custom-line/, `Multi-line step must target #add-custom-line:\n${blk.slice(0, 120)}`);
    }
  }
  assert.ok(multiLineCount >= 20, `Expected >=20 multi-line journal steps, found ${multiLineCount}`);
});

test('#43: Tutorial selector dropdown shows only human-readable title without .tutorial filename', () => {
  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.doesNotMatch(
    shell,
    /\$\{escapeHtml\(t\.title\)\} \(\$\{escapeHtml\(t\.filename\)\}\)/,
    'Tutorial selector options must not append internal .tutorial filename'
  );
  assert.match(
    shell,
    /<option value="\$\{escapeHtml\(t\.id\)\}"\$\{t\.id === activeTutorialId \? ' selected' : ''\}>\$\{escapeHtml\(t\.title\)\}<\/option>/
  );
});

test('#42: Auto-Post visually clicks + Add Line (#add-custom-line) for every row beyond the default 2 rows', () => {
  const shell = fs.readFileSync(shellPath, 'utf8');
  const demoFn = shell.match(/async function demonstrateMonthStepInFrame\(step\) \{[\s\S]*?\n\}/);
  assert.ok(demoFn, 'demonstrateMonthStepInFrame should exist');
  assert.match(demoFn[0], /prepareEmptyJournalInFrame\(tutorial\.ledgerId,\s*Math\.min\(2,\s*lines\.length\)\)/);
  assert.match(demoFn[0], /if \(idx >= 2\)/);
  assert.match(demoFn[0], /selector: '#add-custom-line'/);
  assert.match(demoFn[0], /performClick: true/);
});

test('#37: Step 0.5 auto-provisioning visually steps through all requiredAccounts in fast playback mode', () => {
  const tutModel = fs.readFileSync(path.join(rootDir, 'src', 'models', 'tutorials', 'tutorial.js'), 'utf8');
  assert.match(tutModel, /requiredAccounts:\s*\(cur\.accounts \|\| \[\]\)\.map/);

  const shell = fs.readFileSync(shellPath, 'utf8');
  const step05Demo = shell.match(/else if \(stepId === '0\.5'\) \{[\s\S]*?\n  \}/);
  assert.ok(step05Demo, 'Step 0.5 demo block should exist');
  assert.match(step05Demo[0], /tutorial\?\.requiredAccounts/);
  assert.match(step05Demo[0], /reqAccounts\.forEach/);
  assert.match(step05Demo[0], /fast: total > 3/);

  const a11y = fs.readFileSync(path.join(rootDir, 'public', 'a11y.js'), 'utf8');
  assert.match(a11y, /const fast = Boolean\(options\?\.fast\)/);
});

test('#41: Tutorial month step layout renders 3 distinct boxes (Business Story, Step Explanation, Accounting Concept) with narrative stories', () => {
  const shell = fs.readFileSync(shellPath, 'utf8');
  assert.match(shell, /class="tut-story-box"/);
  assert.match(shell, /class="tut-step-explain-box"/);
  assert.match(shell, /What's Happening in Step/);
  assert.match(shell, /class="tut-concept-box"/);

  const mazo = fs.readFileSync(mazoPath, 'utf8');
  // Month 3 story should read as engaging narrative rather than a parenthetical journal-figure list
  const m3 = mazo.match(/MONTH 3[\s\S]*?(?=\n\s*STEP 3\.1)/);
  assert.ok(m3, 'MONTH 3 block should exist');
  assert.doesNotMatch(m3[0], /\$3,000 AUD goods \+ \$300/);
  assert.match(m3[0], /Japanese streetwear tees/);
});
