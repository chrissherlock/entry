import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createTreasuryApp } from '../../../../apps/treasury/app.js';

test('Treasury statement routes attribute service-token actions to the token principal', async () => {
  const router = createTreasuryApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    getLedgerId: () => 1,
    requireAuth: (req, _res, next) => {
      req.user = {
        id: null,
        username: 'svc:treasury-import',
        role: 'service_token',
        principalType: 'service_token',
        isServiceToken: true,
        tokenId: 77,
      };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
  });
  const app = express();
  app.use(express.json());
  app.use('/treasury', router);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/treasury`;

  try {
    const accountResponse = await fetch(`${base}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ name: 'Service Token Bank', openingBalanceCents: 0 }),
    });
    assert.equal(accountResponse.status, 201);
    const account = (await accountResponse.json()).account;

    const csvText = [
      'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
      'service-token-fee-001,2026-12-18,2026-12-18,-100,AUD,FEE,"Bank","Service fee"',
    ].join('\n');
    const importResponse = await fetch(`${base}/api/v1/statements/import-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ accountId: account.id, fileName: 'service-token.csv', csvText }),
    });
    assert.equal(importResponse.status, 201);
    const imported = (await importResponse.json()).import;

    const lineResponse = await fetch(`${base}/api/v1/statements/lines/${imported.statementLineIds[0]}/create-transaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({}),
    });
    assert.equal(lineResponse.status, 201);
    const transaction = (await lineResponse.json()).transaction;
    assert.ok(transaction.outboxEvent?.outboxEventId > 0);

    const db = router.getTreasuryContextForSlug('default').treasuryDb;
    const importActor = db.prepare('SELECT imported_by AS actor FROM treasury_statement_imports WHERE id = ?').get(imported.importId);
    const matchActor = db.prepare('SELECT actor FROM treasury_statement_matches WHERE statement_line_id = ?').get(imported.statementLineIds[0]);
    const outboxContext = db.prepare('SELECT entity_id AS entityId, ledger_id AS ledgerId FROM treasury_events_outbox WHERE id = ?').get(transaction.outboxEvent.outboxEventId);
    assert.equal(importActor.actor, 'token:77');
    assert.equal(matchActor.actor, 'token:77');
    assert.equal(outboxContext.entityId, 'default');
    assert.equal(outboxContext.ledgerId, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
  }
});
