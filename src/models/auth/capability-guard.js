/**
 * Server-Side Capability Authorization Engine, Generated Capability Matrix,
 * Object-Level Scope Guard, and Trusted Producer Identity (`#133`).
 *
 * Enforces deny-by-default capability authorization at the API/service boundary
 * across all 12 registered ERP modules and Platform/IAM governance.
 */

import {
  CAPABILITY_REGISTRY,
  resolveActorCapabilities,
  mapModuleGrantToCapabilities,
} from './permission-graph.js';
import {
  MODULE_ROLE_CATALOG,
  PLATFORM_GOVERNANCE_CATALOG,
  STANDARD_MODULE_TIERS,
} from '../erp/sod-conflict-matrix.js';

export const SENSITIVE_CAPABILITY_KINDS = Object.freeze(['write', 'approve', 'admin']);
export const SUPPORTED_GOVERNANCE_MODES = Object.freeze([
  'DUAL_DUTY_MAKER_CHECKER',
  'SINGLE_OWNER',
  'TWO_PARTY_FOUR_EYES',
  'SOD_DISABLED',
]);
export const PERMISSIVE_OVERLAP_GOVERNANCE_MODES = Object.freeze([
  'SINGLE_OWNER',
  'TWO_PARTY_FOUR_EYES',
  'SOD_DISABLED',
]);

