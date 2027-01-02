/**
 * Resolve first-party Books producer identity from trusted Catalog registration.
 *
 * Single-database deployments intentionally have no per-module Catalog GUID and
 * retain the documented empty-GUID signing contract. Catalog deployments must
 * bind the exact active module instance registered to the authenticated tenant.
 */
const MODULE_GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const CANONICAL_MODULE_TYPES = new Set([
  'assets',
  'investments',
  'loans',
  'projects',
  'payables',
  'receivables',
  'treasury',
]);

function reject(message, code = 'PRODUCER_MODULE_IDENTITY_UNAVAILABLE') {
  const error = new Error(message);
  error.status = 403;
  error.code = code;
  throw error;
}

function normalizeGuid(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase();
}

/**
 * @param {object} req Authenticated request with Catalog system/identity context.
 * @param {string} moduleType Canonical erp_modules.module_type.
 * @param {object} options
 * @param {boolean} options.catalogMode Trusted application deployment-mode flag.
 * @returns {string} Registered module GUID, or '' in single-database mode.
 */
export function resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode = false } = {}) {
  const type = String(moduleType || '').trim().toLowerCase();
  if (!CANONICAL_MODULE_TYPES.has(type)) {
    reject('The Books producer module type is not supported.', 'PRODUCER_MODULE_TYPE_INVALID');
  }

  const suppliedGuids = [
    req?.headers?.['x-module-guid'],
    req?.body?.moduleGuid,
    req?.body?.sourceModuleGuid,
  ].map(normalizeGuid).filter(Boolean);

  if (!catalogMode) {
    if (suppliedGuids.length) {
      reject(
        'A caller-supplied module GUID is not valid in single-database mode.',
        'PRODUCER_MODULE_GUID_SPOOFING_REJECTED'
      );
    }
    return '';
  }

  const system = req?.system;
  const tenantGuid = normalizeGuid(system?.erpGuid);
  const identityTenantGuid = normalizeGuid(req?.identityContext?.tenantErpGuid);
  if (!tenantGuid || !identityTenantGuid || tenantGuid !== identityTenantGuid) {
    reject('The authenticated Catalog tenant identity is unavailable or inconsistent.');
  }

  const modules = Array.isArray(system?.modules) ? system.modules : null;
  if (!modules) {
    reject('The authenticated Catalog module registration set is unavailable.');
  }

  const matching = modules.filter((row) =>
    String(row?.moduleType || '').trim().toLowerCase() === type
  );
  if (matching.length !== 1) {
    reject(
      'Exactly one Catalog registration is required for this Books producer module.',
      matching.length > 1 ? 'PRODUCER_MODULE_IDENTITY_AMBIGUOUS' : 'PRODUCER_MODULE_IDENTITY_MISSING'
    );
  }

  const registration = matching[0];
  const registeredTenant = normalizeGuid(registration?.erpGuid);
  const moduleGuid = normalizeGuid(registration?.moduleGuid);
  if (registeredTenant !== tenantGuid) {
    reject('The Catalog producer module registration belongs to a different tenant.', 'PRODUCER_MODULE_TENANT_MISMATCH');
  }
  if (String(registration?.status || '').trim().toLowerCase() !== 'active') {
    reject('The Catalog producer module registration is not active.', 'PRODUCER_MODULE_NOT_ACTIVE');
  }
  if (!MODULE_GUID_PATTERN.test(moduleGuid)) {
    reject('The Catalog producer module GUID is missing or malformed.', 'PRODUCER_MODULE_GUID_INVALID');
  }

  if (suppliedGuids.some((guid) => guid !== moduleGuid)) {
    reject(
      'Caller-supplied module GUID does not match the authoritative Catalog registration.',
      'PRODUCER_MODULE_GUID_SPOOFING_REJECTED'
    );
  }
  return moduleGuid;
}

/**
 * Books-side independent check: the signed producer GUID must match the
 * Catalog registration for the producer's canonical module type.
 */
export function assertRegisteredBooksProducerGuid(req, moduleType, claimedGuid, { catalogMode = false } = {}) {
  const supplied = normalizeGuid(claimedGuid);
  const registered = resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode });
  if (supplied !== registered) {
    reject(
      'The signed Books producer GUID does not match the authoritative module registration.',
      'BOOKS_PRODUCER_MODULE_GUID_MISMATCH'
    );
  }
  return registered;
}
