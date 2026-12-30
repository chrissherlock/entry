/**
 * Bounded internal Core membership provisioning.
 *
 * This module creates the first OWNER only through an explicitly verified
 * book-creation context. Subsequent requests create non-authorising PENDING
 * grants. Invitation acceptance, independent approval and lifecycle changes
 * remain outside this module.
 */
import crypto from 'node:crypto';
import { isTrustedIdentityContext } from '../../../packages/shared-identity/index.js';
import { utcNowIso, withTransaction } from '../../../packages/shared-runtime/index.js';
import { CoreError } from './db.js';
import { createCoreAuditService } from './audit.js';
import { createCoreIdempotencyService } from './idempotency.js';

const TENANT_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRINCIPAL_ID_RE = /^[1-9][0-9]*$/;
const MEMBERSHIP_POLICY_VERSION = 'core-membership-policy-v1';

const ROLE_CAPABILITIES = Object.freeze({
  PREPARER: Object.freeze({ canPrepare: true, canApprove: false, canReleaseFunds: false }),
  AUDITOR: Object.freeze({ canPrepare: false, canApprove: false, canReleaseFunds: false }),
  VIEWER: Object.freeze({ canPrepare: false, canApprove: false, canReleaseFunds: false }),
});

function fail(message, status, code) {
  throw new CoreError(message, status, code);
}

function canonicalTenantGuid(value) {
  const guid = String(value ?? '').trim().toLowerCase();
  if (!TENANT_GUID_RE.test(guid)) fail('A canonical tenant ERP GUID is required.', 403, 'CORE_TENANT_IDENTITY_REQUIRED');
  return guid;
}

function canonicalPrincipal(identity, { requireHuman = false } = {}) {
  if (!isTrustedIdentityContext(identity) || !Object.isFrozen(identity)) {
    fail('A trusted server-created identity context is required.', 401, 'CORE_TRUSTED_IDENTITY_REQUIRED');
  }
  const tenantErpGuid = canonicalTenantGuid(identity.tenantErpGuid);
  const principalType = String(identity.principalType ?? '');
  const principalId = String(identity.principalId ?? '');
  if (!['human', 'integration'].includes(principalType) || (requireHuman && principalType !== 'human')) {
    fail('This Core membership operation requires a supported human or integration principal.', 403, 'CORE_PRINCIPAL_TYPE_UNSUPPORTED');
  }
  if (!PRINCIPAL_ID_RE.test(principalId) || !Number.isSafeInteger(Number(principalId))) {
    fail('A canonical tenant-local principal ID is required.', 403, 'CORE_PRINCIPAL_ID_INVALID');
  }
  return Object.freeze({ tenantErpGuid, principalType, principalId });
}

function canonicalTargetPrincipal(tenantErpGuid, principalType, principalId) {
  const cleanType = String(principalType ?? '');
  const cleanId = String(principalId ?? '');
  if (!['human', 'integration'].includes(cleanType)) {
    fail('Only supported human and integration principals may receive Core membership.', 403, 'CORE_PRINCIPAL_TYPE_UNSUPPORTED');
  }
  if (!PRINCIPAL_ID_RE.test(cleanId) || !Number.isSafeInteger(Number(cleanId))) {
    fail('A canonical tenant-local target principal ID is required.', 400, 'CORE_PRINCIPAL_ID_INVALID');
  }
  return Object.freeze({ tenantErpGuid, principalType: cleanType, principalId: cleanId });
}

function resolveSynchronously(resolver, args, code, message) {
  const result = resolver(args);
  if (result && typeof result.then === 'function') {
    fail(message, 500, code);
  }
  return result;
}

function assertResolvedPrincipal(resolvePrincipal, identity) {
  if (!['human', 'integration'].includes(identity.principalType)) {
    fail('Service-account membership is unavailable until its receiver contract is implemented.', 403, 'CORE_PRINCIPAL_TYPE_UNSUPPORTED');
  }
  const record = resolveSynchronously(
    resolvePrincipal,
    { ...identity },
    'CORE_PRINCIPAL_RESOLVER_ASYNC',
    'The Core principal resolver must be synchronous within the membership transaction.'
  );
  if (
    !record ||
    record.isActive !== true ||
    String(record.tenantErpGuid ?? '').trim().toLowerCase() !== identity.tenantErpGuid ||
    String(record.principalType ?? '') !== identity.principalType ||
    String(record.principalId ?? '') !== identity.principalId
  ) {
    fail('The target principal is missing, disabled, ambiguous or not bound to this tenant.', 403, 'CORE_PRINCIPAL_UNAVAILABLE');
  }
  return record;
}

