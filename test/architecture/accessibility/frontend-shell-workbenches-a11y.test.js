import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildShellNavigationModel } from '../../../packages/shared-ui/dual-ui-profile.js';

const root = process.cwd();

test('Issues #82, #99, #103: all Layer 2-4 satellite pages mount #erp-nav-root via CSP-safe external ES modules with HTML escaping', () => {
  const modules = ['treasury', 'payables', 'tax', 'assets', 'projects', 'investments'];
  const shellJs = fs.readFileSync(path.join(root, 'packages/shared-ui/erp-shell.js'), 'utf8');

  for (const mod of modules) {
    assert.ok(shellJs.includes(`${mod}:`), `erp-shell.js must register ${mod} in APP_BRANDS/APP_CARD_VISUALS`);
    const html = fs.readFileSync(path.join(root, 'apps', mod, 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('id="erp-nav-root"'), `${mod}/index.html must mount #erp-nav-root`);
    assert.equal(/<script(?:\s+[^>]*)?>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html), false, `${mod}/index.html must not contain inline scripts`);
    const jsPath = path.join(root, 'apps', mod, 'public', `${mod}-app.js`);
    assert.ok(fs.existsSync(jsPath), `${mod}-app.js must exist`);
    const js = fs.readFileSync(jsPath, 'utf8');
    assert.ok(js.includes('mountErpNav'), `${mod}-app.js must call mountErpNav`);
    assert.ok(js.includes('function esc('), `${mod}-app.js must escape interpolated HTML`);
  }
});

test('Issues #100, #101, #102, #118, #119: Settings UI fixes and WCAG accessibility attributes are present', () => {
  const settingsJs = fs.readFileSync(path.join(root, 'public/settings.js'), 'utf8');
  const settingsHtml = fs.readFileSync(path.join(root, 'public/settings.html'), 'utf8');
  const onboardingHtml = fs.readFileSync(path.join(root, 'public/onboarding.html'), 'utf8');

  // #100: chosenTplKey read before reset
  const tplIdx = settingsJs.indexOf("const chosenTplKey = String(document.getElementById('new-user-job-template')");
  const resetIdx = settingsJs.indexOf('els.createUserForm.reset();');
  assert.ok(tplIdx > 0 && resetIdx > 0 && tplIdx < resetIdx, 'chosenTplKey must be read before createUserForm.reset()');

  // #101: org logo handlers wired
  assert.ok(settingsJs.includes('/api/v1/system-settings/logo'), 'org logo upload/remove endpoints must be wired');

  // #102: multiDb preserves app access box
  assert.ok(settingsJs.includes('isAppAccessBox'), 'multiDb hiding loop must preserve Entry.ERP App Access boxes');

  // #118: sodEvaluation attached and all 11 modules in ERP_APP_OPTIONS
  assert.ok(settingsJs.includes('err.sodEvaluation = data.sodEvaluation'), 'api() must attach sodEvaluation');
  for (const mod of ['treasury', 'payables', 'tax', 'assets', 'projects', 'investments']) {
    assert.ok(settingsJs.includes(`key: '${mod}'`), `ERP_APP_OPTIONS must include ${mod}`);
  }

  // #119: aria-controls on tabs, aria-label on staging textarea, single-quote escaping
  assert.ok(settingsHtml.includes('aria-controls="panel-system"'));
  assert.ok(settingsHtml.includes('aria-controls="panel-posting-rules"'));
  assert.ok(onboardingHtml.includes('aria-label="90-Day Staging CSV rows"'));
  assert.ok(settingsJs.includes("replace(/'/g, '&#39;')"));
});

test('Frontend JS syntax guard: all public/*.js, packages/shared-ui/*.js, and satellite app scripts parse cleanly', () => {
  const dirs = [
    path.join(root, 'public'),
    path.join(root, 'packages/shared-ui'),
    ...['leases', 'leasing', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'tax', 'assets', 'projects', 'investments'].map((m) =>
      path.join(root, 'apps', m, 'public')
    ),
  ];
  const files = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith('.js')) files.push(path.join(dir, file));
    }
  }

  // Every scanned .js file inherits the repository's ESM package type. Parse
  // each source as an ES module in one child process instead of launching one
  // Node process per file. SourceTextModule parses without linking or executing.
  const checker = `
    import fs from 'node:fs';
    import vm from 'node:vm';

    for (const file of process.argv.slice(1)) {
      try {
        new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: file });
      } catch (err) {
        console.error('Syntax error in ' + file + ': ' + err.message);
        process.exitCode = 1;
      }
    }
  `;
  execFileSync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', checker, ...files],
    { stdio: 'pipe' }
  );
});

