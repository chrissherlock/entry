/**
 * Canonical Cross-Module Audit Trail & Provenance Contract (#1103).
 *
 * Implements one logical, queryable cross-module audit and lineage model while
 * keeping each module's authoritative audit store separate and intact.
 * Cross-store traversal relies strictly on durable business identifiers
 * (never on best-effort diagnostic trace IDs).
 */

import crypto from 'node:crypto';
import {
  SUPPORTED_PROVENANCE_ACTOR_TYPES,
  normalizeProvenanceEnvelope,
} from '../../../packages/shared-config/index.js';

export const AUDIT_CONTRACT_VERSION = 1;

export const GOVERNANCE_TO_SOD_MODE = Object.freeze({
  SINGLE_OWNER: 'SOLO_ADVISORY',
  TWO_PARTY_FOUR_EYES: 'FOUR_EYES',
  DUAL_DUTY_MAKER_CHECKER: 'STRICT_MAKER_CHECKER',
  SOD_DISABLED: 'DISABLED_OVERRIDE',
});

export const SOD_VIOLATION_ALLOWANCE_REASONS = Object.freeze({
  LEGITIMATE_SINGLE_OWNER: Object.freeze({
    code: 'LEGITIMATE_SINGLE_OWNER',
    legitimate: true,
    label: 'Legitimate — Single Owner (Solo) Mode',
    defaultExplanation: 'Allowed because the organisation operates in Single Owner (Solo) mode with a single natural-person operator; logged as a residual-risk advisory.',
  }),
  LEGITIMATE_COMPENSATING_CONTROL: Object.freeze({
    code: 'LEGITIMATE_COMPENSATING_CONTROL',
    legitimate: true,
    label: 'Legitimate — Compensating Control Active',
    defaultExplanation: 'Allowed under an active compensating control or Two-Party (Four-Eyes) operating arrangement with independent review.',
  }),
  LEGITIMATE_APPROVED_WAIVER: Object.freeze({
    code: 'LEGITIMATE_APPROVED_WAIVER',
    legitimate: true,
    label: 'Legitimate — Approved Director Waiver',
    defaultExplanation: 'Allowed under a documented, approved director/governance SoD waiver.',
  }),
  LEGITIMATE_BREAK_GLASS_OVERRIDE: Object.freeze({
    code: 'LEGITIMATE_BREAK_GLASS_OVERRIDE',
    legitimate: true,
    label: 'Legitimate — Audited Break-Glass Override',
    defaultExplanation: 'Allowed via an audited break-glass override with recorded justification and approver attribution.',
  }),
  DELIBERATE_SOD_DISABLED: Object.freeze({
    code: 'DELIBERATE_SOD_DISABLED',
    legitimate: false,
    label: 'Deliberate Override — SoD Enforcement Disabled',
    defaultExplanation: 'Allowed ONLY because an administrator deliberately turned off Separation of Duties enforcement (SOD_DISABLED); flagged as a material control deficiency.',
  }),
  DENIED_FAIL_CLOSED: Object.freeze({
    code: 'DENIED_FAIL_CLOSED',
    legitimate: false,
    label: 'Blocked — Fail-Closed SoD Enforcement',
    defaultExplanation: 'Blocked fail-closed because Separation of Duties enforcement prohibits the same actor from performing conflicting duties.',
  }),
});

/**
 * Resolves the canonical governance mode and derived Separation of Duties (SoD)
 * enforcement posture at the moment an audit event is recorded (#1217).
 */
export function resolveGovernanceAndSodState(governanceMode) {
  const normalized = String(governanceMode || '').trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(GOVERNANCE_TO_SOD_MODE, normalized)) {
    return Object.freeze({
      governanceMode: normalized,
      sodMode: GOVERNANCE_TO_SOD_MODE[normalized],
    });
  }
  return Object.freeze({
    governanceMode: 'UNKNOWN',
    sodMode: 'UNKNOWN',
  });
}

/**
 * Deterministically derives the canonical SoD violation allowance reason from
 * active governance mode and policy references (#1218 AC-01.1).
 */
