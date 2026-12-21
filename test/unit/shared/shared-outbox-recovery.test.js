import test from 'node:test';
import assert from 'node:assert/strict';
import { mapOutboxRecoveryRows } from '../../../packages/shared-outbox/recovery.js';

test('shared outbox recovery projection keeps source, Books event and journal IDs distinct', () => {
  const [event] = mapOutboxRecoveryRows([{
    id: 17,
    idempotency_key: 'module_event_17',
    event_type: 'MODULE_EVENT_POSTED',
    entity_id: 'entity-a',
    ledger_id: 4,
    effective_date: '2026-12-21',
    status: 'posted',
    attempts: 2,
    last_error: '',
    ledger_event_id: 5017,
    journal_entry_id: 6017,
    request_id: 'req-17',
    posted_at: '2026-12-21T00:00:00.000Z',
    created_at: '2026-12-20T00:00:00.000Z',
  }]);

  assert.equal(event.sourceOutboxId, 17);
  assert.equal(event.ledgerEventId, 5017);
  assert.equal(event.journalEntryId, 6017);
  assert.notEqual(event.sourceOutboxId, event.ledgerEventId);
  assert.notEqual(event.ledgerEventId, event.journalEntryId);
});

test('shared outbox recovery projection represents pre-acknowledgement identifiers as null', () => {
  const [event] = mapOutboxRecoveryRows([{
    id: 18,
    idempotency_key: 'module_event_18',
    event_type: 'MODULE_EVENT_PENDING',
    entity_id: 'entity-a',
    ledger_id: 4,
    effective_date: '2026-12-21',
    status: 'pending',
    attempts: 0,
    last_error: '',
    ledger_event_id: null,
    journal_entry_id: null,
    request_id: '',
    posted_at: null,
    created_at: '2026-12-21T00:00:00.000Z',
  }]);
  assert.equal(event.ledgerEventId, null);
  assert.equal(event.journalEntryId, null);
});
