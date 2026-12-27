import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTrustedIdentityContext } from '../../../packages/shared-identity/index.js';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreAuditService } from '../../../src/models/core/audit.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCoreMembershipProvisioner } from '../../../src/models/core/membership-provisioning.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-12-27T00:00:00.000Z';

function identity(principalType = 'human', principalId = '1', tenantErpGuid = TENANT_A) {
  return createTrustedIdentityContext({ tenantErpGuid, principalType, principalId });
}

function setup({ profileMode = 'MULTI_USER_SOD', tenantGuid = TENANT_A } = {}) {
  const db = openCoreDatabase(':memory:');
  const governance = createCoreGovernanceService(db);
  governance.createBook({
    bookId: 'book-1',
    name: 'Test book',
    profileMode,
  });
  const principals = new Map([
    [`human:1:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '1', isActive: true }],
    [`human:2:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '2', isActive: true }],
    [`human:3:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '3', isActive: false }],
    [`human:4:${TENANT_A}`, { tenantErpGuid: TENANT_B, principalType: 'human', principalId: '4', isActive: true }],
    [`human:5:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '5', isActive: true }],
    [`integration:7:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'integration', principalId: '7', isActive: true }],
    [`service_account:9:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'service_account', principalId: '9', isActive: true }],
  ]);
  const provisioner = createCoreMembershipProvisioner(db, {
    resolveBookTenant: () => tenantGuid,
    resolvePrincipal: ({ tenantErpGuid, principalType, principalId }) =>
      principals.get(`${principalType}:${principalId}:${tenantErpGuid}`) || null,
    verifyBookCreation: ({ creationContext }) => creationContext?.verified === true,
    now: () => NOW,
  });
  const ownerIdentity = identity();
  return { db, governance, principals, provisioner, ownerIdentity };
}

function bootstrap(fixture, overrides = {}) {
  return fixture.provisioner.bootstrapBookOwner({
    bookId: 'book-1',
    identityContext: fixture.ownerIdentity,
    creationContext: { verified: true },
    requestId: 'req-bootstrap',
    ...overrides,
  });
}

function request(fixture, overrides = {}) {
  return fixture.provisioner.requestMembership({
    bookId: 'book-1',
    identityContext: fixture.ownerIdentity,
    principalType: 'human',
    principalId: '2',
    roleKey: 'PREPARER',
    idempotencyKey: 'idem-1',
    requestId: 'req-grant',
    ...overrides,
  });
}

test('trusted book-creation bootstrap binds the tenant and establishes exactly one active human OWNER', () => {
  const f = setup();
  try {
    const result = bootstrap(f);
    assert.equal(result.membershipStatus, 'ACTIVE');
    assert.equal(result.roleKey, 'OWNER');
    assert.equal(result.canPrepare, true);
    assert.equal(result.canApprove, true);
    assert.equal(result.canReleaseFunds, true);
    assert.equal(f.db.prepare('SELECT tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?').get('book-1').tenantErpGuid, TENANT_A);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_memberships WHERE book_id = ? AND membership_status = ?').get('book-1', 'ACTIVE').count, 1);
    assert.equal(createCoreAuditService(f.db).verifyAuditChain('book-1').valid, true);
    assert.equal(bootstrap(f).replayed, true);
  } finally {
    f.db.close();
  }
});

test('first OWNER bootstrap rejects an untrusted creator and an unverified book-creation context without writes', () => {
  const f = setup();
  try {
    assert.throws(
      () => f.provisioner.bootstrapBookOwner({
        bookId: 'book-1',
        identityContext: { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '1' },
        creationContext: { verified: true },
        requestId: 'req-untrusted',
      }),
      (error) => error.code === 'CORE_TRUSTED_IDENTITY_REQUIRED'
    );
    assert.throws(
      () => bootstrap(f, { creationContext: { verified: false } }),
      (error) => error.code === 'CORE_BOOK_BOOTSTRAP_FORBIDDEN'
    );
    assert.equal(f.db.prepare('SELECT tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?').get('book-1').tenantErpGuid, null);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_memberships').get().count, 0);
  } finally {
    f.db.close();
  }
});

test('book tenant is independently resolved and cannot be bound to a different request tenant', () => {
  const f = setup({ tenantGuid: TENANT_B });
  try {
    assert.throws(
      () => bootstrap(f),
      (error) => error.code === 'CORE_BOOK_TENANT_MISMATCH'
    );
    assert.equal(f.db.prepare('SELECT tenant_erp_guid AS tenantErpGuid FROM books WHERE book_id = ?').get('book-1').tenantErpGuid, null);
  } finally {
    f.db.close();
  }
});

