/**
 * Third-Party Extensibility Primitives & Scoped Service Principals
 * (`src/models/integrations/extensibility.js`)
 *
 * Implements UX Plan Stage 4.5:
 * 1. Namespaced external identity & metadata envelope (`external_source`, `external_id`, `metadata`)
 * 2. Scoped Service Principals obeying the exact G_dep / G_sod permission graph (never ERP Admin)
 * 3. One-way `ext.<namespace>:<resource>:<action>` DAG extension registration
 * 4. Outbox-backed HMAC-SHA256 signed webhook envelopes with timing-safe verification
 */

import crypto from 'node:crypto';
import {
  CAPABILITY_REGISTRY,
  resolveActorCapabilities,
} from '../auth/permission-graph.js';

const EXTERNAL_SOURCE_RE = /^(?:int|ext):[a-z0-9][a-z0-9_-]{1,47}$/;
const EXT_NAMESPACE_RE = /^ext\.[a-z0-9][a-z0-9_-]{1,31}$/;
const EXT_CAPABILITY_KEY_RE = /^ext\.[a-z0-9][a-z0-9_-]{1,31}:[a-z0-9_-]+:[a-z0-9_-]+$/;

/**
 * Validates and normalizes external entity correlation metadata.
 * All top-level keys inside `metadata` must be namespaced (`ext.<namespace>`).
 */
export function validateExternalMetadata({ externalSource, externalId, metadata = {} } = {}) {
  const src = String(externalSource || '').trim().toLowerCase();
  const id = String(externalId || '').trim();
  if (!EXTERNAL_SOURCE_RE.test(src)) {
    const err = new Error(`Invalid external_source "${externalSource}". Expected "int:<slug>" or "ext:<slug>".`);
    err.status = 400;
    err.code = 'INVALID_EXTERNAL_SOURCE';
    throw err;
  }
  if (!id || id.length > 128) {
    const err = new Error('external_id is required and must be 1–128 characters.');
    err.status = 400;
    err.code = 'INVALID_EXTERNAL_ID';
    throw err;
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    const err = new Error('metadata must be a plain JSON object.');
    err.status = 400;
    err.code = 'INVALID_EXTERNAL_METADATA';
    throw err;
  }
  for (const key of Object.keys(metadata)) {
    if (!EXT_NAMESPACE_RE.test(key)) {
      const err = new Error(`Metadata key "${key}" must be namespaced as "ext.<namespace>".`);
      err.status = 400;
      err.code = 'UNNAMESPACED_METADATA_KEY';
      throw err;
    }
  }
  const serialized = JSON.stringify(metadata);
  if (serialized.length > 16384) {
    const err = new Error('External metadata exceeds 16 KiB limit.');
    err.status = 400;
    err.code = 'EXTERNAL_METADATA_TOO_LARGE';
    throw err;
  }
  return Object.freeze({
    external_source: src,
    external_id: id,
    metadata: Object.freeze(JSON.parse(serialized)),
  });
}

/**
 * Creates a validated, least-privilege Service Principal resolved through G_dep / G_sod.
 * Service Principals can NEVER hold ERP Admin Duty or unresolved Maker/Checker SoD conflicts.
 */
export function createServicePrincipalSpec({
  id,
  name,
  externalSource,
  moduleGrants = {},
  accessTiers = ['general'],
  governanceMode = 'DUAL_DUTY_MAKER_CHECKER',
  isErpAdmin = false,
} = {}) {
  if (isErpAdmin) {
    const err = new Error('Service principals cannot be granted ERP Admin Duty.');
    err.status = 403;
    err.code = 'SERVICE_PRINCIPAL_ADMIN_FORBIDDEN';
    throw err;
  }
  const src = String(externalSource || '').trim().toLowerCase();
  if (!EXTERNAL_SOURCE_RE.test(src)) {
    const err = new Error(`Invalid service principal externalSource "${externalSource}".`);
    err.status = 400;
    err.code = 'INVALID_EXTERNAL_SOURCE';
    throw err;
  }

  const resolved = resolveActorCapabilities({
    moduleGrants,
    isErpAdmin: false,
    activeDuty: 'operational',
    governanceMode,
    uiProfile: 'FULL_ACCOUNTING',
    accessTiers,
  });

  if (governanceMode === 'DUAL_DUTY_MAKER_CHECKER' && resolved.sodConflicts.length > 0) {
    const err = new Error(
      `Service principal "${name || id}" violates Separation of Duties: ${resolved.sodConflicts.map((c) => c.rule || c.code || JSON.stringify(c)).join('; ')}`
    );
    err.status = 409;
    err.code = 'SERVICE_PRINCIPAL_SOD_CONFLICT';
    throw err;
  }

  return Object.freeze({
    principalType: 'service_principal',
    id: String(id || `sp_${crypto.randomBytes(6).toString('hex')}`),
    name: String(name || src),
    externalSource: src,
    governanceMode,
    accessTiers: resolved.accessTiers,
    capabilities: resolved.capabilities,
    controlRoles: resolved.controlRoles,
    sodConflicts: resolved.sodConflicts,
  });
}

