/**
 * Canonical Legacy-to-ADR-0012 Authorization Bridge (`#145`).
 *
 * Establishes one authoritative mapping between legacy flat permission keys /
 * predefined roles (`src/models/auth/permissions.js`) and ADR-0012 per-module
 * operational grants (`erp.db:user_module_grants`) plus first-class Platform/IAM
 * governance capabilities (`PLATFORM_GOVERNANCE_CATALOG`).
 */

import {
  PREDEFINED_ROLES,
  canonicalizePermissionKey,
  CANONICAL_TO_LEGACY_PERMISSION_ALIASES,
} from './permissions.js';
import {
  mapLegacyGlobalRoleToModuleGrants,
  PLATFORM_GOVERNANCE_CATALOG,
} from '../erp/sod-conflict-matrix.js';

export const AUTHORITATIVE_AUTHORIZATION_MODEL = Object.freeze({
  operationalModules: 'erp.db:user_module_grants',
  platformGovernance: 'PLATFORM_GOVERNANCE_CATALOG',
  legacyFlatPermissions: 'deprecated-compatibility-bridge',
});

/**
 * Canonical mapping of every flat permission key (canonical dot-separated key)
 * to its ADR-0012 operational module tier/domain role or Platform/IAM governance scope.
 */
export const PERMISSION_TO_ADR0012_MAP = Object.freeze({
  // Entry.Books operational permissions
  'ledger.view': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'viewer', domainRole: '', requiresAdminDuty: false }),
  'journal.create': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'operator', domainRole: 'journal_preparer', requiresAdminDuty: false }),
  'journal.void': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'operator', domainRole: 'journal_preparer', requiresAdminDuty: false }),
  'journal.approve': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'approver', domainRole: 'journal_approver', requiresAdminDuty: false }),
  'books.control_account_override': Object.freeze({
    scope: 'module',
    moduleKey: 'books',
    minTier: 'approver',
    domainRole: 'control_overrider',
    requiresAdminDuty: false,
    legacyAlias: 'books:control_account_override',
  }),
  'accounts.manage': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'approver', domainRole: '', requiresAdminDuty: false }),
  'opening_balances.manage': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'approver', domainRole: '', requiresAdminDuty: false }),
  'period.lock': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'approver', domainRole: '', requiresAdminDuty: false }),
  'period.close_year': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'owner', domainRole: '', requiresAdminDuty: false }),
  'fx.rates.manage': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'operator', domainRole: '', requiresAdminDuty: false }),
  'fx.revalue': Object.freeze({ scope: 'module', moduleKey: 'books', minTier: 'approver', domainRole: '', requiresAdminDuty: false }),

  // Subledger operational permissions
  'cash.receive': Object.freeze({ scope: 'module', moduleKey: 'receivables', minTier: 'operator', domainRole: 'ar_cash_applier', requiresAdminDuty: false }),
  'ar.post': Object.freeze({ scope: 'module', moduleKey: 'receivables', minTier: 'operator', domainRole: 'ar_billing_clerk', requiresAdminDuty: false }),
  'ap.approve': Object.freeze({ scope: 'module', moduleKey: 'payables', minTier: 'approver', domainRole: 'ap_approver', requiresAdminDuty: false }),
  'bank.reconcile': Object.freeze({ scope: 'module', moduleKey: 'treasury', minTier: 'operator', domainRole: 'bank_reconciler', requiresAdminDuty: false }),
  'payroll.manage': Object.freeze({ scope: 'module', moduleKey: 'payroll', minTier: 'operator', domainRole: '', requiresAdminDuty: false }),
  'loan_audit.manage': Object.freeze({ scope: 'module', moduleKey: 'loans', minTier: 'operator', domainRole: '', requiresAdminDuty: false }),
  'novated_leases.manage': Object.freeze({ scope: 'module', moduleKey: 'leases', minTier: 'operator', domainRole: '', requiresAdminDuty: false }),

  // Platform & IAM Governance (segregated from operational financial posting)
  'users.manage': Object.freeze({ scope: 'platform_iam', governanceDomain: 'iam_admin', requiresAdminDuty: true }),
  'roles.manage': Object.freeze({ scope: 'platform_iam', governanceDomain: 'iam_admin', requiresAdminDuty: true }),
  'settings.system': Object.freeze({ scope: 'platform_iam', governanceDomain: 'system_admin', requiresAdminDuty: true }),
  'tokens.manage': Object.freeze({ scope: 'platform_iam', governanceDomain: 'iam_admin', requiresAdminDuty: true }),
  'systems.create': Object.freeze({ scope: 'platform_iam', governanceDomain: 'system_admin', requiresAdminDuty: true }),
  'systems.delete': Object.freeze({ scope: 'platform_iam', governanceDomain: 'system_admin', requiresAdminDuty: true }),
  'audit.view': Object.freeze({ scope: 'platform_iam', governanceDomain: 'governance_oversight', requiresAdminDuty: false }),
  'legal_entity.view': Object.freeze({ scope: 'platform_iam', governanceDomain: 'governance_oversight', requiresAdminDuty: false }),
  'legal_entity.manage': Object.freeze({ scope: 'platform_iam', governanceDomain: 'governance_oversight', requiresAdminDuty: false }),
  'legal_entity.owner.propose': Object.freeze({ scope: 'platform_iam', governanceDomain: 'governance_oversight', requiresAdminDuty: false }),
  'legal_entity.owner.approve': Object.freeze({ scope: 'platform_iam', governanceDomain: 'governance_oversight', requiresAdminDuty: false }),

  // Identity Claims, Evidence & Verification Governance
  'identity.claim.create': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.claim.correct': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.evidence.register': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.evidence.link': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.verification.decide': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.verification.resolve': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
  'identity.lifecycle.manage': Object.freeze({ scope: 'platform_iam', governanceDomain: 'identity_governance', requiresAdminDuty: false }),
});

