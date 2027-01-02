/**
 * Cross-Module Audit & Actor Attribution Adapter (#1128 / #1103 / #1102).
 *
 * Provides:
 * 1. Canonical 12-module audit coverage manifest (`MODULE_AUDIT_COVERAGE_MANIFEST`)
 * 2. Durable, hash-chained `module_audit_events` store inside any module SQLite DB
 *    (committing atomically inside the module's local transaction)
 * 3. Fail-closed authenticated actor-attribution derivation (`deriveAuthenticatedActorContext`)
 *    that never trusts caller-supplied body/header actor fields
 * 4. Integration & background lifecycle audit recording (`recordIntegrationLifecycleEvent`)
 * 5. Express mutation-audit middleware (`createModuleMutationAuditMiddleware`) mounted
 *    across all satellite module routers
 * 6. Machine-enforceable CI conformance validator (`validateModuleAuditConformance`)
 */

import crypto from 'node:crypto';
import { registerBusinessActionEvidence } from './business-action-lineage.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIT_CONTRACT_VERSION,
  CANONICAL_AUDIT_EVENT_TAXONOMY,
  MODULE_AUDIT_STORE_REGISTRY,
  buildPairedSodViolationPayload,
  normalizeCommonAuditEvent,
  verifyAuditChainIntegrity,
} from './cross-module-audit-contract.js';
import { SUPPORTED_PROVENANCE_ACTOR_TYPES } from '../../../packages/shared-config/index.js';

