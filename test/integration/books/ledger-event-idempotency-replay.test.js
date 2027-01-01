import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';

test('Issues #114 & #116: canonical key-sorted payload hash allows key-reordered replay and unregistered events fail fast', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    const bankAccount = ledger.listAccounts(1).find((account) => account.type === 'asset');
    assert.ok(bankAccount);
    const res1 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { accountId: bankAccount.id, transactionId: 1, amountCents: 1500 },
    });
    assert.equal(res1.status, 'posted');
    assert.equal(res1.idempotentReplay, false);

    // Same payload with keys in different order must replay cleanly (not 409)
    const res2 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 1500, transactionId: 1, accountId: bankAccount.id },
    });
    assert.equal(res2.idempotentReplay, true);
    assert.equal(res2.journalEntryId, res1.journalEntryId);

    // Unknown event type fails before Posting Rule resolution because no schema is registered
    assert.throws(
      () =>
        svc.processLedgerEvent({
          idempotencyKey: 'unmapped-1',
          eventType: 'MYSTERY_UNMAPPED_EVENT',
          sourceSystem: 'entry.treasury',
          effectiveDate: '2026-12-10',
          payload: { amountCents: 1000 },
        }),
      (err) => err.status === 400 && err.code === 'EVENT_SCHEMA_VALIDATION_FAILED'
    );
  } finally {
    db?.close();
  }
});

test('Books rejects an explicitly selected ledger account whose type violates the event posting contract', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    const accounts = ledger.listAccounts(1);
    const liability = accounts.find((account) => account.type === 'liability');
    const asset = accounts.find((account) => account.type === 'asset');
    assert.ok(liability && asset, 'fixture requires liability and asset accounts');
    const journalCountBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);

    assert.throws(
      () => svc.processLedgerEvent({
        idempotencyKey: 'treasury-fee-wrong-debit-type',
        eventType: 'TREASURY_BANK_FEE_POSTED',
        sourceSystem: 'entry.treasury',
        verifiedModuleProducer: true,
        effectiveDate: '2026-12-10',
        payload: {
          accountId: asset.id,
          transactionId: 2,
          amountCents: 1500,
          debitAccountId: liability.id,
          creditAccountId: asset.id,
        },
      }),
      (err) => err.status === 400 &&
        err.code === 'ACCOUNT_TYPE_MISMATCH' &&
        err.details?.actualType === 'liability' &&
        err.details?.expectedTypes?.includes('expense')
    );

    const journalCountAfter = Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
    assert.equal(journalCountAfter, journalCountBefore, 'wrong-type account selection must not create a journal');
    const rejection = db.prepare(
      'SELECT error_code AS errorCode FROM ledger_events_rejections WHERE idempotency_key = ?'
    ).get('treasury-fee-wrong-debit-type');
    assert.equal(rejection.errorCode, 'ACCOUNT_TYPE_MISMATCH');
  } finally {
    db?.close();
  }
});

test('idempotency lookup precedes posting-rule validation for registered-event replays and payload conflicts', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const rulesSvc = createPostingRulesService(db, ledger);
    const svc = createLedgerEventsService(db, ledger);

    const accounts = ledger.listAccounts(1);
    const debitAcc = accounts.find((a) => a.type === 'expense');
    const creditAcc = accounts.find((a) => a.type === 'asset');
    const rule = rulesSvc.upsertPostingRule({
      moduleKey: 'entry.treasury',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      debitAccountId: debitAcc.id,
      creditAccountId: creditAcc.id,
      descriptionTemplate: 'Treasury bank fee',
    }, 1);

    const event = {
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { accountId: creditAcc.id, transactionId: 77, amountCents: 4200 },
    };
    const first = svc.processLedgerEvent({
      ...event,
      idempotencyKey: 'ordering-key-1',
    });
    assert.equal(first.status, 'posted');
    assert.equal(first.postingRuleId, rule.id);

    // Deactivate the posting rule; exact replay must still return the original result.
    rulesSvc.updatePostingRule(rule.id, { isActive: false }, 1);
    const replay = svc.processLedgerEvent({
      ...event,
      idempotencyKey: 'ordering-key-1',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, first.journalEntryId);
    assert.equal(replay.postingRuleId, rule.id);

    // A different payload for the same registered event/key is a 409 conflict,
    // checked before the now-inactive Posting Rule is resolved.
    assert.throws(
      () => svc.processLedgerEvent({
        ...event,
        idempotencyKey: 'ordering-key-1',
        payload: { ...event.payload, amountCents: 4300 },
      }),
      (err) => err.status === 409 && /Idempotency-Key/.test(err.message)
    );
  } finally {
    db?.close();
  }
});


function initialiseBooksDatabase(dbPath) {
  const db = createDatabase(dbPath);
  try {
    const ledger = createLedger(db);
    createLedgerEventsService(db, ledger);
  } finally {
    db.close();
  }
}

