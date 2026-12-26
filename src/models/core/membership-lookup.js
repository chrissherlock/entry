/**
 * Read-only exact-book typed Core membership lookup.
 *
 * This is the authorization-data consumer contract for #958. Route guards,
 * HTTP denial/non-enumeration, replay checks and cache invalidation remain
 * owned by #635.
 */
import { isTrustedIdentityContext } from '../../../packages/shared-identity/index.js';

const TENANT_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRINCIPAL_ID_RE = /^[1-9][0-9]*$/;
const SUPPORTED_POLICY_VERSION = 'core-membership-policy-v1';
const CAPABILITY_FIELDS = Object.freeze([
  'canPrepare',
  'canApprove',
  'canReleaseFunds',
]);

function denied(reasonCode) {
  return Object.freeze({ authorized: false, reasonCode });
}

function canonicalPrincipal(identityContext) {
  if (!isTrustedIdentityContext(identityContext) || !Object.isFrozen(identityContext)) return null;
  const tenantErpGuid = String(identityContext.tenantErpGuid ?? '').trim().toLowerCase();
  const principalType = String(identityContext.principalType ?? '');
  const principalId = String(identityContext.principalId ?? '');
  if (
    !TENANT_GUID_RE.test(tenantErpGuid) ||
    !['human', 'integration'].includes(principalType) ||
    !PRINCIPAL_ID_RE.test(principalId) ||
    !Number.isSafeInteger(Number(principalId))
  ) return null;
  return Object.freeze({ tenantErpGuid, principalType, principalId });
}

function resolveSynchronously(resolver, args) {
  const result = resolver(args);
  if (result && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {});
    return null;
  }
  return result;
}

function canonicalResolvedPrincipal(record, principal) {
  return Boolean(
    record &&
    record.isActive === true &&
    String(record.tenantErpGuid ?? '').trim().toLowerCase() === principal.tenantErpGuid &&
    String(record.principalType ?? '') === principal.principalType &&
    String(record.principalId ?? '') === principal.principalId
  );
}

function isEffective(row, nowMs) {
  if (row.membershipStatus !== 'ACTIVE' || row.isActive !== 1) return false;
  if (row.effectiveFrom !== null && row.effectiveFrom !== undefined) {
    const fromMs = Date.parse(row.effectiveFrom);
    if (!Number.isFinite(fromMs) || nowMs < fromMs) return false;
  }
  if (row.effectiveUntil !== null && row.effectiveUntil !== undefined) {
    const untilMs = Date.parse(row.effectiveUntil);
    if (!Number.isFinite(untilMs) || nowMs >= untilMs) return false;
  }
  return true;
}

function validPersistedActiveRow(row) {
  const validEffectiveFrom = row.effectiveFrom === null || row.effectiveFrom === undefined ||
    Number.isFinite(Date.parse(row.effectiveFrom));
  const validEffectiveUntil = row.effectiveUntil === null || row.effectiveUntil === undefined ||
    Number.isFinite(Date.parse(row.effectiveUntil));
  return row.isActive === 1 &&
    validEffectiveFrom && validEffectiveUntil &&
    row.capabilityPolicyVersion === SUPPORTED_POLICY_VERSION &&
    CAPABILITY_FIELDS.every((field) => row[field] === 0 || row[field] === 1);
}

