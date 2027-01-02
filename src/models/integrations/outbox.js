/**
 * Transactional Event Outbox & Reliable Webhook Delivery (#21).
 *
 * Outbox events are persisted inside the exact same SQLite transaction as the
 * originating financial write. A decoupled dispatcher delivers committed events
 * with HMAC-SHA256 signatures, secret-rotation support, bounded exponential
 * backoff retries, dead-letter tracking, and audited operator replay.
 */

import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { runInTransaction, utcNowIso, getCurrentTraceContext, recordCurrentTraceEvent } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';
import {
  normalizeWebhookPolicy,
  validateWebhookDestination,
  WebhookDestinationError,
} from './webhook-destination-policy.js';

export const EVENT_SCHEMA_VERSION = '1.0';

export const EVENT_CATALOGUE = Object.freeze([
  'invoice.posted',
  'payment.received',
  'bill.posted',
  'bill.paid',
  'journal.posted',
  'journal.reversed',
  'period.closed',
]);

export function signWebhookPayload(rawBody, secret, timestampSec = Math.floor(Date.now() / 1000)) {
  const signedPayload = `${timestampSec}.${rawBody}`;
  const sig = crypto.createHmac('sha256', String(secret)).update(signedPayload).digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

export function verifyWebhookSignature(rawBody, signatureHeader, secrets) {
  if (!signatureHeader || !rawBody) return false;
  const parts = Object.fromEntries(
    String(signatureHeader)
      .split(',')
      .map((p) => p.trim().split('='))
      .filter(([k, v]) => k && v)
  );
  if (!parts.t || !parts.v1) return false;
  const candidateSecrets = Array.isArray(secrets) ? secrets.filter(Boolean) : [secrets].filter(Boolean);
  const sigBuf = Buffer.from(parts.v1, 'hex');
  for (const secret of candidateSecrets) {
    const expected = crypto
      .createHmac('sha256', String(secret))
      .update(`${parts.t}.${rawBody}`)
      .digest('hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
      return true;
    }
  }
  return false;
}

function ensureOutboxSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      schema_version TEXT NOT NULL DEFAULT '1.0',
      correlation_id TEXT NOT NULL DEFAULT '',
      source_system TEXT NOT NULL DEFAULT '',
      external_reference TEXT NOT NULL DEFAULT '',
      resource_type TEXT NOT NULL DEFAULT '',
      resource_id INTEGER,
      journal_entry_id INTEGER,
      payload_json TEXT NOT NULL DEFAULT '{}',
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_events_ledger_corr
      ON outbox_events(ledger_id, correlation_id, event_type);

    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_url TEXT NOT NULL,
      event_types_json TEXT NOT NULL DEFAULT '["*"]',
      signing_secret TEXT NOT NULL,
      previous_signing_secret TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      outbox_event_id INTEGER NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
      subscription_id INTEGER NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'retrying', 'delivered', 'dead_letter')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_attempt_at TEXT NOT NULL,
      last_http_status INTEGER,
      last_error TEXT NOT NULL DEFAULT '',
      delivered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_next
      ON webhook_deliveries(status, next_attempt_at);
  `);
}

function mapSubscription(row, { includeSecret = false } = {}) {
  if (!row) return null;
  let eventTypes = ['*'];
  try {
    eventTypes = JSON.parse(row.event_types_json || '["*"]');
  } catch {
    eventTypes = ['*'];
  }
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    name: row.name,
    targetUrl: row.target_url,
    eventTypes,
    isActive: Boolean(row.is_active),
    hasPreviousSecret: Boolean(row.previous_signing_secret),
    ...(includeSecret ? { signingSecret: row.signing_secret } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row) {
  if (!row) return null;
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    id: Number(row.id),
    eventId: row.event_id,
    ledgerId: Number(row.ledger_id),
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    correlationId: row.correlation_id || null,
    sourceSystem: row.source_system || null,
    externalReference: row.external_reference || null,
    resourceType: row.resource_type || null,
    resourceId: row.resource_id !== null ? Number(row.resource_id) : null,
    journalEntryId: row.journal_entry_id !== null ? Number(row.journal_entry_id) : null,
    payload,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

function mapDelivery(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    outboxEventId: Number(row.outbox_event_id),
    subscriptionId: Number(row.subscription_id),
    eventId: row.event_id,
    status: row.status,
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    nextAttemptAt: row.next_attempt_at,
    lastHttpStatus: row.last_http_status !== null ? Number(row.last_http_status) : null,
    lastError: row.last_error || '',
    deliveredAt: row.delivered_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function performPinnedWebhookRequest(destination, { headers = {}, body = '', timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const client = destination.protocol === 'http:' ? http : https;
    const req = client.request(
      {
        protocol: destination.protocol,
        hostname: destination.hostname,
        port: destination.port,
        path: destination.path,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(body),
          Host: destination.hostname,
        },
        agent: false,
        rejectUnauthorized: destination.protocol === 'https:' ? true : undefined,
        servername: destination.protocol === 'https:' && !destination.hostnameIsIp ? destination.hostname : undefined,
        lookup: (_hostname, _options, callback) => callback(null, destination.pinnedAddress, destination.family),
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: Number(res.statusCode || 0), redirected: false }));
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Webhook delivery timed out.')));
    req.on('error', reject);
    req.end(body);
  });
}

export function createOutbox(db, { ledger, audit, lookup, webhookPolicy = {} } = {}) {
  ensureOutboxSchema(db);

  async function createSubscription(
    { name, targetUrl, eventTypes = ['*'], signingSecret = '' } = {},
    ledgerId = null
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const cleanName = String(name || '').trim();
    const cleanUrl = String(targetUrl || '').trim();
    if (!cleanName) throw new LedgerError('Subscription name is required.', 400);
    const policy = normalizeWebhookPolicy(webhookPolicy);
    let destination;
    try {
      destination = await validateWebhookDestination(cleanUrl, { lookup, policy });
    } catch (err) {
      if (err instanceof WebhookDestinationError) {
        throw new LedgerError(err.message, err.status, err.code, { nonRetryable: true });
      }
      throw err;
    }
    const canonicalUrl = destination.canonicalUrl;
    const cleanTypes = Array.isArray(eventTypes) && eventTypes.length > 0
      ? [...new Set(eventTypes.map((t) => String(t).trim()).filter(Boolean))]
      : ['*'];
    const secret = String(signingSecret || '').trim() || `whsec_${crypto.randomBytes(24).toString('base64url')}`;
    const nowIso = utcNowIso();

    const info = db
      .prepare(
        `INSERT INTO webhook_subscriptions (
          ledger_id, name, target_url, event_types_json, signing_secret, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(active.id, cleanName, canonicalUrl, JSON.stringify(cleanTypes), secret, nowIso, nowIso);
    const row = db.prepare('SELECT * FROM webhook_subscriptions WHERE id = ?').get(info.lastInsertRowid);
    return mapSubscription(row, { includeSecret: true });
  }

  function listSubscriptions(ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    return db
      .prepare('SELECT * FROM webhook_subscriptions WHERE ledger_id = ? ORDER BY id DESC')
      .all(active.id)
      .map((r) => mapSubscription(r));
  }

  function rotateSubscriptionSecret(subscriptionId) {
    const id = Number(subscriptionId);
    const existing = db.prepare('SELECT * FROM webhook_subscriptions WHERE id = ?').get(id);
    if (!existing) throw new LedgerError('Webhook subscription not found.', 404);
    const nextSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
    const nowIso = utcNowIso();
    db.prepare(
      'UPDATE webhook_subscriptions SET previous_signing_secret = ?, signing_secret = ?, updated_at = ? WHERE id = ?'
    ).run(existing.signing_secret, nextSecret, nowIso, id);
    const updated = db.prepare('SELECT * FROM webhook_subscriptions WHERE id = ?').get(id);
    return mapSubscription(updated, { includeSecret: true });
  }

  /**
   * Must be called inside the caller's active `runInTransaction(db, ...)` so the
   * event and its queued deliveries commit or roll back atomically with the
   * originating financial transaction.
   */
  function recordEvent({
    ledgerId,
    eventType,
    correlationId = '',
    sourceSystem = '',
    externalReference = '',
    resourceType = '',
    resourceId = null,
    journalEntryId = null,
    payload = {},
    maxAttempts = 5,
  }) {
    const nowIso = utcNowIso();
    const eventId = `evt_${crypto.randomUUID()}`;
    const info = db
      .prepare(
        `INSERT INTO outbox_events (
          event_id, ledger_id, event_type, schema_version, correlation_id,
          source_system, external_reference, resource_type, resource_id,
          journal_entry_id, payload_json, occurred_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        eventId,
        Number(ledgerId),
        String(eventType),
        EVENT_SCHEMA_VERSION,
        String(correlationId || '').slice(0, 80),
        String(sourceSystem || '').slice(0, 80),
        String(externalReference || '').slice(0, 120),
        String(resourceType || '').slice(0, 60),
        resourceId !== null && resourceId !== undefined ? Number(resourceId) : null,
        journalEntryId !== null && journalEntryId !== undefined ? Number(journalEntryId) : null,
        JSON.stringify(payload || {}),
        nowIso,
        nowIso
      );

    const outboxEventId = Number(info.lastInsertRowid);
    const subs = db
      .prepare('SELECT * FROM webhook_subscriptions WHERE ledger_id = ? AND is_active = 1')
      .all(Number(ledgerId));

    const insertDel = db.prepare(
      `INSERT INTO webhook_deliveries (
        outbox_event_id, subscription_id, event_id, status, attempt_count,
        max_attempts, next_attempt_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, ?)`
    );

    for (const sub of subs) {
      let types = ['*'];
      try {
        types = JSON.parse(sub.event_types_json || '["*"]');
      } catch {
        types = ['*'];
      }
      if (types.includes('*') || types.includes(eventType)) {
        insertDel.run(outboxEventId, sub.id, eventId, maxAttempts, nowIso, nowIso, nowIso);
      }
    }

    return mapEvent(db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(outboxEventId));
  }

  function listEvents(ledgerId = null, { eventType = '', correlationId = '', limit = 50 } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const clauses = ['ledger_id = ?'];
    const params = [active.id];
    if (eventType) {
      clauses.push('event_type = ?');
      params.push(String(eventType).trim());
    }
    if (correlationId) {
      clauses.push('correlation_id = ?');
      params.push(String(correlationId).trim());
    }
    params.push(max);
    return db
      .prepare(`SELECT * FROM outbox_events WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...params)
      .map(mapEvent);
  }

  function listDeliveries({ status = '', eventId = '', limit = 50 } = {}) {
    const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const clauses = [];
    const params = [];
    if (status) {
      clauses.push('status = ?');
      params.push(String(status).trim());
    }
    if (eventId) {
      clauses.push('event_id = ?');
      params.push(String(eventId).trim());
    }
    params.push(max);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return db
      .prepare(`SELECT * FROM webhook_deliveries ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params)
      .map(mapDelivery);
  }

  async function dispatchPendingDeliveries({
    fetchImpl = null,
    lookup: dispatchLookup = lookup,
    nowMs = Date.now(),
    limit = 25,
    baseBackoffMs = 1000,
  } = {}) {
    const nowIso = new Date(nowMs).toISOString();
    const due = db
      .prepare(
        `SELECT d.*, e.event_type AS eventType, e.schema_version AS schemaVersion,
                e.correlation_id AS correlationId, e.payload_json AS payloadJson,
                e.occurred_at AS occurredAt, e.ledger_id AS ledgerId,
                s.target_url AS targetUrl, s.signing_secret AS signingSecret
         FROM webhook_deliveries d
         JOIN outbox_events e ON e.id = d.outbox_event_id
         JOIN webhook_subscriptions s ON s.id = d.subscription_id
         WHERE d.status IN ('pending', 'retrying')
           AND d.next_attempt_at <= ?
           AND s.is_active = 1
         ORDER BY d.id ASC LIMIT ?`
      )
      .all(nowIso, limit);

    const results = [];
    const dispatchTrace = getCurrentTraceContext();
    for (const row of due) {
      const envelope = {
        eventId: row.event_id,
        eventType: row.eventType,
        schemaVersion: row.schemaVersion,
        ledgerId: Number(row.ledgerId),
        correlationId: row.correlationId || null,
        occurredAt: row.occurredAt,
        data: (() => {
          try {
            return JSON.parse(row.payloadJson || '{}');
          } catch {
            return {};
          }
        })(),
      };
      const rawBody = JSON.stringify(envelope);
      const signature = signWebhookPayload(rawBody, row.signingSecret, Math.floor(nowMs / 1000));
      const nextAttempts = Number(row.attempt_count) + 1;
      const maxAttempts = Number(row.max_attempts || 5);

      let httpStatus = null;
      let errMsg = '';
      let delivered = false;
      let policyFailure = false;
      try {
        const destination = await validateWebhookDestination(row.targetUrl, {
          lookup: dispatchLookup,
          policy: normalizeWebhookPolicy(webhookPolicy),
        });
        const headers = {
          'Content-Type': 'application/json',
          'X-Entry-Event-Id': row.event_id,
          'X-Entry-Event-Type': row.eventType,
          'X-Entry-Schema-Version': row.schemaVersion,
          'X-Entry-Correlation-Id': row.correlationId || '',
          ...(dispatchTrace?.traceId ? { 'X-Trace-Id': dispatchTrace.traceId } : {}),
          'X-Entry-Signature': signature,
        };
        const res = fetchImpl
          ? await fetchImpl(destination.canonicalUrl, {
              method: 'POST',
              headers,
              body: rawBody,
              redirect: 'manual',
            })
          : await performPinnedWebhookRequest(destination, { headers, body: rawBody });
        httpStatus = Number(res.status);
        recordCurrentTraceEvent('webhook.delivery.completed', { deliveryId: Number(row.id), subscriptionId: Number(row.subscription_id), httpStatus, outcome: httpStatus >= 200 && httpStatus < 300 ? 'delivered' : 'failed' });
        if (httpStatus >= 300 && httpStatus < 400) {
          policyFailure = true;
          errMsg = `WEBHOOK_REDIRECT_FORBIDDEN: redirect response HTTP ${httpStatus} is not allowed.`;
        } else if (httpStatus >= 200 && httpStatus < 300) {
          delivered = true;
        } else {
          errMsg = `HTTP ${httpStatus}`;
        }
      } catch (err) {
        if (err instanceof WebhookDestinationError) {
          policyFailure = err.permanent;
          errMsg = `${err.code}: ${err.message}`.slice(0, 240);
        } else if (String(err?.code || '').startsWith('WEBHOOK_')) {
          policyFailure = true;
          errMsg = `${err.code}: ${err?.message || 'Destination policy failure'}`.slice(0, 240);
        } else {
          errMsg = String(err?.message || 'Network delivery failure').slice(0, 240);
        }
      }

      const updatedAt = utcNowIso();
      if (delivered) {
        db.prepare(
          `UPDATE webhook_deliveries
           SET status = 'delivered', attempt_count = ?, last_http_status = ?, last_error = '',
               delivered_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextAttempts, httpStatus, updatedAt, updatedAt, row.id);
        results.push({ deliveryId: Number(row.id), eventId: row.event_id, status: 'delivered', httpStatus });
      } else if (policyFailure || nextAttempts >= maxAttempts) {
        db.prepare(
          `UPDATE webhook_deliveries
           SET status = 'dead_letter', attempt_count = ?, last_http_status = ?, last_error = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextAttempts, httpStatus, errMsg, updatedAt, row.id);
        results.push({ deliveryId: Number(row.id), eventId: row.event_id, status: 'dead_letter', httpStatus, error: errMsg });
      } else {
        const delayMs = baseBackoffMs * Math.pow(2, nextAttempts - 1);
        const nextAttemptIso = new Date(nowMs + delayMs).toISOString();
        db.prepare(
          `UPDATE webhook_deliveries
           SET status = 'retrying', attempt_count = ?, last_http_status = ?, last_error = ?,
               next_attempt_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextAttempts, httpStatus, errMsg, nextAttemptIso, updatedAt, row.id);
        results.push({
          deliveryId: Number(row.id),
          eventId: row.event_id,
          status: 'retrying',
          httpStatus,
          nextAttemptAt: nextAttemptIso,
          error: errMsg,
        });
      }
    }
    return results;
  }

  function replayDelivery(deliveryId, actor = null) {
    const id = Number(deliveryId);
    const existing = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id);
    if (!existing) throw new LedgerError('Webhook delivery not found.', 404);
    const nowIso = utcNowIso();
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE webhook_deliveries
         SET status = 'pending', attempt_count = 0, last_error = '', next_attempt_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(nowIso, nowIso, id);
      if (audit && actor) {
        audit.record({
          actor,
          action: 'webhook.delivery_replay',
          targetType: 'system',
          targetId: id,
          targetLabel: `Delivery #${id} (${existing.event_id})`,
          details: { deliveryId: id, eventId: existing.event_id, previousStatus: existing.status },
        });
      }
    });
    return mapDelivery(db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id));
  }

  return {
    createSubscription,
    listSubscriptions,
    rotateSubscriptionSecret,
    recordEvent,
    listEvents,
    listDeliveries,
    dispatchPendingDeliveries,
    replayDelivery,
  };
}
