/**
 * Unified Cross-Module Security, Producer Grants & Receiver PEP (#1104)
 * (`src/models/shared/cross-module-security.js`)
 *
 * Implements ADR-0028 through ADR-0032 and ADR-0036:
 * - Authoritative `CROSS_MODULE_PRODUCER_GRANTS` registry (no blanket trust)
 * - Unified `v2` signed security envelope verification across sync & async paths
 * - Module-owned fail-closed receiver PEP (`evaluateCrossModuleAuthority` / `requireCrossModuleAuthority`)
 * - Structured `#1103` security allow/deny audit decision payloads (zero secret leakage)
 */

import {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertCrossModuleKeyDomainSeparation,
  signCrossModuleEnvelope,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
  verifyModuleProvenanceHeader,
  normalizeProvenanceEnvelope,
} from '../../../packages/shared-config/index.js';
import { resolveCanonicalModuleId } from './module-registry.js';
import { resolveGovernanceAndSodState } from './cross-module-audit-contract.js';

export {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertCrossModuleKeyDomainSeparation,
  signCrossModuleEnvelope,
  verifyCrossModuleEnvelope,
};

function canonicalizeModule(raw) {
  const text = String(raw || '').trim().toLowerCase();
  if (!text) return '';
  return resolveCanonicalModuleId(text, { allowExternal: false }) || text;
}

const RAW_CROSS_MODULE_PRODUCER_GRANTS = {
  'entry.payables': {
    'entry.books': ['books:ledger_events:post'],
    'entry.treasury': ['treasury:payment_handoff:submit'],
    'entry.assets': ['assets:capital_purchase:handoff'],
    'entry.projects': ['projects:cost:attribute'],
    'entry.stock': ['stock:purchase_receipt:sync'],
  },
  'entry.receivables': {
    'entry.books': ['books:ledger_events:post', 'books:metadata:read'],
    'entry.projects': ['projects:billing:ack'],
  },
  'entry.treasury': {
    'entry.books': ['books:ledger_events:post'],
    'entry.loans': ['loans:offset_balance:sync'],
    'entry.leasing': ['leasing:settlement:notify'],
  },
  'entry.leasing': {
    'entry.books': ['books:ledger_events:post'],
    'entry.assets': ['assets:rou_asset:sync'],
  },
  'entry.loans': {
    'entry.books': ['books:ledger_events:post'],
    'entry.treasury': ['loans:offset_balance:read'],
    'entry.investments': ['loans:hedge_instrument:read'],
  },
  'entry.payroll': {
    'entry.books': ['books:ledger_events:post'],
    'entry.leasing': ['leasing:novated_deduction:ack'],
  },
  'entry.stock': {
    'entry.books': ['books:ledger_events:post'],
    'entry.payables': ['payables:stock_receipt:confirm'],
    'entry.projects': ['projects:cost:attribute'],
  },
  'entry.assets': {
    'entry.books': ['books:ledger_events:post'],
  },
  'entry.projects': {
    'entry.books': ['books:ledger_events:post'],
    'entry.assets': ['assets:cip_commission:handoff'],
    'entry.receivables': ['receivables:wip_invoice:create'],
    'entry.stock': ['stock:material_request:consume'],
  },
  'entry.investments': {
    'entry.books': ['books:ledger_events:post'],
  },
  'entry.tax': {
    'entry.books': ['books:gl_balance:read'],
  },
};

/**
 * Authoritative producer -> recipient -> allowed capabilities matrix (ADR-0029),
 * keyed by canonical module IDs resolved from `module-registry.js`.
 * Module registration or HMAC possession alone never grants blanket authority.
 */
export const CROSS_MODULE_PRODUCER_GRANTS = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW_CROSS_MODULE_PRODUCER_GRANTS).map(([prod, recips]) => [
      canonicalizeModule(prod),
      Object.freeze(
        Object.fromEntries(
          Object.entries(recips).map(([recip, caps]) => [
            canonicalizeModule(recip),
            Object.freeze([...caps]),
          ])
        )
      ),
    ])
  )
);

export function isProducerAuthorizedForCapability(producerModule, recipientModule, capability) {
  const prod = canonicalizeModule(producerModule);
  const recip = canonicalizeModule(recipientModule);
  const cap = String(capability || '').trim();
  if (!prod || !recip || !cap) return false;
  const recipGrants = CROSS_MODULE_PRODUCER_GRANTS[prod]?.[recip];
  return Array.isArray(recipGrants) && recipGrants.includes(cap);
}

export function assertProducerGrant(producerModule, recipientModule, capability) {
  if (!isProducerAuthorizedForCapability(producerModule, recipientModule, capability)) {
    const err = new Error(
      `Producer "${String(producerModule || 'unknown')}" is not authorized to invoke "${String(capability || 'unknown')}" on "${String(recipientModule || 'unknown')}".`
    );
    err.status = 403;
    err.code = 'PRODUCER_CAPABILITY_DENIED';
    throw err;
  }
  return true;
}

/**
 * Builds a #1103-conformant security decision audit record with zero secret material.
 */