export function createCoreMembershipLookup(db, {
  resolveBookTenant,
  resolvePrincipal,
  now = () => new Date().toISOString(),
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('A Core database connection is required.');
  }
  if (typeof resolveBookTenant !== 'function' || typeof resolvePrincipal !== 'function') {
    throw new TypeError('Trusted book-tenant and principal resolvers are required.');
  }
  if (typeof now !== 'function') {
    throw new TypeError('A synchronous clock function is required.');
  }

  function lookupMembership({ bookId, identityContext } = {}) {
    try {
      const principal = canonicalPrincipal(identityContext);
      if (!principal) return denied('TRUSTED_TYPED_PRINCIPAL_REQUIRED');

      const cleanBookId = String(bookId ?? '').trim();
      if (!cleanBookId) return denied('CORE_BOOK_REQUIRED');

      const resolvedTenant = resolveSynchronously(resolveBookTenant, { bookId: cleanBookId });
      const tenantErpGuid = String(
        typeof resolvedTenant === 'string' ? resolvedTenant : resolvedTenant?.tenantErpGuid ?? ''
      ).trim().toLowerCase();
      if (!TENANT_GUID_RE.test(tenantErpGuid)) return denied('CORE_BOOK_TENANT_UNRESOLVED');
      if (tenantErpGuid !== principal.tenantErpGuid) return denied('CORE_BOOK_TENANT_MISMATCH');

      const book = db.prepare(`
        SELECT book_id AS bookId, tenant_erp_guid AS tenantErpGuid, status
        FROM books
        WHERE book_id = ?
      `).get(cleanBookId);
      if (!book) return denied('CORE_BOOK_NOT_FOUND');
      if (book.status !== 'ACTIVE') return denied('CORE_BOOK_NOT_ACTIVE');
      if (String(book.tenantErpGuid ?? '').toLowerCase() !== tenantErpGuid) {
        return denied('CORE_BOOK_TENANT_MISMATCH');
      }

      const resolvedPrincipal = resolveSynchronously(resolvePrincipal, { ...principal });
      if (!canonicalResolvedPrincipal(resolvedPrincipal, principal)) {
        return denied('CORE_PRINCIPAL_UNAVAILABLE');
      }

      const nowValue = now();
      const nowMs = Date.parse(nowValue);
      if (!Number.isFinite(nowMs)) return denied('CORE_LOOKUP_CLOCK_INVALID');

      // Deliberately select typed rows only. Legacy actor-only UNRESOLVED rows
      // have NULL typed subject columns and can never enter this result set.
      const rows = db.prepare(`
        SELECT membership_id AS membershipId,
               role_key AS roleKey,
               membership_status AS membershipStatus,
               is_active AS isActive,
               effective_from AS effectiveFrom,
               effective_until AS effectiveUntil,
               membership_version AS membershipVersion,
               capability_policy_version AS capabilityPolicyVersion,
               can_prepare AS canPrepare,
               can_approve AS canApprove,
               can_release_funds AS canReleaseFunds
        FROM book_memberships
        WHERE book_id = ?
          AND tenant_erp_guid = ?
          AND principal_type = ?
          AND principal_id = ?
        ORDER BY role_key, membership_id
      `).all(cleanBookId, tenantErpGuid, principal.principalType, principal.principalId);

      // An ACTIVE row with contradictory active state or unsupported policy is
      // corruption/unknown authority, not a reason to fall back to another row.
      if (rows.some((row) => row.membershipStatus === 'ACTIVE' && !validPersistedActiveRow(row))) {
        return denied('CORE_MEMBERSHIP_STATE_INVALID');
      }

      const activeRows = rows.filter((row) => isEffective(row, nowMs));
      if (activeRows.length === 0) return denied('CORE_MEMBERSHIP_NOT_ACTIVE');

      const seenRoles = new Set();
      for (const row of activeRows) {
        if (seenRoles.has(row.roleKey)) return denied('CORE_MEMBERSHIP_AMBIGUOUS');
        seenRoles.add(row.roleKey);
      }

      const capabilities = Object.freeze(Object.fromEntries(
        CAPABILITY_FIELDS.map((field) => [
          field,
          activeRows.some((row) => row[field] === 1),
        ])
      ));
      const memberships = Object.freeze(activeRows.map((row) => Object.freeze({
        membershipId: row.membershipId,
        roleKey: row.roleKey,
        membershipVersion: row.membershipVersion,
        capabilityPolicyVersion: row.capabilityPolicyVersion,
        canPrepare: row.canPrepare === 1,
        canApprove: row.canApprove === 1,
        canReleaseFunds: row.canReleaseFunds === 1,
      })));
      return Object.freeze({
        authorized: true,
        bookId: cleanBookId,
        tenantErpGuid,
        principalType: principal.principalType,
        principalId: principal.principalId,
        roles: Object.freeze(activeRows.map((row) => row.roleKey)),
        memberships,
        capabilities,
      });
    } catch {
      // Database/resolver exceptions never turn into a grant and do not leak
      // implementation details into the authorization consumer contract.
      return denied('CORE_MEMBERSHIP_LOOKUP_UNAVAILABLE');
    }
  }

  return Object.freeze({ lookupMembership });
}
