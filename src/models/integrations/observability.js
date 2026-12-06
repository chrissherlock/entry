/**
 * Integration Observability, End-to-End Correlation Tracing & External-Reference
 * Reconciliation (#25).
 *
 * Complements (and stays strictly separate from) the immutable financial Audit
 * Trail so operators can trace inbound requests -> commands -> posted journals
 * -> outbox events -> webhook deliveries, reconcile external references, and
 * monitor queue depth & delivery failures without exposing credentials.
 */

import { LedgerError } from '../ledger/ledger.js';

export function createIntegrationObservability(db, { ledger }) {
  function trace(
    ledgerId = null,
    { correlationId = '', externalReference = '', sourceSystem = '', journalEntryId = null } = {}
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const corr = String(correlationId || '').trim();
    const extRef = String(externalReference || '').trim();
    const src = String(sourceSystem || '').trim();
    const jeId = journalEntryId ? Number(journalEntryId) : null;

    if (!corr && !extRef && !jeId) {
      throw new LedgerError(
        'Provide at least one search filter: correlationId, externalReference, or journalEntryId.',
        400
      );
    }

    const cmdClauses = ['ledger_id = ?'];
    const cmdParams = [active.id];
    if (corr) {
      cmdClauses.push('correlation_id = ?');
      cmdParams.push(corr);
    }
    if (extRef) {
      cmdClauses.push('external_reference = ?');
      cmdParams.push(extRef);
    }
    if (src) {
      cmdClauses.push('source_system = ?');
      cmdParams.push(src);
    }
    if (jeId) {
      cmdClauses.push('journal_entry_id = ?');
      cmdParams.push(jeId);
    }

    const commands = db
      .prepare(
        `SELECT id, ledger_id AS ledgerId, command_type AS commandType,
                correlation_id AS correlationId, source_system AS sourceSystem,
                external_reference AS externalReference, resource_type AS resourceType,
                resource_id AS resourceId, journal_entry_id AS journalEntryId,
                actor_username AS actorUsername, status, created_at AS postedAt
         FROM accounting_command_log
         WHERE ${cmdClauses.join(' AND ')}
         ORDER BY id DESC LIMIT 100`
      )
      .all(...cmdParams)
      .map((r) => ({
        ...r,
        id: Number(r.id),
        ledgerId: Number(r.ledgerId),
        resourceId: r.resourceId !== null ? Number(r.resourceId) : null,
        journalEntryId: r.journalEntryId !== null ? Number(r.journalEntryId) : null,
      }));

    const evtClauses = ['ledger_id = ?'];
    const evtParams = [active.id];
    if (corr) {
      evtClauses.push('correlation_id = ?');
      evtParams.push(corr);
    }
    if (extRef) {
      evtClauses.push('external_reference = ?');
      evtParams.push(extRef);
    }
    if (src) {
      evtClauses.push('source_system = ?');
      evtParams.push(src);
    }
    if (jeId) {
      evtClauses.push('journal_entry_id = ?');
      evtParams.push(jeId);
    }

    const events = db
      .prepare(
        `SELECT id, event_id AS eventId, event_type AS eventType, schema_version AS schemaVersion,
                correlation_id AS correlationId, source_system AS sourceSystem,
                external_reference AS externalReference, journal_entry_id AS journalEntryId,
                occurred_at AS occurredAt
         FROM outbox_events
         WHERE ${evtClauses.join(' AND ')}
         ORDER BY id DESC LIMIT 100`
      )
      .all(...evtParams)
      .map((r) => ({
        ...r,
        id: Number(r.id),
        journalEntryId: r.journalEntryId !== null ? Number(r.journalEntryId) : null,
      }));

    const eventIds = events.map((e) => e.eventId);
    let deliveries = [];
    if (eventIds.length > 0) {
      const placeholders = eventIds.map(() => '?').join(', ');
      deliveries = db
        .prepare(
          `SELECT id, outbox_event_id AS outboxEventId, subscription_id AS subscriptionId,
                  event_id AS eventId, status, attempt_count AS attemptCount,
                  max_attempts AS maxAttempts, last_http_status AS lastHttpStatus,
                  last_error AS lastError, next_attempt_at AS nextAttemptAt,
                  delivered_at AS deliveredAt
           FROM webhook_deliveries
           WHERE event_id IN (${placeholders})
           ORDER BY id DESC`
        )
        .all(...eventIds)
        .map((r) => ({
          ...r,
          id: Number(r.id),
          outboxEventId: Number(r.outboxEventId),
          subscriptionId: Number(r.subscriptionId),
          attemptCount: Number(r.attemptCount),
          maxAttempts: Number(r.maxAttempts),
          lastHttpStatus: r.lastHttpStatus !== null ? Number(r.lastHttpStatus) : null,
        }));
    }

    return {
      ledgerId: active.id,
      query: {
        correlationId: corr || null,
        externalReference: extRef || null,
        sourceSystem: src || null,
        journalEntryId: jeId,
      },
      commands,
      events,
      deliveries,
    };
  }

  function reconcileExternalReferences(
    ledgerId = null,
    { sourceSystem = '', externalReferences = [] } = {}
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const src = String(sourceSystem || '').trim();
    if (!src) {
      throw new LedgerError('sourceSystem is required for external-reference reconciliation.', 400);
    }
    const refs = Array.isArray(externalReferences)
      ? [...new Set(externalReferences.map((r) => String(r || '').trim()).filter(Boolean))]
      : [];
    if (refs.length === 0) {
      throw new LedgerError('externalReferences must contain at least one reference.', 400);
    }

    const placeholders = refs.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT id, command_type AS commandType, external_reference AS externalReference,
                journal_entry_id AS journalEntryId, correlation_id AS correlationId,
                status, created_at AS postedAt
         FROM accounting_command_log
         WHERE ledger_id = ? AND source_system = ? AND external_reference IN (${placeholders})`
      )
      .all(active.id, src, ...refs);

    const byRef = new Map(rows.map((r) => [r.externalReference, r]));
    const matched = [];
    const missingInEntry = [];
    for (const ref of refs) {
      const hit = byRef.get(ref);
      if (hit) {
        matched.push({
          externalReference: ref,
          commandId: Number(hit.id),
          commandType: hit.commandType,
          journalEntryId: hit.journalEntryId !== null ? Number(hit.journalEntryId) : null,
          correlationId: hit.correlationId || null,
          status: hit.status,
          postedAt: hit.postedAt,
        });
      } else {
        missingInEntry.push(ref);
      }
    }

    return {
      ledgerId: active.id,
      sourceSystem: src,
      totalChecked: refs.length,
      matchedCount: matched.length,
      missingCount: missingInEntry.length,
      reconciled: missingInEntry.length === 0,
      matched,
      missingInEntry,
    };
  }

  function getMetrics(ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    const cmdRows = db
      .prepare(
        'SELECT status, COUNT(*) AS count FROM accounting_command_log WHERE ledger_id = ? GROUP BY status'
      )
      .all(active.id);
    const commandsByStatus = {};
    for (const r of cmdRows) commandsByStatus[r.status] = Number(r.count);

    const outboxTotalEvents = Number(
      db.prepare('SELECT COUNT(*) AS count FROM outbox_events WHERE ledger_id = ?').get(active.id)?.count || 0
    );

    const delRows = db
      .prepare(
        `SELECT d.status, COUNT(*) AS count
         FROM webhook_deliveries d
         JOIN outbox_events e ON e.id = d.outbox_event_id
         WHERE e.ledger_id = ?
         GROUP BY d.status`
      )
      .all(active.id);
    const deliveriesByStatus = { pending: 0, retrying: 0, delivered: 0, dead_letter: 0 };
    for (const r of delRows) deliveriesByStatus[r.status] = Number(r.count);

    const activeSubscriptions = Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM webhook_subscriptions WHERE ledger_id = ? AND is_active = 1')
        .get(active.id)?.count || 0
    );

    const idempotencyKeysActive = Number(
      db.prepare('SELECT COUNT(*) AS count FROM idempotency_keys').get()?.count || 0
    );

    return {
      ledgerId: active.id,
      commandsByStatus,
      outboxTotalEvents,
      deliveriesByStatus,
      queueDepth: deliveriesByStatus.pending + deliveriesByStatus.retrying,
      deadLetterCount: deliveriesByStatus.dead_letter,
      activeSubscriptions,
      idempotencyKeysActive,
    };
  }

  return {
    trace,
    reconcileExternalReferences,
    getMetrics,
  };
}
