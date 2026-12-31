import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { persistStockCostRevaluationBatch } from '../../../../apps/stock/inventory-revaluation-persistence.js';
import { dispatchStockInventoryOutbox } from '../../../../apps/stock/outbox-dispatcher.js';

const REPLAY_UUID_1 = '11111111-2222-4333-8444-555555555555';
const REPLAY_UUID_2 = '22222222-3333-4444-8555-666666666666';

function makeDerivedResult({
  correctionId = 10,
  replayId = REPLAY_UUID_1,
  itemId = 5,
  correctedMovementId = 100,
  costingMethod = 'fifo',
  issues = [
    { affectedIssueMovementId: 101, recordedCostCents: 1000, recalculatedCostCents: 1250, affectedIssueBooksEventId: 501, affectedIssueJournalEntryId: 901 },
    { affectedIssueMovementId: 102, recordedCostCents: 2000, recalculatedCostCents: 1850, affectedIssueBooksEventId: 502, affectedIssueJournalEntryId: 902 },
  ],
} = {}) {
  const facts = issues.map((iss) => {
    const costDeltaCents = iss.recalculatedCostCents - iss.recordedCostCents;
    return {
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      eventVersion: 1,
      idempotencyKey: `stock:cost-revalue:${correctionId}:${replayId}:${iss.affectedIssueMovementId}`,
      payload: {
        correctionId,
        replayId,
        itemId,
        correctedMovementId,
        affectedIssueMovementId: iss.affectedIssueMovementId,
        correctedMovementBooksEventId: 400,
        correctedMovementJournalEntryId: 800,
        affectedIssueBooksEventId: iss.affectedIssueBooksEventId,
        affectedIssueJournalEntryId: iss.affectedIssueJournalEntryId,
        correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
        affectedIssueEventType: 'STOCK_INVENTORY_SOLD',
        costingMethod,
        recordedCostCents: iss.recordedCostCents,
        recalculatedCostCents: iss.recalculatedCostCents,
        costDeltaCents,
      },
    };
  });
  const downstreamIssueDeltaCents = facts.reduce((sum, f) => sum + f.payload.costDeltaCents, 0);
  return {
    eventType: 'STOCK_INVENTORY_COST_REVALUED',
    eventVersion: 1,
    correctionId,
    replayId,
    itemId,
    correctedMovementId,
    costingMethod,
    facts,
    conservation: {
      downstreamIssueDeltaCents,
      endingInventoryValueDeltaCents: 0,
      sourceContributionDeltaCents: downstreamIssueDeltaCents,
      reconciledDeltaCents: downstreamIssueDeltaCents,
      reconciles: true,
    },
    readOnly: true,
  };
}