export function resolveSodAllowanceReason({
  governanceMode = null,
  blocked = false,
  compensatingControlRef = null,
  waiverRef = null,
  breakGlassRef = null,
} = {}) {
  if (blocked) return 'DENIED_FAIL_CLOSED';
  if (breakGlassRef) return 'LEGITIMATE_BREAK_GLASS_OVERRIDE';
  if (waiverRef) return 'LEGITIMATE_APPROVED_WAIVER';
  if (compensatingControlRef) return 'LEGITIMATE_COMPENSATING_CONTROL';
  const gov = resolveGovernanceAndSodState(governanceMode).governanceMode;
  if (gov === 'SINGLE_OWNER') return 'LEGITIMATE_SINGLE_OWNER';
  if (gov === 'TWO_PARTY_FOUR_EYES') return 'LEGITIMATE_COMPENSATING_CONTROL';
  if (gov === 'SOD_DISABLED') return 'DELIBERATE_SOD_DISABLED';
  return 'DENIED_FAIL_CLOSED';
}

/**
 * Validates and constructs a canonical paired SoD violation payload explaining
 * both what happened and why it was allowed or blocked (#1218 AC-01.1).
 * Fails closed if required conflict/pairing/reason metadata is missing.
 */
export function buildPairedSodViolationPayload({
  conflictRuleId,
  conflictSummary = '',
  conflictingDuties = [],
  pairedAuditRef,
  governanceMode = null,
  allowanceReason = null,
  blocked = false,
  explanation = '',
  compensatingControlRef = null,
  waiverRef = null,
  breakGlassRef = null,
} = {}) {
  const ruleId = String(conflictRuleId || '').trim();
  if (!ruleId) {
    throw new Error('Paired SoD violation audit record requires a non-empty conflictRuleId.');
  }
  const duties = Array.isArray(conflictingDuties)
    ? conflictingDuties.map((d) => String(d || '').trim()).filter(Boolean)
    : [];
  if (duties.length < 2) {
    throw new Error('Paired SoD violation audit record requires at least two conflictingDuties.');
  }
  const pairedRef = String(pairedAuditRef ?? '').trim();
  if (!pairedRef) {
    throw new Error('Paired SoD violation audit record requires a durable pairedAuditRef linking to the primary audit entry.');
  }
  const resolvedReason = String(
    allowanceReason ||
      resolveSodAllowanceReason({
        governanceMode,
        blocked,
        compensatingControlRef,
        waiverRef,
        breakGlassRef,
      }),
  )
    .trim()
    .toUpperCase();
  const reasonMeta = SOD_VIOLATION_ALLOWANCE_REASONS[resolvedReason];
  if (!reasonMeta) {
    throw new Error(`Unsupported SoD violation allowanceReason "${resolvedReason}".`);
  }

  const govState = resolveGovernanceAndSodState(governanceMode);
  const summaryText =
    String(conflictSummary || '').trim() ||
    `Actor performed conflicting duties (${duties.join(' vs ')}) violating rule ${ruleId}.`;
  const refNote = compensatingControlRef
    ? ` Compensating control ref: ${String(compensatingControlRef).trim()}.`
    : waiverRef
      ? ` Approved waiver ref: ${String(waiverRef).trim()}.`
      : breakGlassRef
        ? ` Break-glass override ref: ${String(breakGlassRef).trim()}.`
        : '';
  const finalExplanation =
    String(explanation || '').trim() || `${summaryText} ${reasonMeta.defaultExplanation}${refNote}`;

  return Object.freeze({
    conflictRuleId: ruleId,
    conflictSummary: summaryText,
    conflictingDuties: Object.freeze(duties),
    pairedAuditRef: pairedRef,
    allowanceReason: resolvedReason,
    allowanceLabel: reasonMeta.label,
    legitimateAllowance: Boolean(reasonMeta.legitimate),
    blocked: resolvedReason === 'DENIED_FAIL_CLOSED',
    explanation: finalExplanation,
    governanceMode: govState.governanceMode,
    sodMode: govState.sodMode,
    compensatingControlRef: compensatingControlRef ? String(compensatingControlRef).trim() : null,
    waiverRef: waiverRef ? String(waiverRef).trim() : null,
    breakGlassRef: breakGlassRef ? String(breakGlassRef).trim() : null,
  });
}

