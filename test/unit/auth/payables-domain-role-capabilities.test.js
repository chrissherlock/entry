import test from 'node:test';
import assert from 'node:assert/strict';
import { mapModuleGrantToCapabilities } from '../../../src/models/auth/permission-graph.js';

test('#1030 AC-05.2: AP Clerk and AP Approver domain roles carry distinct least-privilege Payables capabilities', () => {
  const clerk = mapModuleGrantToCapabilities('payables', { operationalRole: 'operator', domainRole: 'ap_clerk' });
  const approver = mapModuleGrantToCapabilities('payables', { operationalRole: 'approver', domainRole: 'ap_approver' });
  const owner = mapModuleGrantToCapabilities('payables', { operationalRole: 'owner', domainRole: '' });

  assert.equal(clerk.includes('payables:supplier:manage'), true);
  assert.equal(clerk.includes('payables:supplier:read'), true);
  assert.equal(clerk.includes('payables:bill:read'), true);
  assert.equal(clerk.includes('payables:bill:create'), true);
  assert.equal(clerk.includes('payables:bill:edit'), true);
  assert.equal(clerk.includes('payables:batch:read'), true);
  assert.equal(clerk.includes('payables:batch:draft'), true);
  assert.equal(clerk.includes('payables:batch:release'), false);
  assert.equal(clerk.includes('payables:bill:approve'), false);

  assert.equal(approver.includes('payables:bill:approve'), true);
  assert.equal(approver.includes('payables:batch:read'), true);
  assert.equal(approver.includes('payables:batch:release'), true);
  assert.equal(approver.includes('payables:supplier:manage'), false);
  assert.equal(approver.includes('payables:supplier:read'), false);
  assert.equal(approver.includes('payables:bill:read'), true);
  assert.equal(approver.includes('payables:bill:create'), false);
  assert.equal(approver.includes('payables:batch:draft'), false);

  assert.equal(owner.includes('payables:batch:draft'), true);
  assert.equal(owner.includes('payables:batch:release'), true);
  assert.equal(owner.includes('payables:supplier:manage'), true);
});
