import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrustedIdentityContext } from '../../../packages/shared-identity/index.js';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCoreMembershipLookup } from '../../../src/models/core/membership-lookup.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = '2026-12-27T00:00:00.000Z';
const POLICY = 'core-membership-policy-v1';

function identity(principalType = 'human', principalId = '42', tenantErpGuid = TENANT_A) {
  return createTrustedIdentityContext({ tenantErpGuid, principalType, principalId });
}

function setup({ tenantGuid = TENANT_A, persistedTenantGuid = TENANT_A, principal = undefined, now = () => NOW } = {}) {
  const db = openCoreDatabase(':memory:');
  const governance = createCoreGovernanceService(db);
  governance.createBook({ bookId: 'book-1', name: 'Lookup test book' });
  governance.createBook({ bookId: 'book-2', name: 'Other book' });
  if (persistedTenantGuid) {
    db.prepare('UPDATE books SET tenant_erp_guid = ?, system_book_id = ? WHERE book_id = ?')
      .run(persistedTenantGuid, 'book-1', 'book-1');
    db.prepare('UPDATE books SET tenant_erp_guid = ?, system_book_id = ? WHERE book_id = ?')
      .run(persistedTenantGuid, 'book-1', 'book-2');
  }
  const principalState = principal === undefined
    ? { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '42', isActive: true }
    : principal;
  const lookup = createCoreMembershipLookup(db, {
    resolveBookTenant: ({ bookId }) => bookId === 'book-1' || bookId === 'book-2' ? tenantGuid : null,
    resolvePrincipal: () => principalState,
    now,
  });
  return { db, lookup, principalState };
}

