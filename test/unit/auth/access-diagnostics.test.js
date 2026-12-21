import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseTenantAccess } from '../../../src/models/auth/access-diagnostics.js';

test('Access Diagnostics detects Solo Governance Mismatch when 1 operational user has Maker/Checker conflicts', () => {
  const report = diagnoseTenantAccess({
    users: [{ id: 1, username: 'chris', formattedName: 'Chris Sherlock', role: 'owner', isActive: true }],
    getUserGrants: () => ({
      isErpAdmin: true,
      modules: { books: { operationalRole: 'owner', domainRole: '' } },
    }),
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  assert.equal(report.summary.healthy, false);
  assert.ok(report.summary.blockingCount >= 2);
  const solo = report.findings.find((f) => f.type === 'SOLO_GOVERNANCE_MISMATCH');
  assert.ok(solo, 'Expected SOLO_GOVERNANCE_MISMATCH finding');
  assert.equal(solo.fixes[0].actionType, 'SET_GOVERNANCE_MODE');
  assert.equal(solo.fixes[0].targetMode, 'SINGLE_OWNER');
});

test('Access Diagnostics recommends Maker/Checker role split when multiple operational users exist', () => {
  const grantsByUser = {
    1: { isErpAdmin: false, modules: { books: { operationalRole: 'owner', domainRole: '' } } },
    2: { isErpAdmin: false, modules: { books: { operationalRole: 'approver', domainRole: '' } } },
  };
  const report = diagnoseTenantAccess({
    users: [
      { id: 1, username: 'alice', formattedName: 'Alice Maker', role: 'owner', isActive: true },
      { id: 2, username: 'bob', formattedName: 'Bob Checker', role: 'approver', isActive: true },
    ],
    getUserGrants: (id) => grantsByUser[id],
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  assert.equal(report.summary.healthy, false);
  assert.equal(report.findings.some((f) => f.type === 'SOLO_GOVERNANCE_MISMATCH'), false);
  const conflict = report.findings.find((f) => f.type === 'USER_SOD_CONFLICT' && f.affectedUserId === 1);
  assert.ok(conflict, 'Expected USER_SOD_CONFLICT for Alice');
  assert.equal(conflict.fixes[0].actionType, 'SET_MODULE_ROLE');
  assert.equal(conflict.fixes[0].targetRole, 'operator');
  assert.equal(conflict.fixes[0].recommended, true);
});

test('Access Diagnostics flags active Operator with zero workspaces assigned', () => {
  const report = diagnoseTenantAccess({
    users: [{ id: 3, username: 'newbie', formattedName: 'New Operator', role: 'viewer', isActive: true }],
    getUserGrants: () => ({ isErpAdmin: false, modules: {} }),
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  assert.equal(report.summary.healthy, false);
  assert.equal(report.summary.warningCount, 1);
  const zero = report.findings.find((f) => f.type === 'ZERO_OPERATIONAL_ACCESS');
  assert.ok(zero);
  assert.equal(zero.fixes[0].actionType, 'SET_MODULE_ROLE');
  assert.equal(zero.fixes[0].moduleKey, 'books');
});

test('Access Diagnostics reports healthy when Maker and Checker roles are cleanly separated', () => {
  const grantsByUser = {
    1: { isErpAdmin: false, modules: { books: { operationalRole: 'operator', domainRole: '' } } },
    2: { isErpAdmin: false, modules: { books: { operationalRole: 'approver', domainRole: '' } } },
  };
  const report = diagnoseTenantAccess({
    users: [
      { id: 1, username: 'alice', formattedName: 'Alice Maker', role: 'operator', isActive: true },
      { id: 2, username: 'bob', formattedName: 'Bob Checker', role: 'approver', isActive: true },
    ],
    getUserGrants: (id) => grantsByUser[id],
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  assert.equal(report.summary.healthy, true);
  assert.equal(report.summary.blockingCount, 0);
  assert.equal(report.summary.warningCount, 0);
  assert.equal(report.findings.length, 0);
});

test('Access Diagnostics groups conflicts per module instead of dumping all modules into books', () => {
  const report = diagnoseTenantAccess({
    users: [
      { id: 1, username: 'alice', formattedName: 'Alice Owner', role: 'owner', isActive: true },
      { id: 2, username: 'bob', formattedName: 'Bob Viewer', role: 'viewer', isActive: true },
    ],
    getUserGrants: (id) =>
      id === 1
        ? {
            isErpAdmin: false,
            modules: {
              books: { operationalRole: 'owner', domainRole: '' },
              treasury: { operationalRole: 'owner', domainRole: '' },
              payables: { operationalRole: 'owner', domainRole: '' },
            },
          }
        : { isErpAdmin: false, modules: { books: { operationalRole: 'viewer', domainRole: '' } } },
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  const sodModules = report.findings.filter((f) => f.type === 'USER_SOD_CONFLICT').map((f) => f.moduleKey);
  assert.ok(sodModules.includes('books'));
  assert.ok(sodModules.includes('treasury'));
  assert.ok(sodModules.includes('payables'));
});

test('Access Diagnostics detects 2-party team in Maker/Checker mode and explains what can vs cannot be separated', () => {
  const report = diagnoseTenantAccess({
    users: [
      { id: 1, username: 'alice', formattedName: 'Alice Co-Owner', role: 'owner', isActive: true },
      { id: 2, username: 'bob', formattedName: 'Bob Co-Owner', role: 'owner', isActive: true },
    ],
    getUserGrants: () => ({
      isErpAdmin: false,
      modules: {
        books: { operationalRole: 'owner', domainRole: '' },
        payables: { operationalRole: 'owner', domainRole: '' },
      },
    }),
    governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
    bookType: 'BUSINESS',
  });

  const twoParty = report.findings.find((f) => f.type === 'TWO_PARTY_GOVERNANCE_ADVISORY');
  assert.ok(twoParty, 'Expected TWO_PARTY_GOVERNANCE_ADVISORY for 2-person team');
  assert.ok(Array.isArray(twoParty.twoPartyMatrix.canSeparate) && twoParty.twoPartyMatrix.canSeparate.length >= 2);
  assert.ok(Array.isArray(twoParty.twoPartyMatrix.cannotSeparate) && twoParty.twoPartyMatrix.cannotSeparate.length >= 2);
  assert.equal(twoParty.fixes[0].actionType, 'SET_GOVERNANCE_MODE');
  assert.equal(twoParty.fixes[0].targetMode, 'TWO_PARTY_FOUR_EYES');
  assert.equal(twoParty.fixes[1].actionType, 'CONTINUE_ROLE_SPLIT');
});

test('Two-Party (Co-Owner / Four-Eyes) mode reports healthy with advisory scope note on 3-way limits', () => {
  const report = diagnoseTenantAccess({
    users: [
      { id: 1, username: 'alice', formattedName: 'Alice Co-Owner', role: 'owner', isActive: true },
      { id: 2, username: 'bob', formattedName: 'Bob Co-Owner', role: 'owner', isActive: true },
    ],
    getUserGrants: () => ({
      isErpAdmin: false,
      modules: { books: { operationalRole: 'owner', domainRole: '' } },
    }),
    governanceMode: 'TWO_PARTY_FOUR_EYES',
    bookType: 'BUSINESS',
  });

  assert.equal(report.summary.healthy, true);
  assert.equal(report.summary.blockingCount, 0);
  const scopeNote = report.findings.find((f) => f.type === 'TWO_PARTY_SCOPE_NOTE');
  assert.ok(scopeNote);
  assert.equal(scopeNote.severity, 'ADVISORY');
});