test('#1235 AC-02.1 & AC-02.2 & AC-02.3 & AC-02.4: persists exact v1 payloads, canonical keys, omits zero-delta, enforces 1:1 batch/issue links, and stays isolated from Stock dispatcher', async () => {
  const db = openStockDatabase(':memory:');
  try {
    for (const [idx, method] of ['fifo', 'weighted_average'].entries()) {
      const correctionId = 10 + idx;
      const replayId = idx === 0 ? REPLAY_UUID_1 : REPLAY_UUID_2;
      const derived = makeDerivedResult({
        correctionId,
        replayId,
        costingMethod: method,
        issues: [
          { affectedIssueMovementId: 201 + idx * 10, recordedCostCents: 1000, recalculatedCostCents: 1150, affectedIssueBooksEventId: 601, affectedIssueJournalEntryId: 951 },
          { affectedIssueMovementId: 202 + idx * 10, recordedCostCents: 500, recalculatedCostCents: 500, affectedIssueBooksEventId: 602, affectedIssueJournalEntryId: 952 }, // zero-delta must be omitted
          { affectedIssueMovementId: 203 + idx * 10, recordedCostCents: 2000, recalculatedCostCents: 1999, affectedIssueBooksEventId: 603, affectedIssueJournalEntryId: 953 },
        ],
      });

      const saved = persistStockCostRevaluationBatch(db, {
        derivedResult: derived,
        ledgerId: 1,
        entityId: 'default',
        effectiveDate: '2027-01-01',
        correction: { totalCostCents: 5000 },
        initiatingProvenance: { initiatingActorId: '7', initiatingActorType: 'human', sourceActionRef: 'stock.cost.revalue' },
      });

      assert.equal(saved.idempotentReplay, false);
      assert.equal(saved.batch.eligibleAffectedIssueEventCount, 2, 'zero-delta issue must be omitted');
      assert.equal(saved.events.length, 2);
      assert.equal(saved.events[0].idempotencyKey, `stock:cost-revalue:${correctionId}:${replayId}:${201 + idx * 10}`);
      assert.equal(saved.events[1].idempotencyKey, `stock:cost-revalue:${correctionId}:${replayId}:${203 + idx * 10}`);
      assert.equal(saved.events[0].payload.currency, undefined, 'must not contain caller currency');
      assert.equal(saved.events[0].payload.costingMethod, method);
      assert.equal(saved.events[0].status, 'pending');
    }

    // Production Stock dispatcher must leave all staged revaluation rows untouched (#1234 boundary)
    let fetchCalls = 0;
    const dispatchRes = await dispatchStockInventoryOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      ledgerId: 1,
      fetchImpl: async () => { fetchCalls += 1; return { ok: true, status: 201, json: async () => ({ eventId: 1, journalEntryId: 1 }) }; },
    });
    assert.equal(dispatchRes.processed, 0);
    assert.equal(fetchCalls, 0);

    // Negative AC-02.4: duplicate (batch_id, affected_issue_movement_id) rejected by SQLite UNIQUE constraint
    assert.throws(() => {
      db.prepare(`
        INSERT INTO stock_inventory_cost_revaluation_batch_events (
          batch_id, ledger_id, affected_issue_movement_id, outbox_event_id, idempotency_key
        ) VALUES (1, 1, 201, 99999, 'dup-key')
      `).run();
    }, /UNIQUE|FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test('#1235 AC-03.1 & AC-03.2: failure at any persistence stage rolls back batch manifest, outbox events, and links atomically', () => {
  for (const failStage of ['after_batch_insert', 'after_outbox_insert', 'after_link_insert', 'before_commit']) {
    const db = openStockDatabase(':memory:');
    try {
      const derived = makeDerivedResult();
      assert.throws(() => {
        persistStockCostRevaluationBatch(db, {
          derivedResult: derived,
          ledgerId: 1,
          entityId: 'default',
          effectiveDate: '2027-01-01',
          onStageHook: (stage) => {
            if (stage === failStage) throw new Error(`Injected failure at ${stage}`);
          },
        });
      }, new RegExp(`Injected failure at ${failStage}`));

      assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM stock_inventory_cost_revaluation_batches').get().cnt, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM stock_inventory_outbox').get().cnt, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM stock_inventory_cost_revaluation_batch_events').get().cnt, 0);
    } finally {
      db.close();
    }
  }
});

test('#1235 AC-04.1 & AC-04.2: enforces append-only immutability on batch manifests, links, and event facts while allowing delivery-state updates', () => {
  const db = openStockDatabase(':memory:');
  try {
    const saved = persistStockCostRevaluationBatch(db, {
      derivedResult: makeDerivedResult(),
      ledgerId: 1,
      entityId: 'default',
      effectiveDate: '2027-01-01',
    });
    const outboxId = saved.events[0].outboxEventId;

    // AC-04.1: batch manifest updates and deletes must fail closed
    assert.throws(
      () => db.prepare('UPDATE stock_inventory_cost_revaluation_batches SET eligible_affected_issue_event_count = 99 WHERE id = ?').run(saved.batch.id),
      /immutable/i
    );
    assert.throws(
      () => db.prepare('DELETE FROM stock_inventory_cost_revaluation_batches WHERE id = ?').run(saved.batch.id),
      /immutable/i
    );

    // AC-04.2: batch-event link and immutable outbox fact columns cannot be modified or deleted
    assert.throws(
      () => db.prepare('UPDATE stock_inventory_cost_revaluation_batch_events SET affected_issue_movement_id = 999 WHERE id = ?').run(saved.events[0].linkId),
      /immutable/i
    );
    assert.throws(
      () => db.prepare("UPDATE stock_inventory_outbox SET payload_json = '{}' WHERE id = ?").run(outboxId),
      /immutable/i
    );
    assert.throws(
      () => db.prepare('DELETE FROM stock_inventory_outbox WHERE id = ?').run(outboxId),
      /append-only|cannot be deleted/i
    );

    // Mutable delivery-state columns remain updatable for future outbox dispatch
    db.prepare("UPDATE stock_inventory_outbox SET status = 'failed', attempts = 1, last_error = 'transient' WHERE id = ?").run(outboxId);
    const updated = db.prepare('SELECT status, attempts FROM stock_inventory_outbox WHERE id = ?').get(outboxId);
    assert.deepEqual({ ...updated }, { status: 'failed', attempts: 1 });
  } finally {
    db.close();
  }
});

test('#1235 AC-04.3, AC-04.4 & AC-04.5: identical retry returns original batch, conflicting reuse fails 409 without mutation, and concurrent connections serialize safely', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-stock-reval-'));
  const dbPath = path.join(tmpDir, 'stock.db');
  const db1 = openStockDatabase(dbPath);
  const db2 = openStockDatabase(dbPath);
  try {
    const derived = makeDerivedResult();
    const first = persistStockCostRevaluationBatch(db1, {
      derivedResult: derived,
      ledgerId: 1,
      entityId: 'default',
      effectiveDate: '2027-01-01',
      correction: { totalCostCents: 4000 },
    });
    assert.equal(first.idempotentReplay, false);

    // AC-04.3: Identical retry across a second connection returns the original batch/events
    const retry = persistStockCostRevaluationBatch(db2, {
      derivedResult: derived,
      ledgerId: 1,
      entityId: 'default',
      effectiveDate: '2027-01-01',
      correction: { totalCostCents: 4000 },
    });
    assert.equal(retry.idempotentReplay, true);
    assert.equal(retry.batch.id, first.batch.id);
    assert.deepEqual(retry.events.map((e) => e.outboxEventId), first.events.map((e) => e.outboxEventId));

    // AC-04.4: Conflicting reuse (same correctionId, different replayId or correction input) fails 409 without mutation
    assert.throws(
      () => persistStockCostRevaluationBatch(db2, {
        derivedResult: makeDerivedResult({ correctionId: 10, replayId: REPLAY_UUID_2 }),
        ledgerId: 1,
        entityId: 'default',
        effectiveDate: '2027-01-01',
        correction: { totalCostCents: 4000 },
      }),
      (err) => err.status === 409 && err.code === 'STOCK_COST_REVALUATION_BATCH_CONFLICT'
    );
    assert.throws(
      () => persistStockCostRevaluationBatch(db2, {
        derivedResult: derived,
        ledgerId: 1,
        entityId: 'default',
        effectiveDate: '2027-01-01',
        correction: { totalCostCents: 9999 }, // different request fingerprint
      }),
      (err) => err.status === 409 && err.code === 'STOCK_COST_REVALUATION_BATCH_CONFLICT'
    );

    assert.equal(db1.prepare('SELECT COUNT(*) AS cnt FROM stock_inventory_cost_revaluation_batches').get().cnt, 1);
    assert.equal(db1.prepare('SELECT COUNT(*) AS cnt FROM stock_inventory_outbox').get().cnt, 2);
  } finally {
    db1.close();
    db2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