test('Novated Vehicle UI redesign: 3-section form, ATO estimator, Estimated badge, mid-term onboarding & separate payout quote', () => {
  const html = fs.readFileSync(path.join(root, 'apps/leases/public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/leases/public/leases-app.js'), 'utf8');

  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].filter((m) => m[1].trim().length > 0);
  assert.equal(inlineScripts.length, 0, 'apps/leases/public/index.html must not contain inline scripts');
  for (const id of [
    'id="lv-res-ex"',
    'id="lv-res-inc"',
    'id="lv-estimate-ato-btn"',
    'id="lv-res-est-badge"',
    'id="lv-midterm-toggle"',
    'id="lv-midterm-fields"',
    'id="lv-midterm-date"',
    'id="lv-open-res"',
    'id="lv-open-pool"',
    'id="lv-post-opening"',
    'id="lv-payout-quote"',
    'id="lv-payout-date"',
  ]) {
    assert.ok(html.includes(id), `apps/leases/public/index.html must include ${id}`);
  }
  assert.ok(js.includes('/leases/api/v1/ato-residual-estimate'), 'leases-app.js must call ATO residual estimator endpoint');
  assert.ok(js.includes('residualIsEstimated'), 'leases-app.js must submit residualIsEstimated');
  assert.ok(js.includes('postOpeningBalances'), 'leases-app.js must submit postOpeningBalances');
  assert.ok(js.includes('latestPayoutQuote'), 'leases-app.js must submit latestPayoutQuote');
  assert.ok(html.includes('/manual/leasing-introduction.html'), 'apps/leases/public/index.html must link to Introduction to Leasing manual');

  const leasingHtml = fs.readFileSync(path.join(root, 'apps/leasing/public/index.html'), 'utf8');
  assert.ok(leasingHtml.includes('/manual/leasing-introduction.html'), 'apps/leasing/public/index.html must link to Introduction to Leasing manual');

  const manualIntro = fs.readFileSync(path.join(root, 'docs/manual/leasing-introduction.html'), 'utf8');
  assert.ok(manualIntro.includes('AASB 16') && manualIntro.includes('Novated') && manualIntro.includes('65.63%'), 'leasing-introduction.html must cover AASB 16, Novated Leases, and ATO minimum residuals');
  const manualIndex = fs.readFileSync(path.join(root, 'docs/manual/index.html'), 'utf8');
  assert.ok(manualIndex.includes('leasing-introduction.html'), 'docs/manual/index.html must link to leasing-introduction.html');
});

test('Commercial Leasing (/leasing/) Tier 1 & Tier 2 UI panels and API wiring', () => {
  const html = fs.readFileSync(path.join(root, 'apps/leasing/public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'apps/leasing/public/leasing-app.js'), 'utf8');

  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].filter((m) => m[1].trim().length > 0);
  assert.equal(inlineScripts.length, 0, 'apps/leasing/public/index.html must not contain inline scripts');

  for (const id of [
    'id="lsg-subtabs"',
    'id="panel-contracts"',
    'id="panel-modifications"',
    'id="panel-disclosures"',
    'id="panel-simulator"',
    'id="panel-pipeline"',
    'id="panel-enterprise"',
    'id="lsg-aasb16-card"',
    'id="lsg-mod-form"',
    'id="lsg-batch-cpi-form"',
    'id="lsg-reclass-form"',
    'id="lsg-disc-form"',
    'id="lsg-sim-form"',
    'id="lsg-alerts-form"',
    'id="lsg-sublease-form"',
    'id="lsg-fx-remeasure-form"',
    'id="lsg-ibr-form"',
  ]) {
    assert.ok(html.includes(id), `apps/leasing/public/index.html must include ${id}`);
  }

  for (const endpoint of [
    '/initial-conditions',
    '/classify',
    '/modifications',
    '/modifications/batch-cpi',
    '/reclassifications/run',
    '/disclosures/aasb16',
    '/simulator/what-if',
    '/alerts/critical-dates',
    '/assets-sync/events',
    '/subleases',
    '/fx-remeasure',
    '/ibr-curves',
  ]) {
    assert.ok(js.includes(endpoint), `leasing-app.js must wire ${endpoint}`);
  }
});

test('Entry.Lease UI-mode split: Full ERP lands on /leasing (hiding novated tab) and Personal Finances lands on /leases', () => {
  const sampleApps = [
    { key: 'entry', name: 'Entry.Books', path: '/' },
    { key: 'leases', name: 'Entry.Lease', path: '/leasing', legacyCompatibilityPath: '/leases' },
  ];
  const fullErpNav = buildShellNavigationModel({
    apps: sampleApps,
    uiPreferences: { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
  });
  const personalNav = buildShellNavigationModel({
    apps: sampleApps,
    uiPreferences: { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false },
  });

  assert.equal(fullErpNav.apps.find((a) => a.key === 'leases').path, '/leasing');
  assert.equal(personalNav.apps.find((a) => a.key === 'leases').path, '/leases');

  const leasingHtml = fs.readFileSync(path.join(root, 'apps/leasing/public/index.html'), 'utf8');
  const leasesHtml = fs.readFileSync(path.join(root, 'apps/leases/public/index.html'), 'utf8');
  assert.equal(leasingHtml.includes('Salary-Packaged Novated Leases'), false, 'Full ERP /leasing/ must not render the personal novated tab');
  assert.equal(leasesHtml.includes('Commercial &amp; Equipment Leasing'), false, 'Personal /leases/ must not render the commercial leasing tab');
});