test('book selection is exact and a membership in another book grants no provisioning authority', () => {
  const f = setup();
  try {
    bootstrap(f);
    assert.throws(
      () => request(f, { bookId: 'missing-book', idempotencyKey: 'missing-book' }),
      (error) => error.code === 'CORE_BOOK_NOT_FOUND'
    );
    f.governance.createBook({
      bookId: 'book-2',
      name: 'Other book',
      baseCurrency: 'AUD',
      tenantErpGuid: TENANT_A,
      systemBookId: 'book-1',
    });
    f.db.prepare(`
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
        role_key, can_prepare, can_approve, can_release_funds, is_active,
        membership_status, effective_from, effective_until, membership_version,
        capability_policy_version, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, 1, 1, 1, 1, 'ACTIVE', ?, NULL, 1, ?, ?, NULL)
    `).run('owner-book-2', 'book-2', TENANT_A, 'human', '5', 'OWNER', NOW, 'core-membership-policy-v1', NOW);
    assert.throws(
      () => request(f, { identityContext: identity('human', '5'), idempotencyKey: 'cross-book' }),
      (error) => error.code === 'CORE_MEMBERSHIP_GRANT_FORBIDDEN'
    );
  } finally {
    f.db.close();
  }
});

test('only a current exact-book OWNER or ADMIN can request a grant', () => {
  const f = setup();
  try {
    bootstrap(f);
    const outsider = identity('human', '99');
    assert.throws(
      () => request(f, { identityContext: outsider }),
      (error) => error.code === 'CORE_MEMBERSHIP_GRANT_FORBIDDEN'
    );
    assert.throws(
      () => request(f, { roleKey: 'ADMIN', idempotencyKey: 'idem-admin' }),
      (error) => error.code === 'CORE_MEMBERSHIP_ROLE_REQUIRES_APPROVAL'
    );
  } finally {
    f.db.close();
  }
});

test('provisioning creates a non-authorising PENDING grant with server-derived capabilities', () => {
  const f = setup();
  try {
    bootstrap(f);
    const result = request(f, { canApprove: true, canReleaseFunds: true, isActive: true });
    assert.equal(result.statusCode, 202);
    assert.equal(result.replayed, false);
    assert.equal(result.body.membershipStatus, 'PENDING');
    assert.equal(result.body.isActive, false);
    assert.equal(result.body.canPrepare, true);
    assert.equal(result.body.canApprove, false);
    assert.equal(result.body.canReleaseFunds, false);
    const row = f.db.prepare(`
      SELECT actor_id AS actorId, membership_status AS membershipStatus,
             is_active AS isActive, can_prepare AS canPrepare,
             can_approve AS canApprove, can_release_funds AS canReleaseFunds,
             membership_version AS membershipVersion
      FROM book_memberships WHERE membership_id = ?
    `).get(result.body.membershipId);
    assert.deepEqual({ ...row }, {
      actorId: null,
      membershipStatus: 'PENDING',
      isActive: 0,
      canPrepare: 1,
      canApprove: 0,
      canReleaseFunds: 0,
      membershipVersion: 1,
    });
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE scope_key = ?').get('core.membership.provision').count, 1);
    assert.throws(
      () => f.db.prepare('UPDATE book_memberships SET can_approve = 1 WHERE membership_id = ?').run(result.body.membershipId),
      /membership_version/
    );
    assert.equal(createCoreAuditService(f.db).verifyAuditChain('book-1').valid, true);
  } finally {
    f.db.close();
  }
});

test('membership requests are idempotent and reject changed payloads or duplicate grants under a new key', () => {
  const f = setup();
  try {
    bootstrap(f);
    const first = request(f);
    const replay = request(f);
    assert.equal(replay.replayed, true);
    assert.equal(replay.resourceId, first.resourceId);
    assert.throws(
      () => request(f, { roleKey: 'VIEWER' }),
      (error) => error.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH'
    );
    assert.throws(
      () => request(f, { idempotencyKey: 'idem-2' }),
      (error) => error.code === 'CORE_MEMBERSHIP_GRANT_EXISTS'
    );
    assert.equal(f.provisioner.updateMembership, undefined);
  } finally {
    f.db.close();
  }
});

test('disabled, unknown, cross-tenant and unsupported target principals fail closed', () => {
  const f = setup();
  try {
    bootstrap(f);
    assert.throws(
      () => request(f, { principalId: '3', idempotencyKey: 'disabled' }),
      (error) => error.code === 'CORE_PRINCIPAL_UNAVAILABLE'
    );
    assert.throws(
      () => request(f, { principalId: '404', idempotencyKey: 'unknown' }),
      (error) => error.code === 'CORE_PRINCIPAL_UNAVAILABLE'
    );
    assert.throws(
      () => request(f, { principalId: '4', idempotencyKey: 'cross-tenant-target' }),
      (error) => error.code === 'CORE_PRINCIPAL_UNAVAILABLE'
    );
    assert.throws(
      () => request(f, { principalType: 'service_account', principalId: '9', idempotencyKey: 'service' }),
      (error) => error.code === 'CORE_PRINCIPAL_TYPE_UNSUPPORTED'
    );
    assert.throws(
      () => request(f, { principalType: 'human', principalId: '2', identityContext: identity('human', '1', TENANT_B), idempotencyKey: 'wrong-tenant' }),
      (error) => error.code === 'CORE_BOOK_TENANT_MISMATCH'
    );
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_memberships WHERE membership_status = ?').get('PENDING').count, 0);
  } finally {
    f.db.close();
  }
});

