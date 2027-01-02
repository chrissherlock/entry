/**
 * Shared Resilient Transactional Outbox Dispatcher (`packages/shared-outbox/index.js`).
 *
 * Addresses Issues #80 (Entry.Stock outbox dispatcher) and #94 (backoff, attempt caps,
 * dead-lettering, safe JSON parsing, X-Module-Guid, and HMAC producer auth across satellites).
 */

import crypto from 'node:crypto';
import {
  utcNowIso,
  withTransaction,
  getCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithCurrentTraceSpan,
  runWithTraceContext,
  getCurrentBusinessActionId,
} from '../shared-runtime/index.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
  normalizeProvenanceEnvelope,
  serializeProvenanceEnvelope,
  signModuleProvenanceHeader,
} from '../shared-config/index.js';

const PERMANENT_REJECTION_CODES = new Set([
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN',
  'CONTROL_ACCOUNT_REVERSAL_FORBIDDEN',
  'UNMAPPED_EVENT_TYPE',
  'PERIOD_LOCKED',
  'ARBITRARY_POSTING_LINES_FORBIDDEN',
  'EVENT_SCHEMA_VALIDATION_FAILED',
  'UNTRUSTED_EVENT_PRODUCER',
  'UNTRUSTED_PROVENANCE_ENVELOPE',
  'UNSUPPORTED_EVENT_VERSION',
  'IDEMPOTENCY_KEY_CONFLICT',
]);

const FORBIDDEN_PRODUCER_PAYLOAD_KEYS = Object.freeze([
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
  'trustedProducer',
  'verifiedSignature',
  'bypassAuth',
]);

/**
 * Producer-side fail-closed envelope & payload contract guard (#1131 AC-03.1).
 * Validates outbox events before durable dispatch to Books.
 */
export function validateProducerOutboxEvent({
  eventType,
  sourceSystem,
  idempotencyKey,
  ledgerId,
  effectiveDate,
  payload,
} = {}) {
  const errors = [];
  if (typeof eventType !== 'string' || !eventType.trim()) {
    errors.push('eventType must be a non-empty string.');
  }
  if (typeof sourceSystem !== 'string' || !sourceSystem.trim()) {
    errors.push('sourceSystem must be a non-empty string.');
  }
  if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
    errors.push('idempotencyKey must be a non-empty string.');
  }
  if (!Number.isSafeInteger(Number(ledgerId)) || Number(ledgerId) <= 0) {
    errors.push('ledgerId must be a positive safe integer.');
  }
  if (typeof effectiveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(effectiveDate.trim())) {
    errors.push('effectiveDate must start with YYYY-MM-DD.');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    errors.push('payload must be a plain JSON object.');
  } else {
    for (const key of FORBIDDEN_PRODUCER_PAYLOAD_KEYS) {
      if (payload[key] !== undefined) {
        errors.push(`payload.${key} is forbidden by the Books ledger-event contract.`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

function isPermanentRejection(httpStatus, code, details, additionalCodes = []) {
  if (details?.nonRetryable) return true;
  if (code && (PERMANENT_REJECTION_CODES.has(String(code)) || additionalCodes.includes(String(code)))) return true;
  if ([400, 403, 404, 409, 422, 423].includes(Number(httpStatus))) return true;
  return false;
}

function getTableColumns(db, tableName) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name));
  } catch {
    return new Set();
  }
}

export function ensureOutboxProvenanceColumn(db, tableName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(tableName || ''))) {
    throw new Error('Valid outbox table name is required.');
  }
  const columns = getTableColumns(db, tableName);
  if (!columns.has('initiating_provenance_json')) {
    try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN initiating_provenance_json TEXT`); }
    catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
  }
}

/**
 * Atomically binds an immutable initiating-principal provenance envelope to a
 * newly inserted outbox row inside the caller's active transaction (#1102).
 * Write-once: refuses to overwrite an existing `initiating_provenance_json`.
 */
export function ensureOutboxTraceContextColumn(db, tableName) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(tableName || ''))) {
    throw new Error('Valid outbox table name is required.');
  }
  const columns = getTableColumns(db, tableName);
  if (!columns.has('trace_context_json')) {
    try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN trace_context_json TEXT`); }
    catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
  }
}

export function attachOutboxProvenance(db, tableName, outboxRowId, actor = null, options = {}) {
  ensureOutboxProvenanceColumn(db, tableName);
  ensureOutboxTraceContextColumn(db, tableName);
  const rowId = Number(outboxRowId);
  if (!Number.isSafeInteger(rowId) || rowId <= 0) return null;
  const serialized = serializeProvenanceEnvelope(actor, {
    ...options,
    sourceEventRef: options.sourceEventRef || `${tableName}:${rowId}`,
  });
  db.prepare(
    `UPDATE ${tableName} SET initiating_provenance_json = ? WHERE id = ? AND (initiating_provenance_json IS NULL OR initiating_provenance_json = '')`
  ).run(serialized, rowId);
  const currentTrace = getCurrentTraceContext();
  if (currentTrace?.traceId) {
    const traceJson = JSON.stringify({
      traceId: currentTrace.traceId,
      upstreamTraceId: currentTrace.upstreamTraceId || null,
      requestId: currentTrace.requestId || null,
      spanId: currentTrace.spanId || null,
      parentSpanId: currentTrace.parentSpanId || null,
      context: currentTrace.context || {},
    });
    db.prepare(
      `UPDATE ${tableName} SET trace_context_json = COALESCE(NULLIF(trace_context_json, ''), ?) WHERE id = ?`
    ).run(traceJson, rowId);
  }
  return serialized;
}

