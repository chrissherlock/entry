/**
 * Durable business-action lineage registry and report engine (#1127).
 *
 * The ERP registry stores only root-action metadata and evidence pointers.
 * Module databases, Books journals and external systems remain the
 * authoritative evidence owners. The report engine is read-only.
 */
import crypto from 'node:crypto';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';

export const BUSINESS_ACTION_REPORT_VERSION = '1.0';
export const BUSINESS_ACTION_REPORT_DEFINITION_VERSION = '2027-01-02.1';
export const ACTION_REPORT_PERMISSION = 'audit.action_report.view';

export const BUSINESS_ACTION_MODULE_CAPABILITIES = Object.freeze({
  'entry.books': 'books:journal:read',
  'entry.books.ap': 'payables:bill:read',
  'entry.books.ar': 'receivables:invoice:read',
  'entry.treasury': 'treasury:statement:read',
  'entry.loan': 'loans:facility:read',
  'entry.lease': 'leases:contract:read',
  'entry.pay': 'payroll:run:read',
  'entry.stock': 'stock:item:read',
  'entry.tax': 'tax:return:read',
  'entry.assets': 'assets:asset:read',
  'entry.projects': 'projects:project:read',
  'entry.investments': 'investments:security:read',
  'external': null,
  'platform': null,
});

export const MODULE_EVIDENCE_CONTRACTS = Object.freeze(
  Object.freeze(Object.keys(BUSINESS_ACTION_MODULE_CAPABILITIES).map((moduleKey) => ({
    moduleKey,
    evidenceContract: 'business_action_evidence.publish.v1',
    publicationMode: 'append_only_pointer',
    authoritativeOwner: moduleKey,
    requiredCapability: BUSINESS_ACTION_MODULE_CAPABILITIES[moduleKey],
  })))
);

export function createBusinessActionId() {
  return `ba_${crypto.randomUUID()}`;
}

export function ensureBusinessActionSchema(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('A SQLite database is required for the business action registry.');
  db.exec(`
    CREATE TABLE IF NOT EXISTS business_actions (
      business_action_id TEXT PRIMARY KEY,
      parent_business_action_id TEXT,
      root_business_action_id TEXT NOT NULL,
      action_key TEXT NOT NULL,
      title TEXT NOT NULL,
      initiating_module TEXT NOT NULL,
      initiating_principal_id TEXT NOT NULL,
      initiating_principal_type TEXT NOT NULL DEFAULT 'human',
      initiating_principal_label TEXT NOT NULL,
      tenant_id TEXT NOT NULL DEFAULT 'default',
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER,
      initiated_at TEXT NOT NULL,
      current_outcome TEXT NOT NULL DEFAULT 'PENDING',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_business_actions_root ON business_actions(root_business_action_id, initiated_at);
    CREATE TABLE IF NOT EXISTS business_action_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_key TEXT NOT NULL UNIQUE,
      business_action_id TEXT NOT NULL,
      root_business_action_id TEXT NOT NULL,
      module_key TEXT NOT NULL,
      evidence_type TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'operational.mutation',
      action TEXT NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'pending',
      occurred_at TEXT NOT NULL,
      actor_id TEXT NOT NULL DEFAULT 'system',
      actor_type TEXT NOT NULL DEFAULT 'system',
      actor_label TEXT NOT NULL DEFAULT 'System',
      summary TEXT NOT NULL DEFAULT '',
      source_record_ref TEXT,
      source_audit_ref TEXT,
      source_event_ref TEXT,
      idempotency_key TEXT,
      books_event_id INTEGER,
      books_journal_entry_id INTEGER,
      required_capability TEXT,
      access_tier TEXT NOT NULL DEFAULT 'general',
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_business_action_evidence_action ON business_action_evidence(root_business_action_id, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_business_action_evidence_audit ON business_action_evidence(source_audit_ref, id);
    CREATE INDEX IF NOT EXISTS idx_business_action_evidence_record ON business_action_evidence(source_record_ref, id);
    CREATE TABLE IF NOT EXISTS business_action_report_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_action_id TEXT NOT NULL,
      viewer_id TEXT,
      viewer_label TEXT,
      report_version TEXT NOT NULL,
      definition_version TEXT NOT NULL,
      visible_evidence_count INTEGER NOT NULL,
      restricted_evidence_count INTEGER NOT NULL,
      completeness_status TEXT NOT NULL,
      generated_at TEXT NOT NULL
    );
  `);
}

