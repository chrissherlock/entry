import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCoreIdempotencyService } from '../../../src/models/core/idempotency.js';

test('entry.core Domain B: executeIdempotent replays matching payloads without re-executing and rejects payload mismatches with 422', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const gov = createCoreGovernanceService(db);
    const idem = createCoreIdempotencyService(db);
    gov.createBook({ bookId: 'book_01', name: 'Test', baseCurrency: 'AUD', profileMode: 'MULTI_USER_SOD' });
    let execCount = 0;

    const r1 = idem.executeIdempotent({
      bookId: 'book_01',
      scopeKey: 'core.party',
      idempotencyKey: 'key-123',
      requestPayload: { b: 2, a: 1 },
      resourceType: 'party',
      handler: () => {
        execCount += 1;
        return { resourceId: 'pty_1', body: { partyId: 'pty_1' } };
      },
    });
    assert.equal(r1.replayed, false);
    assert.equal(r1.resourceId, 'pty_1');
    assert.equal(execCount, 1);

    // Same payload with different key order -> canonical hash matches -> replayed without re-running handler
    const r2 = idem.executeIdempotent({
      bookId: 'book_01',
      scopeKey: 'core.party',
      idempotencyKey: 'key-123',
      requestPayload: { a: 1, b: 2 },
      resourceType: 'party',
      handler: () => {
        execCount += 1;
        return { resourceId: 'pty_2', body: { partyId: 'pty_2' } };
      },
    });
    assert.equal(r2.replayed, true);
    assert.equal(r2.resourceId, 'pty_1');
    assert.equal(execCount, 1);

    // Different payload with same key -> 422 IDEMPOTENCY_PAYLOAD_MISMATCH
    assert.throws(
      () =>
        idem.executeIdempotent({
          bookId: 'book_01',
          scopeKey: 'core.party',
          idempotencyKey: 'key-123',
          requestPayload: { a: 999, b: 2 },
          resourceType: 'party',
          handler: () => ({ resourceId: 'pty_3', body: {} }),
        }),
      (err) => err.status === 422 && err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH'
    );
  } finally {
    db?.close();
  }
});