function isWithinEffectiveWindow(row, now) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) return false;
  if (row.effectiveFrom) {
    const fromMs = Date.parse(row.effectiveFrom);
    if (!Number.isFinite(fromMs) || nowMs < fromMs) return false;
  }
  if (row.effectiveUntil) {
    const untilMs = Date.parse(row.effectiveUntil);
    if (!Number.isFinite(untilMs) || nowMs >= untilMs) return false;
  }
  return true;
}

export function createCoreMembershipProvisioner(db, {
  resolveBookTenant,
  resolvePrincipal,
  verifyBookCreation,
  now = utcNowIso,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('A Core database connection is required.');
  }
  if (
    typeof resolveBookTenant !== 'function' ||
    typeof resolvePrincipal !== 'function' ||
    typeof verifyBookCreation !== 'function'
  ) {
    throw new TypeError('Trusted book-tenant, principal and book-creation resolvers are required.');
  }

  const audit = createCoreAuditService(db);
  const idempotency = createCoreIdempotencyService(db);

  function getBook(bookId) {
    const row = db.prepare(`
      SELECT book_id AS bookId, tenant_erp_guid AS tenantErpGuid,
             profile_mode AS profileMode, status
      FROM books WHERE book_id = ?
    `).get(String(bookId ?? '').trim());
    if (!row) fail('The target Core book does not exist.', 404, 'CORE_BOOK_NOT_FOUND');
    if (row.status !== 'ACTIVE') fail('Archived Core books cannot receive ordinary membership grants.', 409, 'CORE_BOOK_NOT_ACTIVE');
    return row;
  }

  function resolveBookTenantGuid(bookId) {
    const value = resolveSynchronously(
      resolveBookTenant,
      { bookId },
      'CORE_BOOK_TENANT_RESOLVER_ASYNC',
      'The trusted book-tenant resolver must be synchronous.'
    );
    return canonicalTenantGuid(typeof value === 'string' ? value : value?.tenantErpGuid);
  }

  function assertBoundBookTenant(book, tenantErpGuid) {
    if (!book.tenantErpGuid) {
      fail('The Core book has no trusted tenant binding; only the verified book-creation bootstrap may establish it.', 409, 'CORE_BOOK_TENANT_UNBOUND');
    }
    if (String(book.tenantErpGuid).toLowerCase() !== tenantErpGuid) {
      fail('The Core book tenant does not match the independently resolved tenant.', 403, 'CORE_BOOK_TENANT_MISMATCH');
    }
  }

  function assertGrantorAuthority(bookId, identity, at) {
    const rows = db.prepare(`
      SELECT role_key AS roleKey, effective_from AS effectiveFrom,
             effective_until AS effectiveUntil
      FROM book_memberships
      WHERE book_id = ? AND tenant_erp_guid = ?
        AND principal_type = ? AND principal_id = ?
        AND membership_status = 'ACTIVE' AND is_active = 1
    `).all(bookId, identity.tenantErpGuid, identity.principalType, identity.principalId);
    const effective = rows.filter((row) => isWithinEffectiveWindow(row, at));
    const authorityRole = effective.some((row) => row.roleKey === 'OWNER')
      ? 'OWNER'
      : effective.some((row) => row.roleKey === 'ADMIN') ? 'ADMIN' : null;
    if (!authorityRole) {
      fail('Only an active exact-book OWNER or ADMIN may request a membership grant.', 403, 'CORE_MEMBERSHIP_GRANT_FORBIDDEN');
    }
    return authorityRole;
  }

  function insertMembership({
    bookId,
    tenantErpGuid,
    principal,
    roleKey,
    membershipStatus,
    capabilities,
    createdAt,
  }) {
    const membershipId = `mem_${crypto.randomBytes(12).toString('hex')}`;
    db.prepare(`
      INSERT INTO book_memberships (
        membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
        role_key, can_prepare, can_approve, can_release_funds, is_active,
        membership_status, effective_from, effective_until, membership_version,
        capability_policy_version, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, NULL)
    `).run(
      membershipId,
      bookId,
      tenantErpGuid,
      principal.principalType,
      principal.principalId,
      roleKey,
      capabilities.canPrepare ? 1 : 0,
      capabilities.canApprove ? 1 : 0,
      capabilities.canReleaseFunds ? 1 : 0,
      membershipStatus === 'ACTIVE' ? 1 : 0,
      membershipStatus,
      membershipStatus === 'ACTIVE' ? createdAt : null,
      MEMBERSHIP_POLICY_VERSION,
      createdAt
    );
    return {
      membershipId,
      bookId,
      tenantErpGuid,
      principalType: principal.principalType,
      principalId: principal.principalId,
      roleKey,
      membershipStatus,
      membershipVersion: 1,
      capabilityPolicyVersion: MEMBERSHIP_POLICY_VERSION,
      ...capabilities,
      isActive: membershipStatus === 'ACTIVE',
      createdAt,
    };
  }

  function appendProvisioningAudit({ book, actor, membership, actionType, requestId, correlationId = null }) {
    audit.appendAuditEntry({
      bookId: book.bookId,
      actorId: `${actor.principalType}:${actor.principalId}`,
      profileMode: book.profileMode,
      actionType,
      entityType: 'core_book_membership',
      entityId: membership.membershipId,
      requestId: String(requestId),
      correlationId,
      afterState: {
        membershipId: membership.membershipId,
        bookId: membership.bookId,
        tenantErpGuid: membership.tenantErpGuid,
        principalType: membership.principalType,
        principalId: membership.principalId,
        roleKey: membership.roleKey,
        membershipStatus: membership.membershipStatus,
        membershipVersion: membership.membershipVersion,
        capabilityPolicyVersion: membership.capabilityPolicyVersion,
        canPrepare: membership.canPrepare,
        canApprove: membership.canApprove,
        canReleaseFunds: membership.canReleaseFunds,
      },
    });
  }

  function bootstrapBookOwner({
    bookId,
    identityContext,
    creationContext,
    requestId,
    correlationId = null,
  } = {}) {
    const actor = canonicalPrincipal(identityContext, { requireHuman: true });
    if (!String(requestId ?? '').trim()) fail('requestId is required for the book-owner bootstrap audit.', 400, 'CORE_REQUEST_ID_REQUIRED');
    const tenantErpGuid = resolveBookTenantGuid(bookId);
    if (actor.tenantErpGuid !== tenantErpGuid) {
      fail('The authenticated creator does not belong to the independently resolved book tenant.', 403, 'CORE_BOOK_TENANT_MISMATCH');
    }
    assertResolvedPrincipal(resolvePrincipal, actor);
    const creationVerified = resolveSynchronously(
      verifyBookCreation,
      { bookId: String(bookId), identityContext: actor, creationContext },
      'CORE_BOOK_CREATION_VERIFIER_ASYNC',
      'The trusted book-creation verifier must be synchronous.'
    );
    if (creationVerified !== true) {
      fail('The first OWNER must be established by the trusted book-creation path.', 403, 'CORE_BOOK_BOOTSTRAP_FORBIDDEN');
    }

    return withTransaction(db, () => {
      const book = getBook(bookId);
      if (book.tenantErpGuid && String(book.tenantErpGuid).toLowerCase() !== tenantErpGuid) {
        fail('The Core book is already bound to a different tenant.', 403, 'CORE_BOOK_TENANT_MISMATCH');
      }
      const existing = db.prepare(`
        SELECT membership_id AS membershipId
        FROM book_memberships
        WHERE book_id = ? AND tenant_erp_guid = ?
          AND principal_type = 'human' AND principal_id = ?
          AND role_key = 'OWNER' AND membership_status = 'ACTIVE' AND is_active = 1
      `).get(String(bookId), tenantErpGuid, actor.principalId);
      if (existing) {
        return { replayed: true, membershipId: existing.membershipId, bookId: String(bookId), tenantErpGuid, principalType: 'human', principalId: actor.principalId, roleKey: 'OWNER', membershipStatus: 'ACTIVE' };
      }
      const anyTypedMembership = db.prepare(`
        SELECT membership_id AS membershipId FROM book_memberships
        WHERE book_id = ? AND tenant_erp_guid IS NOT NULL LIMIT 1
      `).get(String(bookId));
      if (anyTypedMembership) {
        fail('The first-owner bootstrap cannot replace or supplement an existing typed membership.', 409, 'CORE_BOOK_OWNER_ALREADY_ESTABLISHED');
      }

      if (!book.tenantErpGuid) {
        db.prepare('UPDATE books SET tenant_erp_guid = ? WHERE book_id = ? AND tenant_erp_guid IS NULL')
          .run(tenantErpGuid, String(bookId));
      }
      const boundBook = getBook(bookId);
      assertBoundBookTenant(boundBook, tenantErpGuid);
      const createdAt = now();
      const membership = insertMembership({
        bookId: String(bookId),
        tenantErpGuid,
        principal: actor,
        roleKey: 'OWNER',
        membershipStatus: 'ACTIVE',
        capabilities: { canPrepare: true, canApprove: true, canReleaseFunds: true },
        createdAt,
      });
      appendProvisioningAudit({
        book: boundBook,
        actor,
        membership,
        actionType: 'CORE_BOOK_OWNER_BOOTSTRAPPED',
        requestId,
        correlationId,
      });
      return { replayed: false, ...membership };
    });
  }

  function requestMembership({
    bookId,
    identityContext,
    principalType,
    principalId,
    roleKey,
    idempotencyKey,
    requestId,
    correlationId = null,
  } = {}) {
    const actor = canonicalPrincipal(identityContext, { requireHuman: true });
    if (!String(requestId ?? '').trim()) fail('requestId is required for membership audit evidence.', 400, 'CORE_REQUEST_ID_REQUIRED');
    const cleanBookId = String(bookId ?? '').trim();
    const tenantErpGuid = resolveBookTenantGuid(cleanBookId);
    if (actor.tenantErpGuid !== tenantErpGuid) {
      fail('The authenticated grantor does not belong to the independently resolved book tenant.', 403, 'CORE_BOOK_TENANT_MISMATCH');
    }
    const book = getBook(cleanBookId);
    assertBoundBookTenant(book, tenantErpGuid);
    const currentTime = now();
    assertGrantorAuthority(cleanBookId, actor, currentTime);

    const target = canonicalTargetPrincipal(
      tenantErpGuid,
      principalType,
      principalId
    );
    if (target.tenantErpGuid !== tenantErpGuid) {
      fail('The target principal must belong to the exact tenant that owns the Core book.', 403, 'CORE_PRINCIPAL_TENANT_MISMATCH');
    }
    if (target.principalType === actor.principalType && target.principalId === actor.principalId) {
      fail('A grantor cannot create a membership request for themselves.', 403, 'CORE_MEMBERSHIP_SELF_GRANT_FORBIDDEN');
    }
    assertResolvedPrincipal(resolvePrincipal, target);

    const cleanRole = String(roleKey ?? '').trim().toUpperCase();
    const capabilities = ROLE_CAPABILITIES[cleanRole];
    if (!capabilities) {
      fail('This bounded writer does not create OWNER, ADMIN, APPROVER or TREASURER grants; those require a separate bootstrap or independent-approval path.', 403, 'CORE_MEMBERSHIP_ROLE_REQUIRES_APPROVAL');
    }
    if (target.principalType === 'integration' && cleanRole === 'PREPARER') {
      fail('Integration principals may receive only the bounded read-only roles through this writer.', 403, 'CORE_INTEGRATION_MEMBERSHIP_ROLE_FORBIDDEN');
    }
    if (book.profileMode === 'PERSONAL_BOOK') {
      fail('PERSONAL_BOOK membership remains limited to its single bootstrapped human OWNER.', 403, 'CORE_PERSONAL_BOOK_MEMBERSHIP_FORBIDDEN');
    }
    if (book.profileMode === 'SOLE_TRADER' && !['AUDITOR', 'VIEWER'].includes(cleanRole)) {
      fail('SOLE_TRADER additional memberships are limited to read-only roles.', 403, 'CORE_SOLE_TRADER_MEMBERSHIP_ROLE_FORBIDDEN');
    }

    const requestPayload = {
      bookId: cleanBookId,
      grantor: actor,
      target,
      roleKey: cleanRole,
    };
    const cleanIdempotencyKey = String(idempotencyKey ?? '').trim();
    if (!cleanIdempotencyKey) fail('Idempotency-Key is required for membership provisioning.', 400, 'IDEMPOTENCY_KEY_REQUIRED');

    return idempotency.executeIdempotent({
      bookId: cleanBookId,
      scopeKey: 'core.membership.provision',
      idempotencyKey: cleanIdempotencyKey,
      requestPayload,
      resourceType: 'core_book_membership',
      statusCode: 202,
      ttlHours: 24,
      handler: () => {
        const currentBook = getBook(cleanBookId);
        assertBoundBookTenant(currentBook, tenantErpGuid);
        assertGrantorAuthority(cleanBookId, actor, now());
        assertResolvedPrincipal(resolvePrincipal, target);
        const duplicate = db.prepare(`
          SELECT membership_id AS membershipId
          FROM book_memberships
          WHERE book_id = ? AND tenant_erp_guid = ?
            AND principal_type = ? AND principal_id = ? AND role_key = ?
            AND membership_status IN ('PENDING', 'ACTIVE', 'SUSPENDED')
          LIMIT 1
        `).get(cleanBookId, tenantErpGuid, target.principalType, target.principalId, cleanRole);
        if (duplicate) {
          fail('A non-terminal membership for this exact book, principal and role already exists.', 409, 'CORE_MEMBERSHIP_GRANT_EXISTS');
        }
        const createdAt = now();
        const membership = insertMembership({
          bookId: cleanBookId,
          tenantErpGuid,
          principal: target,
          roleKey: cleanRole,
          membershipStatus: 'PENDING',
          capabilities,
          createdAt,
        });
        appendProvisioningAudit({
          book: currentBook,
          actor,
          membership,
          actionType: 'CORE_MEMBERSHIP_REQUESTED',
          requestId,
          correlationId,
        });
        return { resourceId: membership.membershipId, body: membership };
      },
    });
  }

  return Object.freeze({ bootstrapBookOwner, requestMembership });
}