function runConcurrentLedgerEventAttempts({ dbPath, idempotencyKey, amounts }) {
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const outcomes = new Array(amounts.length);
  const workers = new Array(amounts.length);

  return new Promise((resolve, reject) => {
    let nextWorkerIndex = 0;
    let outcomeCount = 0;
    let exitCount = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      for (const worker of workers) worker?.terminate().catch(() => {});
      reject(error);
    };

    const finishIfReady = () => {
      if (!settled && outcomeCount === workers.length && exitCount === workers.length) {
        settled = true;
        resolve(outcomes);
      }
    };

    const releaseConcurrentAttempts = () => {
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0, workers.length);
    };

    const startNextWorker = () => {
      const index = nextWorkerIndex++;
      const worker = new Worker(
        new URL('../../../scripts/test-support/ledger-event-idempotency-worker.js', import.meta.url),
        { workerData: { dbPath, idempotencyKey, amountCents: amounts[index], gate: gate.buffer } }
      );
      workers[index] = worker;

      worker.on('message', (message) => {
        if (message.type === 'ready') {
          // Each worker calls createDatabase(), which runs Books schema checks and
          // migrations. Finish that fixture setup sequentially so this test measures
          // concurrent ledger-event requests, not concurrent database initialisation.
          if (nextWorkerIndex < workers.length) startNextWorker();
          else releaseConcurrentAttempts();
          return;
        }
        if (message.type === 'fatal') {
          fail(new Error(`Ledger-event worker ${index} fatal error: ${JSON.stringify(message.error)}`));
          return;
        }
        if (message.type === 'outcome') {
          outcomes[index] = message.outcome;
          outcomeCount += 1;
          finishIfReady();
        }
      });
      worker.on('error', fail);
      worker.on('exit', (code) => {
        if (code !== 0) {
          fail(new Error(`Ledger-event worker ${index} exited with code ${code}.`));
          return;
        }
        exitCount += 1;
        finishIfReady();
      });
    };

    startNextWorker();
  });
}

function inspectLedgerEventPersistence(dbPath, idempotencyKey, journalEntryId) {
  const db = createDatabase(dbPath);
  try {
    return {
      inboxCount: Number(db.prepare(
        'SELECT COUNT(*) AS count FROM ledger_events_inbox WHERE idempotency_key = ?'
      ).get(idempotencyKey).count),
      journalCount: Number(db.prepare(
        'SELECT COUNT(*) AS count FROM journal_entries WHERE id = ?'
      ).get(journalEntryId).count),
      rejectionCount: Number(db.prepare(
        'SELECT COUNT(*) AS count FROM ledger_events_rejections WHERE idempotency_key = ?'
      ).get(idempotencyKey).count),
      rejectionStatuses: db.prepare(
        'SELECT http_status AS status FROM ledger_events_rejections WHERE idempotency_key = ?'
      ).all(idempotencyKey).map((row) => Number(row.status)),
    };
  } finally {
    db.close();
  }
}

test('concurrent same-key ledger events on independent SQLite connections commit once and replay the original result', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'entry-ledger-event-idempotency-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = path.join(directory, 'books.db');
  const idempotencyKey = 'concurrent-same-payload-key';
  initialiseBooksDatabase(dbPath);

  const outcomes = await runConcurrentLedgerEventAttempts({
    dbPath,
    idempotencyKey,
    amounts: [1500, 1500],
  });

  assert.equal(outcomes.length, 2);
  assert.ok(
    outcomes.every((outcome) => outcome.kind === 'result'),
    `Concurrent same-key attempts must both succeed; worker outcomes: ${JSON.stringify(outcomes)}`
  );
  const results = outcomes.map((outcome) => outcome.result);
  assert.ok(results.every((result) => result.status === 'posted'));
  assert.deepEqual(results.map((result) => result.idempotentReplay).sort(), [false, true]);
  assert.equal(results[0].eventId, results[1].eventId);
  assert.equal(results[0].journalEntryId, results[1].journalEntryId);

  const persisted = inspectLedgerEventPersistence(dbPath, idempotencyKey, results[0].journalEntryId);
  assert.equal(persisted.inboxCount, 1);
  assert.equal(persisted.journalCount, 1);
  assert.equal(persisted.rejectionCount, 0, 'a successful concurrent replay must not create a rejection audit row');
});

test('concurrent same-key ledger events with different payloads produce one post and one 409 conflict', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'entry-ledger-event-idempotency-conflict-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbPath = path.join(directory, 'books.db');
  const idempotencyKey = 'concurrent-different-payload-key';
  initialiseBooksDatabase(dbPath);

  const outcomes = await runConcurrentLedgerEventAttempts({
    dbPath,
    idempotencyKey,
    amounts: [1500, 2200],
  });

  assert.equal(outcomes.length, 2);
  const successful = outcomes.filter((outcome) => outcome.kind === 'result');
  const rejected = outcomes.filter((outcome) => outcome.kind === 'error');
  assert.equal(successful.length, 1, `Exactly one different-payload request must post; worker outcomes: ${JSON.stringify(outcomes)}`);
  assert.equal(rejected.length, 1, `Exactly one different-payload request must be rejected; worker outcomes: ${JSON.stringify(outcomes)}`);
  assert.equal(successful[0].result.status, 'posted');
  assert.equal(
    rejected[0].error.status,
    409,
    `The losing different-payload request must receive HTTP 409, not a storage/transaction error; worker outcomes: ${JSON.stringify(outcomes)}`
  );
  assert.match(rejected[0].error.message, /Idempotency-Key/);
  assert.doesNotMatch(rejected[0].error.message, /SQLITE_CONSTRAINT|UNIQUE constraint failed/i);

  const persisted = inspectLedgerEventPersistence(
    dbPath,
    idempotencyKey,
    successful[0].result.journalEntryId
  );
  assert.equal(persisted.inboxCount, 1);
  assert.equal(persisted.journalCount, 1);
  assert.equal(persisted.rejectionCount, 1);
  assert.deepEqual(persisted.rejectionStatuses, [409]);
});
