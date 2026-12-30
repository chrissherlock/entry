import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

export class StockOutboxRecoveryError extends Error {
  constructor(message, status = 400, code = 'STOCK_OUTBOX_RECOVERY_INVALID', details = null) {
    super(message);
    this.name = 'StockOutboxRecoveryError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Requeue one permanently rejected Stock Books event without changing its
 * immutable payload, source identity, or Books idempotency key.
 */
export function replayStockInventoryOutbox(
  db,
  eventId,
  {
    ledgerId,
    identityContext,
    actorUsername = '',
    reason = '',
    confirmPeriodReopened = false,
  } = {}
) {
  const id = Number(eventId);
  const ledger = Number(ledgerId);
  const cleanReason = String(reason || '').trim();
  const principalType = String(identityContext?.principalType || '');
  const principalId = String(identityContext?.principalId || '');

  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(ledger) || ledger <= 0) {
    throw new StockOutboxRecoveryError('A valid outbox event ID and authorized ledger are required.', 400, 'STOCK_OUTBOX_SCOPE_INVALID');
  }
  if (!['human', 'integration'].includes(principalType) || !/^[1-9][0-9]*$/.test(principalId)) {
    throw new StockOutboxRecoveryError('A verified tenant-bound human or integration principal is required to replay a Stock event.', 403, 'STOCK_OUTBOX_REPLAY_PRINCIPAL_REQUIRED');
  }
  if (cleanReason.length < 10 || cleanReason.length > 1000) {
    throw new StockOutboxRecoveryError('A replay reason between 10 and 1000 characters is required.', 400, 'STOCK_OUTBOX_REPLAY_REASON_REQUIRED');
  }

  const row = db.prepare(`
    SELECT id, ledger_id AS ledgerId, aggregate_id AS aggregateId, status, effective_date AS effectiveDate,
           last_error AS lastError, idempotency_key AS idempotencyKey,
           payload_json AS payloadJson, replay_count AS replayCount
    FROM stock_inventory_outbox
    WHERE id = ? AND ledger_id = ?
  `).get(id, ledger);

  if (!row) {
    throw new StockOutboxRecoveryError(`Stock inventory outbox event #${id} was not found in ledger #${ledger}.`, 404, 'STOCK_OUTBOX_EVENT_NOT_FOUND');
  }
  if (row.status === 'posted') {
    throw new StockOutboxRecoveryError(`Stock inventory outbox event #${id} is already posted and cannot be replayed.`, 409, 'STOCK_OUTBOX_EVENT_ALREADY_POSTED');
  }
  if (row.status !== 'dead_letter') {
    throw new StockOutboxRecoveryError(`Stock inventory outbox event #${id} must be dead-lettered before manual replay.`, 409, 'STOCK_OUTBOX_EVENT_NOT_DEAD_LETTERED', { status: row.status });
  }

  const isLockedPeriod = /period.*lock|closed.*period/i.test(String(row.lastError || ''));
  if (isLockedPeriod && !confirmPeriodReopened) {
    throw new StockOutboxRecoveryError(
      `Stock event #${id} was rejected for a locked accounting period (${row.effectiveDate}). Reopen the period in Books and explicitly confirm before replay; do not silently change the event date.`,
      409,
      'STOCK_OUTBOX_PERIOD_REOPEN_CONFIRMATION_REQUIRED',
      { outboxEventId: id, effectiveDate: row.effectiveDate }
    );
  }

  const replayedAt = utcNowIso();
  const replayedBy = `${principalType}:${principalId}`;
  runInTransaction(db, () => {
    const current = db.prepare('SELECT status FROM stock_inventory_outbox WHERE id = ? AND ledger_id = ?').get(id, ledger);
    if (current?.status !== 'dead_letter') {
      throw new StockOutboxRecoveryError('Stock outbox event status changed before replay could be committed.', 409, 'STOCK_OUTBOX_REPLAY_STATE_CHANGED');
    }
    db.prepare(`
      UPDATE stock_inventory_outbox
      SET status = 'pending',
          attempts = 0,
          next_retry_at = NULL,
          lease_token = NULL,
          lease_expires_at = NULL,
          replay_count = replay_count + 1,
          last_replayed_at = ?,
          last_replayed_by = ?
      WHERE id = ? AND ledger_id = ? AND status = 'dead_letter'
    `).run(replayedAt, replayedBy, id, ledger);
    db.prepare("UPDATE inventory_movements SET posting_status = 'pending' WHERE id = ? AND ledger_id = ?")
      .run(Number(row.aggregateId), ledger);
    db.prepare(`
      INSERT INTO stock_inventory_outbox_replays (
        outbox_event_id, ledger_id, principal_type, principal_id,
        actor_username, reason, previous_status, previous_error,
        confirmed_period_reopened, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'dead_letter', ?, ?, ?)
    `).run(
      id,
      ledger,
      principalType,
      principalId,
      String(actorUsername || '').trim().slice(0, 120) || null,
      cleanReason,
      String(row.lastError || '').slice(0, 2000) || null,
      confirmPeriodReopened ? 1 : 0,
      replayedAt
    );
  });

  return {
    outboxEventId: id,
    ledgerId: ledger,
    status: 'pending',
    idempotencyKey: row.idempotencyKey,
    replayCount: Number(row.replayCount || 0) + 1,
    replayedAt,
    replayedBy,
    reason: cleanReason,
    payloadUnchanged: true,
  };
}
