import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DUAL_UI_TERMINOLOGY,
  STARTER_CATALOG_TEMPLATES,
  resolveUiLabel,
  buildTerminologyMap,
  buildShellNavigationModel,
} from '../../../packages/shared-ui/dual-ui-profile.js';
import { DEFAULT_ERP_APPS } from '../../../apps/shell/index.js';

test('Layer 1 Slice 1: Terminology adapts for SIMPLIFIED_PERSONAL and restores accounting terms when showAccountingDetails=true', () => {
  assert.equal(
    resolveUiLabel('equity', { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false }),
    'Net Worth'
  );
  assert.equal(
    resolveUiLabel('chart_of_accounts', { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false }),
    'Accounts & Categories'
  );
  assert.equal(
    resolveUiLabel('posting_rules', { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false }),
    'Auto-Categorize Rules'
  );

  // Power-user escape hatch: flipping showAccountingDetails=true exposes canonical accounting terms immediately
  assert.equal(
    resolveUiLabel('equity', { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: true }),
    'Equity'
  );
  assert.equal(
    resolveUiLabel('chart_of_accounts', { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: true }),
    'Chart of Accounts'
  );
  assert.equal(
    resolveUiLabel('general_ledger', { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: false }),
    'General Ledger'
  );

  const personalMap = buildTerminologyMap({ uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false });
  assert.equal(Object.keys(personalMap).length, Object.keys(DUAL_UI_TERMINOLOGY).length);
});

test('Layer 1 Slice 1: Shell navigation adapts presentation without dropping apps or mutating authorization', () => {
  const apps = DEFAULT_ERP_APPS.map((a) => ({ ...a, allowed: a.key !== 'payroll' }));

  const personalNav = buildShellNavigationModel({
    apps,
    uiPreferences: { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false },
  });
  assert.equal(personalNav.shellMode, 'PersonalShell');
  assert.equal(personalNav.apps.length, apps.length);
  assert.equal(personalNav.apps.find((a) => a.key === 'leases').displayName, 'My Car & Novated Leases');
  assert.equal(personalNav.apps.find((a) => a.key === 'payroll').allowed, false);

  const businessNav = buildShellNavigationModel({
    apps,
    uiPreferences: { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
  });
  assert.equal(businessNav.shellMode, 'BusinessShell');
  assert.equal(businessNav.apps.find((a) => a.key === 'leases').displayName, 'Entry.Lease');
  assert.equal(businessNav.apps.find((a) => a.key === 'payroll').allowed, false);
});

test('Layer 1 Slice 1: Starter catalog templates provide distinct BUSINESS vs PERSONAL schemas', () => {
  assert.ok(STARTER_CATALOG_TEMPLATES.BUSINESS.length >= 4);
  assert.ok(STARTER_CATALOG_TEMPLATES.PERSONAL.length >= 4);
  assert.ok(STARTER_CATALOG_TEMPLATES.BUSINESS.every((t) => Boolean(t.taxTreatment && t.glRole)));
  assert.ok(STARTER_CATALOG_TEMPLATES.PERSONAL.every((t) => typeof t.taxDeductible === 'boolean'));
});