/**
 * Resolve any canonical or legacy-aliased permission key to its ADR-0012 target.
 *
 * @param {string} permissionKey
 * @returns {object|null}
 */
export function resolvePermissionTarget(permissionKey) {
  const canonicalKey = canonicalizePermissionKey(permissionKey);
  const entry = PERMISSION_TO_ADR0012_MAP[canonicalKey];
  if (!entry) return null;
  return Object.freeze({
    canonicalKey,
    legacyAlias: CANONICAL_TO_LEGACY_PERMISSION_ALIASES[canonicalKey] || null,
    ...entry,
  });
}

/**
 * Resolve a legacy predefined role to its canonical ADR-0012 module grants and
 * Platform/IAM governance capabilities, enforcing administrative vs. operational
 * duty separation.
 *
 * @param {string} roleKey
 * @returns {object|null}
 */
export function resolveLegacyRoleAuthority(roleKey) {
  const key = String(roleKey || '').trim().toLowerCase();
  const role = PREDEFINED_ROLES.find((r) => r.key === key);
  if (!role) return null;

  const moduleGrants = mapLegacyGlobalRoleToModuleGrants(key);
  const platformCapabilities = [];
  for (const perm of role.permissions) {
    const target = resolvePermissionTarget(perm);
    if (target && target.scope === 'platform_iam') {
      platformCapabilities.push(target.canonicalKey);
    }
  }

  const isPlatformOnly = Object.keys(moduleGrants).length === 0;
  const requiresAdminDuty = platformCapabilities.some(
    (cap) => PERMISSION_TO_ADR0012_MAP[cap]?.requiresAdminDuty === true
  );

  return Object.freeze({
    roleKey: role.key,
    category: role.category,
    authoritativeSource: isPlatformOnly
      ? AUTHORITATIVE_AUTHORIZATION_MODEL.platformGovernance
      : AUTHORITATIVE_AUTHORIZATION_MODEL.operationalModules,
    duty: isPlatformOnly && requiresAdminDuty ? 'admin' : role.category === 'oversight' ? 'oversight' : 'operational',
    isPlatformOnly,
    moduleGrants,
    platformCapabilities: Object.freeze(platformCapabilities),
    governanceDomains: Object.freeze(
      [...new Set(platformCapabilities.map((c) => PERMISSION_TO_ADR0012_MAP[c]?.governanceDomain).filter(Boolean))]
        .filter((d) => d in PLATFORM_GOVERNANCE_CATALOG)
    ),
  });
}