function normalizeEligibleEventTypes(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new Error('eligibleEventTypes must be an array of non-empty event-type strings.');
  const normalized = value.map((eventType) => {
    if (typeof eventType !== 'string' || !eventType.trim()) {
      throw new Error('eligibleEventTypes must contain only non-empty event-type strings.');
    }
    return eventType.trim();
  });
  return [...new Set(normalized)];
}

function buildEligibleEventTypePredicate(eligibleEventTypes) {
  const normalized = normalizeEligibleEventTypes(eligibleEventTypes);
  if (normalized === null) return { sql: '', params: [] };
  if (normalized.length === 0) return { sql: ' AND 1 = 0', params: [] };
  return {
    sql: ` AND event_type IN (${normalized.map(() => '?').join(', ')})`,
    params: normalized,
  };
}

function ensureLeaseColumns(db, tableName, leaseTokenColumn, leaseExpiresAtColumn, includeBooksColumns = true) {
  for (const name of [tableName, leaseTokenColumn, leaseExpiresAtColumn]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''))) throw new Error('Valid outbox table and lease column names are required.');
  }
  let columns = getTableColumns(db, tableName);
  for (const name of [leaseTokenColumn, leaseExpiresAtColumn]) {
    if (!columns.has(name)) {
      try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${name} TEXT`); }
      catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
      columns = getTableColumns(db, tableName);
      if (!columns.has(name)) throw new Error(`Unable to add ${name} to ${tableName}.`);
    }
  }
  if (includeBooksColumns && !columns.has('ledger_event_id')) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ledger_event_id INTEGER`);
    columns = getTableColumns(db, tableName);
    if (!columns.has('ledger_event_id')) throw new Error(`Unable to add ledger_event_id to ${tableName}.`);
  }
  if (!columns.has('attempts')) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`);
    columns = getTableColumns(db, tableName);
    if (!columns.has('attempts')) throw new Error(`Unable to add attempts to ${tableName}.`);
  }
  if (!columns.has('initiating_provenance_json')) {
    try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN initiating_provenance_json TEXT`); }
    catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
    columns = getTableColumns(db, tableName);
  }
  if (!columns.has('trace_context_json')) {
    try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN trace_context_json TEXT`); }
    catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
    columns = getTableColumns(db, tableName);
  }
  return columns;
}

/**
 * Explicit adapter for the trusted Books ledger-event API.
 * Books acknowledgement identifiers are validated here, not by the lifecycle.
 */
export function createBooksOutboxAdapter({ erpBooksBaseUrl, permanentRejectionCodes = [] } = {}) {
  if (!erpBooksBaseUrl) throw new Error('erpBooksBaseUrl is required for the Books outbox adapter.');
  const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
  return {
    name: 'books-ledger-events',
    requiresAccountingContext: true,
    addsBooksColumns: true,
    async deliver(context) {
      const { fetchImpl, authHeaders, idempotencyKey, requestId, traceContext, sourceSystem, moduleGuid, entityId, ledgerId, event, payload, signal } = context;
      const producerValidation = validateProducerOutboxEvent({
        eventType: event?.event_type,
        sourceSystem,
        idempotencyKey,
        ledgerId,
        effectiveDate: event?.effective_date,
        payload,
      });
      if (!producerValidation.valid) {
        return {
          ok: false,
          status: 400,
          body: {
            error: `Producer outbox event failed pre-dispatch contract validation: ${producerValidation.errors.join('; ')}`,
            code: 'EVENT_SCHEMA_VALIDATION_FAILED',
            details: { validationErrors: producerValidation.errors, nonRetryable: true },
          },
        };
      }
      let provenance = null;
      if (event?.initiating_provenance_json) {
        try {
          const parsed = JSON.parse(event.initiating_provenance_json);
          provenance = normalizeProvenanceEnvelope({
            ...parsed,
            sourceEventRef: parsed?.sourceEventRef || `${sourceSystem}:outbox:${event.id}`,
          });
        } catch {
          provenance = null;
        }
      }
      const provenanceAuthHeader = provenance
        ? {
            'X-Entry-Provenance-Auth': signModuleProvenanceHeader({
              moduleKey: sourceSystem,
              moduleGuid: moduleGuid || '',
              idempotencyKey,
              provenance,
            }),
          }
        : {};
      const securityEnvelope = signCrossModuleEnvelope({
        producerModule: sourceSystem,
        producerGuid: moduleGuid || '',
        recipientModule: 'entry.books',
        capability: 'books:ledger_events:post',
        idempotencyKey,
        ledgerId,
        transport: 'async',
        provenance,
      });
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': idempotencyKey,
          'X-Request-Id': requestId,
          ...(traceContext?.traceId ? { 'X-Trace-Id': traceContext.traceId } : {}),
          ...(getCurrentBusinessActionId() ? { 'X-Business-Action-Id': getCurrentBusinessActionId() } : {}),
          'X-Entity-Id': entityId,
          'X-Ledger-Id': String(ledgerId),
          'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: sourceSystem, moduleGuid: moduleGuid || '', idempotencyKey }),
          [CROSS_MODULE_ENVELOPE_HEADER]: securityEnvelope,
          ...provenanceAuthHeader,
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
        },
        signal,
        body: JSON.stringify({
          eventType: event.event_type,
          ...(Number.isSafeInteger(Number(event?.event_version)) && Number(event.event_version) > 1
            ? { eventVersion: Number(event.event_version) }
            : {}),
          sourceSystem,
          ...(moduleGuid ? { sourceModuleGuid: moduleGuid } : {}),
          entityId, ledgerId, effectiveDate: event.effective_date,
          externalRef: context.externalRef, description: context.description, payload,
          ...(provenance ? { provenance } : {}),
        }),
      });
      let body;
      try { body = await response.json(); } catch { body = null; }
      return { ok: response.ok, status: response.status, body };
    },
    validateAcknowledgement(body) {
      if (!body || typeof body !== 'object'
        || !Number.isSafeInteger(Number(body.eventId)) || Number(body.eventId) <= 0
        || !Number.isSafeInteger(Number(body.journalEntryId)) || Number(body.journalEntryId) <= 0) {
        const error = new Error('Books returned a successful HTTP status without valid positive eventId and journalEntryId values.');
        error.code = 'INVALID_BOOKS_ACKNOWLEDGEMENT';
        throw error;
      }
      return { eventId: Number(body.eventId), journalEntryId: Number(body.journalEntryId), idempotentReplay: Boolean(body.idempotentReplay) };
    },
    isPermanentRejection(status, code, details) {
      return isPermanentRejection(status, code, details, permanentRejectionCodes);
    },
  };
}

/**
 * SQLite persistence adapter for the shared outbox lifecycle.
 *
 * This is the compatibility implementation. Module-specific persistence
 * adapters can implement the same contract without changing delivery logic:
 * initialize(), listCandidates(), claim(), and updateClaimed().
 *
 * updateClaimed() must fence every write by the current lease token and must
 * run the supplied callback in the same transaction as the durable update.
 * When eligibleEventTypes is supplied, recoverExhausted(), listCandidates()
 * and claim() must all enforce that allow-list. A filtered custom adapter
 * declares supportsEventTypeEligibility: true only when all three operations
 * apply the same event-type eligibility contract.
 */
export function createSqliteOutboxPersistenceAdapter({
  db,
  tableName,
  leaseTokenColumn = 'lease_token',
  leaseExpiresAtColumn = 'lease_expires_at',
  includeBooksColumns = false,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('A SQLite database handle is required.');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(tableName || ''))) throw new Error('A valid outbox table name is required.');
  for (const name of [leaseTokenColumn, leaseExpiresAtColumn]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''))) throw new Error('Valid lease column names are required.');
  }
  let columns = new Set();
  let hasNextRetry = false;
  let hasLedgerId = false;
  let hasAggregateId = false;

  return {
    name: 'sqlite-outbox',
    supportsEventTypeEligibility: true,
    initialize() {
      columns = ensureLeaseColumns(db, tableName, leaseTokenColumn, leaseExpiresAtColumn, includeBooksColumns);
      hasNextRetry = columns.has('next_retry_at');
      hasLedgerId = columns.has('ledger_id');
      hasAggregateId = columns.has('aggregate_id');
      return new Set(columns);
    },
    recoverExhausted({ now, maxAttempts, eligibleEventTypes = null }) {
      const eventTypeFilter = buildEligibleEventTypePredicate(eligibleEventTypes);
      if (eventTypeFilter.sql && !columns.has('event_type')) {
        throw new Error(`Outbox table ${tableName} does not support event-type eligibility filtering.`);
      }
      const assignments = ["status = 'dead_letter'", `${leaseTokenColumn} = NULL`, `${leaseExpiresAtColumn} = NULL`];
      if (columns.has('next_retry_at')) assignments.push('next_retry_at = NULL');
      if (columns.has('last_error')) assignments.push("last_error = COALESCE(NULLIF(last_error, ''), 'Maximum delivery attempts exhausted.')");
      const result = db.prepare(`UPDATE ${tableName} SET ${assignments.join(', ')} WHERE status IN ('pending', 'failed') AND attempts >= ? AND (${leaseTokenColumn} IS NULL OR ${leaseExpiresAtColumn} IS NULL OR ${leaseExpiresAtColumn} <= ?)${eventTypeFilter.sql}`).run(
        Math.max(1, Number(maxAttempts) || 5),
        now,
        ...eventTypeFilter.params
      );
      return Number(result.changes || 0);
    },
    listCandidates({ now, limit, ledgerId = null, entityId = null, eligibleEventTypes = null }) {
      const requestedLedgerId = ledgerId === null || ledgerId === undefined ? null : Number(ledgerId);
      const filterLedger = hasLedgerId && Number.isSafeInteger(requestedLedgerId) && requestedLedgerId > 0;
      const requestedEntityId = entityId === null || entityId === undefined ? '' : String(entityId).trim();
      const filterEntity = columns.has('entity_id') && requestedEntityId !== '';
      const eventTypeFilter = buildEligibleEventTypePredicate(eligibleEventTypes);
      if (eventTypeFilter.sql && !columns.has('event_type')) {
        throw new Error(`Outbox table ${tableName} does not support event-type eligibility filtering.`);
      }
      const retryClause = hasNextRetry
        ? "status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)"
        : "status IN ('pending', 'failed')";
      const whereRetry = retryClause
        + (filterLedger ? ' AND ledger_id = ?' : '')
        + (filterEntity ? ' AND entity_id = ?' : '')
        + eventTypeFilter.sql;
      const aggregateEligibility = hasAggregateId
        ? ` AND (aggregate_id IS NULL OR NOT EXISTS (SELECT 1 FROM ${tableName} AS prior WHERE prior.aggregate_id = ${tableName}.aggregate_id AND prior.id < ${tableName}.id AND prior.status NOT IN ('posted', 'corrected')))`
        : '';
      return db.prepare(`SELECT * FROM ${tableName} WHERE ${whereRetry}${aggregateEligibility} AND (${leaseTokenColumn} IS NULL OR ${leaseExpiresAtColumn} IS NULL OR ${leaseExpiresAtColumn} <= ?) ORDER BY id ASC LIMIT ?`).all(
        ...(hasNextRetry ? [now] : []),
        ...(filterLedger ? [requestedLedgerId] : []),
        ...(filterEntity ? [requestedEntityId] : []),
        ...eventTypeFilter.params,
        now,
        limit
      );
    },
    claim({ candidate, now, leaseExpiresAt, ledgerId = null, entityId = null, eligibleEventTypes = null }) {
      const requestedLedgerId = ledgerId === null || ledgerId === undefined ? null : Number(ledgerId);
      const filterLedger = hasLedgerId && Number.isSafeInteger(requestedLedgerId) && requestedLedgerId > 0;
      const requestedEntityId = entityId === null || entityId === undefined ? '' : String(entityId).trim();
      const filterEntity = columns.has('entity_id') && requestedEntityId !== '';
      const eventTypeFilter = buildEligibleEventTypePredicate(eligibleEventTypes);
      if (eventTypeFilter.sql && !columns.has('event_type')) {
        throw new Error(`Outbox table ${tableName} does not support event-type eligibility filtering.`);
      }
      const retryClause = hasNextRetry
        ? "status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)"
        : "status IN ('pending', 'failed')";
      const whereRetry = retryClause
        + (filterLedger ? ' AND ledger_id = ?' : '')
        + (filterEntity ? ' AND entity_id = ?' : '')
        + eventTypeFilter.sql;
      return withTransaction(db, () => {
        if (hasAggregateId && candidate.aggregate_id !== undefined && candidate.aggregate_id !== null) {
          const predecessor = db.prepare(`SELECT 1 AS blocked FROM ${tableName} WHERE aggregate_id = ? AND id < ? AND status NOT IN ('posted', 'corrected') LIMIT 1`).get(candidate.aggregate_id, candidate.id);
          if (predecessor) return null;
        }
        const token = crypto.randomUUID();
        const assignments = [`${leaseTokenColumn} = ?`, `${leaseExpiresAtColumn} = ?`];
        if (columns.has('attempts')) assignments.push('attempts = attempts + 1');
        const params = [
          token,
          leaseExpiresAt,
          candidate.id,
          ...(hasNextRetry ? [now] : []),
          ...(filterLedger ? [requestedLedgerId] : []),
          ...(filterEntity ? [requestedEntityId] : []),
          ...eventTypeFilter.params,
          now,
        ];
        const update = db.prepare(`UPDATE ${tableName} SET ${assignments.join(', ')} WHERE id = ? AND ${whereRetry} AND (${leaseTokenColumn} IS NULL OR ${leaseExpiresAtColumn} IS NULL OR ${leaseExpiresAtColumn} <= ?)`).run(...params);
        if (Number(update.changes || 0) !== 1) return null;
        return { ...db.prepare(`SELECT * FROM ${tableName} WHERE id = ?`).get(candidate.id), _leaseToken: token };
      });
    },
    updateClaimed({ id, leaseToken, assignments, values = [], onCommitted = null }) {
      if (!Array.isArray(assignments) || assignments.length === 0) throw new Error('Claimed outbox update requires assignments.');
      return withTransaction(db, () => {
        const update = db.prepare(`UPDATE ${tableName} SET ${assignments.join(', ')} WHERE id = ? AND ${leaseTokenColumn} = ?`).run(...values, id, leaseToken);
        const changed = Number(update.changes || 0);
        if (changed === 1 && typeof onCommitted === 'function') onCommitted();
        return changed;
      });
    },
  };
}

/**
 * Dispatch pending/retryable rows through a destination adapter while keeping
 * claims, leases, fencing, ordering, attempts, retry/backoff and dead-lettering
 * in this shared lifecycle. With no deliveryAdapter, the backwards-compatible
 * Books transport and its strict eventId/journalEntryId acknowledgement apply.
 *
 * Adapter contract:
 * - deliver(context) -> { ok, status, body }
 * - validateAcknowledgement(body) -> normalized destination-specific object
 * - optional isPermanentRejection(status, code, details) -> boolean
 * - receives rawPayloadJson alongside parsed payload for byte-preserving protocols
 *
 * retryPolicy (independent of the destination adapter) may provide:
 * - maxAttempts: durable attempt ceiling;
 * - nextRetryAt({ attempt, now, error, event, random }) -> Date|string;
 * - isPermanentFailure({ error, attempt, event }) -> boolean.
 * Outbox schemas with response_json/request_id columns retain destination evidence.
 * eligibleEventTypes optionally limits candidate selection and each atomic claim;
 * omit it or pass null to preserve the existing all-event behaviour.
 *
 * The adapter owns destination URL, request envelope, authentication and
 * acknowledgement semantics. The shared lifecycle never invents destination IDs.
 */
async function dispatchSharedOutboxInContext(
  db,
  {
    tableName,
    sourceSystem,
    requestPrefix = 'req_out',
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    entityId = null,
    maxAttempts = 5,
    leaseTtlSeconds = 120,
    nowProvider = () => new Date(),
    onPosted = null,
    onDeadLetter = null,
    leaseTokenColumn,
    leaseExpiresAtColumn,
    permanentRejectionCodes = [],
    requestTimeoutMs = 30000,
    randomProvider = Math.random,
    deliveryAdapter = null,
    retryPolicy = null,
    persistenceAdapter = null,
    eligibleEventTypes: requestedEligibleEventTypes = null,
  } = {}
) {
  const eligibleEventTypes = normalizeEligibleEventTypes(requestedEligibleEventTypes);
  const activeAdapter = deliveryAdapter || createBooksOutboxAdapter({ erpBooksBaseUrl, permanentRejectionCodes });
  if (typeof activeAdapter.deliver !== 'function' || typeof activeAdapter.validateAcknowledgement !== 'function') throw new Error('deliveryAdapter must provide deliver() and validateAcknowledgement() functions.');
  const adapterName = String(activeAdapter.name || 'unnamed');
  const claimTokenColumn = leaseTokenColumn || 'lease_token';
  const claimExpiryColumn = leaseExpiresAtColumn || 'lease_expires_at';
  const activePersistence = persistenceAdapter || createSqliteOutboxPersistenceAdapter({
    db, tableName, leaseTokenColumn: claimTokenColumn, leaseExpiresAtColumn: claimExpiryColumn,
    includeBooksColumns: Boolean(activeAdapter.addsBooksColumns),
  });
  for (const method of ['initialize', 'recoverExhausted', 'listCandidates', 'claim', 'updateClaimed']) {
    if (typeof activePersistence[method] !== 'function') throw new Error(`persistenceAdapter must provide ${method}().`);
  }
  if (eligibleEventTypes !== null && activePersistence.supportsEventTypeEligibility !== true) {
    throw new Error('persistenceAdapter must declare supportsEventTypeEligibility to use eligibleEventTypes.');
  }
  const cols = activePersistence.initialize();
  const hasNextRetry = cols.has('next_retry_at');
  const hasEntityId = cols.has('entity_id');
  const hasLedgerId = cols.has('ledger_id');
  const hasExternalRef = cols.has('external_ref');
  const hasDescription = cols.has('description');
  const hasRequestId = cols.has('request_id');
  const hasResponseJson = cols.has('response_json');
  const hasJournalEntryId = cols.has('journal_entry_id');
  const hasLedgerEventId = cols.has('ledger_event_id');
  const hasPostedAt = cols.has('posted_at');
  const hasLastError = cols.has('last_error');
  const hasAttempts = cols.has('attempts');
  const hasAggregateId = cols.has('aggregate_id');
  const hasTraceContextJson = cols.has('trace_context_json');
  if (!authHeaders || typeof authHeaders !== 'object' || Array.isArray(authHeaders)) throw new Error('authHeaders must be a plain header object.');
  const reservedHeaders = new Set(['content-type', 'x-requested-with', 'idempotency-key', 'x-request-id', 'x-trace-id', 'x-entity-id', 'x-ledger-id', 'x-entry-module-auth', 'x-entry-provenance-auth', 'x-module-guid']);
  for (const name of Object.keys(authHeaders)) if (reservedHeaders.has(String(name).toLowerCase())) throw new Error(`authHeaders cannot override reserved header: ${name}`);
  const leaseMs = Math.max(5000, Number(leaseTtlSeconds || 120) * 1000);
  const timeoutMs = Math.min(120000, Math.max(250, Math.min(Number(requestTimeoutMs) || 30000, leaseMs - 1000)));

  const traceContext = getCurrentTraceContext();
  const maxRows = Math.min(100, Math.max(1, Number(limit || 25)));
  const attemptLimit = Math.min(20, Math.max(1, Number(retryPolicy?.maxAttempts ?? maxAttempts) || 5));
  if (retryPolicy !== null && (typeof retryPolicy !== 'object' || Array.isArray(retryPolicy))) throw new Error('retryPolicy must be an object.');
  if (retryPolicy?.nextRetryAt !== undefined && typeof retryPolicy.nextRetryAt !== 'function') throw new Error('retryPolicy.nextRetryAt must be a function.');
  if (retryPolicy?.isPermanentFailure !== undefined && typeof retryPolicy.isPermanentFailure !== 'function') throw new Error('retryPolicy.isPermanentFailure must be a function.');
  const requestedLedgerId = ledgerId === null || ledgerId === undefined ? null : Number(ledgerId);
  const filterLedger = hasLedgerId && Number.isSafeInteger(requestedLedgerId) && requestedLedgerId > 0;
  const requestedEntityId = entityId === null || entityId === undefined ? '' : String(entityId).trim();
  const filterEntity = hasEntityId && requestedEntityId !== '';
  // Recover attempts exhausted by a worker crash before selecting new work.
  const candidateNow = new Date(nowProvider()).toISOString();
  const recoveredDeadLetters = Number(activePersistence.recoverExhausted({
    now: candidateNow,
    maxAttempts: attemptLimit,
    eligibleEventTypes,
  }) || 0);
  // Snapshot candidate rows only; persistence adapter acquires each lease just before sending.
  const candidates = activePersistence.listCandidates({
    now: candidateNow,
    limit: maxRows,
    ledgerId: filterLedger ? requestedLedgerId : null,
    entityId: filterEntity ? requestedEntityId : null,
    eligibleEventTypes,
  });
  const results = [];
  recordCurrentTraceEvent('outbox.dispatch.started', { sourceSystem, adapter: adapterName, tableName, eventCount: candidates.length });

  for (const candidate of candidates) {
    const claimNowValue = nowProvider();
    const claimNow = (claimNowValue instanceof Date ? claimNowValue : new Date(claimNowValue)).toISOString();
    const leaseExpiresAt = new Date(Date.parse(claimNow) + Math.max(5, Number(leaseTtlSeconds || 120)) * 1000).toISOString();
    const evt = activePersistence.claim({
      candidate,
      now: claimNow,
      leaseExpiresAt,
      ledgerId: filterLedger ? requestedLedgerId : null,
      entityId: filterEntity ? requestedEntityId : null,
      eligibleEventTypes,
    });
    if (!evt) continue;
    const requestId = `${requestPrefix}_${crypto.randomBytes(6).toString('hex')}`;
    let storedTraceContext = null;
    try {
      const parsedTrace = evt.trace_context_json ? JSON.parse(evt.trace_context_json) : null;
      if (parsedTrace && /^[a-f0-9]{32}$/i.test(String(parsedTrace.traceId || ''))) {
        storedTraceContext = parsedTrace;
      }
    } catch { storedTraceContext = null; }
    const rowParentTrace = storedTraceContext || getCurrentTraceContext() || traceContext;
    await runWithTraceContext(null, rowParentTrace, async () => {
    const rowTraceContext = getCurrentTraceContext() || rowParentTrace;
    const persistTraceJson = hasTraceContextJson && rowTraceContext?.traceId
      ? JSON.stringify({
          traceId: rowTraceContext.traceId,
          upstreamTraceId: rowTraceContext.upstreamTraceId || storedTraceContext?.upstreamTraceId || null,
          requestId: rowTraceContext.requestId || null,
          spanId: rowTraceContext.spanId || null,
          parentSpanId: rowTraceContext.parentSpanId || null,
          context: rowTraceContext.context || storedTraceContext?.context || {},
        })
      : null;
    await runWithCurrentTraceSpan('outbox.delivery', { outboxEventId: Number(evt.id), eventType: evt.event_type, attempt: Number(evt.attempts || 0), traceId: rowTraceContext?.traceId || null }, async (setSpanOutcome) => {
    recordCurrentTraceEvent('outbox.event.dispatch.started', { outboxEventId: Number(evt.id), eventType: evt.event_type, deliveryRequestId: requestId, attempt: Number(evt.attempts || 0) });
    let responseBody = null;

    const idemKey = String(evt.idempotency_key || `${requestPrefix}_${evt.id}`);
    const entityId = hasEntityId ? String(evt.entity_id || 'default') : 'default';
    const rowLedgerId = hasLedgerId ? Number(evt.ledger_id) : NaN;
    const ledgerId = Number.isSafeInteger(rowLedgerId) && rowLedgerId > 0 ? rowLedgerId : (requestedLedgerId || Number(traceContext?.ledgerId || traceContext?.context?.ledgerId));
    const externalRef = hasExternalRef ? String(evt.external_ref || '') : String(evt.aggregate_id || '');
    const description = hasDescription ? String(evt.description || '') : `[${sourceSystem}] ${evt.event_type}`;

    let payload;
    try {
      payload = JSON.parse(evt.payload_json || '{}');
    } catch (parseErr) {
      setSpanOutcome('error', { code: 'MALFORMED_OUTBOX_PAYLOAD' });
      const setParts = ["status = 'dead_letter'"];
      const params = [];
      if (hasLastError) { setParts.push('last_error = ?'); params.push(`Malformed payload_json: ${parseErr.message}`.slice(0, 500)); }
      if (hasNextRetry) setParts.push('next_retry_at = NULL');
      if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
      if (persistTraceJson) { setParts.push('trace_context_json = ?'); params.push(persistTraceJson); }
      setParts.push(`${claimTokenColumn} = NULL`, `${claimExpiryColumn} = NULL`);
      const acknowledged = activePersistence.updateClaimed({
        id: evt.id, leaseToken: evt._leaseToken, assignments: setParts, values: params,
        metadata: { kind: 'dead_letter', code: 'MALFORMED_OUTBOX_PAYLOAD', error: parseErr, requestId },
        onCommitted: () => { if (typeof onDeadLetter === 'function') onDeadLetter(evt, null, parseErr); },
      });
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), status: 'claim_lost' }); return; }
      results.push({ outboxEventId: Number(evt.id), status: 'dead_letter', error: 'Malformed outbox payload.' });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: 'dead_letter', code: 'MALFORMED_OUTBOX_PAYLOAD', deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent('outbox.event.dead_lettered', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: 'dead_letter', code: 'MALFORMED_OUTBOX_PAYLOAD', deliveryRequestId: requestId }, 'error');
      
      return;
    }

    try {
      if (activeAdapter.requiresAccountingContext && (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0)) {
        const contextError = new Error('Outbox event is missing an explicit entity or positive ledger context.');
        contextError.code = 'OUTBOX_ACCOUNTING_CONTEXT_REQUIRED';
        contextError.nonRetryable = true;
        throw contextError;
      }
      let res;
      let body;
      const controller = new AbortController();
      evt._timeout = setTimeout(() => controller.abort(new Error('Outbox delivery request timed out.')), timeoutMs);
      res = await activeAdapter.deliver({ event: evt, payload, rawPayloadJson: evt.payload_json, requestId, idempotencyKey: idemKey, sourceSystem, moduleGuid, traceContext: rowTraceContext || traceContext, authHeaders, fetchImpl, signal: controller.signal, entityId, ledgerId, externalRef, description, effectiveDate: evt.effective_date });
      if (!res || typeof res !== 'object' || typeof res.ok !== 'boolean') throw new Error('Outbox adapter deliver() must return { ok, status, body }.');
      body = res.body ?? null;
      responseBody = body;
      if (!res.ok) {
        const errMsg = (typeof body?.error === 'string' ? body.error : body?.error?.message) || `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.httpStatus = res.status;
        err.code = body?.code || body?.error?.code || body?.errorDetails?.code || null;
        err.details = body?.details || body?.error?.details || body?.errorDetails || null;
        err.nonRetryable = Boolean(activeAdapter.isPermanentRejection?.(res.status, err.code, err.details));
        throw err;
      }

      const acknowledgement = activeAdapter.validateAcknowledgement(body, evt);
      if (!acknowledgement || typeof acknowledgement !== 'object' || Array.isArray(acknowledgement)) throw new Error('Outbox adapter must return a normalized acknowledgement object.');
      const postedAt = utcNowIso();
      const setParts = ["status = 'posted'"];
      const params = [];
      if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
      if (hasResponseJson) { setParts.push('response_json = ?'); params.push(JSON.stringify(body)); }
      if (hasJournalEntryId && acknowledgement.journalEntryId !== undefined) { setParts.push('journal_entry_id = ?'); params.push(Number(acknowledgement.journalEntryId)); }
      if (hasLedgerEventId && acknowledgement.eventId !== undefined) { setParts.push('ledger_event_id = ?'); params.push(Number(acknowledgement.eventId)); }
      if (hasPostedAt) { setParts.push('posted_at = ?'); params.push(postedAt); }
      if (hasNextRetry) setParts.push('next_retry_at = NULL');
      if (hasLastError) {
        setParts.push('last_error = ?');
        params.push(Object.prototype.hasOwnProperty.call(activeAdapter, 'clearLastErrorValue') ? activeAdapter.clearLastErrorValue : '');
      }
      if (persistTraceJson) { setParts.push('trace_context_json = ?'); params.push(persistTraceJson); }
      setParts.push(`${claimTokenColumn} = NULL`, `${claimExpiryColumn} = NULL`);
      const acknowledged = activePersistence.updateClaimed({
        id: evt.id, leaseToken: evt._leaseToken, assignments: setParts, values: params,
        metadata: { kind: 'posted', responseBody: body, acknowledgement, httpStatus: res.status, requestId },
        onCommitted: () => { if (typeof onPosted === 'function') onPosted(evt, payload, body, acknowledgement); },
      });
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), eventType: evt.event_type, status: 'claim_lost' }); return; }
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.event_type,
        status: 'posted',
        httpStatus: Number(res.status),
        replayCount: Number(evt.replay_count || 0),
        ...(acknowledgement.eventId !== undefined ? { eventId: Number(acknowledgement.eventId) } : {}),
        ...(acknowledgement.journalEntryId !== undefined ? { journalEntryId: Number(acknowledgement.journalEntryId) } : {}),
        acknowledgement,
        idempotentReplay: Boolean(acknowledgement.idempotentReplay),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.completed', { outboxEventId: Number(evt.id), eventType: evt.event_type, adapter: adapterName, eventId: Number(acknowledgement.eventId || 0), journalEntryId: Number(acknowledgement.journalEntryId || 0), idempotentReplay: Boolean(acknowledgement.idempotentReplay), outcome: 'posted', deliveryRequestId: requestId });
      
    } catch (err) {
      setSpanOutcome('error', { code: err?.code || 'OUTBOX_DELIVERY_FAILED' });
      const nextAttempts = Number(evt.attempts || 0);
      let policyPermanent = false;
      let policyNextRetryAt = null;
      let retryPolicyFailed = false;
      const retryNowValue = nowProvider();
      const retryNow = retryNowValue instanceof Date ? retryNowValue : new Date(retryNowValue);
      try {
        policyPermanent = Boolean(retryPolicy?.isPermanentFailure?.({ error: err, attempt: nextAttempts, event: evt }));
        if (!policyPermanent && nextAttempts < attemptLimit && retryPolicy?.nextRetryAt) {
          const policyValue = retryPolicy.nextRetryAt({ attempt: nextAttempts, now: retryNow, error: err, event: evt, random: randomProvider });
          policyNextRetryAt = policyValue instanceof Date ? policyValue.toISOString() : new Date(policyValue).toISOString();
          if (!Number.isFinite(Date.parse(policyNextRetryAt))) throw new Error('retryPolicy.nextRetryAt returned an invalid date.');
        }
      } catch {
        // A broken policy must not strand a claimed row until lease expiry.
        retryPolicyFailed = true;
      }
      const isDeadLetter = Boolean(err?.nonRetryable) || policyPermanent || retryPolicyFailed || nextAttempts >= attemptLimit;
      const nextStatus = isDeadLetter ? 'dead_letter' : 'failed';
      let nextRetryAt = null;
      if (!isDeadLetter) {
        if (retryPolicy?.nextRetryAt) {
          nextRetryAt = policyNextRetryAt;
        } else {
          const baseBackoffSec = Math.min(300, Math.pow(2, Math.max(0, nextAttempts - 1)) * 5);
          const jitter = 0.5 + Math.min(1, Math.max(0, Number(randomProvider()) || 0));
          const backoffSec = Math.min(300, Math.max(1, Math.round(baseBackoffSec * jitter)));
          nextRetryAt = new Date(retryNow.getTime() + backoffSec * 1000).toISOString();
        }
      }

      const updateStatus = (status) => {
        const setParts = ['status = ?'];
        const params = [status];
        if (hasLastError) { setParts.push('last_error = ?'); params.push(String(err?.message || err).slice(0, Math.max(1, Number(activeAdapter.maxErrorLength) || 500))); }
        if (hasNextRetry) { setParts.push('next_retry_at = ?'); params.push(nextRetryAt); }
        if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
        if (hasResponseJson) { setParts.push('response_json = ?'); params.push(responseBody === null ? null : JSON.stringify(responseBody)); }
        if (persistTraceJson) { setParts.push('trace_context_json = ?'); params.push(persistTraceJson); }
        setParts.push(`${claimTokenColumn} = NULL`, `${claimExpiryColumn} = NULL`);
        return activePersistence.updateClaimed({
          id: evt.id, leaseToken: evt._leaseToken, assignments: setParts, values: params,
          metadata: { kind: status, error: err, httpStatus: err?.httpStatus ?? null, code: err?.code ?? null, details: err?.details ?? null, responseBody, requestId },
          onCommitted: () => { if (status === 'dead_letter' && typeof onDeadLetter === 'function') onDeadLetter(evt, payload, err); },
        });
      };
      let acknowledged;
      try { acknowledged = updateStatus(nextStatus); }
      catch { acknowledged = updateStatus('failed'); }
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), eventType: evt.event_type, status: 'claim_lost' }); return; }
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.event_type,
        status: nextStatus,
        httpStatus: Number.isInteger(err?.httpStatus) ? err.httpStatus : null,
        code: err?.code || null,
        error: String(err?.message || err),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: nextStatus, code: err?.code || null, deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent(isDeadLetter ? 'outbox.event.dead_lettered' : 'outbox.event.retry_scheduled', { outboxEventId: Number(evt.id), eventType: evt.event_type, attempt: nextAttempts, outcome: nextStatus, code: err?.code || 'OUTBOX_DELIVERY_FAILED', nextRetryAt, deliveryRequestId: requestId }, isDeadLetter ? 'error' : 'warn');
      
    } finally {
      if (evt._timeout) clearTimeout(evt._timeout);
    }
    });
    });
  }

  const posted = results.filter((r) => r.status === 'posted').length;
  const deadLettered = results.filter((r) => r.status === 'dead_letter').length + recoveredDeadLetters;
  recordCurrentTraceEvent('outbox.dispatch.completed', { sourceSystem, adapter: adapterName, tableName, processed: results.length, posted, failed: results.filter((r) => r.status === 'failed').length, deadLettered, recoveredDeadLetters });
  return {
    processed: results.length,
    posted,
    postedCount: posted,
    failed: results.filter((r) => r.status === 'failed').length,
    deadLettered,
    recoveredDeadLetters,
    results,
  };
}


/**
 * Run every dispatch inside an explicit trace context. When called from an
 * HTTP request, the active trace is linked automatically. Scheduled workers
 * pass their application's requestTracing instance to persist detached runs.
 */
export async function dispatchSharedOutbox(db, options = {}) {
  const tc = options.traceContext;
  const fallbackParent = tc
    ? {
        traceId: tc.traceId || tc.context?.traceId,
        upstreamTraceId: tc.upstreamTraceId || tc.context?.upstreamTraceId,
        requestId: tc.requestId || tc.context?.requestId,
        spanId: tc.spanId || tc.context?.spanId,
        parentSpanId: tc.parentSpanId || tc.context?.parentSpanId,
        context: tc.context || tc,
      }
    : null;
  const parent = getCurrentTraceContext() || fallbackParent;
  return runWithTraceContext(options.requestTracing || null, parent, () =>
    dispatchSharedOutboxInContext(db, options)
  );
}