export class CapabilityAuthorizationError extends Error {
  /**
   * @param {string} message
   * @param {number} [status=403]
   * @param {string} [code='CAPABILITY_FORBIDDEN']
   * @param {Record<string, unknown>|null} [details=null]
   */
  constructor(message, status = 403, code = 'CAPABILITY_FORBIDDEN', details = null) {
    super(message);
    this.name = 'CapabilityAuthorizationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Derive an unforgeable server-owned producer identity strictly from the
 * authenticated request actor (never trusting caller body fields such as
 * `actorId`, `createdBy`, or `approvedBy`).
 *
 * @param {Record<string, unknown>|null|undefined} actor
 * @returns {Readonly<{ actorId: string, actorLabel: string, principalType: string, role: string, duty: string }>}
 * @throws {CapabilityAuthorizationError}
 */
export function deriveTrustedProducerIdentity(actor) {
  if (!actor || typeof actor !== 'object') {
    throw new CapabilityAuthorizationError('Authentication is required.', 401, 'AUTH_REQUIRED');
  }
  const rawId = actor.id ?? actor.userId ?? actor.principalId ?? '';
  const actorId = String(rawId).trim();
  const actorLabel = String(actor.username ?? actor.displayName ?? actor.email ?? actorId).trim();
  if (!actorId && !actorLabel) {
    throw new CapabilityAuthorizationError('Authenticated actor identity is incomplete.', 401, 'AUTH_IDENTITY_INVALID');
  }
  const principalType = String(actor.principalType || 'human').trim().toLowerCase();
  const role = String(actor.role || 'viewer').trim().toLowerCase();
  const duty = String(actor.activeDuty || actor.duty || 'operational').trim().toLowerCase();

  return Object.freeze({
    actorId: actorId || actorLabel,
    actorLabel: actorLabel || actorId,
    principalType,
    role,
    duty,
  });
}

/**
 * Enforce object-level tenant, book, and ledger isolation fail-closed.
 * Any mismatch between active server context and target record ownership throws
 * `403 SCOPE_MISMATCH`.
 *
 * @param {{
 *   activeScope?: Record<string, string|number|null|undefined>,
 *   targetScope?: Record<string, string|number|null|undefined>,
 *   requiredDimensions?: Array<'tenantId'|'bookId'|'ledgerId'|'entityId'>,
 * }} params
 * @returns {void}
 * @throws {CapabilityAuthorizationError}
 */
export function assertObjectScope({
  activeScope = {},
  targetScope = {},
  requiredDimensions = [],
} = {}) {
  for (const dim of requiredDimensions) {
    const activeVal = activeScope?.[dim];
    const targetVal = targetScope?.[dim];
    if (activeVal === undefined || activeVal === null || String(activeVal).trim() === '') {
      throw new CapabilityAuthorizationError(
        `Missing active ${dim} authorization context.`,
        403,
        'SCOPE_CONTEXT_MISSING',
        { dimension: dim }
      );
    }
    if (targetVal === undefined || targetVal === null || String(targetVal).trim() === '') {
      throw new CapabilityAuthorizationError(
        `Target record is missing ${dim} ownership metadata.`,
        403,
        'SCOPE_TARGET_MISSING',
        { dimension: dim }
      );
    }
    if (String(activeVal).trim() !== String(targetVal).trim()) {
      throw new CapabilityAuthorizationError(
        `Cross-${dim} access is forbidden.`,
        403,
        'SCOPE_MISMATCH',
        { dimension: dim }
      );
    }
  }
}

/**
 * Evaluate a single capability request deny-by-default at the server/service boundary.
 *
 * @param {{
 *   actor: Record<string, unknown>|null|undefined,
 *   capability: string,
 *   moduleGrants?: Record<string, { operationalRole?: string, domainRole?: string, isModuleAdmin?: boolean }>,
 *   isErpAdmin?: boolean,
 *   activeDuty?: string,
 *   governanceMode?: string,
 *   activeScope?: Record<string, unknown>,
 *   targetScope?: Record<string, unknown>,
 *   requiredScopeDimensions?: Array<'tenantId'|'bookId'|'ledgerId'|'entityId'>,
 *   blockOnCriticalSod?: boolean,
 * }} params
 * @returns {Readonly<{ allowed: true, capability: string, producer: object, effectiveCapabilities: string[] }>}
 * @throws {CapabilityAuthorizationError}
 */
export function authorizeCapability({
  actor,
  capability,
  moduleGrants = {},
  isErpAdmin = false,
  activeDuty = null,
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  activeScope = null,
  targetScope = null,
  requiredScopeDimensions = [],
  blockOnCriticalSod = true,
} = {}) {
  const producer = deriveTrustedProducerIdentity(actor);
  const capKey = String(capability || '').trim();
  const capDef = CAPABILITY_REGISTRY[capKey];
  if (!capDef) {
    throw new CapabilityAuthorizationError(
      `Unknown or unregistered capability "${capKey}".`,
      403,
      'CAPABILITY_UNKNOWN',
      { capability: capKey }
    );
  }

  const effectiveDuty = String(activeDuty || producer.duty || 'operational').toLowerCase();
  const isAdminSession = effectiveDuty === 'admin';
  const isSettingsAdminCap = capDef.module === 'settings' && capDef.kind === 'admin';

  if (isAdminSession && !isSettingsAdminCap && capDef.module !== 'settings') {
    throw new CapabilityAuthorizationError(
      `Admin Duty sessions cannot execute operational capability "${capKey}".`,
      403,
      'DUTY_SEPARATION_VIOLATION',
      { capability: capKey, activeDuty: effectiveDuty }
    );
  }

  if (!isAdminSession && isSettingsAdminCap) {
    throw new CapabilityAuthorizationError(
      `Capability "${capKey}" requires an active Admin Duty session.`,
      403,
      'DUTY_SEPARATION_VIOLATION',
      { capability: capKey, activeDuty: effectiveDuty }
    );
  }

  if (!SUPPORTED_GOVERNANCE_MODES.includes(governanceMode)) {
    throw new CapabilityAuthorizationError(
      `Unsupported or malformed governance mode "${String(governanceMode)}".`,
      403,
      'GOVERNANCE_MODE_INVALID',
      { capability: capKey, governanceMode }
    );
  }

  const resolved = resolveActorCapabilities({
    moduleGrants,
    isErpAdmin: Boolean(isErpAdmin || actor.isErpAdmin),
    activeDuty: effectiveDuty,
    governanceMode,
  });

  if (!resolved.capabilities.includes(capKey)) {
    throw new CapabilityAuthorizationError(
      `Capability "${capKey}" is required for this operation.`,
      403,
      'CAPABILITY_FORBIDDEN',
      { capability: capKey, module: capDef.module, kind: capDef.kind }
    );
  }

  if (blockOnCriticalSod) {
    const conflicts = resolved.sodConflicts;
    const allowsInformationalOverlap = PERMISSIVE_OVERLAP_GOVERNANCE_MODES.includes(governanceMode);
    const hasMalformedSodState =
      !Array.isArray(conflicts) ||
      typeof resolved.isSodValid !== 'boolean' ||
      conflicts.some((c) => !c || (c.severity !== 'BLOCKING' && c.severity !== 'INFORMATIONAL'));
    const hasBlockingConflict =
      !hasMalformedSodState &&
      (resolved.isSodValid === false ||
        conflicts.some((c) => c.severity === 'BLOCKING') ||
        (!allowsInformationalOverlap && conflicts.length > 0));

    if (hasMalformedSodState || hasBlockingConflict) {
      throw new CapabilityAuthorizationError(
        `Operation "${capKey}" blocked by Segregation of Duties conflict.`,
        403,
        'SOD_CONFLICT_BLOCKED',
        {
          capability: capKey,
          governanceMode,
          conflictCount: Array.isArray(conflicts) ? conflicts.length : null,
        }
      );
    }
  }

  if (requiredScopeDimensions.length > 0) {
    assertObjectScope({
      activeScope: activeScope || {},
      targetScope: targetScope || {},
      requiredDimensions: requiredScopeDimensions,
    });
  }

  return Object.freeze({
    allowed: true,
    capability: capKey,
    producer,
    effectiveCapabilities: resolved.capabilities,
  });
}

/**
 * Express middleware enforcing a registered capability deny-by-default.
 *
 * @param {string} capability
 * @param {{
 *   resolveGrants?: (req: import('express').Request) => Record<string, unknown>,
 *   resolveScope?: (req: import('express').Request) => { activeScope?: object, targetScope?: object, requiredScopeDimensions?: string[] },
 *   governanceMode?: string,
 * }} [options={}]
 * @returns {import('express').RequestHandler}
 */
export function requireCapability(capability, options = {}) {
  return (req, res, next) => {
    try {
      const grants = typeof options.resolveGrants === 'function'
        ? options.resolveGrants(req)
        : (req.moduleGrants || req.user?.moduleGrants || {});
      const scope = typeof options.resolveScope === 'function'
        ? options.resolveScope(req)
        : {};
      const decision = authorizeCapability({
        actor: req.user,
        capability,
        moduleGrants: grants,
        isErpAdmin: Boolean(req.user?.isErpAdmin),
        activeDuty: req.user?.activeDuty || req.activeDuty || 'operational',
        governanceMode: options.governanceMode || req.governanceMode || 'DUAL_DUTY_MAKER_CHECKER',
        ...scope,
      });
      req.capabilityDecision = decision;
      next();
    } catch (err) {
      if (err instanceof CapabilityAuthorizationError) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code,
          details: err.details,
        });
      }
      next(err);
    }
  };
}