export function buildSecurityDecisionAuditPayload({
  allowed,
  reasonCode,
  reason = '',
  actingProducer = '',
  recipientModule = '',
  capability = '',
  transport = 'sync',
  authVersion = 'none',
  tenantErpGuid = '',
  ledgerId = null,
  idempotencyKey = '',
  provenance = null,
  governanceMode = null,
  occurredAt = new Date().toISOString(),
} = {}) {
  const gov = resolveGovernanceAndSodState(governanceMode);
  return Object.freeze({
    eventType: allowed ? 'cross_module.authz.allowed' : 'cross_module.authz.denied',
    outcome: allowed ? 'allowed' : 'denied',
    reasonCode: String(reasonCode || (allowed ? 'AUTHORIZED' : 'DENIED')),
    reason: String(reason || ''),
    actingProducer: canonicalizeModule(actingProducer) || 'unknown',
    recipientModule: canonicalizeModule(recipientModule) || 'unknown',
    capability: String(capability || ''),
    transport: transport === 'async' ? 'async' : 'sync',
    authVersion: String(authVersion || 'none'),
    tenantErpGuid: String(tenantErpGuid || '').trim().toLowerCase(),
    ledgerId: ledgerId == null || ledgerId === '' ? null : Number(ledgerId),
    idempotencyKey: String(idempotencyKey || ''),
    initiatingPrincipal: provenance
      ? {
          actorId: provenance.initiatingActorId,
          actorType: provenance.initiatingActorType,
          sourceActionRef: provenance.sourceActionRef,
        }
      : null,
    governanceContext: gov,
    occurredAt: String(occurredAt),
  });
}

/**
 * Module-owned fail-closed receiver PEP (ADR-0030, #1104).
 */
export function evaluateCrossModuleAuthority({
  envelopeHeader = '',
  legacyModuleAuthHeader = '',
  legacyProvenanceHeader = '',
  expectedRecipientModule = '',
  expectedCapability = '',
  producerModule = '',
  producerGuid = '',
  idempotencyKey = '',
  tenantErpGuid = '',
  ledgerId = null,
  provenance = null,
  transport = 'sync',
  allowLegacyV1 = true,
  isRevoked = null,
  nowMs = Date.now(),
  secret = null,
  nodeEnv = process.env.NODE_ENV,
  governanceMode = null,
  auditSink = null,
} = {}) {
  const recip = canonicalizeModule(expectedRecipientModule);
  const cap = String(expectedCapability || '').trim();

  const finalize = (result) => {
    const auditRecord = buildSecurityDecisionAuditPayload({
      allowed: result.allowed,
      reasonCode: result.code,
      reason: result.reason,
      actingProducer: result.producerModule || producerModule,
      recipientModule: recip,
      capability: cap,
      transport: result.transport || transport,
      authVersion: result.authVersion || 'none',
      tenantErpGuid: result.tenantErpGuid || tenantErpGuid,
      ledgerId: result.ledgerId ?? ledgerId,
      idempotencyKey: result.idempotencyKey || idempotencyKey,
      provenance: result.provenance || null,
      governanceMode,
    });
    if (typeof auditSink === 'function') {
      auditSink(auditRecord);
    }
    return Object.freeze({ ...result, auditRecord });
  };

  if (!recip || !cap) {
    return finalize({
      allowed: false,
      status: 403,
      code: 'RECEIVER_POLICY_UNCONFIGURED',
      reason: 'Receiver module and required capability must be declared explicitly.',
      authVersion: 'none',
    });
  }

  const rawV2 = String(envelopeHeader || '').trim();
  if (rawV2) {
    const verified = verifyCrossModuleEnvelope(rawV2, {
      expectedRecipientModule: recip,
      expectedCapability: cap,
      expectedTenantErpGuid: tenantErpGuid,
      expectedLedgerId: ledgerId,
      expectedIdempotencyKey: idempotencyKey,
      isRevoked,
      nowMs,
      secret,
      nodeEnv,
    });
    if (!verified.valid) {
      return finalize({
        allowed: false,
        status: 403,
        code: verified.code,
        reason: verified.reason,
        authVersion: 'v2',
      });
    }
    const env = verified.envelope;
    const canonProd = canonicalizeModule(env.producerModule);
    const expectedCanonProd = producerModule ? canonicalizeModule(producerModule) : '';
    if (expectedCanonProd && canonProd !== expectedCanonProd) {
      return finalize({
        allowed: false,
        status: 403,
        code: 'ENVELOPE_PRODUCER_MISMATCH',
        reason: 'Envelope producerModule does not match the declared sender.',
        producerModule: canonProd,
        authVersion: 'v2',
      });
    }
    if (!isProducerAuthorizedForCapability(canonProd, recip, cap)) {
      return finalize({
        allowed: false,
        status: 403,
        code: 'PRODUCER_CAPABILITY_DENIED',
        reason: `Producer "${canonProd}" does not hold grant "${cap}" on "${recip}".`,
        producerModule: canonProd,
        transport: env.transport,
        tenantErpGuid: env.tenantErpGuid,
        ledgerId: env.ledgerId,
        idempotencyKey: env.idempotencyKey,
        provenance: env.provenance || null,
        authVersion: 'v2',
      });
    }
    return finalize({
      allowed: true,
      status: 200,
      code: 'AUTHORIZED',
      reason: 'Verified v2 cross-module security envelope and producer grant.',
      producerModule: canonProd,
      producerGuid: env.producerGuid,
      recipientModule: recip,
      capability: cap,
      transport: env.transport,
      tenantErpGuid: env.tenantErpGuid,
      ledgerId: env.ledgerId,
      idempotencyKey: env.idempotencyKey,
      provenance: env.provenance || null,
      envelope: env,
      authVersion: 'v2',
    });
  }

  const rawV1 = String(legacyModuleAuthHeader || '').trim();
  if (allowLegacyV1 && rawV1) {
    const canonProd = canonicalizeModule(producerModule);
    const sigOk = verifyModuleDispatchHeader(rawV1, {
      moduleKey: producerModule,
      moduleGuid: producerGuid,
      idempotencyKey,
      secret,
    });
    if (!sigOk) {
      return finalize({
        allowed: false,
        status: 403,
        code: 'INVALID_LEGACY_MODULE_AUTH',
        reason: 'Legacy v1 X-Entry-Module-Auth verification failed.',
        producerModule: canonProd,
        authVersion: 'v1',
      });
    }
    if (!isProducerAuthorizedForCapability(canonProd, recip, cap)) {
      return finalize({
        allowed: false,
        status: 403,
        code: 'PRODUCER_CAPABILITY_DENIED',
        reason: `Producer "${canonProd}" does not hold grant "${cap}" on "${recip}".`,
        producerModule: canonProd,
        authVersion: 'v1',
      });
    }
    let normalizedProv = null;
    if (provenance || legacyProvenanceHeader) {
      normalizedProv = normalizeProvenanceEnvelope(provenance);
      const provOk = Boolean(
        normalizedProv &&
          verifyModuleProvenanceHeader(legacyProvenanceHeader, {
            moduleKey: producerModule,
            moduleGuid: producerGuid,
            idempotencyKey,
            provenance: normalizedProv,
            secret,
          })
      );
      if (!provOk) {
        return finalize({
          allowed: false,
          status: 403,
          code: 'UNTRUSTED_PROVENANCE_ENVELOPE',
          reason: 'Initiating-principal provenance header verification failed.',
          producerModule: canonProd,
          authVersion: 'v1',
        });
      }
    }
    return finalize({
      allowed: true,
      status: 200,
      code: 'AUTHORIZED',
      reason: 'Verified transitional v1 module dispatch auth and producer grant.',
      producerModule: canonProd,
      producerGuid: String(producerGuid || ''),
      recipientModule: recip,
      capability: cap,
      transport,
      tenantErpGuid,
      ledgerId,
      idempotencyKey,
      provenance: normalizedProv,
      authVersion: 'v1',
    });
  }

  return finalize({
    allowed: false,
    status: 403,
    code: 'CROSS_MODULE_AUTH_MISSING',
    reason: 'Missing cross-module security envelope.',
    authVersion: 'none',
  });
}