export const CANONICAL_AUDIT_EVENT_TAXONOMY = Object.freeze({
  'financial.posting': {
    description: 'Journal creation, subledger-to-Books event posting, reversal, period close',
    retentionYears: 7,
    immutable: true,
  },
  'operational.mutation': {
    description: 'Module business record creation, amendment, approval, cancellation',
    retentionYears: 7,
    immutable: true,
  },
  'security.authz': {
    description: 'Authentication, role/permission/SoD changes, capability denials',
    retentionYears: 7,
    immutable: true,
  },
  'platform.migration': {
    description: 'Catalog Admin change-package promotion, schema/config apply, de-identification',
    retentionYears: 7,
    immutable: true,
  },
  'governance.audit': {
    description: 'Books-to-ERP governance audit bridge, policy attestations, compliance exports',
    retentionYears: 7,
    immutable: true,
  },
  'integration.delivery': {
    description: 'Outbox enqueue, lease claim, delivery acknowledgement, rejection, replay, correction',
    retentionYears: 7,
    immutable: true,
  },
});

export const MODULE_AUDIT_STORE_REGISTRY = Object.freeze([
  { moduleKey: 'entry.books', stores: ['audit_logs', 'audit_log_entries', 'ledger_events_inbox', 'ledger_events_rejections', 'books_governance_audit_events'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.catalog', stores: ['catalog_audit_events', 'promotion_history'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.books.ar', stores: ['ar_operational_audit', 'ar_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.books.ap', stores: ['payables_payment_batch_events', 'payables_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.lease', stores: ['outbox_events'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.loan', stores: ['loan_statement_audits', 'loan_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.treasury', stores: ['treasury_events_outbox', 'treasury_remittance_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.assets', stores: ['asset_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.projects', stores: ['project_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.investments', stores: ['investment_events_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.stock', stores: ['stock_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.pay', stores: ['payroll_runs', 'payroll_posting_operations', 'payroll_acknowledgement_outbox'], bridgeMode: 'read_only_adapter' },
  { moduleKey: 'entry.tax', stores: ['tax_period_status_audit'], bridgeMode: 'read_only_adapter' },
]);

const VALID_OUTCOMES = new Set(['success', 'rejected', 'failed', 'pending']);

function safeParseJson(raw, fallback = null) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

export function computeAuditRecordIntegrityHash(record, previousDigest = '') {
  const payload = {
    contractVersion: record.contractVersion,
    auditRecordId: record.auditRecordId,
    moduleKey: record.moduleKey,
    category: record.category,
    action: record.action,
    outcome: record.outcome,
    occurredAt: record.occurredAt,
    tenantScope: record.tenantScope,
    identities: record.identities,
    links: record.links,
    previousDigest: String(previousDigest || ''),
  };
  if (
    record.governanceContext &&
    (record.governanceContext.governanceMode !== 'UNKNOWN' ||
      record.governanceContext.sodMode !== 'UNKNOWN')
  ) {
    payload.governanceContext = record.governanceContext;
  }
  if (record.sodViolation) {
    payload.sodViolation = record.sodViolation;
  }
  const canonical = JSON.stringify(payload);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function normalizeCommonAuditEvent(input, { previousDigest = '' } = {}) {
  if (!input || typeof input !== 'object') {
    throw new Error('Audit event object is required.');
  }
  const category = String(input.category || '').trim();
  if (!Object.prototype.hasOwnProperty.call(CANONICAL_AUDIT_EVENT_TAXONOMY, category)) {
    throw new Error(`Unsupported canonical audit category "${category}".`);
  }
  const outcome = String(input.outcome || 'success').trim().toLowerCase();
  if (!VALID_OUTCOMES.has(outcome)) {
    throw new Error(`Unsupported audit outcome "${outcome}".`);
  }
  const initiating = input.identities?.initiatingPrincipal || {};
  const actorType = String(initiating.type || 'system').trim().toLowerCase();
  if (!SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(actorType)) {
    throw new Error(`Unsupported initiating principal type "${actorType}".`);
  }
  const occurredAtRaw = String(input.occurredAt || initiating.initiatedAt || new Date().toISOString()).trim();
  const occurredAt = Number.isFinite(Date.parse(occurredAtRaw))
    ? new Date(Date.parse(occurredAtRaw)).toISOString()
    : new Date().toISOString();

  const governanceContext = resolveGovernanceAndSodState(
    input.governanceContext?.governanceMode ?? input.governanceMode,
  );
  const sodViolation = input.sodViolation ? buildPairedSodViolationPayload(input.sodViolation) : null;

  const normalized = {
    contractVersion: AUDIT_CONTRACT_VERSION,
    auditRecordId: String(input.auditRecordId || '').trim(),
    moduleKey: String(input.moduleKey || '').trim(),
    category,
    action: String(input.action || '').trim(),
    outcome,
    occurredAt,
    governanceContext,
    ...(sodViolation ? { sodViolation } : {}),
    tenantScope: {
      entityId: String(input.tenantScope?.entityId || 'default').trim(),
      ledgerId: input.tenantScope?.ledgerId !== undefined && input.tenantScope?.ledgerId !== null
        ? Number(input.tenantScope.ledgerId)
        : null,
    },
    identities: {
      initiatingPrincipal: {
        id: String(initiating.id || 'system:unknown').trim(),
        type: actorType,
        label: String(initiating.label || initiating.id || 'system:unknown').trim(),
        initiatedAt: initiating.initiatedAt || occurredAt,
      },
      technicalProducer: input.identities?.technicalProducer ? String(input.identities.technicalProducer).trim() : null,
      dispatcherActorId: input.identities?.dispatcherActorId ? String(input.identities.dispatcherActorId).trim() : null,
      postingAuthority: input.identities?.postingAuthority ? String(input.identities.postingAuthority).trim() : null,
    },
    links: {
      sourceActionRef: String(input.links?.sourceActionRef || '').trim() || null,
      sourceRecordRef: String(input.links?.sourceRecordRef || '').trim() || null,
      sourceAuditRef: String(input.links?.sourceAuditRef || '').trim() || null,
      sourceEventRef: String(input.links?.sourceEventRef || '').trim() || null,
      parentEventRef: String(input.links?.parentEventRef || '').trim() || null,
      idempotencyKey: String(input.links?.idempotencyKey || '').trim() || null,
      booksEventId: input.links?.booksEventId ? Number(input.links.booksEventId) : null,
      booksJournalEntryId: input.links?.booksJournalEntryId ? Number(input.links.booksJournalEntryId) : null,
      promotionCorrelationId: String(input.links?.promotionCorrelationId || '').trim() || null,
    },
  };

  if (!normalized.auditRecordId || !normalized.moduleKey || !normalized.action) {
    throw new Error('auditRecordId, moduleKey, and action are required on every common audit event.');
  }

  const digest = computeAuditRecordIntegrityHash(normalized, previousDigest);
  return Object.freeze({
    ...normalized,
    integrity: Object.freeze({
      algorithm: 'sha256',
      digest,
      previousDigest: String(previousDigest || ''),
    }),
  });
}

export function verifyAuditChainIntegrity(events = []) {
  const failures = [];
  let prev = '';
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev?.integrity?.digest) {
      failures.push({ index: i, auditRecordId: ev?.auditRecordId || null, reason: 'MISSING_DIGEST' });
      continue;
    }
    const expectedPrev = ev.integrity.previousDigest || '';
    if (i > 0 && expectedPrev !== prev) {
      failures.push({ index: i, auditRecordId: ev.auditRecordId, reason: 'BROKEN_CHAIN_LINK' });
    }
    const recomputed = computeAuditRecordIntegrityHash(ev, expectedPrev);
    if (recomputed !== ev.integrity.digest) {
      failures.push({ index: i, auditRecordId: ev.auditRecordId, reason: 'DIGEST_MISMATCH' });
    }
    prev = ev.integrity.digest;
  }
  return { valid: failures.length === 0, checked: events.length, failures };
}

/**
 * Lossless read-only adapters for existing module-owned authoritative stores (AC-03).
 */
export function adaptReceivablesOperationalAudit(row) {
  return normalizeCommonAuditEvent({
    auditRecordId: `ar_operational_audit:${row.id}`,
    moduleKey: 'entry.books.ar',
    category: 'operational.mutation',
    action: String(row.action || 'receivables.action'),
    outcome: 'success',
    occurredAt: row.occurred_at || row.occurredAt,
    tenantScope: { entityId: row.entity_id || row.entityId || 'default', ledgerId: row.ledger_id ?? row.ledgerId ?? 1 },
    identities: {
      initiatingPrincipal: {
        id: String(row.actor_id || row.actorId || 'system:receivables'),
        type: SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(String(row.actor_type || row.actorType || '').toLowerCase())
          ? String(row.actor_type || row.actorType).toLowerCase()
          : 'human',
        label: String(row.actor_label || row.actorLabel || row.actor_id || 'receivables'),
        initiatedAt: row.occurred_at || row.occurredAt,
      },
      technicalProducer: 'entry.books.ar',
    },
    links: {
      sourceRecordRef: `${row.subject_type || row.subjectType || 'record'}:${row.subject_id ?? row.subjectId ?? ''}`,
      sourceAuditRef: `ar_operational_audit:${row.id}`,
      sourceEventRef: row.outbox_id || row.outboxId ? `ar_events_outbox:${row.outbox_id ?? row.outboxId}` : null,
    },
  });
}

export function adaptOutboxEvent(row, { moduleKey, tableName }) {
  const prov = normalizeProvenanceEnvelope(safeParseJson(row.initiating_provenance_json, null));
  const status = String(row.status || 'pending').toLowerCase();
  const outcome = status === 'posted' ? 'success' : status === 'dead_letter' ? 'rejected' : status === 'failed' ? 'failed' : 'pending';
  return normalizeCommonAuditEvent({
    auditRecordId: `${tableName}:${row.id}`,
    moduleKey,
    category: 'integration.delivery',
    action: prov?.sourceActionRef || `${moduleKey}.${String(row.event_type || 'event').toLowerCase()}`,
    outcome,
    occurredAt: prov?.initiatedAt || row.created_at || new Date().toISOString(),
    tenantScope: { entityId: row.entity_id || 'default', ledgerId: row.ledger_id ?? 1 },
    identities: {
      initiatingPrincipal: prov
        ? {
            id: prov.initiatingActorId,
            type: prov.initiatingActorType,
            label: prov.initiatingActorLabel,
            initiatedAt: prov.initiatedAt,
          }
        : { id: `system:${moduleKey}`, type: 'system', label: moduleKey },
      technicalProducer: moduleKey,
    },
    links: {
      sourceActionRef: prov?.sourceActionRef || null,
      sourceRecordRef: prov?.sourceRecordRef || null,
      sourceAuditRef: prov?.sourceAuditRef || null,
      sourceEventRef: prov?.sourceEventRef || `${tableName}:${row.id}`,
      parentEventRef: prov?.parentEventRef || null,
      idempotencyKey: row.idempotency_key || null,
      booksEventId: row.ledger_event_id ?? null,
      booksJournalEntryId: row.journal_entry_id ?? null,
    },
  });
}

export function adaptBooksInboxEvent(row) {
  const actorType = SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(String(row.initiating_actor_type || '').toLowerCase())
    ? String(row.initiating_actor_type).toLowerCase()
    : 'system';
  return normalizeCommonAuditEvent({
    auditRecordId: `ledger_events_inbox:${row.id}`,
    moduleKey: 'entry.books',
    category: 'financial.posting',
    action: `ledger_event.${String(row.event_type || 'posted').toLowerCase()}`,
    outcome: 'success',
    occurredAt: row.created_at || new Date().toISOString(),
    tenantScope: { entityId: row.entity_id || 'default', ledgerId: row.ledger_id ?? 1 },
    identities: {
      initiatingPrincipal: {
        id: String(row.initiating_actor_id || 'system:books'),
        type: actorType,
        label: String(row.initiating_actor_label || row.initiating_actor_id || 'system:books'),
        initiatedAt: row.initiated_at || row.created_at,
      },
      technicalProducer: row.source_system || null,
      dispatcherActorId: row.dispatcher_actor_id || null,
      postingAuthority: 'entry.books.trusted_ledger_event',
    },
    links: {
      sourceActionRef: row.source_action_ref || null,
      sourceRecordRef: row.source_record_ref || null,
      sourceAuditRef: row.source_audit_ref || null,
      sourceEventRef: row.source_event_ref || null,
      idempotencyKey: row.idempotency_key || null,
      booksEventId: Number(row.id),
      booksJournalEntryId: row.journal_entry_id ? Number(row.journal_entry_id) : null,
    },
  });
}

export function adaptBooksAuditLog(row) {
  const details = safeParseJson(row.details_json, {}) || {};
  const prov = details.provenance || null;
  const isCatalog = row.actor_role === 'catalog_admin' || prov?.initiatingActorType === 'catalog_admin';
  const actorType = isCatalog
    ? 'catalog_admin'
    : SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(String(prov?.initiatingActorType || '').toLowerCase())
      ? String(prov.initiatingActorType).toLowerCase()
      : row.actor_user_id
        ? 'human'
        : 'system';

  return normalizeCommonAuditEvent({
    auditRecordId: `audit_logs:${row.id}`,
    moduleKey: 'entry.books',
    category: isCatalog ? 'platform.migration' : 'financial.posting',
    action: String(row.action || 'books.audit'),
    outcome: 'success',
    occurredAt: row.created_at || new Date().toISOString(),
    tenantScope: { entityId: 'default', ledgerId: details.ledgerId ?? null },
    identities: {
      initiatingPrincipal: {
        id: String(prov?.initiatingActorId || row.actor_user_id || row.actor_username || 'system:books'),
        type: actorType,
        label: String(prov?.initiatingActorLabel || row.actor_username || 'books'),
        initiatedAt: prov?.initiatedAt || row.created_at,
      },
      technicalProducer: prov?.technicalProducer || (isCatalog ? 'entry.catalog' : 'entry.books'),
      postingAuthority: prov?.postingAuthority || 'entry.books.audit',
    },
    links: {
      sourceRecordRef: `${row.target_type || 'target'}:${row.target_id || ''}`,
      booksJournalEntryId: row.target_type === 'journal' && Number(row.target_id) > 0 ? Number(row.target_id) : null,
      promotionCorrelationId: prov?.promotionCorrelationId || details?.migration?.promotionCorrelationId || null,
    },
  });
}

export function adaptTaxPeriodAudit(row) {
  return normalizeCommonAuditEvent({
    auditRecordId: `tax_period_status_audit:${row.id}`,
    moduleKey: 'entry.tax',
    category: 'operational.mutation',
    action: `tax.period.${String(row.to_status || row.action || 'status_changed').toLowerCase()}`,
    outcome: 'success',
    occurredAt: row.changed_at || row.created_at || new Date().toISOString(),
    tenantScope: { entityId: 'default', ledgerId: row.ledger_id ?? 1 },
    identities: {
      initiatingPrincipal: {
        id: String(row.changed_by || row.actor_id || 'system:tax'),
        type: row.changed_by ? 'human' : 'system',
        label: String(row.changed_by || 'system:tax'),
      },
      technicalProducer: 'entry.tax',
    },
    links: {
      sourceRecordRef: `tax_periods:${row.period_id ?? row.tax_period_id ?? row.id}`,
    },
  });
}

export function adaptLoanStatementAudit(row) {
  return normalizeCommonAuditEvent({
    auditRecordId: `loan_statement_audits:${row.id}`,
    moduleKey: 'entry.loan',
    category: 'operational.mutation',
    action: 'loans.statement.audit',
    outcome: 'success',
    occurredAt: row.created_at || new Date().toISOString(),
    tenantScope: { entityId: 'default', ledgerId: row.ledger_id ?? 1 },
    identities: {
      initiatingPrincipal: {
        id: String(row.actor_id || 'system:loans.audit'),
        type: row.actor_id ? 'human' : 'system',
        label: String(row.actor_id || 'Loans Statement Audit'),
      },
      technicalProducer: 'entry.loan',
    },
    links: {
      sourceRecordRef: `loan_facilities:${row.facility_id ?? row.id}`,
    },
  });
}

/**
 * Cross-store logical audit trail traverser (AC-02 & AC-04).
 * Connects separate authoritative module stores purely via durable business
 * identifiers (idempotencyKey, sourceEventRef, sourceAuditRef, booksEventId,
 * booksJournalEntryId, promotionCorrelationId) and chains SHA-256 digests.
 */
export function createCrossStoreAuditTraverser({
  booksDb = null,
  satelliteStores = [],
} = {}) {
  function traverse({
    ledgerId = null,
    journalEntryId = null,
    booksEventId = null,
    idempotencyKey = null,
    sourceEventRef = null,
    promotionCorrelationId = null,
  } = {}) {
    const rawEvents = [];
    const seen = new Set();
    const pushUnique = (ev) => {
      if (!ev || seen.has(ev.auditRecordId)) return;
      seen.add(ev.auditRecordId);
      rawEvents.push(ev);
    };

    const keys = {
      journalEntryId: journalEntryId ? Number(journalEntryId) : null,
      booksEventId: booksEventId ? Number(booksEventId) : null,
      idempotencyKey: idempotencyKey ? String(idempotencyKey).trim() : null,
      sourceEventRef: sourceEventRef ? String(sourceEventRef).trim() : null,
      sourceAuditRef: null,
      promotionCorrelationId: promotionCorrelationId ? String(promotionCorrelationId).trim() : null,
    };

    // 1. Query Books authoritative inbox & audit_logs
    if (booksDb) {
      if (keys.journalEntryId || keys.booksEventId || keys.idempotencyKey || keys.sourceEventRef) {
        const clauses = [];
        const params = [];
        if (ledgerId !== null && ledgerId !== undefined) {
          clauses.push('ledger_id = ?');
          params.push(Number(ledgerId));
        }
        const orClauses = [];
        if (keys.journalEntryId) { orClauses.push('journal_entry_id = ?'); params.push(keys.journalEntryId); }
        if (keys.booksEventId) { orClauses.push('id = ?'); params.push(keys.booksEventId); }
        if (keys.idempotencyKey) { orClauses.push('idempotency_key = ?'); params.push(keys.idempotencyKey); }
        if (keys.sourceEventRef) { orClauses.push('source_event_ref = ?'); params.push(keys.sourceEventRef); }
        if (orClauses.length > 0) {
          clauses.push(`(${orClauses.join(' OR ')})`);
          const inboxRows = booksDb.prepare(`SELECT * FROM ledger_events_inbox WHERE ${clauses.join(' AND ')} ORDER BY id ASC`).all(...params);
          for (const row of inboxRows) {
            const adapted = adaptBooksInboxEvent(row);
            pushUnique(adapted);
            if (!keys.journalEntryId && adapted.links.booksJournalEntryId) keys.journalEntryId = adapted.links.booksJournalEntryId;
            if (!keys.booksEventId && adapted.links.booksEventId) keys.booksEventId = adapted.links.booksEventId;
            if (!keys.idempotencyKey && adapted.links.idempotencyKey) keys.idempotencyKey = adapted.links.idempotencyKey;
            if (!keys.sourceEventRef && adapted.links.sourceEventRef) keys.sourceEventRef = adapted.links.sourceEventRef;
            if (!keys.sourceAuditRef && adapted.links.sourceAuditRef) keys.sourceAuditRef = adapted.links.sourceAuditRef;
          }
        }
      }

      if (keys.promotionCorrelationId) {
        const promoRows = booksDb
          .prepare("SELECT * FROM audit_logs WHERE action = 'migration.promote' ORDER BY id ASC")
          .all()
          .filter((r) => {
            const d = safeParseJson(r.details_json, {});
            return (
              d?.provenance?.promotionCorrelationId === keys.promotionCorrelationId ||
              d?.migration?.promotionCorrelationId === keys.promotionCorrelationId
            );
          });
        for (const r of promoRows) pushUnique(adaptBooksAuditLog(r));
      }

      if (keys.journalEntryId) {
        const jAuditRows = booksDb
          .prepare("SELECT * FROM audit_logs WHERE target_type = 'journal' AND target_id = ? ORDER BY id ASC")
          .all(String(keys.journalEntryId));
        for (const r of jAuditRows) pushUnique(adaptBooksAuditLog(r));
      }
    }

    // 2. Query registered satellite authoritative stores
    for (const store of satelliteStores) {
      const { db, moduleKey, outboxTable, operationalAuditTable } = store;
      if (!db) continue;

      if (outboxTable) {
        const orClauses = [];
        const params = [];
        if (keys.idempotencyKey) { orClauses.push('idempotency_key = ?'); params.push(keys.idempotencyKey); }
        if (keys.journalEntryId) { orClauses.push('journal_entry_id = ?'); params.push(keys.journalEntryId); }
        if (keys.sourceEventRef && keys.sourceEventRef.startsWith(`${outboxTable}:`)) {
          const idPart = Number(keys.sourceEventRef.split(':')[1]);
          if (Number.isSafeInteger(idPart) && idPart > 0) {
            orClauses.push('id = ?');
            params.push(idPart);
          }
        }
        if (orClauses.length > 0) {
          const rows = db.prepare(`SELECT * FROM ${outboxTable} WHERE ${orClauses.join(' OR ')} ORDER BY id ASC`).all(...params);
          for (const r of rows) {
            const adapted = adaptOutboxEvent(r, { moduleKey, tableName: outboxTable });
            pushUnique(adapted);
            if (!keys.sourceAuditRef && adapted.links.sourceAuditRef) keys.sourceAuditRef = adapted.links.sourceAuditRef;
          }
        }
      }

      if (operationalAuditTable === 'ar_operational_audit' && keys.sourceAuditRef?.startsWith('ar_operational_audit:')) {
        const auditId = Number(keys.sourceAuditRef.split(':')[1]);
        if (Number.isSafeInteger(auditId) && auditId > 0) {
          const row = db.prepare('SELECT * FROM ar_operational_audit WHERE id = ?').get(auditId);
          if (row) pushUnique(adaptReceivablesOperationalAudit(row));
        }
      }

      if (operationalAuditTable === 'module_audit_events') {
        const clauses = [];
        const params = [];
        if (keys.sourceAuditRef?.startsWith('module_audit_events:')) {
          clauses.push('audit_record_id = ?');
          params.push(keys.sourceAuditRef);
        }
        if (keys.idempotencyKey) {
          clauses.push('idempotency_key = ?');
          params.push(keys.idempotencyKey);
        }
        if (keys.sourceEventRef) {
          clauses.push('source_event_ref = ?');
          params.push(keys.sourceEventRef);
        }
        if (clauses.length > 0) {
          try {
            const rows = db.prepare(`SELECT * FROM module_audit_events WHERE ${clauses.join(' OR ')} ORDER BY id ASC`).all(...params);
            for (const r of rows) {
              pushUnique(normalizeCommonAuditEvent({
                auditRecordId: r.audit_record_id,
                moduleKey: r.module_key,
                category: r.category,
                action: r.action,
                outcome: r.outcome,
                occurredAt: r.occurred_at,
                tenantScope: { entityId: r.entity_id || 'default', ledgerId: r.ledger_id ?? null },
                identities: {
                  initiatingPrincipal: {
                    id: r.initiating_actor_id,
                    type: r.initiating_actor_type,
                    label: r.initiating_actor_label,
                    initiatedAt: r.initiated_at,
                  },
                  technicalProducer: r.technical_producer || null,
                  dispatcherActorId: r.dispatcher_actor_id || null,
                  postingAuthority: r.posting_authority || null,
                },
                links: {
                  sourceActionRef: r.source_action_ref || null,
                  sourceRecordRef: r.source_record_ref || null,
                  sourceAuditRef: r.source_audit_ref || r.audit_record_id,
                  sourceEventRef: r.source_event_ref || null,
                  parentEventRef: r.parent_event_ref || null,
                  idempotencyKey: r.idempotency_key || null,
                  booksEventId: r.books_event_id ? Number(r.books_event_id) : null,
                  booksJournalEntryId: r.books_journal_entry_id ? Number(r.books_journal_entry_id) : null,
                },
              }));
            }
          } catch {
            // module_audit_events table may not exist in older fixture DBs
          }
        }
      }
    }

    // 3. Order causally (source operational -> outbox -> Books inbox -> Books audit) and seal integrity chain
    const orderRank = (ev) => {
      if (ev.category === 'operational.mutation') return 1;
      if (ev.category === 'integration.delivery') return 2;
      if (ev.auditRecordId.startsWith('ledger_events_inbox:')) return 3;
      return 4;
    };
    rawEvents.sort((a, b) => orderRank(a) - orderRank(b) || a.occurredAt.localeCompare(b.occurredAt));

    const chained = [];
    let prevDigest = '';
    for (const ev of rawEvents) {
      const sealed = normalizeCommonAuditEvent(ev, { previousDigest: prevDigest });
      chained.push(sealed);
      prevDigest = sealed.integrity.digest;
    }

    return {
      contractVersion: AUDIT_CONTRACT_VERSION,
      anchors: keys,
      events: chained,
      integrity: verifyAuditChainIntegrity(chained),
    };
  }

  return { traverse };
}