/**
 * Deterministically generate the complete capability authorization matrix across
 * all 12 registered ERP modules and Platform/IAM governance domains.
 *
 * @returns {Readonly<{
 *   generatedFrom: string,
 *   moduleCount: number,
 *   totalCapabilities: number,
 *   modules: Record<string, object>,
 *   platformGovernance: Record<string, object>,
 * }>}
 */
export function generateCapabilityMatrix() {
  const modules = {};
  for (const [modKey, modMeta] of Object.entries(MODULE_ROLE_CATALOG)) {
    const caps = Object.values(CAPABILITY_REGISTRY)
      .filter((c) => c.module === modKey)
      .map((c) => ({
        key: c.key,
        kind: c.kind,
        controlRole: c.controlRole,
        sensitive: SENSITIVE_CAPABILITY_KINDS.includes(c.kind),
      }));

    const tierCapabilities = {};
    for (const tier of STANDARD_MODULE_TIERS) {
      tierCapabilities[tier] = mapModuleGrantToCapabilities(modKey, { operationalRole: tier, domainRole: '' });
    }

    const domainRoleCapabilities = {};
    for (const dr of modMeta.domainRoles || []) {
      if (!dr.key) continue;
      domainRoleCapabilities[dr.key] = mapModuleGrantToCapabilities(modKey, {
        operationalRole: dr.key.includes('approver') || dr.key === 'control_overrider' ? 'approver' : 'operator',
        domainRole: dr.key,
      });
    }

    modules[modKey] = Object.freeze({
      label: modMeta.label,
      tiers: STANDARD_MODULE_TIERS,
      capabilities: Object.freeze(caps),
      sensitiveCapabilities: Object.freeze(caps.filter((c) => c.sensitive).map((c) => c.key)),
      tierCapabilities: Object.freeze(tierCapabilities),
      domainRoleCapabilities: Object.freeze(domainRoleCapabilities),
    });
  }

  return Object.freeze({
    generatedFrom: 'CAPABILITY_REGISTRY + MODULE_ROLE_CATALOG + PLATFORM_GOVERNANCE_CATALOG',
    moduleCount: Object.keys(modules).length,
    totalCapabilities: Object.keys(CAPABILITY_REGISTRY).length,
    modules: Object.freeze(modules),
    platformGovernance: PLATFORM_GOVERNANCE_CATALOG,
  });
}
