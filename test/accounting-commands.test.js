import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/models/ledger/db.js';
import { buildSystemContext } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('#18: canonical accounting commands enforce business boundaries, reject arbitrary posting lines, validate tax/periods/permissions, and roll back atomically', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ctx = buildSystemContext(db);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };
    const viewer = { id: 2, username: 'auditor', role: 'viewer', activeDuty: 'operator' };

    const accounts = ctx.ledger.listAccounts(1);
    const cash = accounts.find((a) => a.type === 'asset');
    const revenue = accounts.find((a) => a.type === 'income');
    const expense = accounts.find((a) => a.type === 'expense');
    assert.ok(cash && revenue && expense);

    // 1. Permission failure is rejected with 403
    assert.throws(
      () =>
        ctx.accountingCommands.executeCommand(
          {
            commandType: 'journal.post_external',
            payload: {
              date: '2026-07-10',
              description: 'Unauthorised attempt',
              lines: [
                { accountId: expense.id, debit: '50.00', credit: '0.00' },
                { accountId: cash.id, debit: '0.00', credit: '50.00' },
              ],
            },
          },
          1,
          viewer
        ),
      (err) => err.status === 403
    );

    // 2. Arbitrary posting lines are rejected on ordinary business commands (invoice.issue)
    assert.throws(
      () =>
        ctx.accountingCommands.executeCommand(
          {
            commandType: 'invoice.issue',
            sourceSystem: 'pos-app',
            externalReference: 'POS-999',
            payload: {
              customerId: 1,
              invoiceNumber: 'INV-BAD',
              invoiceDate: '2026-07-10',
              dueDate: '2026-07-24',
              journalLines: [{ accountId: cash.id, debit: '10.00', credit: '0.00' }],
              lines: [{ description: 'Item', accountId: revenue.id, amount: '10.00' }],
            },
          },
          1,
          admin
        ),
      (err) => err.status === 400 && /arbitrary posting lines/i.test(err.message)
    );

    // 3. Invalid tax code is rejected cleanly and leaves zero partial postings
    const beforeEntries = ctx.ledger.listJournalEntries(1).length;
    assert.throws(
      () =>
        ctx.accountingCommands.executeCommand(
          {
            commandType: 'journal.post_external',
            sourceSystem: 'erp-sync',
            externalReference: 'TAX-FAIL-1',
            payload: {
              date: '2026-07-10',
              description: 'Bad tax code',
              taxCode: 'NONEXISTENT_TAX',
              lines: [
                { accountId: expense.id, debit: '25.00', credit: '0.00' },
                { accountId: cash.id, debit: '0.00', credit: '25.00' },
              ],
            },
          },
          1,
          admin
        ),
      (err) => err.status === 400 && /Unknown or inactive tax code/i.test(err.message)
    );
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeEntries);
    assert.equal(ctx.accountingCommands.listCommands(1).length, 0);

    // 4. Valid external journal command posts atomically with full traceability
    const posted = ctx.accountingCommands.executeCommand(
      {
        commandType: 'journal.post_external',
        sourceSystem: 'shopify-pos',
        externalReference: 'ORD-1001',
        payload: {
          date: '2026-07-15',
          description: 'Daily POS settlement',
          lines: [
            { accountId: cash.id, debit: '150.00', credit: '0.00' },
            { accountId: revenue.id, debit: '0.00', credit: '150.00' },
          ],
        },
      },
      1,
      admin
    );
    assert.equal(posted.status, 'posted');
    assert.equal(posted.sourceSystem, 'shopify-pos');
    assert.equal(posted.externalReference, 'ORD-1001');
    assert.ok(posted.journalEntryId > 0);

    // 5. Duplicate sourceSystem + externalReference is rejected with 409
    assert.throws(
      () =>
        ctx.accountingCommands.executeCommand(
          {
            commandType: 'journal.post_external',
            sourceSystem: 'shopify-pos',
            externalReference: 'ORD-1001',
            payload: {
              date: '2026-07-15',
              description: 'Duplicate POS settlement',
              lines: [
                { accountId: cash.id, debit: '150.00', credit: '0.00' },
                { accountId: revenue.id, debit: '0.00', credit: '150.00' },
              ],
            },
          },
          1,
          admin
        ),
      (err) => err.status === 409
    );

    // 6. Locked fiscal period rejects posting and rolls back completely
    ctx.ledger.setPeriodLock(1, { lockThroughDate: '2026-06-30' }, admin);
    const countBeforeLock = ctx.ledger.listJournalEntries(1).length;
    assert.throws(
      () =>
        ctx.accountingCommands.executeCommand(
          {
            commandType: 'journal.post_external',
            sourceSystem: 'shopify-pos',
            externalReference: 'ORD-OLD',
            payload: {
              date: '2026-06-15',
              description: 'Backdated into locked period',
              lines: [
                { accountId: cash.id, debit: '10.00', credit: '0.00' },
                { accountId: revenue.id, debit: '0.00', credit: '10.00' },
              ],
            },
          },
          1,
          admin
        ),
      (err) => err.status === 423 || /locked through/i.test(err.message)
    );
    assert.equal(ctx.ledger.listJournalEntries(1).length, countBeforeLock);

    // 7. Explicit reversal via journal.reverse creates a reversing entry without mutating history
    const reversed = ctx.accountingCommands.executeCommand(
      {
        commandType: 'journal.reverse',
        sourceSystem: 'shopify-pos',
        externalReference: 'ORD-1001-REV',
        payload: { entryId: posted.journalEntryId, reason: 'Customer full refund' },
      },
      1,
      admin
    );
    assert.equal(reversed.status, 'posted');
    assert.ok(reversed.journalEntryId > 0);
  } finally {
    db.close();
  }
});

test('#18: HTTP POST /api/v1/accounting/commands supports contracts discovery and idempotent replay', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    const contractsRes = await fetch(`${baseUrl}/api/v1/accounting/commands/contracts`, {
      headers: { Cookie: cookie },
    });
    assert.equal(contractsRes.status, 200);
    const { contracts } = await contractsRes.json();
    assert.ok(contracts.some((c) => c.commandType === 'invoice.issue' && c.allowsArbitraryPostingLines === false));

    const accountsRes = await fetch(`${baseUrl}/api/v1/accounts`, { headers: { Cookie: cookie } });
    const { accounts } = await accountsRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const revenue = accounts.find((a) => a.type === 'income');

    const body = JSON.stringify({
      commandType: 'journal.post_external',
      sourceSystem: 'pos-http',
      externalReference: 'HTTP-001',
      payload: {
        date: '2026-07-20',
        description: 'HTTP command posting',
        lines: [
          { accountId: cash.id, debit: '42.00', credit: '0.00' },
          { accountId: revenue.id, debit: '0.00', credit: '42.00' },
        ],
      },
    });

    const r1 = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': 'cmd-idem-001',
        Cookie: cookie,
      },
      body,
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();

    const r2 = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': 'cmd-idem-001',
        Cookie: cookie,
      },
      body,
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.headers.get('idempotent-replayed'), 'true');
    const b2 = await r2.json();
    assert.deepEqual(b2, b1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