export class AuditAttributionError extends Error {
  constructor(message, code = 'INVALID_ACTOR_PROVENANCE', status = 400, details = undefined) {
    super(message);
    this.name = 'AuditAttributionError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Canonical 12-module audit coverage baseline & conformance manifest (#1128 AC-01.1).
 */
export const MODULE_AUDIT_COVERAGE_MANIFEST = Object.freeze([
  Object.freeze({
    moduleKey: 'entry.books',
    appPaths: Object.freeze(['src/controllers/ledger.js', 'src/controllers/ledger-events.js', 'src/controllers/periods.js']),
    authoritativeStores: Object.freeze(['audit_logs', 'audit_log_entries', 'ledger_events_inbox', 'ledger_events_rejections', 'books_governance_audit_events']),
    atomicityStrategy: 'local_db_transaction',
    coveredWorkflows: Object.freeze(['journal.create', 'journal.approve', 'journal.void', 'account.manage', 'period.close', 'ledger_event.ingest']),
  }),
  Object.freeze({
    moduleKey: 'entry.books.ar',
    appPaths: Object.freeze(['apps/receivables/app.js']),
    authoritativeStores: Object.freeze(['ar_operational_audit', 'ar_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['customer.manage', 'invoice.create', 'invoice.post', 'receipt.record', 'credit_limit.policy', 'credit_limit.override', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.books.ap',
    appPaths: Object.freeze(['apps/payables/app.js']),
    authoritativeStores: Object.freeze(['payables_payment_batch_events', 'payables_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['supplier.manage', 'bill.create', 'bill.approve', 'batch.draft', 'batch.release', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.treasury',
    appPaths: Object.freeze(['apps/treasury/app.js']),
    authoritativeStores: Object.freeze(['treasury_events_outbox', 'treasury_remittance_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['bank_account.manage', 'transfer.create', 'statement.reconcile', 'settlement.dispatch', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.stock',
    appPaths: Object.freeze(['apps/stock/app.js']),
    authoritativeStores: Object.freeze(['stock_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['item.manage', 'movement.purchase', 'movement.sale', 'movement.count', 'movement.reverse', 'outbox.replay']),
  }),
  Object.freeze({
    moduleKey: 'entry.pay',
    appPaths: Object.freeze(['apps/payroll/app.js']),
    authoritativeStores: Object.freeze(['payroll_runs', 'payroll_posting_operations', 'payroll_acknowledgement_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['employee.manage', 'pay_run.create', 'pay_run.calculate', 'pay_run.post', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.assets',
    appPaths: Object.freeze(['apps/assets/app.js']),
    authoritativeStores: Object.freeze(['asset_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['asset.acquire', 'asset.depreciate', 'asset.dispose', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.lease',
    appPaths: Object.freeze(['apps/leases/app.js', 'apps/leasing/app.js']),
    authoritativeStores: Object.freeze(['outbox_events', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['lease.create', 'lease.modify', 'lease.approve', 'novated.package', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.loan',
    appPaths: Object.freeze(['apps/loans/app.js']),
    authoritativeStores: Object.freeze(['loan_statement_audits', 'loan_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['facility.create', 'facility.rate_change', 'facility.recompute', 'statement.audit', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.tax',
    appPaths: Object.freeze(['apps/tax/app.js']),
    authoritativeStores: Object.freeze(['tax_period_status_audit', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction',
    coveredWorkflows: Object.freeze(['tax_return.prepare', 'tax_return.lock', 'tax_period.status_change']),
  }),
  Object.freeze({
    moduleKey: 'entry.projects',
    appPaths: Object.freeze(['apps/projects/app.js']),
    authoritativeStores: Object.freeze(['project_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['project.create', 'entry.log', 'milestone.approve', 'outbox.dispatch']),
  }),
  Object.freeze({
    moduleKey: 'entry.investments',
    appPaths: Object.freeze(['apps/investments/app.js']),
    authoritativeStores: Object.freeze(['investment_events_outbox', 'module_audit_events']),
    atomicityStrategy: 'local_db_transaction_plus_outbox',
    coveredWorkflows: Object.freeze(['security.manage', 'trade.record', 'corporate_action.approve', 'outbox.dispatch']),
  }),
]);

export function ensureModuleAuditTable(db) {
  if (!db || typeof db.exec !== 'function') return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS module_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_record_id TEXT NOT NULL UNIQUE,
      module_key TEXT NOT NULL,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER,
      initiating_actor_id TEXT NOT NULL,
      initiating_actor_type TEXT NOT NULL,
      initiating_actor_label TEXT NOT NULL,
      initiated_at TEXT NOT NULL,
      technical_producer TEXT,
      dispatcher_actor_id TEXT,
      posting_authority TEXT,
      source_action_ref TEXT,
      source_record_ref TEXT,
      source_audit_ref TEXT,
      source_event_ref TEXT,
      parent_event_ref TEXT,
      idempotency_key TEXT,
      books_event_id INTEGER,
      books_journal_entry_id INTEGER,
      governance_mode TEXT NOT NULL DEFAULT 'UNKNOWN',
      sod_mode TEXT NOT NULL DEFAULT 'UNKNOWN',
      paired_audit_ref TEXT,
      sod_violation_json TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      digest TEXT NOT NULL,
      previous_digest TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_module_audit_events_module ON module_audit_events(module_key, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_module_audit_events_idem ON module_audit_events(idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
  `);
  const cols = new Set(
    db.prepare('PRAGMA table_info(module_audit_events)').all().map((c) => String(c.name)),
  );
  if (!cols.has('governance_mode')) {
    db.exec("ALTER TABLE module_audit_events ADD COLUMN governance_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
  }
  if (!cols.has('sod_mode')) {
    db.exec("ALTER TABLE module_audit_events ADD COLUMN sod_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
  }
  if (!cols.has('paired_audit_ref')) {
    db.exec('ALTER TABLE module_audit_events ADD COLUMN paired_audit_ref TEXT');
  }
  if (!cols.has('sod_violation_json')) {
    db.exec('ALTER TABLE module_audit_events ADD COLUMN sod_violation_json TEXT');
  }
}

/**
 * Derives authenticated actor provenance strictly from trusted server-resolved
 * session/principal context (AC-02.2). Never trusts caller-supplied body/header
 * actor claims.
 */
export function deriveAuthenticatedActorContext(req, {
  moduleKey,
  allowSystem = false,
  strictSpoofCheck = false,
} = {}) {
  const mod = String(moduleKey || 'entry.unknown').trim();
  const user = req?.user || null;

  if (strictSpoofCheck && req) {
    const forgedHeader =
      req.headers?.['x-actor-id'] ||
      req.headers?.['x-initiating-actor'] ||
      req.headers?.['x-initiating-actor-id'];
    const forgedBody = req.body?.initiatingActorId || req.body?.actorId;
    if (forgedHeader || forgedBody) {
      const claimed = String(forgedHeader || forgedBody).trim();
      const authId = user?.id !== undefined && user?.id !== null ? String(user.id).trim() : '';
      if (!authId || claimed !== authId) {
        throw new AuditAttributionError(
          'Caller-supplied actor identity conflicts with authenticated principal (ADR-0014 / #1102 / #1128).',
          'FORGED_ACTOR_PROVENANCE',
          403,
          { moduleKey: mod },
        );
      }
    }
  }

  if (!user || (user.id === undefined && !user.username && !user.actorId)) {
    if (!allowSystem) {
      throw new AuditAttributionError(
        `Missing authenticated actor provenance for ${mod} mutation.`,
        'MISSING_ACTOR_PROVENANCE',
        401,
        { moduleKey: mod },
      );
    }
    const now = new Date().toISOString();
    return Object.freeze({
      initiatingPrincipal: Object.freeze({
        id: `system:${mod}`,
        type: 'system',
        label: `System (${mod})`,
        initiatedAt: now,
      }),
      technicalProducer: mod,
      dispatcherActorId: null,
      postingAuthority: null,
    });
  }

  const rawType = String(user.actorType || '').trim().toLowerCase();
  const rawRole = String(user.role || '').trim().toLowerCase();
  let actorType = 'human';
  if (SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(rawType)) {
    actorType = rawType;
  } else if (rawRole === 'catalog_admin') {
    actorType = 'catalog_admin';
  } else if (user.isSystem === true || rawType === 'system') {
    actorType = 'system';
  }

  const actorId = String(user.id ?? user.actorId ?? user.username).trim();
  const actorLabel = String(user.formattedName || user.displayName || user.username || actorId).trim();
  const initiatedAt = new Date().toISOString();

  return Object.freeze({
    initiatingPrincipal: Object.freeze({
      id: actorId,
      type: actorType,
      label: actorLabel,
      initiatedAt,
    }),
    technicalProducer: mod,
    dispatcherActorId: user.delegatedBy ? String(user.delegatedBy).trim() : null,
    postingAuthority: null,
  });
}

export function adaptModuleAuditEvent(row) {
  let sodViolation = null;
  if (row.sod_violation_json) {
    try {
      sodViolation = JSON.parse(row.sod_violation_json);
    } catch {
      sodViolation = null;
    }
  }
  const normalized = normalizeCommonAuditEvent(
    {
      auditRecordId: row.audit_record_id,
      moduleKey: row.module_key,
      category: row.category,
      action: row.action,
      outcome: row.outcome,
      occurredAt: row.occurred_at,
      governanceMode: row.governance_mode || 'UNKNOWN',
      ...(sodViolation ? { sodViolation } : {}),
      tenantScope: {
        entityId: row.entity_id || 'default',
        ledgerId: row.ledger_id !== null && row.ledger_id !== undefined ? Number(row.ledger_id) : null,
      },
      identities: {
        initiatingPrincipal: {
          id: row.initiating_actor_id,
          type: row.initiating_actor_type,
          label: row.initiating_actor_label,
          initiatedAt: row.initiated_at,
        },
        technicalProducer: row.technical_producer || null,
        dispatcherActorId: row.dispatcher_actor_id || null,
        postingAuthority: row.posting_authority || null,
      },
      links: {
        sourceActionRef: row.source_action_ref || null,
        sourceRecordRef: row.source_record_ref || null,
        sourceAuditRef: row.source_audit_ref || row.audit_record_id,
        sourceEventRef: row.source_event_ref || null,
        parentEventRef: row.parent_event_ref || null,
        idempotencyKey: row.idempotency_key || null,
        booksEventId: row.books_event_id ? Number(row.books_event_id) : null,
        booksJournalEntryId: row.books_journal_entry_id ? Number(row.books_journal_entry_id) : null,
      },
    },
    { previousDigest: row.previous_digest || '' },
  );
  // Preserve the persisted digest so verifyAuditChainIntegrity() catches SQL tampering
  if (row.digest) {
    return Object.freeze({
      ...normalized,
      integrity: Object.freeze({
        algorithm: 'sha256',
        digest: String(row.digest),
        previousDigest: String(row.previous_digest || ''),
      }),
    });
  }
  return normalized;
}

/**
 * Atomically records a canonical, hash-chained audit event into `module_audit_events`.
 * Designed to run inside the module's existing SQLite transaction (AC-03.1) so rollback
 * reverts both business state and audit evidence together.
 */
export function recordModuleAuditEvent(db, input) {
  if (!db) {
    throw new AuditAttributionError('Module SQLite database handle is required to persist audit evidence.', 'MISSING_AUDIT_DB', 500);
  }
  ensureModuleAuditTable(db);

  const idemKey = input.links?.idempotencyKey ? String(input.links.idempotencyKey).trim() : null;
  if (idemKey) {
    const existing = db
      .prepare('SELECT * FROM module_audit_events WHERE idempotency_key = ?')
      .get(idemKey);
    if (existing) {
      return { deduplicated: true, event: adaptModuleAuditEvent(existing) };
    }
  }

  const prevRow = db.prepare('SELECT digest FROM module_audit_events ORDER BY id DESC LIMIT 1').get();
  const previousDigest = prevRow?.digest || '';
  const auditRecordId =
    String(input.auditRecordId || '').trim() ||
    `module_audit_events:${String(input.moduleKey || 'mod')}:${crypto.randomUUID()}`;

  const sealed = normalizeCommonAuditEvent(
    {
      ...input,
      auditRecordId,
      links: {
        ...(input.links || {}),
        sourceAuditRef: input.links?.sourceAuditRef || auditRecordId,
      },
    },
    { previousDigest },
  );

  db.prepare(`
    INSERT INTO module_audit_events (
      audit_record_id, module_key, category, action, outcome, occurred_at,
      entity_id, ledger_id,
      initiating_actor_id, initiating_actor_type, initiating_actor_label, initiated_at,
      technical_producer, dispatcher_actor_id, posting_authority,
      source_action_ref, source_record_ref, source_audit_ref, source_event_ref, parent_event_ref,
      idempotency_key, books_event_id, books_journal_entry_id,
      governance_mode, sod_mode, paired_audit_ref, sod_violation_json,
      details_json, digest, previous_digest
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sealed.auditRecordId,
    sealed.moduleKey,
    sealed.category,
    sealed.action,
    sealed.outcome,
    sealed.occurredAt,
    sealed.tenantScope.entityId,
    sealed.tenantScope.ledgerId,
    sealed.identities.initiatingPrincipal.id,
    sealed.identities.initiatingPrincipal.type,
    sealed.identities.initiatingPrincipal.label,
    sealed.identities.initiatingPrincipal.initiatedAt,
    sealed.identities.technicalProducer,
    sealed.identities.dispatcherActorId,
    sealed.identities.postingAuthority,
    sealed.links.sourceActionRef,
    sealed.links.sourceRecordRef,
    sealed.links.sourceAuditRef,
    sealed.links.sourceEventRef,
    sealed.links.parentEventRef,
    sealed.links.idempotencyKey,
    sealed.links.booksEventId,
    sealed.links.booksJournalEntryId,
    sealed.governanceContext?.governanceMode || 'UNKNOWN',
    sealed.governanceContext?.sodMode || 'UNKNOWN',
    sealed.sodViolation?.pairedAuditRef || null,
    sealed.sodViolation ? JSON.stringify(sealed.sodViolation) : null,
    JSON.stringify(input.details || {}),
    sealed.integrity.digest,
    sealed.integrity.previousDigest,
  );

  return { deduplicated: false, event: sealed };
}

/**
 * Emits a paired SoD violation audit record into `module_audit_events`, linked
 * durably to `primaryEvent.auditRecordId` (#1218 AC-02.1).
 */
export function recordPairedModuleSodViolation(db, {
  primaryEvent,
  conflictRuleId,
  conflictSummary = '',
  conflictingDuties = [],
  governanceMode = null,
  allowanceReason = null,
  blocked = false,
  explanation = '',
  compensatingControlRef = null,
  waiverRef = null,
  breakGlassRef = null,
  details = {},
} = {}) {
  const pairedAuditRef = String(primaryEvent?.auditRecordId || '').trim();
  if (!pairedAuditRef) {
    throw new AuditAttributionError(
      'recordPairedModuleSodViolation requires a primaryEvent with a durable auditRecordId.',
      'MISSING_PAIRED_AUDIT_REF',
      400,
    );
  }
  const effectiveGovMode =
    governanceMode ?? primaryEvent?.governanceContext?.governanceMode ?? null;
  const sodViolation = buildPairedSodViolationPayload({
    conflictRuleId,
    conflictSummary,
    conflictingDuties,
    pairedAuditRef,
    governanceMode: effectiveGovMode,
    allowanceReason,
    blocked,
    explanation,
    compensatingControlRef,
    waiverRef,
    breakGlassRef,
  });

  return recordModuleAuditEvent(db, {
    moduleKey: primaryEvent.moduleKey,
    category: 'security.authz',
    action: sodViolation.blocked ? 'sod.violation.blocked' : 'sod.violation.allowed',
    outcome: sodViolation.blocked ? 'rejected' : 'success',
    occurredAt: new Date().toISOString(),
    governanceMode: effectiveGovMode,
    sodViolation,
    tenantScope: primaryEvent.tenantScope,
    identities: primaryEvent.identities,
    links: {
      sourceActionRef: primaryEvent.action,
      sourceRecordRef: primaryEvent.links?.sourceRecordRef || null,
      sourceAuditRef: pairedAuditRef,
    },
    details: { ...details, sodViolation },
  });
}

/**
 * Atomically records both a primary module audit event and its paired SoD
 * violation audit record inside a single SQLite savepoint (#1218 AC-02.1).
 */
export function recordModuleActionWithSodViolation(db, { primaryInput, sodViolation }) {
  ensureModuleAuditTable(db);
  const sp = `sp_mod_sod_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const primary = recordModuleAuditEvent(db, primaryInput);
    const paired = recordPairedModuleSodViolation(db, {
      ...sodViolation,
      primaryEvent: primary.event,
    });
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return { primary, paired };
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw err;
  }
}

/**
 * Records a consequential integration, outbox/inbox, scheduled job, external callback,
 * or operator recovery lifecycle event (AC-03.2). Never invents a human initiator for
 * autonomous system work; preserves original initiatingPrincipal alongside operator
 * dispatcherActorId during manual recovery/replay.
 */
export function recordIntegrationLifecycleEvent(db, {
  moduleKey,
  lifecycleStage,
  outcome = 'success',
  entityId = 'default',
  ledgerId = null,
  initiatingPrincipal = null,
  dispatcherActorId = null,
  postingAuthority = null,
  sourceEventRef = null,
  parentEventRef = null,
  sourceRecordRef = null,
  idempotencyKey = null,
  booksEventId = null,
  booksJournalEntryId = null,
  governanceMode = null,
  details = {},
} = {}) {
  const mod = String(moduleKey || 'entry.unknown').trim();
  const stage = String(lifecycleStage || 'attempt').trim().toLowerCase();
  const now = new Date().toISOString();

  const principal = initiatingPrincipal && initiatingPrincipal.id
    ? {
        id: String(initiatingPrincipal.id).trim(),
        type: SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(String(initiatingPrincipal.type || '').toLowerCase())
          ? String(initiatingPrincipal.type).toLowerCase()
          : 'system',
        label: String(initiatingPrincipal.label || initiatingPrincipal.id).trim(),
        initiatedAt: initiatingPrincipal.initiatedAt || now,
      }
    : {
        id: `system:${mod}`,
        type: 'system',
        label: `Autonomous System (${mod})`,
        initiatedAt: now,
      };

  return recordModuleAuditEvent(db, {
    moduleKey: mod,
    category: 'integration.delivery',
    action: `${mod}.lifecycle.${stage}`,
    outcome,
    occurredAt: now,
    governanceMode,
    tenantScope: { entityId, ledgerId },
    identities: {
      initiatingPrincipal: principal,
      technicalProducer: mod,
      dispatcherActorId: dispatcherActorId ? String(dispatcherActorId).trim() : null,
      postingAuthority: postingAuthority ? String(postingAuthority).trim() : null,
    },
    links: {
      sourceActionRef: `${mod}.lifecycle.${stage}`,
      sourceRecordRef,
      sourceEventRef,
      parentEventRef,
      idempotencyKey,
      booksEventId,
      booksJournalEntryId,
    },
    details,
  });
}

export function listModuleAuditEvents(db, { limit = 100 } = {}) {
  if (!db) return { events: [], integrity: { valid: true, checked: 0, failures: [] } };
  ensureModuleAuditTable(db);
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = db.prepare('SELECT * FROM module_audit_events ORDER BY id ASC LIMIT ?').all(safeLimit);
  const events = rows.map(adaptModuleAuditEvent);
  return { events, integrity: verifyAuditChainIntegrity(events) };
}

/**
 * Express middleware mounted on every satellite module's `/api/v1` router (AC-02.1).
 * Automatically records a durable, hash-chained `module_audit_events` entry for every
 * POST/PUT/PATCH/DELETE mutation, deriving actor provenance exclusively from `req.user`.
 */
export function createModuleMutationAuditMiddleware({
  moduleKey,
  getDb,
  resolveAudit = null,
  getLedgerId = null,
} = {}) {
  const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  return function moduleMutationAuditMiddleware(req, res, next) {
    if (!MUTATING_METHODS.has(String(req.method || '').toUpperCase())) {
      return next();
    }
    res.on('finish', () => {
      try {
        const status = Number(res.statusCode || 200);
        const outcome = status >= 500 ? 'failed' : status >= 400 ? 'rejected' : 'success';
        const identities = deriveAuthenticatedActorContext(req, { moduleKey, allowSystem: true });
        const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) || null : null;
        const routePath = String(req.path || req.originalUrl || '/').split('?')[0];
        const action = `${moduleKey}.${String(req.method).toLowerCase()}.${routePath.replace(/^\/+/, '').replace(/\//g, '.') || 'root'}`;
        const db = typeof getDb === 'function' ? getDb(req) : null;
        const governanceMode =
          req?.ctx?.erpStore?.getEntityContext?.()?.governanceMode ||
          req?.governanceMode ||
          null;

        let auditRef = null;
        if (db) {
          const recorded = recordModuleAuditEvent(db, {
            moduleKey,
            category: routePath.includes('outbox') ? 'integration.delivery' : 'operational.mutation',
            action,
            outcome,
            governanceMode,
            tenantScope: { entityId: String(req.system?.slug || 'default'), ledgerId },
            identities,
            links: {
              sourceActionRef: action,
              sourceRecordRef: `${moduleKey}:${routePath}`,
            },
            details: { httpMethod: req.method, path: routePath, statusCode: status },
          });
          auditRef = recorded.event.auditRecordId;
          if (auditRef && req.businessActionId && req._businessActionDb) {
            try {
              registerBusinessActionEvidence(req._businessActionDb, {
                businessActionId: req.businessActionId,
                moduleKey,
                evidenceType: 'module_audit',
                category: routePath.includes('outbox') ? 'integration.delivery' : 'operational.mutation',
                action,
                outcome,
                occurredAt: new Date().toISOString(),
                actor: identities.initiatingPrincipal,
                summary: `${req.method} ${routePath} returned ${status}`,
                sourceRecordRef: `${moduleKey}:${routePath}`,
                sourceAuditRef: auditRef,
                metadata: { httpMethod: req.method, path: routePath, statusCode: status },
              });
            } catch { /* report registry is supplementary; business audit remains authoritative */ }
          }
        }

        const tenantAudit = typeof resolveAudit === 'function' ? resolveAudit(req) : null;
        if (tenantAudit && typeof tenantAudit.record === 'function' && status < 400) {
          tenantAudit.record({
            actor: req.user || null,
            action,
            targetType: moduleKey,
            targetId: auditRef || routePath,
            targetLabel: `${req.method} ${routePath}`,
            governanceMode,
            details: { moduleKey, auditRecordId: auditRef, businessActionId: req.businessActionId || null, ledgerId, statusCode: status },
          });
        }
      } catch {
        // Never crash response lifecycle after headers have been sent
      }
    });
    return next();
  };
}

/**
 * CI Conformance Gate Validator (#1128 AC-04.1).
 * Fails closed if any of the 12 business modules is missing from the manifest,
 * lacks authoritative stores or workflows, or fails to mount module audit wiring.
 */
export function validateModuleAuditConformance({
  rootDir,
  manifest = MODULE_AUDIT_COVERAGE_MANIFEST,
} = {}) {
  const errors = [];
  const expectedBusinessModules = [
    'entry.books', 'entry.books.ar', 'entry.books.ap', 'entry.treasury',
    'entry.stock', 'entry.pay', 'entry.assets', 'entry.lease',
    'entry.loan', 'entry.tax', 'entry.projects', 'entry.investments',
  ];

  const byKey = new Map((manifest || []).map((m) => [m.moduleKey, m]));
  const registryKeys = new Set(MODULE_AUDIT_STORE_REGISTRY.map((r) => r.moduleKey));

  for (const modKey of expectedBusinessModules) {
    const entry = byKey.get(modKey);
    if (!entry) {
      errors.push(`Missing module "${modKey}" in MODULE_AUDIT_COVERAGE_MANIFEST.`);
      continue;
    }
    if (!registryKeys.has(modKey)) {
      errors.push(`Module "${modKey}" is missing from MODULE_AUDIT_STORE_REGISTRY.`);
    }
    if (!Array.isArray(entry.authoritativeStores) || entry.authoritativeStores.length === 0) {
      errors.push(`Module "${modKey}" must declare at least one authoritative audit store.`);
    }
    if (!Array.isArray(entry.coveredWorkflows) || entry.coveredWorkflows.length === 0) {
      errors.push(`Module "${modKey}" must declare covered auditable workflows.`);
    }
    if (!entry.atomicityStrategy) {
      errors.push(`Module "${modKey}" must declare an atomicityStrategy.`);
    }

    if (rootDir && modKey !== 'entry.books') {
      for (const relPath of entry.appPaths || []) {
        const fullPath = path.join(rootDir, relPath);
        if (!fs.existsSync(fullPath)) {
          errors.push(`Module "${modKey}" declares missing app path "${relPath}".`);
          continue;
        }
        const src = fs.readFileSync(fullPath, 'utf8');
        if (
          !src.includes('createModuleMutationAuditMiddleware') &&
          !src.includes('recordModuleAuditEvent')
        ) {
          errors.push(
            `Module "${modKey}" (${relPath}) lacks createModuleMutationAuditMiddleware or recordModuleAuditEvent wiring.`,
          );
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    moduleCount: expectedBusinessModules.length,
    contractVersion: AUDIT_CONTRACT_VERSION,
    taxonomyCount: Object.keys(CANONICAL_AUDIT_EVENT_TAXONOMY).length,
    errors,
  };
}