/**
 * Express middleware factory for module-owned receiver PEP enforcement.
 */
export function requireCrossModuleAuthority({
  recipientModule,
  capability,
  allowLegacyV1 = true,
  isRevoked = null,
  auditSink = null,
  resolveScope = null,
} = {}) {
  return (req, res, next) => {
    const scope = typeof resolveScope === 'function' ? resolveScope(req) || {} : {};
    const decision = evaluateCrossModuleAuthority({
      envelopeHeader: req.headers?.[CROSS_MODULE_ENVELOPE_HEADER] || '',
      legacyModuleAuthHeader: req.headers?.['x-entry-module-auth'] || '',
      legacyProvenanceHeader: req.headers?.['x-entry-provenance-auth'] || '',
      expectedRecipientModule: recipientModule,
      expectedCapability: capability,
      producerModule: scope.producerModule ?? req.body?.sourceSystem ?? '',
      producerGuid: scope.producerGuid ?? req.headers?.['x-module-guid'] ?? req.body?.sourceModuleGuid ?? '',
      idempotencyKey: scope.idempotencyKey ?? req.headers?.['idempotency-key'] ?? '',
      tenantErpGuid: scope.tenantErpGuid ?? req.system?.erpGuid ?? '',
      ledgerId: scope.ledgerId ?? req.headers?.['x-ledger-id'] ?? req.body?.ledgerId ?? null,
      provenance: scope.provenance ?? req.body?.provenance ?? null,
      transport: scope.transport || 'sync',
      allowLegacyV1,
      isRevoked,
      governanceMode: scope.governanceMode ?? null,
      auditSink,
    });
    if (!decision.allowed) {
      return res.status(decision.status || 403).json({
        error: decision.reason,
        code: decision.code,
      });
    }
    req.crossModuleAuth = decision;
    return next();
  };
}