test('integration principals are limited to read-only grants and service accounts remain unsupported', () => {
  const f = setup();
  try {
    bootstrap(f);
    const result = request(f, {
      principalType: 'integration',
      principalId: '7',
      roleKey: 'VIEWER',
      idempotencyKey: 'integration-viewer',
    });
    assert.equal(result.body.membershipStatus, 'PENDING');
    assert.equal(result.body.principalType, 'integration');
    assert.equal(result.body.canPrepare, false);
    assert.equal(result.body.canApprove, false);
    assert.equal(result.body.canReleaseFunds, false);
    assert.throws(
      () => request(f, { principalType: 'integration', principalId: '7', roleKey: 'PREPARER', idempotencyKey: 'integration-preparer' }),
      (error) => error.code === 'CORE_INTEGRATION_MEMBERSHIP_ROLE_FORBIDDEN'
    );
  } finally {
    f.db.close();
  }
});

test('PERSONAL_BOOK and SOLE_TRADER profile limits are enforced by the writer', () => {
  const personal = setup({ profileMode: 'PERSONAL_BOOK' });
  try {
    bootstrap(personal);
    assert.throws(
      () => request(personal, { idempotencyKey: 'personal-grant' }),
      (error) => error.code === 'CORE_PERSONAL_BOOK_MEMBERSHIP_FORBIDDEN'
    );
  } finally {
    personal.db.close();
  }

  const sole = setup({ profileMode: 'SOLE_TRADER' });
  try {
    bootstrap(sole);
    assert.throws(
      () => request(sole, { roleKey: 'PREPARER', idempotencyKey: 'sole-preparer' }),
      (error) => error.code === 'CORE_SOLE_TRADER_MEMBERSHIP_ROLE_FORBIDDEN'
    );
    const result = request(sole, { roleKey: 'AUDITOR', idempotencyKey: 'sole-auditor' });
    assert.equal(result.body.membershipStatus, 'PENDING');
  } finally {
    sole.db.close();
  }
});

test('separate provisioner instances on distinct SQLite connections cannot create duplicate exact-subject grants', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-core-membership-'));
  const dbPath = path.join(directory, 'core.db');
  const db1 = openCoreDatabase(dbPath);
  const db2 = openCoreDatabase(dbPath);
  try {
    const governance = createCoreGovernanceService(db1);
    governance.createBook({ bookId: 'book-shared', name: 'Shared connection test' });
    const principals = new Map([
      [`human:1:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '1', isActive: true }],
      [`human:2:${TENANT_A}`, { tenantErpGuid: TENANT_A, principalType: 'human', principalId: '2', isActive: true }],
    ]);
    const dependencies = {
      resolveBookTenant: () => TENANT_A,
      resolvePrincipal: ({ tenantErpGuid, principalType, principalId }) =>
        principals.get(`${principalType}:${principalId}:${tenantErpGuid}`) || null,
      verifyBookCreation: () => true,
      now: () => NOW,
    };
    const provisioner1 = createCoreMembershipProvisioner(db1, dependencies);
    const provisioner2 = createCoreMembershipProvisioner(db2, dependencies);
    const ownerIdentity = identity();
    provisioner1.bootstrapBookOwner({
      bookId: 'book-shared',
      identityContext: ownerIdentity,
      creationContext: { verified: true },
      requestId: 'req-shared-bootstrap',
    });
    const baseRequest = {
      bookId: 'book-shared',
      identityContext: ownerIdentity,
      principalType: 'human',
      principalId: '2',
      roleKey: 'PREPARER',
    };
    const outcomes = await Promise.all([
      Promise.resolve().then(() => provisioner1.requestMembership({
        ...baseRequest,
        idempotencyKey: 'shared-connection-a',
        requestId: 'req-shared-a',
      })).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
      Promise.resolve().then(() => provisioner2.requestMembership({
        ...baseRequest,
        idempotencyKey: 'shared-connection-b',
        requestId: 'req-shared-b',
      })).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.ok).length, 1);
    assert.equal(outcomes.filter((outcome) => !outcome.ok && outcome.error.code === 'CORE_MEMBERSHIP_GRANT_EXISTS').length, 1);
    assert.equal(db1.prepare(`
      SELECT COUNT(*) AS count FROM book_memberships
      WHERE book_id = ? AND principal_type = 'human' AND principal_id = '2'
        AND role_key = 'PREPARER' AND membership_status = 'PENDING'
    `).get('book-shared').count, 1);
  } finally {
    db2.close();
    db1.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('membership row and idempotency record roll back together when append-only audit fails', () => {
  const f = setup();
  try {
    bootstrap(f);
    f.db.exec(`
      CREATE TRIGGER fail_core_membership_audit
      BEFORE INSERT ON audit_log_entries
      WHEN NEW.action_type = 'CORE_MEMBERSHIP_REQUESTED'
      BEGIN
        SELECT RAISE(ABORT, 'injected audit failure');
      END;
    `);
    assert.throws(
      () => request(f),
      /injected audit failure/
    );
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_memberships WHERE membership_status = ?').get('PENDING').count, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE scope_key = ?').get('core.membership.provision').count, 0);
  } finally {
    f.db.close();
  }
});
