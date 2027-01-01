import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DOMAIN_OWNERSHIP_MATRIX,
  ERP_MODULE_OWNERSHIP_MATRIX,
  DomainOwnershipError,
  assertDomainWriteAuthority,
  canModuleReadDomain,
} from '../../../src/models/shared/domain-ownership.js';
import { CANONICAL_MODULE_REGISTRY } from '../../../src/models/shared/module-registry.js';

test('#56: Every domain in DOMAIN_OWNERSHIP_MATRIX has exactly one canonical authoritative owner', () => {
  const entries = Object.values(DOMAIN_OWNERSHIP_MATRIX);
  assert.equal(entries.length, 8);
  for (const e of entries) {
    assert.ok(
      CANONICAL_MODULE_REGISTRY[e.authoritativeOwner],
      `Domain ${e.domain} owner ${e.authoritativeOwner} must be in CANONICAL_MODULE_REGISTRY`
    );
    assert.equal(e.correctionAuthority, e.authoritativeOwner);
    assert.ok(e.authoritativeWrites.length > 0);
  }
});

test('#56: Treasury vs Books bank reconciliation and Loan bank-statement boundaries prevent duplicate writes', () => {
  // Treasury owns bank statements & transaction identity; Books and Loan are read-only consumers
  assert.equal(assertDomainWriteAuthority('bank_statements_and_feeds', 'entry.treasury').authoritativeOwner, 'entry.treasury');
  assert.equal(canModuleReadDomain('bank_statements_and_feeds', 'entry.books'), true);
  assert.equal(canModuleReadDomain('bank_statements_and_feeds', 'entry.loan'), true);

  assert.throws(
    () => assertDomainWriteAuthority('bank_statements_and_feeds', 'entry.loan'),
    (err) => err instanceof DomainOwnershipError && err.code === 'DOMAIN_OWNERSHIP_VIOLATION'
  );
  assert.throws(
    () => assertDomainWriteAuthority('bank_statements_and_feeds', 'entry.books'),
    (err) => err instanceof DomainOwnershipError && err.code === 'DOMAIN_OWNERSHIP_VIOLATION'
  );

  // Books owns GL reconciliation outcomes; Treasury cannot write GL reconciliation
  assert.equal(assertDomainWriteAuthority('gl_bank_reconciliation', 'entry.books').authoritativeOwner, 'entry.books');
  assert.throws(
    () => assertDomainWriteAuthority('gl_bank_reconciliation', 'entry.treasury'),
    (err) => err instanceof DomainOwnershipError && err.code === 'DOMAIN_OWNERSHIP_VIOLATION'
  );
});

test('#56: Assets vs Books depreciation and Lease/Payroll/Tax novated boundaries enforce single write authority', () => {
  // Assets owns schedules; Books owns posted depreciation journals
  assert.equal(assertDomainWriteAuthority('fixed_asset_register_and_schedules', 'entry.assets').authoritativeOwner, 'entry.assets');
  assert.throws(() => assertDomainWriteAuthority('fixed_asset_register_and_schedules', 'entry.books'));
  assert.equal(assertDomainWriteAuthority('depreciation_journals_and_statutory_ledger', 'entry.books').authoritativeOwner, 'entry.books');
  assert.throws(() => assertDomainWriteAuthority('depreciation_journals_and_statutory_ledger', 'entry.assets'));

  // Novated Lease -> Payroll -> Tax non-overlapping ownership (also resolves legacy aliases!)
  assert.equal(assertDomainWriteAuthority('novated_deduction_schedules', 'erp.leasing').authoritativeOwner, 'entry.lease');
  assert.throws(() => assertDomainWriteAuthority('novated_deduction_schedules', 'entry.pay'));
  assert.equal(assertDomainWriteAuthority('payroll_deduction_execution', 'erp.payroll').authoritativeOwner, 'entry.pay');
  assert.throws(() => assertDomainWriteAuthority('payroll_deduction_execution', 'entry.lease'));
  assert.equal(assertDomainWriteAuthority('fbt_and_statutory_tax_reporting', 'entry.tax').authoritativeOwner, 'entry.tax');
  assert.throws(() => assertDomainWriteAuthority('fbt_and_statutory_tax_reporting', 'entry.lease'));
});