function safeParse(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return fallback; }
}

function rowToAction(row) {
  if (!row) return null;
  return {
    businessActionId: row.business_action_id,
    parentBusinessActionId: row.parent_business_action_id || null,
    rootBusinessActionId: row.root_business_action_id,
    actionKey: row.action_key,
    title: row.title,
    initiatingModule: row.initiating_module,
    initiatingPrincipal: {
      id: row.initiating_principal_id,
      type: row.initiating_principal_type,
      label: row.initiating_principal_label,
    },
    tenantId: row.tenant_id,
    entityId: row.entity_id,
    ledgerId: row.ledger_id === null || row.ledger_id === undefined ? null : Number(row.ledger_id),
    initiatedAt: row.initiated_at,
    currentOutcome: row.current_outcome,
    updatedAt: row.updated_at,
  };
}

function rowToEvidence(row) {
  return {
    id: Number(row.id),
    businessActionId: row.business_action_id,
    rootBusinessActionId: row.root_business_action_id,
    moduleKey: row.module_key,
    evidenceType: row.evidence_type,
    category: row.category,
    action: row.action,
    outcome: row.outcome,
    occurredAt: row.occurred_at,
    actor: { id: row.actor_id, type: row.actor_type, label: row.actor_label },
    summary: row.summary || '',
    sourceRecordRef: row.source_record_ref || null,
    sourceAuditRef: row.source_audit_ref || null,
    sourceEventRef: row.source_event_ref || null,
    idempotencyKey: row.idempotency_key || null,
    booksEventId: row.books_event_id === null || row.books_event_id === undefined ? null : Number(row.books_event_id),
    booksJournalEntryId: row.books_journal_entry_id === null || row.books_journal_entry_id === undefined ? null : Number(row.books_journal_entry_id),
    requiredCapability: row.required_capability || null,
    accessTier: row.access_tier || 'general',
    metadata: safeParse(row.metadata_json, {}),
  };
}

export function getBusinessAction(db, businessActionId) {
  ensureBusinessActionSchema(db);
  return rowToAction(db.prepare('SELECT * FROM business_actions WHERE business_action_id = ?').get(String(businessActionId || '')));
}

export function createBusinessAction(db, {
  businessActionId = null,
  parentBusinessActionId = null,
  actionKey,
  title = null,
  initiatingModule = 'platform',
  initiatingPrincipal = {},
  tenantId = 'default',
  entityId = 'default',
  ledgerId = null,
  initiatedAt = null,
} = {}) {
  ensureBusinessActionSchema(db);
  const cleanKey = String(actionKey || '').trim();
  if (!cleanKey) throw new Error('business action actionKey is required.');
  const existingHeader = businessActionId ? getBusinessAction(db, businessActionId) : null;
  const id = existingHeader ? existingHeader.businessActionId : createBusinessActionId();
  if (existingHeader) return { action: existingHeader, created: false };
  const parent = parentBusinessActionId ? getBusinessAction(db, parentBusinessActionId) : null;
  if (parentBusinessActionId && !parent) throw new Error('parent business action not found.');
  const rootId = parent ? parent.rootBusinessActionId : id;
  const now = initiatedAt || utcNowIso();
  const actor = {
    id: String(initiatingPrincipal.id || 'system:unknown'),
    type: String(initiatingPrincipal.type || 'system'),
    label: String(initiatingPrincipal.label || initiatingPrincipal.id || 'System'),
  };
  db.prepare(`
    INSERT INTO business_actions (
      business_action_id, parent_business_action_id, root_business_action_id, action_key, title,
      initiating_module, initiating_principal_id, initiating_principal_type, initiating_principal_label,
      tenant_id, entity_id, ledger_id, initiated_at, current_outcome, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
  `).run(
    id, parent ? parent.businessActionId : null, rootId, cleanKey,
    String(title || cleanKey.replace(/[._-]+/g, ' ')),
    String(initiatingModule || 'platform'), actor.id, actor.type, actor.label,
    String(tenantId || 'default'), String(entityId || 'default'),
    ledgerId === null || ledgerId === undefined ? null : Number(ledgerId), now, now
  );
  return { action: getBusinessAction(db, id), created: true };
}

