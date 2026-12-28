import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERMISSION_KEYS,
  PREDEFINED_ROLES,
  canonicalizePermissionKey,
  normalizePermissionsList,
  actorHasPermission,
} from '../../../src/models/auth/permissions.js';
import {
  PLATFORM_GOVERNANCE_CATALOG,
  MODULE_ROLE_CATALOG,
  evaluateSodConflicts,
} from '../../../src/models/erp/sod-conflict-matrix.js';
import {
  AUTHORITATIVE_AUTHORIZATION_MODEL,
  PERMISSION_TO_ADR0012_MAP,
  resolvePermissionTarget,
  resolveLegacyRoleAuthority,
} from '../../../src/models/auth/permission-bridge.js';

test('#145 AC-01.1 & AC-02.1: 100% of flat permission keys map to ADR-0012 module or Platform/IAM targets with zero drift', () => {
  assert.equal(AUTHORITATIVE_AUTHORIZATION_MODEL.operationalModules, 'erp.db:user_module_grants');
  assert.equal(AUTHORITATIVE_AUTHORIZATION_MODEL.platformGovernance, 'PLATFORM_GOVERNANCE_CATALOG');

  for (const key of ALL_PERMISSION_KEYS) {
    const target = resolvePermissionTarget(key);
    assert.ok(target, `Permission key "${key}" is missing from PERMISSION_TO_ADR0012_MAP`);
    assert.doesNotMatch(target.canonicalKey, /:/, `Canonical permission key "${target.canonicalKey}" must use dot notation`);
    if (target.scope === 'module') {
      assert.ok(target.moduleKey in MODULE_ROLE_CATALOG, `Unknown moduleKey "${target.moduleKey}" for "${key}"`);
    } else if (target.scope === 'platform_iam') {
      assert.ok(target.governanceDomain in PLATFORM_GOVERNANCE_CATALOG, `Unknown governanceDomain "${target.governanceDomain}" for "${key}"`);
    } else {
      assert.fail(`Unexpected scope "${target.scope}" for "${key}"`);
    }
  }

  // Verify no orphaned keys exist in PERMISSION_TO_ADR0012_MAP
  const canonicalSet = new Set(ALL_PERMISSION_KEYS.map(canonicalizePermissionKey));
  for (const mappedKey of Object.keys(PERMISSION_TO_ADR0012_MAP)) {
    assert.ok(canonicalSet.has(mappedKey), `Orphaned key "${mappedKey}" in PERMISSION_TO_ADR0012_MAP`);
  }
});

test('#145 AC-01.1: books.control_account_override and legacy books:control_account_override resolve identically', () => {
  assert.equal(canonicalizePermissionKey('books:control_account_override'), 'books.control_account_override');
  assert.equal(canonicalizePermissionKey('books.control_account_override'), 'books.control_account_override');

  const legacyActor = { permissions: ['books:control_account_override'] };
  const canonicalActor = { permissions: ['books.control_account_override'] };
  assert.equal(actorHasPermission(legacyActor, 'books.control_account_override'), true);
  assert.equal(actorHasPermission(legacyActor, 'books:control_account_override'), true);
  assert.equal(actorHasPermission(canonicalActor, 'books.control_account_override'), true);
  assert.equal(actorHasPermission(canonicalActor, 'books:control_account_override'), true);

  assert.deepEqual(
    normalizePermissionsList(['books.control_account_override', 'books:control_account_override']),
    ['books:control_account_override']
  );

  const targetFromLegacy = resolvePermissionTarget('books:control_account_override');
  const targetFromCanonical = resolvePermissionTarget('books.control_account_override');
  assert.deepEqual(targetFromLegacy, targetFromCanonical);
  assert.equal(targetFromCanonical.moduleKey, 'books');
  assert.equal(targetFromCanonical.domainRole, 'control_overrider');
});

test('#145 AC-01.2 & AC-02.1: every predefined role resolves cleanly with IT/IAM duty segregated from financial posting and clean SoD for controller, accountant, and ap_specialist', () => {
  for (const role of PREDEFINED_ROLES) {
    const resolved = resolveLegacyRoleAuthority(role.key);
    assert.ok(resolved, `Predefined role "${role.key}" failed to resolve`);
    assert.equal(resolved.roleKey, role.key);
  }

  // IT/IAM roles must have zero operational financial module grants
  for (const iamRole of ['it_admin', 'security_admin']) {
    const resolved = resolveLegacyRoleAuthority(iamRole);
    assert.equal(resolved.isPlatformOnly, true, `${iamRole} must be platform-only`);
    assert.equal(resolved.duty, 'admin', `${iamRole} must require admin duty`);
    assert.deepEqual(resolved.moduleGrants, {}, `${iamRole} must have zero operational financial grants`);
    assert.ok(resolved.platformCapabilities.includes('users.manage'));
  }

  // Reconciled ap_specialist maps to Payables ap_clerk, NOT Books journal_preparer
  const ap = resolveLegacyRoleAuthority('ap_specialist');
  assert.equal(ap.moduleGrants.payables?.operationalRole, 'operator');
  assert.equal(ap.moduleGrants.payables?.domainRole, 'ap_clerk');
  assert.notEqual(ap.moduleGrants.books?.domainRole, 'journal_preparer');

  // Reconciled controller, accountant, and ap_specialist must have 0 CRITICAL/HIGH SoD conflicts under DUAL_DUTY_MAKER_CHECKER
  for (const cleanRole of ['controller', 'accountant', 'ap_specialist']) {
    const resolved = resolveLegacyRoleAuthority(cleanRole);
    const sod = evaluateSodConflicts({
      governanceMode: 'DUAL_DUTY_MAKER_CHECKER',
      actorUserId: 1,
      targetUserId: 2,
      isErpAdmin: false,
      proposedModules: resolved.moduleGrants,
    });
    const blocking = sod.conflicts.filter((c) => c.severity === 'CRITICAL' || c.severity === 'HIGH');
    assert.deepEqual(
      blocking,
      [],
      `Reconciled ADR-0012 mapping for "${cleanRole}" must have 0 CRITICAL/HIGH SoD conflicts, got: ${JSON.stringify(blocking)}`
    );
  }
});
