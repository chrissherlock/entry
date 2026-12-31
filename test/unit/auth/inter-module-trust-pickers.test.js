import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authorizeInterModulePicker,
  projectMinimalPickerRows,
  loadTrustedReferencePicker,
  InterModulePickerError,
} from '../../../src/models/auth/reference-pickers.js';
import { compileSubrolesToCapabilities } from '../../../src/models/auth/subrole-registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('#1213 AC-03.1: pure Payables Bill Preparer accesses trusted Books/Projects pickers without foreign permissions', () => {
  const compiled = compileSubrolesToCapabilities([
    'payables:supplier:lookup',
    'payables:bill:preparer',
  ]);
  // Confirm zero foreign module capabilities
  assert.equal(compiled.capabilities.some((c) => !c.startsWith('payables:')), false);

  const taxDecision = authorizeInterModulePicker({
    consumerModule: 'payables',
    pickerKey: 'books:tax_code',
    actorCapabilities: compiled.capabilities,
    activeDuty: 'operator',
  });
  assert.equal(taxDecision.allowed, true);
  assert.equal(taxDecision.trustPlane, 'inter_module_trusted_picker');

  const projDecision = authorizeInterModulePicker({
    consumerModule: 'payables',
    pickerKey: 'projects:project',
    actorCapabilities: compiled.capabilities,
    activeDuty: 'operator',
  });
  assert.equal(projDecision.allowed, true);

  // Undeclared picker pair fails closed
  assert.throws(
    () =>
      authorizeInterModulePicker({
        consumerModule: 'payables',
        pickerKey: 'stock:item',
        actorCapabilities: compiled.capabilities,
        activeDuty: 'operator',
      }),
    (err) => err instanceof InterModulePickerError && err.status === 403 && err.code === 'UNDECLARED_INTER_MODULE_PICKER',
  );

  // Missing consumer-module resource capability fails closed (Bill Preparer cannot fetch batch treasury picker)
  assert.throws(
    () =>
      authorizeInterModulePicker({
        consumerModule: 'payables',
        pickerKey: 'treasury:account',
        actorCapabilities: compiled.capabilities,
        activeDuty: 'operator',
      }),
    (err) => err instanceof InterModulePickerError && err.status === 403 && err.code === 'MISSING_MODULE_CAPABILITY',
  );

  // Admin Duty is always blocked fail-closed
  assert.throws(
    () =>
      authorizeInterModulePicker({
        consumerModule: 'payables',
        pickerKey: 'books:tax_code',
        actorCapabilities: compiled.capabilities,
        activeDuty: 'admin',
      }),
    (err) => err instanceof InterModulePickerError && err.status === 403 && err.code === 'ADMIN_DUTY_OPERATIONAL_BLOCK',
  );
});

test('#1213 AC-03.1: minimal picker projection strips sensitive fields and degrades optional modules gracefully', () => {
  const projectedBank = projectMinimalPickerRows('treasury:account', [
    {
      id: 7,
      code: '1010',
      name: 'Operating Bank Account',
      currency: 'aud',
      is_active: 1,
      bsb: '062-000',
      account_number: '12345678',
      balance_cents: 9999999,
      feed_credentials: 'secret-token',
    },
  ]);
  assert.deepEqual(projectedBank, [
    { id: 7, code: '1010', label: 'Operating Bank Account', currency: 'AUD', active: true },
  ]);
  assert.equal('bsb' in projectedBank[0], false);
  assert.equal('account_number' in projectedBank[0], false);
  assert.equal('balance_cents' in projectedBank[0], false);
  assert.equal('feed_credentials' in projectedBank[0], false);

  const projectedStock = projectMinimalPickerRows('stock:item', [
    {
      id: 3,
      sku: 'WIDGET-A',
      name: 'Widget A',
      is_active: 1,
      unit_cost_cents: 4500,
      gross_margin_pct: 42.5,
    },
  ]);
  assert.deepEqual(projectedStock, [
    { id: 3, code: 'WIDGET-A', label: 'Widget A', active: true },
  ]);
  assert.equal('unit_cost_cents' in projectedStock[0], false);
  assert.equal('gross_margin_pct' in projectedStock[0], false);

  // Optional module absent -> graceful empty list
  const missingProjects = loadTrustedReferencePicker({
    pickerKey: 'projects:project',
    booksDb: null,
    moduleDbs: {},
  });
  assert.deepEqual(missingProjects, { items: [], optionalModuleAvailable: false });
});

test('#1213 AC-03.2: non-Stock module apps do not require Books ledger.view or journal.create on local routes', () => {
  const moduleAppFiles = [
    'apps/loans/app.js',
    'apps/leases/app.js',
    'apps/payables/app.js',
    'apps/receivables/app.js',
    'apps/payroll/app.js',
    'apps/treasury/app.js',
    'apps/assets/app.js',
    'apps/projects/app.js',
    'apps/investments/app.js',
    'apps/tax/app.js',
  ];

  for (const rel of moduleAppFiles) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, 'utf8');
    // No router.<method>(..., requirePermission('ledger.view'|'journal.create')) directly on routes
    assert.doesNotMatch(
      src,
      /router\.(get|post|put|patch|delete)\([^)]*requirePermission\(['"](ledger\.view|journal\.create)['"]\)/,
      `${rel} must not guard local module routes directly with foreign Books permissions (ADR-0036)`,
    );
  }

  // Confirm Loans and Leases use their own canonical subrole guards when requireSubrole is provided
  const loansSrc = fs.readFileSync(path.join(rootDir, 'apps/loans/app.js'), 'utf8');
  const leasesSrc = fs.readFileSync(path.join(rootDir, 'apps/leases/app.js'), 'utf8');
  assert.match(loansSrc, /requireSubrole\('loans:facility:viewer'\)/);
  assert.match(leasesSrc, /requireSubrole\('leases:contract:viewer'\)/);
});