export function registerBusinessActionEvidence(db, {
  businessActionId,
  moduleKey,
  evidenceType = 'event',
  category = 'operational.mutation',
  action,
  outcome = 'pending',
  occurredAt = null,
  actor = {},
  summary = '',
  sourceRecordRef = null,
  sourceAuditRef = null,
  sourceEventRef = null,
  idempotencyKey = null,
  booksEventId = null,
  booksJournalEntryId = null,
  requiredCapability = undefined,
  accessTier = 'general',
  metadata = {},
} = {}) {
  ensureBusinessActionSchema(db);
  const actionRow = getBusinessAction(db, businessActionId);
  if (!actionRow) throw new Error(`Business action ${businessActionId} not found.`);
  const cleanModule = String(moduleKey || 'platform');
  const cleanAction = String(action || `${cleanModule}.event`);
  const cleanType = String(evidenceType || 'event');
  const cleanOutcome = String(outcome || 'pending').toLowerCase();
  const occurred = occurredAt || utcNowIso();
  const rootId = actionRow.rootBusinessActionId;
  const identity = sourceAuditRef || sourceEventRef || sourceRecordRef || idempotencyKey || `${cleanAction}|${actor.id || 'system'}|${occurred}`;
  const evidenceKey = crypto.createHash('sha256').update(JSON.stringify([rootId, cleanModule, cleanType, cleanAction, identity])).digest('hex');
  const existing = db.prepare('SELECT * FROM business_action_evidence WHERE evidence_key = ?').get(evidenceKey);
  if (existing) return { evidence: rowToEvidence(existing), deduplicated: true };
  const capability = requiredCapability === undefined
    ? BUSINESS_ACTION_MODULE_CAPABILITIES[cleanModule] || null
    : requiredCapability;
  const actorObj = {
    id: String(actor.id || 'system:unknown'),
    type: String(actor.type || 'system'),
    label: String(actor.label || actor.id || 'System'),
  };
  db.prepare(`
    INSERT INTO business_action_evidence (
      evidence_key, business_action_id, root_business_action_id, module_key, evidence_type, category,
      action, outcome, occurred_at, actor_id, actor_type, actor_label, summary,
      source_record_ref, source_audit_ref, source_event_ref, idempotency_key,
      books_event_id, books_journal_entry_id, required_capability, access_tier, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    evidenceKey, actionRow.businessActionId, rootId, cleanModule, cleanType, String(category || 'operational.mutation'),
    cleanAction, cleanOutcome, occurred, actorObj.id, actorObj.type, actorObj.label, String(summary || '').slice(0, 1000),
    sourceRecordRef, sourceAuditRef, sourceEventRef, idempotencyKey,
    booksEventId === null || booksEventId === undefined ? null : Number(booksEventId),
    booksJournalEntryId === null || booksJournalEntryId === undefined ? null : Number(booksJournalEntryId),
    capability || null, String(accessTier || 'general'), JSON.stringify(metadata || {})
  );
  const inserted = db.prepare('SELECT * FROM business_action_evidence WHERE evidence_key = ?').get(evidenceKey);
  return { evidence: rowToEvidence(inserted), deduplicated: false };
}

export function resolveBusinessActionIdFromAuditRecord(db, auditRecordRef) {
  ensureBusinessActionSchema(db);
  const ref = String(auditRecordRef || '').trim();
  if (!ref) return null;
  const row = db.prepare(`
    SELECT root_business_action_id, business_action_id
    FROM business_action_evidence
    WHERE source_audit_ref = ? OR source_record_ref = ? OR source_event_ref = ?
    ORDER BY id ASC LIMIT 1
  `).get(ref, ref, ref);
  return row ? { businessActionId: row.business_action_id, rootBusinessActionId: row.root_business_action_id } : null;
}

export function viewerCanViewActionReport(viewer = {}) {
  if (!viewer || typeof viewer !== 'object') return false;
  if (viewer.isAdmin === true) return true;
  if (viewer.canViewActionReport === true) return true;
  const legacy = new Set(Array.isArray(viewer.permissions) ? viewer.permissions : []);
  if (legacy.has('audit.view') || legacy.has(ACTION_REPORT_PERMISSION)) return true;
  const caps = new Set(Array.isArray(viewer.capabilities) ? viewer.capabilities : []);
  return caps.has('books:audit:read') || caps.has(ACTION_REPORT_PERMISSION);
}

function evidenceVisible(ev, viewer) {
  if (viewer?.isAdmin === true) return true;
  const tier = String(ev.accessTier || 'general');
  const tiers = new Set(Array.isArray(viewer?.accessTiers) ? viewer.accessTiers : ['general']);
  if (tier !== 'general' && !tiers.has(tier)) return false;
  if (!ev.requiredCapability) return true;
  const caps = new Set(Array.isArray(viewer?.capabilities) ? viewer.capabilities : []);
  return caps.has(ev.requiredCapability);
}

function aggregateOutcome(events) {
  if (events.length === 0) return 'UNKNOWN';
  const outcomes = events.map((e) => String(e.outcome || '').toLowerCase());
  const hasSuccess = outcomes.includes('success');
  const hasPending = outcomes.includes('pending');
  const hasFailed = outcomes.includes('failed');
  const hasRejected = outcomes.includes('rejected');
  if (hasFailed && !hasSuccess && !hasPending) return 'FAILED';
  if (hasRejected && !hasSuccess && !hasPending && !hasFailed) return 'REJECTED';
  if (hasPending && !hasSuccess) return 'PENDING';
  if ((hasFailed || hasRejected || hasPending) && hasSuccess) return 'PARTIALLY_COMPLETED';
  if (hasSuccess) return 'COMPLETED';
  return 'UNKNOWN';
}

function optimizeSummary(action, outcome, events) {
  const moduleCount = new Set(events.map((e) => e.moduleKey)).size;
  const journalCount = events.filter((e) => e.booksJournalEntryId).length;
  return `${action.title} ${outcome === 'COMPLETED' ? 'completed' : outcome === 'PARTIALLY_COMPLETED' ? 'partially completed' : outcome === 'PENDING' ? 'is pending' : outcome.toLowerCase()} across ${moduleCount} evidence source${moduleCount === 1 ? '' : 's'}${journalCount > 0 ? ` with ${journalCount} Books journal${journalCount === 1 ? '' : 's'}` : ''}.`;
}

export function buildBusinessActionReport(db, businessActionId, {
  viewer = {},
  generatedAt = utcNowIso(),
} = {}) {
  ensureBusinessActionSchema(db);
  if (!viewerCanViewActionReport(viewer)) {
    const err = new Error('Action report permission is required.');
    err.status = 403;
    err.code = 'ACTION_REPORT_FORBIDDEN';
    throw err;
  }
  const action = getBusinessAction(db, businessActionId);
  if (!action) {
    const err = new Error(`Business action ${businessActionId} not found.`);
    err.status = 404;
    err.code = 'BUSINESS_ACTION_NOT_FOUND';
    throw err;
  }
  const allRows = db.prepare(`
    SELECT * FROM business_action_evidence
    WHERE root_business_action_id = ?
    ORDER BY occurred_at ASC, id ASC
  `).all(action.rootBusinessActionId).map(rowToEvidence);
  const visible = [];
  let restrictedCount = 0;
  for (const ev of allRows) {
    if (evidenceVisible(ev, viewer)) visible.push(ev);
    else restrictedCount += 1;
  }
  const outcome = aggregateOutcome(visible);
  const timeline = visible.map((ev, index) => ({
    sequence: index + 1,
    occurredAt: ev.occurredAt,
    moduleKey: ev.moduleKey,
    evidenceType: ev.evidenceType,
    category: ev.category,
    action: ev.action,
    outcome: ev.outcome,
    explanation: ev.summary || ev.action.replace(/[._-]+/g, ' '),
    actor: ev.actor,
    identifiers: {
      businessActionId: ev.businessActionId,
      sourceRecordRef: ev.sourceRecordRef,
      sourceAuditRef: ev.sourceAuditRef,
      sourceEventRef: ev.sourceEventRef,
      idempotencyKey: ev.idempotencyKey,
      booksEventId: ev.booksEventId,
      booksJournalEntryId: ev.booksJournalEntryId,
    },
    evidence: ev.metadata,
  }));
  const moduleImpacts = [];
  const moduleMap = new Map();
  for (const ev of visible) {
    if (!moduleMap.has(ev.moduleKey)) {
      const item = { moduleKey: ev.moduleKey, evidenceCount: 0, outcomes: [], changes: [], authoritativeSourceRefs: [] };
      moduleMap.set(ev.moduleKey, item);
      moduleImpacts.push(item);
    }
    const item = moduleMap.get(ev.moduleKey);
    item.evidenceCount += 1;
    item.outcomes.push(ev.outcome);
    item.changes.push(ev.summary || ev.action);
    if (ev.sourceAuditRef || ev.sourceRecordRef) item.authoritativeSourceRefs.push(ev.sourceAuditRef || ev.sourceRecordRef);
  }
  const booksJournals = visible
    .filter((ev) => ev.booksJournalEntryId)
    .map((ev) => ({
      journalEntryId: ev.booksJournalEntryId,
      booksEventId: ev.booksEventId,
      moduleKey: ev.moduleKey,
      outcome: ev.outcome,
      occurredAt: ev.occurredAt,
      amountCents: ev.metadata?.amountCents ?? null,
      summary: ev.summary || ev.action,
      sourceAuditRef: ev.sourceAuditRef,
    }));
  const externalOutcomes = visible
    .filter((ev) => ev.moduleKey === 'external' || ev.evidenceType === 'external_confirmation')
    .map((ev) => ({ moduleKey: ev.moduleKey, action: ev.action, outcome: ev.outcome, summary: ev.summary, occurredAt: ev.occurredAt }));
  const exceptions = visible.filter((ev) => ['failed', 'rejected', 'pending'].includes(String(ev.outcome)));
  const completenessStatus = restrictedCount > 0
    ? 'RESTRICTED'
    : exceptions.length > 0
      ? 'PARTIAL'
      : (visible.length === 0 ? 'UNAVAILABLE' : 'COMPLETE');
  const report = {
    reportVersion: BUSINESS_ACTION_REPORT_VERSION,
    definitionVersion: BUSINESS_ACTION_REPORT_DEFINITION_VERSION,
    generatedAt,
    businessActionId: action.businessActionId,
    rootBusinessActionId: action.rootBusinessActionId,
    parentBusinessActionId: action.parentBusinessActionId,
    heading: {
      title: action.title,
      businessActionId: action.businessActionId,
      originatingModule: action.initiatingModule,
      outcome,
    },
    summary: {
      plainLanguage: optimizeSummary(action, outcome, visible),
      outcome,
    },
    initiatedBy: {
      principal: action.initiatingPrincipal,
      initiatedAt: action.initiatedAt,
      context: { tenantId: action.tenantId, entityId: action.entityId, ledgerId: action.ledgerId },
    },
    timeline,
    moduleImpacts,
    financialImpact: { journals: booksJournals },
    externalOutcomes,
    exceptionsAndOutstanding: exceptions.map((ev) => ({ moduleKey: ev.moduleKey, action: ev.action, outcome: ev.outcome, summary: ev.summary, owner: ev.metadata?.owner || null })),
    completeness: {
      status: completenessStatus,
      visibleEvidenceCount: visible.length,
      restrictedEvidenceCount: restrictedCount,
      totalEvidenceCount: allRows.length,
      notice: restrictedCount > 0
        ? `${restrictedCount} evidence item(s) are restricted for this viewer. The report is not complete.`
        : exceptions.length > 0
          ? 'Some steps are pending, rejected or failed. Outstanding work remains.'
          : (visible.length === 0 ? 'No authoritative evidence is available.' : 'Evidence chain is complete and visible for this viewer.'),
      evidenceGaps: allRows.filter((ev) => !evidenceVisible(ev, viewer)).map(() => ({ restricted: true })),
    },
  };
  db.prepare(`
    INSERT INTO business_action_report_audits (
      business_action_id, viewer_id, viewer_label, report_version, definition_version,
      visible_evidence_count, restricted_evidence_count, completeness_status, generated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    action.businessActionId,
    String(viewer.id || ''), String(viewer.label || viewer.username || ''),
    report.reportVersion, report.definitionVersion,
    visible.length, restrictedCount, completenessStatus, generatedAt
  );
  return report;
}

export function listBusinessActionReportAudits(db, businessActionId) {
  ensureBusinessActionSchema(db);
  return db.prepare(`
    SELECT id, business_action_id AS businessActionId, viewer_id AS viewerId, viewer_label AS viewerLabel,
           report_version AS reportVersion, definition_version AS definitionVersion,
           visible_evidence_count AS visibleEvidenceCount, restricted_evidence_count AS restrictedEvidenceCount,
           completeness_status AS completenessStatus, generated_at AS generatedAt
    FROM business_action_report_audits WHERE business_action_id = ? ORDER BY id DESC
  `).all(String(businessActionId || '')).map((r) => ({ ...r, id: Number(r.id) }));
}
