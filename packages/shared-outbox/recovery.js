/**
 * Canonical projection for module-owned transactional outbox recovery APIs.
 * Keeps the source outbox ID, Books inbox event ID and Books journal ID distinct.
 */
export function mapOutboxRecoveryRows(rows = []) {
  if (!Array.isArray(rows)) throw new TypeError('Outbox recovery rows must be an array.');
  return rows.map((row) => ({
    sourceOutboxId: Number(row.id),
    idempotencyKey: row.idempotency_key,
    eventType: row.event_type,
    entityId: row.entity_id,
    ledgerId: Number(row.ledger_id),
    effectiveDate: row.effective_date,
    status: row.status,
    attempts: Number(row.attempts || 0),
    lastError: row.last_error || '',
    ledgerEventId: row.ledger_event_id == null ? null : Number(row.ledger_event_id),
    journalEntryId: row.journal_entry_id == null ? null : Number(row.journal_entry_id),
    requestId: row.request_id || null,
    postedAt: row.posted_at || null,
    createdAt: row.created_at,
  }));
}