/**
 * Registers a one-way `ext.<namespace>:<resource>:<action>` extension capability node.
 * Extension nodes may depend on core Entry capabilities (`requires`), but core capabilities
 * can never depend on extensions and all referenced core dependencies must exist.
 */
export function registerExtensionCapability(extensionRegistry, spec) {
  if (!(extensionRegistry instanceof Map)) {
    throw new Error('extensionRegistry must be a Map.');
  }
  const key = String(spec?.key || '').trim();
  if (!EXT_CAPABILITY_KEY_RE.test(key)) {
    const err = new Error(
      `Invalid extension capability key "${key}". Must match "ext.<namespace>:<resource>:<action>".`
    );
    err.status = 400;
    err.code = 'INVALID_EXTENSION_CAPABILITY_KEY';
    throw err;
  }
  if (CAPABILITY_REGISTRY[key]) {
    const err = new Error(`Extension capability "${key}" collides with a core capability.`);
    err.status = 409;
    err.code = 'EXTENSION_CAPABILITY_COLLISION';
    throw err;
  }
  const requires = Array.isArray(spec?.requires) ? [...new Set(spec.requires)] : [];
  for (const dep of requires) {
    if (!CAPABILITY_REGISTRY[dep] && !extensionRegistry.has(dep)) {
      const err = new Error(`Extension capability "${key}" references unknown dependency "${dep}".`);
      err.status = 400;
      err.code = 'UNKNOWN_EXTENSION_DEPENDENCY';
      throw err;
    }
    if (dep === key) {
      const err = new Error(`Extension capability "${key}" cannot depend on itself.`);
      err.status = 400;
      err.code = 'EXTENSION_CYCLE_DETECTED';
      throw err;
    }
  }

  const entry = Object.freeze({
    key,
    namespace: key.split(':')[0],
    description: String(spec?.description || ''),
    requires: Object.freeze(requires),
    oneWayExtension: true,
  });
  extensionRegistry.set(key, entry);
  return entry;
}

/**
 * Builds an outbox-backed HMAC-SHA256 signed webhook delivery envelope.
 */
export function buildSignedWebhookEnvelope({
  eventId,
  eventType,
  sourceModule,
  payload,
  secret,
  timestamp = new Date().toISOString(),
}) {
  if (!secret || String(secret).length < 16) {
    throw new Error('Webhook signing secret must be at least 16 characters.');
  }
  const bodyObj = {
    eventId: String(eventId),
    eventType: String(eventType),
    sourceModule: String(sourceModule),
    timestamp: String(timestamp),
    payload: payload ?? {},
  };
  const rawBody = JSON.stringify(bodyObj);
  const sig = crypto
    .createHmac('sha256', String(secret))
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  return Object.freeze({
    headers: Object.freeze({
      'Content-Type': 'application/json',
      'X-Entry-Event-Id': bodyObj.eventId,
      'X-Entry-Event-Type': bodyObj.eventType,
      'X-Entry-Timestamp': bodyObj.timestamp,
      'X-Entry-Signature': `sha256=${sig}`,
    }),
    rawBody,
    body: bodyObj,
  });
}

/**
 * Verifies an incoming signed webhook envelope using constant-time comparison.
 */
export function verifySignedWebhookEnvelope({ rawBody, headers, secret }) {
  const provided = String(headers?.['X-Entry-Signature'] || headers?.['x-entry-signature'] || '');
  const timestamp = String(headers?.['X-Entry-Timestamp'] || headers?.['x-entry-timestamp'] || '');
  if (!provided.startsWith('sha256=') || !timestamp || !secret) return false;
  const expected = `sha256=${crypto
    .createHmac('sha256', String(secret))
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
