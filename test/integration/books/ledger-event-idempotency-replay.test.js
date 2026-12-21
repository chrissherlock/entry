import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';

test('Issues #114 & #116: canonical key-sorted payload hash allows key-reordered replay and unmapped events fail fast', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    const res1 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 1500, reference: 'FEE-1', meta: { b: 2, a: 1 } },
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
      payload: { meta: { a: 1, b: 2 }, reference: 'FEE-1', amountCents: 1500 },
    });
    assert.equal(res2.idempotentReplay, true);
    assert.equal(res2.journalEntryId, res1.journalEntryId);

    // Unknown event type fails fast with 422 UNMAPPED_EVENT_TYPE
    assert.throws(
      () =>
        svc.processLedgerEvent({
          idempotencyKey: 'unmapped-1',
          eventType: 'MYSTERY_UNMAPPED_EVENT',
          sourceSystem: 'entry.treasury',
          effectiveDate: '2026-12-10',
          payload: { amountCents: 1000 },
        }),
      (err) => err.status === 422 && err.code === 'UNMAPPED_EVENT_TYPE'
    );
  } finally {
    db?.close();
  }
});

test('idempotency lookup precedes posting-rule validation for replays and conflicting unmapped events', () => {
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
      eventType: 'CUSTOM_IDEMPOTENCY_RULE_EVENT',
      debitAccountId: debitAcc.id,
      creditAccountId: creditAcc.id,
      descriptionTemplate: 'Custom rule event',
    }, 1);

    const first = svc.processLedgerEvent({
      idempotencyKey: 'ordering-key-1',
      eventType: 'CUSTOM_IDEMPOTENCY_RULE_EVENT',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 4200 },
    });
    assert.equal(first.status, 'posted');
    assert.equal(first.postingRuleId, rule.id);

    // Deactivate the posting rule; exact replay must still return the original posted result (not 422)
    rulesSvc.updatePostingRule(rule.id, { isActive: false }, 1);
    const replay = svc.processLedgerEvent({
      idempotencyKey: 'ordering-key-1',
      eventType: 'CUSTOM_IDEMPOTENCY_RULE_EVENT',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 4200 },
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, first.journalEntryId);
    assert.equal(replay.postingRuleId, rule.id);

    // Reusing the same idempotency key with an unmapped event type must throw 409 conflict (not 422)
    assert.throws(
      () =>
        svc.processLedgerEvent({
          idempotencyKey: 'ordering-key-1',
          eventType: 'TOTALLY_UNMAPPED_CONFLICT_EVENT',
          sourceSystem: 'entry.treasury',
          verifiedModuleProducer: true,
          effectiveDate: '2026-12-10',
          payload: { amountCents: 4200 },
        }),
      (err) => err.status === 409 && /Idempotency-Key/.test(err.message)
    );
  } finally {
    db?.close();
  }
});
