import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import { resolveActorCapabilities } from '../../../src/models/auth/permission-graph.js';

function createTempErpStore() {
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const store = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  return {
    store,
    cleanup: () => store.close(),
  };
}

test('#1209 AC-01.1: erp_custom_roles CRUD, DAG transitive closure, SoD evaluation, fail-closed validation, and audit trail', () => {
  const { store, cleanup } = createTempErpStore();
  try {
    const admin = { id: 1, username: 'admin' };

    // Reject unknown capability keys fail-closed
    assert.throws(
      () => store.createCustomRole({ name: 'Bad Role', capabilities: ['payables:nonexistent:action'] }, admin),
      (err) => err.status === 400 && err.code === 'INVALID_CAPABILITY',
    );

    // Reject admin-only settings capabilities on operational custom roles
    assert.throws(
      () => store.createCustomRole({ name: 'Escalation Role', capabilities: ['settings:iam:manage'] }, admin),
      (err) => err.status === 400 && err.code === 'INVALID_CAPABILITY',
    );

    // Reject empty capability set
    assert.throws(
      () => store.createCustomRole({ name: 'Empty Role', capabilities: [] }, admin),
      (err) => err.status === 400 && err.code === 'EMPTY_ROLE_CAPABILITIES',
    );

    // Reject incomplete capability sets missing required DAG prerequisites (ADR-0033)
    assert.throws(
      () => store.createCustomRole({ name: 'Missing Prereqs', capabilities: ['books:account:manage'] }, admin),
      (err) => err.status === 400 && err.code === 'MISSING_CAPABILITY_PREREQUISITES',
    );

    // Reject create without view/lookup prerequisites
    assert.throws(
      () => store.createCustomRole({ name: 'Missing Bill Prereqs', capabilities: ['payables:bill:create'] }, admin),
      (err) => err.status === 400 && err.code === 'MISSING_CAPABILITY_PREREQUISITES',
    );

    // Reject unknown account access tier fail-closed (ADR-0034)
    assert.throws(
      () => store.createCustomRole(
        {
          name: 'Bad Tier Role',
          capabilities: ['payables:bill:lookup', 'payables:bill:read'],
          accessTiers: ['general', 'top_secret'],
        },
        admin,
      ),
      (err) => err.status === 400 && err.code === 'INVALID_ACCESS_TIER',
    );

    // Reject unknown sensitive field group fail-closed (ADR-0034)
    assert.throws(
      () => store.createCustomRole(
        {
          name: 'Bad Field Scope Role',
          capabilities: ['payables:bill:lookup', 'payables:bill:read'],
          fieldScopes: ['made_up.scope'],
        },
        admin,
      ),
      (err) => err.status === 400 && err.code === 'INVALID_FIELD_SCOPE',
    );

    // Create a clean DAG-closed custom role: supplier management + read-only bill inspection + banking/counterparty data access
    const created = store.createCustomRole(
      {
        name: 'Supplier Coordinator',
        description: 'Manages supplier master records and reviews bills without creating or approving payments.',
        capabilities: [
          'payables:supplier:lookup',
          'payables:supplier:read',
          'payables:supplier:manage',
          'payables:bill:lookup',
          'payables:bill:read',
        ],
        accessTiers: ['general', 'banking'],
        fieldScopes: ['counterparty.bank_details'],
      },
      admin,
    );
    assert.ok(created.id > 0);
    assert.equal(created.slug, 'supplier-coordinator');
    assert.equal(created.isSodValid, true);
    assert.deepEqual(created.sodConflicts, []);
    assert.deepEqual(created.accessTiers, ['general', 'banking']);
    assert.deepEqual(created.fieldScopes, ['counterparty.bank_details']);
    assert.deepEqual(created.subroles, ['payables:bill:viewer', 'payables:supplier:administrator']);

    // Create a custom role directly from canonical subrole keys (ADR-0035)
    const fromSubroles = store.createCustomRole(
      {
        name: 'Journal Maker Subrole',
        subroles: ['books:account:lookup', 'books:tax_code:lookup', 'books:journal:preparer'],
      },
      admin,
    );
    assert.deepEqual(fromSubroles.subroles, ['books:account:lookup', 'books:journal:preparer', 'books:tax_code:lookup']);
    assert.ok(fromSubroles.capabilities.includes('books:journal:create'));
    assert.ok(fromSubroles.capabilities.includes('books:account:lookup'));

    // Reject incomplete subroles missing cross-row prerequisite subroles fail-closed
    assert.throws(
      () => store.createCustomRole({ name: 'Broken Subrole', subroles: ['books:journal:preparer'] }, admin),
      (err) => err.status === 400 && err.code === 'MISSING_SUBROLE_PREREQUISITES',
    );
    store.deleteCustomRole(fromSubroles.id, admin);
    // Transitive DAG closure automatically adds read & lookup prerequisites
    assert.ok(created.effectiveCapabilities.includes('payables:supplier:manage'));
    assert.ok(created.effectiveCapabilities.includes('payables:supplier:read'));
    assert.ok(created.effectiveCapabilities.includes('payables:supplier:lookup'));
    assert.ok(created.effectiveCapabilities.includes('payables:bill:read'));
    assert.ok(created.effectiveCapabilities.includes('payables:bill:lookup'));
    assert.ok(!created.effectiveCapabilities.includes('payables:bill:create'));

    // Reject duplicate name fail-closed (409)
    assert.throws(
      () => store.createCustomRole(
        { name: 'Supplier Coordinator', capabilities: ['payables:bill:lookup', 'payables:bill:read'] },
        admin,
      ),
      (err) => err.status === 409 && err.code === 'DUPLICATE_ROLE',
    );

    // Update role to add a conflicting pair (with full DAG prerequisites) -> permitted with visible SoD conflicts
    const updated = store.updateCustomRole(
      created.id,
      {
        capabilities: [
          'books:account:lookup',
          'books:tax_code:lookup',
          'projects:project:lookup',
          'payables:supplier:lookup',
          'payables:bill:lookup',
          'payables:bill:read',
          'payables:bill:create',
          'payables:bill:approve',
        ],
      },
      admin,
    );
    assert.equal(updated.isSodValid, false);
    assert.ok(updated.sodConflicts.length >= 1);

    // Assign custom role to user #42 and verify resolveActorCapabilities unions it cleanly
    const assigned = store.setUserCustomRoles(42, [created.id], admin);
    assert.deepEqual(assigned.roleIds, [created.id]);
    assert.ok(assigned.capabilities.includes('payables:bill:create'));

    const resolved = resolveActorCapabilities({
      moduleGrants: {},
      customCapabilities: assigned.capabilities,
      activeDuty: 'operational',
    });
    assert.ok(resolved.capabilities.includes('payables:bill:create'));
    assert.ok(resolved.capabilities.includes('payables:bill:read'));
    assert.equal(resolved.ui.workbenches.payables.visible, true);

    // Admin Duty sessions never receive operational custom capabilities (ADR-0005)
    const adminResolved = resolveActorCapabilities({
      moduleGrants: {},
      customCapabilities: assigned.capabilities,
      isErpAdmin: true,
      activeDuty: 'admin',
    });
    assert.ok(!adminResolved.capabilities.includes('payables:bill:create'));

    // Delete role cascades user_custom_roles and writes audit log
    const del = store.deleteCustomRole(created.id, admin);
    assert.equal(del.deleted, true);
    assert.deepEqual(store.listCustomRoles(), []);
    assert.deepEqual(store.getUserCustomRoles(42).roleIds, []);

    const auditActions = store.listErpAuditLogs(20).map((a) => a.action);
    assert.ok(auditActions.includes('erp.custom_role.create'));
    assert.ok(auditActions.includes('erp.custom_role.update'));
    assert.ok(auditActions.includes('erp.user_custom_roles.update'));
    assert.ok(auditActions.includes('erp.custom_role.delete'));
  } finally {
    cleanup();
  }
});