test('#68: ERP_MODULE_OWNERSHIP_MATRIX covers all 11 ERP domains with complete 7-attribute boundaries and zero overlapping operational owners', () => {
  const requiredDomains = [
    'payables_procurement',
    'receivables_collections',
    'inventory_stock',
    'fixed_assets',
    'payroll',
    'tax',
    'treasury',
    'loans',
    'leasing',
    'projects',
    'investments',
  ];
  const entries = Object.values(ERP_MODULE_OWNERSHIP_MATRIX);
  assert.equal(entries.length, requiredDomains.length);

  const seenOperationalOwners = new Set();
  for (const key of requiredDomains) {
    const entry = ERP_MODULE_OWNERSHIP_MATRIX[key];
    assert.ok(entry, `Missing required domain "${key}"`);
    assert.ok(
      CANONICAL_MODULE_REGISTRY[entry.operationalOwner],
      `Operational owner "${entry.operationalOwner}" must be registered in CANONICAL_MODULE_REGISTRY`
    );
    assert.equal(entry.accountingOwner, 'entry.books', `Domain "${key}" must have entry.books as single accounting owner`);
    assert.ok(!seenOperationalOwners.has(entry.operationalOwner), `Duplicate operational owner "${entry.operationalOwner}"`);
    seenOperationalOwners.add(entry.operationalOwner);
    assert.ok(entry.controlAccountRelation.length > 10);
    assert.ok(Array.isArray(entry.commandsAndEvents) && entry.commandsAndEvents.length > 0);
    assert.ok(entry.reconciliation?.owner && entry.reconciliation?.cadence && entry.reconciliation?.exceptionHandling);
    assert.ok(entry.correctionAndRetention.length > 10);
    assert.ok(entry.governanceAndBoundaries.length > 10);
    assert.ok(
      ['books_native', 'extracted_module', 'books_native_to_planned_module', 'planned_module', 'hybrid_module'].includes(entry.deploymentModel)
    );
  }
});


test('#127: Books and satellite placement criteria are documented and Payables ownership is explicitly split', () => {
  const adr = readFileSync(new URL('../../../docs/adr/0008-cross-module-domain-ownership-matrix.md', import.meta.url), 'utf8');
  const matrixDoc = readFileSync(new URL('../../../docs/specs/erp-module-ownership-matrix.md', import.meta.url), 'utf8');
  const contributorRules = readFileSync(new URL('../../../.agent/rules/architecture-and-cross-module-contracts.md', import.meta.url), 'utf8');

  assert.match(adr, /Capability placement criteria/);
  assert.match(adr, /Required ownership assessment for new or changed capabilities/);
  assert.match(adr, /One writer per record family and transition/);
  assert.match(adr, /No satellite may write directly to Books tables/);
  assert.ok(matrixDoc.includes('Hybrid: Payables operational app + Books AP subledger'));
  assert.ok(matrixDoc.includes('`entry.books.ap` (`entry.payables` compatibility alias)'));
  assert.ok(contributorRules.includes('Module ownership and extraction review (ADR-0008)'));

  const payables = ERP_MODULE_OWNERSHIP_MATRIX.payables_procurement;
  assert.equal(payables.deploymentModel, 'hybrid_module');
  assert.equal(payables.operationalOwner, 'entry.books.ap');
  assert.equal(payables.accountingOwner, 'entry.books');
});

test('#980: Novated domain ownership matrices list only implemented emitted events and reject obsolete/contract-only names', () => {
  const leaseDomain = DOMAIN_OWNERSHIP_MATRIX.novated_deduction_schedules;
  const payrollDomain = DOMAIN_OWNERSHIP_MATRIX.payroll_deduction_execution;
  const payrollModule = ERP_MODULE_OWNERSHIP_MATRIX.payroll;

  assert.deepEqual(leaseDomain.emittedEvents, [
    'LEASE_NOVATED_OPENING_RECORDED',
    'LEASE_NOVATED_OPENING_REVERSED',
  ]);
  assert.deepEqual(payrollDomain.emittedEvents, ['PAYROLL_DEDUCTION_ACKNOWLEDGED']);
  assert.deepEqual(payrollModule.commandsAndEvents, ['PAYROLL_DEDUCTION_ACKNOWLEDGED']);

  const allNovatedEvents = [
    ...leaseDomain.emittedEvents,
    ...payrollDomain.emittedEvents,
    ...payrollModule.commandsAndEvents,
  ];
  for (const forbidden of [
    'lease.novated_schedule_updated',
    'lease.packaging_pool_posted',
    'payroll.pay_run_posted',
    'payroll.novated_deduction_remitted',
    'PROVIDER_REMITTANCE_ACKNOWLEDGED',
  ]) {
    assert.equal(
      allNovatedEvents.includes(forbidden),
      false,
      `Obsolete or unimplemented event "${forbidden}" must not appear as an emitted event`
    );
  }
});