function insertGrant(db, {
  membershipId = 'mem-1',
  bookId = 'book-1',
  tenantErpGuid = TENANT_A,
  principalType = 'human',
  principalId = '42',
  roleKey = 'VIEWER',
  membershipStatus = 'ACTIVE',
  isActive = membershipStatus === 'ACTIVE' ? 1 : 0,
  effectiveFrom = null,
  effectiveUntil = null,
  capabilityPolicyVersion = POLICY,
  canPrepare = 0,
  canApprove = 0,
  canReleaseFunds = 0,
} = {}) {
  db.prepare(`
    INSERT INTO book_memberships (
      membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      membership_status, effective_from, effective_until, membership_version,
      capability_policy_version, created_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    membershipId, bookId, tenantErpGuid, principalType, principalId, roleKey,
    canPrepare, canApprove, canReleaseFunds, isActive, membershipStatus,
    effectiveFrom, effectiveUntil, capabilityPolicyVersion, NOW
  );
}

test('exact-book lookup returns the typed subject, active roles and persisted server-owned capabilities', () => {
  const f = setup();
  try {
    insertGrant(f.db, {
      membershipId: 'owner',
      roleKey: 'OWNER',
      canPrepare: 1,
      canApprove: 1,
      canReleaseFunds: 1,
      effectiveFrom: '2026-12-01T00:00:00.000Z',
    });
    insertGrant(f.db, { membershipId: 'auditor', roleKey: 'AUDITOR' });
    const result = f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() });
    assert.equal(result.authorized, true);
    assert.equal(result.bookId, 'book-1');
    assert.equal(result.tenantErpGuid, TENANT_A);
    assert.equal(result.principalType, 'human');
    assert.equal(result.principalId, '42');
    assert.deepEqual(result.roles, ['AUDITOR', 'OWNER']);
    assert.deepEqual(result.capabilities, {
      canPrepare: true,
      canApprove: true,
      canReleaseFunds: true,
    });
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.memberships), true);
  } finally {
    f.db.close();
  }
});

test('lookup is bound to the exact book, tenant, principal type and principal ID', () => {
  const f = setup();
  try {
    insertGrant(f.db);
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-2', identityContext: identity() }).authorized,
      false
    );
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity('human', '43') }).authorized,
      false
    );
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity('integration', '42') }).authorized,
      false
    );
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'missing', identityContext: identity() }).authorized,
      false
    );
  } finally {
    f.db.close();
  }
});

test('book tenant must independently resolve and match both persisted book binding and trusted identity', () => {
  const f = setup({ tenantGuid: TENANT_B });
  try {
    insertGrant(f.db);
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_BOOK_TENANT_MISMATCH'
    );
  } finally {
    f.db.close();
  }
});

test('persisted book tenant binding must match the independently resolved tenant', () => {
  const f = setup({ persistedTenantGuid: TENANT_B });
  try {
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_BOOK_TENANT_MISMATCH'
    );
  } finally {
    f.db.close();
  }
});

test('untrusted, malformed and unsupported principal contexts fail closed before lookup', () => {
  const f = setup();
  try {
    insertGrant(f.db);
    for (const identityContext of [
      { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '42' },
      { tenantErpGuid: TENANT_A, principalType: 'service_account', principalId: '42' },
      createTrustedIdentityContext({ tenantErpGuid: TENANT_A }),
    ]) {
      assert.equal(
        f.lookup.lookupMembership({ bookId: 'book-1', identityContext }).authorized,
        false
      );
    }
  } finally {
    f.db.close();
  }
});

test('supported integration principals receive only their persisted read-only membership capabilities', () => {
  const f = setup({
    principal: {
      tenantErpGuid: TENANT_A,
      principalType: 'integration',
      principalId: '7',
      isActive: true,
    },
  });
  try {
    insertGrant(f.db, {
      principalType: 'integration',
      principalId: '7',
      roleKey: 'VIEWER',
    });
    const result = f.lookup.lookupMembership({
      bookId: 'book-1',
      identityContext: identity('integration', '7'),
    });
    assert.equal(result.authorized, true);
    assert.deepEqual(result.roles, ['VIEWER']);
    assert.deepEqual(result.capabilities, {
      canPrepare: false,
      canApprove: false,
      canReleaseFunds: false,
    });
  } finally {
    f.db.close();
  }
});

test('missing, disabled, cross-tenant or mismatched principals fail closed', () => {
  for (const principalState of [
    null,
    { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '42', isActive: false },
    { tenantErpGuid: TENANT_B, principalType: 'human', principalId: '42', isActive: true },
    { tenantErpGuid: TENANT_A, principalType: 'integration', principalId: '42', isActive: true },
  ]) {
    const f = setup({ principal: principalState });
    try {
      insertGrant(f.db);
      assert.equal(
        f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
        false
      );
    } finally {
      f.db.close();
    }
  }
});

test('pending, suspended, revoked and expired grants never authorize', () => {
  for (const [membershipStatus, isActive] of [
    ['PENDING', 0],
    ['SUSPENDED', 0],
    ['REVOKED', 0],
    ['EXPIRED', 0],
  ]) {
    const f = setup();
    try {
      insertGrant(f.db, { membershipStatus, isActive });
      assert.equal(
        f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
        false,
        membershipStatus
      );
    } finally {
      f.db.close();
    }
  }
});

test('revocation of an active grant is visible on the very next lookup', () => {
  const f = setup();
  try {
    insertGrant(f.db);
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
      true
    );
    f.db.prepare(`
      UPDATE book_memberships
      SET membership_status = 'REVOKED',
          is_active = 0,
          membership_version = membership_version + 1,
          updated_at = ?
      WHERE membership_id = 'mem-1'
    `).run(NOW);
    const afterRevocation = f.lookup.lookupMembership({
      bookId: 'book-1',
      identityContext: identity(),
    });
    assert.equal(afterRevocation.authorized, false);
    assert.equal(afterRevocation.reasonCode, 'CORE_MEMBERSHIP_NOT_ACTIVE');
  } finally {
    f.db.close();
  }
});

test('future-effective and elapsed grants are denied using the current UTC instant', () => {
  for (const window of [
    { effectiveFrom: '2026-12-28T00:00:00.000Z' },
    { effectiveFrom: '2026-12-01T00:00:00.000Z', effectiveUntil: '2026-12-27T00:00:00.000Z' },
  ]) {
    const f = setup();
    try {
      insertGrant(f.db, window);
      assert.equal(
        f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
        false
      );
    } finally {
      f.db.close();
    }
  }
});

test('disabled principal and persisted suspension are visible on the next lookup', () => {
  const f = setup();
  try {
    insertGrant(f.db);
    assert.equal(f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized, true);
    f.principalState.isActive = false;
    assert.equal(f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized, false);
  } finally {
    f.db.close();
  }

  const g = setup();
  try {
    insertGrant(g.db);
    assert.equal(g.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized, true);
    g.db.prepare(`
      UPDATE book_memberships
      SET membership_status = 'SUSPENDED', is_active = 0, membership_version = 2, updated_at = ?
      WHERE membership_id = 'mem-1'
    `).run(NOW);
    assert.equal(g.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized, false);
  } finally {
    g.db.close();
  }
});

test('legacy actor-only rows are never selected as typed memberships', () => {
  const f = setup();
  try {
    f.db.prepare(`
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, role_key, can_prepare, can_approve,
        can_release_funds, is_active, membership_status, membership_version, created_at
      ) VALUES ('legacy', 'book-1', '42', 'OWNER', 1, 1, 1, 1, 'UNRESOLVED', 1, ?)
    `).run(NOW);
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
      false
    );
  } finally {
    f.db.close();
  }
});

test('unsupported capability policy and duplicate active role state fail closed', () => {
  const f = setup();
  try {
    insertGrant(f.db, { capabilityPolicyVersion: 'unknown-policy-v99' });
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_MEMBERSHIP_STATE_INVALID'
    );
  } finally {
    f.db.close();
  }

  const g = setup();
  try {
    g.db.exec('DROP INDEX idx_core_memberships_typed_current_subject');
    insertGrant(g.db, { membershipId: 'duplicate-1' });
    insertGrant(g.db, { membershipId: 'duplicate-2' });
    assert.equal(
      g.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_MEMBERSHIP_AMBIGUOUS'
    );
  } finally {
    g.db.close();
  }
});

test('malformed persisted active membership windows deny the whole principal result', () => {
  const f = setup();
  try {
    insertGrant(f.db, { membershipId: 'bad-window', roleKey: 'AUDITOR', effectiveFrom: 'not-a-date' });
    insertGrant(f.db, { membershipId: 'otherwise-valid', roleKey: 'VIEWER' });
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_MEMBERSHIP_STATE_INVALID'
    );
  } finally {
    f.db.close();
  }
});

test('archived books, invalid clocks, asynchronous resolvers and database failures fail closed', () => {
  const f = setup({ now: () => 'not-a-time' });
  try {
    insertGrant(f.db);
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_LOOKUP_CLOCK_INVALID'
    );
    f.db.prepare("UPDATE books SET status = 'ARCHIVED' WHERE book_id = 'book-1'").run();
    assert.equal(
      f.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
      'CORE_BOOK_NOT_ACTIVE'
    );
  } finally {
    f.db.close();
  }

  const g = setup();
  try {
    insertGrant(g.db);
    const asyncLookup = createCoreMembershipLookup(g.db, {
      resolveBookTenant: async () => TENANT_A,
      resolvePrincipal: () => ({ tenantErpGuid: TENANT_A, principalType: 'human', principalId: '42', isActive: true }),
      now: () => NOW,
    });
    assert.equal(
      asyncLookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
      false
    );
    const rejectedAsyncLookup = createCoreMembershipLookup(g.db, {
      resolveBookTenant: async () => { throw new Error('resolver unavailable'); },
      resolvePrincipal: () => ({ tenantErpGuid: TENANT_A, principalType: 'human', principalId: '42', isActive: true }),
      now: () => NOW,
    });
    assert.equal(
      rejectedAsyncLookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).authorized,
      false
    );
  } finally {
    g.db.close();
  }

  const h = setup();
  insertGrant(h.db);
  h.db.close();
  assert.equal(
    h.lookup.lookupMembership({ bookId: 'book-1', identityContext: identity() }).reasonCode,
    'CORE_MEMBERSHIP_LOOKUP_UNAVAILABLE'
  );
});
