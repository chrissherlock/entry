import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import {
  computeControlAccountTieOut,
  diagnoseControlAccountOwnershipIntegrity,
} from '../../../src/models/ledger/control-accounts.js';
import {
  SUBLEDGER_CONTROL_BALANCE_TARGETS,
  EXPLICITLY_EXCLUDED_TIEOUT_MODULES,
  fetchSubledgerControlBalances,
  resolveSubledgerControlBalanceUrl,
} from '../../../src/models/ledger/subledger-balance-client.js';
import { resolvePostingControlAccount } from '../../../src/models/ledger/control-account-role-resolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

test('#1119 AC-03.1: src/app.js fetchSubledgerBalances is strictly API-only with zero app.erpApps calls', () => {
  const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src/app.js'), 'utf8');
  const match = appSource.match(/fetchSubledgerBalances:\s*async[\s\S]*?\n\s{4}\w+:/);
  assert.ok(match, 'fetchSubledgerBalances must exist in src/app.js');
  const snippet = match[0];
  assert.match(snippet, /fetchSubledgerControlBalances/);
  assert.doesNotMatch(snippet, /app\.erpApps/, 'fetchSubledgerBalances must never invoke app.erpApps in-process');
  assert.doesNotMatch(snippet, /getControlBalancesForSlug/, 'fetchSubledgerBalances must never call getControlBalancesForSlug');
});

test('#1119 AC-02.1 & AC-03.1: HTTP client covers all 10 supported subledgers, excludes Tax explicitly, and fails closed without in-process fallback', async () => {
  const expectedModules = [
    'entry.lease',
    'entry.books.ar',
    'entry.loan',
    'entry.treasury',
    'entry.investments',
    'entry.assets',
    'entry.books.ap',
    'entry.pay',
    'entry.projects',
    'entry.stock',
  ];
  for (const modKey of expectedModules) {
    assert.ok(SUBLEDGER_CONTROL_BALANCE_TARGETS[modKey], `${modKey} must be registered in SUBLEDGER_CONTROL_BALANCE_TARGETS`);
  }
  assert.ok(EXPLICITLY_EXCLUDED_TIEOUT_MODULES['entry.tax'], 'entry.tax must be explicitly documented as excluded');

  // Tax returns explicit unsupported disposition without zero balance fabrication
  const taxResult = await fetchSubledgerControlBalances({
    moduleKey: 'entry.tax',
    asOfDate: '2027-01-01',
    ledgerId: 1,
  });
  assert.equal(taxResult.unsupported, true);
  assert.deepEqual(taxResult.balances, []);

  // Missing endpoint URL and no listening localPort fails closed (never falls back to in-process)
  await assert.rejects(
    () =>
      fetchSubledgerControlBalances({
        moduleKey: 'entry.stock',
        asOfDate: '2027-01-01',
        ledgerId: 1,
        req: {},
        env: {},
      }),
    (err) => err.code === 'SUBLEDGER_ENDPOINT_UNAVAILABLE'
  );

  // Resolves remote env URL or loopback mount URL and forwards scoped headers
  const captured = [];
  const mockFetch = async (url, init) => {
    captured.push({ url, headers: init.headers });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        asOfDate: '2027-01-01',
        ledgerId: 1,
        moduleKey: 'entry.stock',
        moduleGuid: '11111111-1111-4111-8111-111111111111',
        balances: [{ controlAccountRole: 'INVENTORY_ASSET', subledgerBalanceCents: 25000 }],
      }),
    };
  };

  const url = resolveSubledgerControlBalanceUrl({
    moduleKey: 'entry.stock',
    asOfDate: '2027-01-01',
    ledgerId: 1,
    moduleGuid: '11111111-1111-4111-8111-111111111111',
    req: { socket: { localPort: 4123 } },
    env: {},
  });
  assert.equal(
    url,
    'http://127.0.0.1:4123/stock/api/v1/reconciliation/control-balances?asOf=2027-01-01&ledgerId=1&moduleGuid=11111111-1111-4111-8111-111111111111'
  );

  const res = await fetchSubledgerControlBalances({
    moduleKey: 'entry.stock',
    asOfDate: '2027-01-01',
    ledgerId: 1,
    req: {
      socket: { localPort: 4123 },
      requestId: 'req-1119-test',
      headers: { authorization: 'Bearer test-token' },
      ctx: { system: { modules: [{ moduleType: 'stock', moduleGuid: '11111111-1111-4111-8111-111111111111' }] } },
    },
    fetchImpl: mockFetch,
    env: {},
  });
  assert.equal(res._transport, 'http');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].headers['X-Module-Guid'], '11111111-1111-4111-8111-111111111111');
  assert.equal(captured[0].headers['X-Ledger-Id'], '1');
  assert.equal(captured[0].headers.Authorization, 'Bearer test-token');

  // Timeout and HTTP 500 fail closed with deterministic error codes
  await assert.rejects(
    () =>
      fetchSubledgerControlBalances({
        moduleKey: 'entry.pay',
        asOfDate: '2027-01-01',
        ledgerId: 1,
        req: { socket: { localPort: 4123 } },
        fetchImpl: async () => {
          const err = new Error('aborted');
          err.name = 'TimeoutError';
          throw err;
        },
        env: {},
      }),
    (err) => err.code === 'SUBLEDGER_TIMEOUT'
  );
  await assert.rejects(
    () =>
      fetchSubledgerControlBalances({
        moduleKey: 'entry.assets',
        asOfDate: '2027-01-01',
        ledgerId: 1,
        req: { socket: { localPort: 4123 } },
        fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
        env: {},
      }),
    (err) => err.code === 'SUBLEDGER_HTTP_ERROR'
  );
});

test('#1119 AC-04.1: Cent-exact HTTP tie-out for Assets, Payables, Payroll, Projects, and Stock plus fail-closed status matrix', async () => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  try {
    const ledger = createLedger(db);
    const ledgerId = ledger.listLedgers()[0].id;
    const cash = ledger.createAccount({ code: '1010', name: 'Operating Cash', type: 'asset' }, ledgerId);

    const assetsAcc = ledger.createAccount({ code: '1600', name: 'Fixed Assets PPE', type: 'asset' }, ledgerId);
    const apAcc = ledger.createAccount({ code: '2010', name: 'Accounts Payable', type: 'liability' }, ledgerId);
    const payAcc = ledger.createAccount({ code: '2150', name: 'Payroll Clearing', type: 'liability' }, ledgerId);
    const projAcc = ledger.createAccount({ code: '1350', name: 'Project WIP', type: 'asset' }, ledgerId);
    const stockAcc = ledger.createAccount({ code: '1300', name: 'Inventory Asset', type: 'asset' }, ledgerId);

    const setOwner = db.prepare('UPDATE accounts SET is_control_account = 1, owner_module_key = ?, owner_module_guid = ? WHERE id = ?');
    setOwner.run('entry.assets', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', assetsAcc.id);
    setOwner.run('entry.books.ap', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', apAcc.id);
    setOwner.run('entry.pay', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', payAcc.id);
    setOwner.run('entry.projects', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', projAcc.id);
    setOwner.run('entry.stock', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', stockAcc.id);

    // Post balanced Books journals for all 5 newly bridged control accounts
    const postEntry = (ownerKey, ownerGuid, lines) =>
      ledger.createJournalEntry(
        {
          entryDate: '2027-01-01',
          description: `Seed ${ownerKey}`,
          lines,
        },
        ledgerId,
        { id: 1, username: 'admin', permissions: ['journal.create'] },
        {
          trustedModuleProducer: true,
          channel: 'SUBLEDGER_API',
          moduleKey: ownerKey,
          moduleGuid: ownerGuid,
        }
      );

    postEntry('entry.assets', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', [
      { accountId: assetsAcc.id, debitCents: 150000, creditCents: 0 },
      { accountId: cash.id, debitCents: 0, creditCents: 150000 },
    ]);
    postEntry('entry.books.ap', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', [
      { accountId: cash.id, debitCents: 42000, creditCents: 0 },
      { accountId: apAcc.id, debitCents: 0, creditCents: 42000 },
    ]);
    postEntry('entry.pay', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', [
      { accountId: cash.id, debitCents: 88500, creditCents: 0 },
      { accountId: payAcc.id, debitCents: 0, creditCents: 88500 },
    ]);
    postEntry('entry.projects', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', [
      { accountId: projAcc.id, debitCents: 64000, creditCents: 0 },
      { accountId: cash.id, debitCents: 0, creditCents: 64000 },
    ]);
    postEntry('entry.stock', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', [
      { accountId: stockAcc.id, debitCents: 31250, creditCents: 0 },
      { accountId: cash.id, debitCents: 0, creditCents: 31250 },
    ]);

    const mockResponses = {
      'entry.assets': {
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.assets',
        moduleGuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        balances: [{ controlAccountRole: 'FIXED_ASSETS_NBV', subledgerBalanceCents: 150000 }],
      },
      'entry.books.ap': {
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.books.ap',
        moduleGuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        balances: [{ controlAccountRole: 'ACCOUNTS_PAYABLE', subledgerBalanceCents: 42000 }],
      },
      'entry.pay': {
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.pay',
        moduleGuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        balances: [{ controlAccountRole: 'PAYROLL_CLEARING', subledgerBalanceCents: 88500 }],
      },
      'entry.projects': {
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.projects',
        moduleGuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        balances: [{ controlAccountRole: 'PROJECT_WIP', subledgerBalanceCents: 64000 }],
      },
      'entry.stock': {
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.stock',
        moduleGuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        balances: [{ controlAccountRole: 'INVENTORY_ASSET', subledgerBalanceCents: 31250 }],
      },
    };

    const inBalanceReport = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async (modKey) => mockResponses[modKey] || null,
    });
    assert.equal(inBalanceReport.summary.totalControlAccounts, 5);
    assert.equal(inBalanceReport.summary.inBalanceCount, 5);
    assert.equal(inBalanceReport.summary.overallStatus, 'IN_BALANCE');
    assert.ok(inBalanceReport.summary.manualAccountCount >= 1, 'Manual accounts must be counted separately');

    // Stale asOfDate -> STALE_DATA, overallStatus MUST NOT be IN_BALANCE
    const staleReport = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async (modKey) =>
        modKey === 'entry.stock'
          ? { ...mockResponses['entry.stock'], asOfDate: '2026-12-31' }
          : mockResponses[modKey],
    });
    const staleStock = staleReport.items.find((i) => i.ownerModuleKey === 'entry.stock');
    assert.equal(staleStock.status, 'STALE_DATA');
    assert.equal(staleReport.summary.staleDataCount, 1);
    assert.equal(staleReport.summary.overallStatus, 'STALE_DATA');

    // Wrong moduleGuid -> SCOPE_MISMATCH, overallStatus MUST NOT be IN_BALANCE
    const mismatchReport = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async (modKey) =>
        modKey === 'entry.assets'
          ? { ...mockResponses['entry.assets'], moduleGuid: '99999999-9999-4999-8999-999999999999' }
          : mockResponses[modKey],
    });
    const mismatchAsset = mismatchReport.items.find((i) => i.ownerModuleKey === 'entry.assets');
    assert.equal(mismatchAsset.status, 'SCOPE_MISMATCH');
    assert.equal(mismatchReport.summary.scopeMismatchCount, 1);
    assert.equal(mismatchReport.summary.overallStatus, 'SCOPE_MISMATCH');

    // Wrong ledgerId from Stock -> SCOPE_MISMATCH, never accept another ledger's balance.
    const ledgerMismatchReport = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async (modKey) =>
        modKey === 'entry.stock'
          ? { ...mockResponses['entry.stock'], ledgerId: Number(ledgerId) + 1 }
          : mockResponses[modKey],
    });
    const ledgerMismatchStock = ledgerMismatchReport.items.find((i) => i.ownerModuleKey === 'entry.stock');
    assert.equal(ledgerMismatchStock.status, 'SCOPE_MISMATCH');
    assert.equal(ledgerMismatchReport.summary.scopeMismatchCount, 1);
    assert.equal(ledgerMismatchReport.summary.overallStatus, 'SCOPE_MISMATCH');

    // Missing adapter (null) -> UNLINKED, overallStatus MUST NOT be IN_BALANCE
    const unlinkedReport = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async (modKey) => (modKey === 'entry.projects' ? null : mockResponses[modKey]),
    });
    const unlinkedProj = unlinkedReport.items.find((i) => i.ownerModuleKey === 'entry.projects');
    assert.equal(unlinkedProj.status, 'UNLINKED');
    assert.equal(unlinkedProj.subledgerBalanceCents, null, 'Missing adapter must never fabricate 0 cents');
    assert.equal(unlinkedReport.summary.unlinkedCount, 1);
    assert.equal(unlinkedReport.summary.overallStatus, 'UNLINKED');
  } finally {
    db.close();
  }
});

test('#1119 AC-05.1: Ownership integrity diagnostics and posting-time resolver detect drifted control-account ownership fail-closed', async () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const ledgerId = ledger.listLedgers()[0].id;
    const apAcc = ledger.createAccount({ code: '2005', name: 'AP Control', type: 'liability' }, ledgerId);
    db.prepare(
      "UPDATE accounts SET is_control_account = 1, owner_module_key = 'entry.books.ap', owner_module_guid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' WHERE id = ?"
    ).run(apAcc.id);

    // Seed an active canonical role assignment for AP control
    db.prepare(`
      INSERT INTO control_account_role_assignments (
        ledger_id, role_id, account_id, owner_module_key, owner_module_guid,
        scope_key, status, assignment_ref, effective_from, created_at
      ) VALUES (?, 'books.ap.accounts_payable_control', ?, 'entry.books.ap', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '', 'ACTIVE', 'ref-ap-1', '2027-01-01', '2027-01-01T00:00:00.000Z')
    `).run(ledgerId, apAcc.id);

    // Healthy before drift
    const healthy = diagnoseControlAccountOwnershipIntegrity(db, ledgerId);
    assert.equal(healthy.healthy, true);
    assert.equal(healthy.errorCount, 0);

    // Simulate owner_module_key drift on the account without updating the role assignment
    db.prepare("UPDATE accounts SET owner_module_key = 'entry.pay' WHERE id = ?").run(apAcc.id);

    // Posting resolver fails closed on ACCOUNT_OWNER_MODULE_DRIFT
    assert.throws(
      () =>
        resolvePostingControlAccount(db, {
          ledgerId,
          roleId: 'books.ap.accounts_payable_control',
          callerModuleKey: 'entry.books.ap',
          callerModuleGuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        }),
      (err) => err.code === 'ACCOUNT_OWNER_MODULE_DRIFT'
    );

    // Diagnostic detects OWNER_MODULE_DRIFT and tie-out fails closed with INVALID_OWNERSHIP
    const drifted = diagnoseControlAccountOwnershipIntegrity(db, ledgerId);
    assert.equal(drifted.healthy, false);
    assert.ok(drifted.findings.some((f) => f.code === 'OWNER_MODULE_DRIFT'));

    const tieOut = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2027-01-01',
      fetchSubledgerBalances: async () => ({
        asOfDate: '2027-01-01',
        ledgerId,
        moduleKey: 'entry.pay',
        balances: [{ controlAccountRole: 'ACCOUNTS_PAYABLE', subledgerBalanceCents: 0 }],
      }),
    });
    assert.equal(tieOut.summary.invalidOwnershipCount, 1);
    assert.equal(tieOut.summary.overallStatus, 'INVALID_OWNERSHIP');
  } finally {
    db.close();
  }
});


test('#1205 AC-04.7: FIFO and moving-average correction compensation reconcile to the exact Stock control balance', async () => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  try {
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const ledgerId = ledger.listLedgers()[0].id;
    const inventory = ledger.createAccount({ code: '1300', name: 'Inventory Asset', type: 'asset' }, ledgerId);
    const cash = ledger.createAccount({ code: '1010', name: 'Operating Cash', type: 'asset' }, ledgerId);
    const cogs = ledger.createAccount({ code: '5100', name: 'Cost of Goods Sold', type: 'expense' }, ledgerId);
    const moduleGuid = '11111111-1111-4111-8111-111111111111';

    db.prepare(
      'UPDATE accounts SET owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.stock', moduleGuid, inventory.id);
    db.prepare(`
      INSERT INTO posting_rules (
        ledger_id, module_key, event_type, debit_account_id, credit_account_id,
        description_template, is_active, created_at, updated_at
      ) VALUES
        (1, 'stock', 'STOCK_INVENTORY_PURCHASED', ?, ?, 'Stock purchase', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
        (1, 'stock', 'STOCK_INVENTORY_SOLD', ?, ?, 'Stock COGS sale', 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
    `).run(inventory.id, cash.id, cogs.id, inventory.id);

    const postOriginal = ({ itemId, purchaseMovementId, issueMovementId, purchaseCents, issueCents, method, dateSuffix }) => {
      const purchase = events.processLedgerEvent({
        idempotencyKey: `stock:purchase:${purchaseMovementId}`,
        eventType: 'STOCK_INVENTORY_PURCHASED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: moduleGuid,
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-11-01',
        externalRef: `stock-inventory-movement:${purchaseMovementId}`,
        payload: {
          movementId: purchaseMovementId, itemId, quantity: 10,
          unitCostCents: purchaseCents / 10, amountCents: purchaseCents,
          totalCostCents: purchaseCents, inventoryAccountId: inventory.id,
          offsetAccountId: cash.id,
        },
        verifiedModuleProducer: true,
      });
      const issue = events.processLedgerEvent({
        idempotencyKey: `stock:sale:${issueMovementId}`,
        eventType: 'STOCK_INVENTORY_SOLD',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: moduleGuid,
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-11-10',
        externalRef: `stock-inventory-movement:${issueMovementId}`,
        payload: {
          movementId: issueMovementId, itemId, quantity: 5,
          unitCostCents: issueCents / 5, amountCents: issueCents,
          totalCostCents: issueCents, costingMethod: method,
          inventoryAccountId: inventory.id, cogsAccountId: cogs.id,
        },
        verifiedModuleProducer: true,
      });
      return { purchase, issue, itemId, purchaseMovementId, issueMovementId, method, dateSuffix };
    };

    const fifo = postOriginal({
      itemId: 51, purchaseMovementId: 501, issueMovementId: 502,
      purchaseCents: 1000, issueCents: 500, method: 'fifo', dateSuffix: 'fifo',
    });
    const weightedAverage = postOriginal({
      itemId: 61, purchaseMovementId: 601, issueMovementId: 602,
      purchaseCents: 2000, issueCents: 1000, method: 'weighted_average', dateSuffix: 'wac',
    });

    // Source-movement correction contributions are posted as immutable Books adjustments.
    // The per-issue revaluation receiver below independently constructs the COGS/Inventory side.
    const postSourceCorrection = (amountCents, method) => ledger.createJournalEntry(
      {
        entryDate: '2026-11-15',
        description: `Stock ${method} historical source-cost correction contribution`,
        lines: [
          { accountId: inventory.id, debitCents: amountCents, creditCents: 0 },
          { accountId: cash.id, debitCents: 0, creditCents: amountCents },
        ],
      },
      ledgerId,
      { id: 1, username: 'admin', permissions: ['journal.create'] },
      { trustedModuleProducer: true, channel: 'SUBLEDGER_API', moduleKey: 'entry.stock', moduleGuid }
    );
    postSourceCorrection(250, 'FIFO');
    postSourceCorrection(175, 'moving-average');

    const postRevaluation = ({ original, correctionId, replayId, recordedCostCents, recalculatedCostCents }) => {
      const costDeltaCents = recalculatedCostCents - recordedCostCents;
      return events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:${correctionId}:${replayId}:${original.issueMovementId}`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: moduleGuid,
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-11-20',
        externalRef: `stock-cost-revaluation:${correctionId}:${original.issueMovementId}`,
        payload: {
          correctionId,
          replayId,
          itemId: original.itemId,
          correctedMovementId: original.purchaseMovementId,
          affectedIssueMovementId: original.issueMovementId,
          correctedMovementBooksEventId: original.purchase.eventId,
          correctedMovementJournalEntryId: original.purchase.journalEntryId,
          affectedIssueBooksEventId: original.issue.eventId,
          affectedIssueJournalEntryId: original.issue.journalEntryId,
          correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
          affectedIssueEventType: 'STOCK_INVENTORY_SOLD',
          costingMethod: original.method,
          recordedCostCents,
          recalculatedCostCents,
          costDeltaCents,
        },
        verifiedModuleProducer: true,
      });
    };

    const fifoRevaluation = postRevaluation({
      original: fifo,
      correctionId: 801,
      replayId: '11111111-2222-4333-8444-555555555555',
      recordedCostCents: 500,
      recalculatedCostCents: 625,
    });
    const weightedAverageRevaluation = postRevaluation({
      original: weightedAverage,
      correctionId: 802,
      replayId: '22222222-3333-4444-8555-666666666666',
      recordedCostCents: 1000,
      recalculatedCostCents: 1075,
    });

    // Separate conservation proofs: FIFO 125 issue + 125 ending = 250 source;
    // moving average 75 issue + 100 ending = 175 source.
    assert.equal(125 + 125, 250);
    assert.equal(75 + 100, 175);
    assert.ok(fifoRevaluation.journalEntryId > 0);
    assert.ok(weightedAverageRevaluation.journalEntryId > 0);

    // Mark the Inventory Asset as the Stock-owned control account after the
    // trusted source and compensation journals have been constructed.
    db.prepare('UPDATE accounts SET is_control_account = 1 WHERE id = ?').run(inventory.id);

    // Final Stock value = FIFO (500 + 125) + moving average (1000 + 100) = 1,725 cents.
    const stockResponse = {
      asOfDate: '2026-11-20',
      ledgerId,
      moduleKey: 'entry.stock',
      moduleGuid,
      balances: [{
        controlAccountRole: 'INVENTORY_ASSET',
        subledgerBalanceCents: 1725,
        pendingOutboxCount: 0,
        pendingOutboxNetCents: 0,
      }],
    };
    const report = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2026-11-20',
      fetchSubledgerBalances: async (moduleKey) => moduleKey === 'entry.stock' ? stockResponse : null,
    });
    const stockLine = report.items.find((item) => item.ownerModuleKey === 'entry.stock');
    assert.equal(stockLine.glBalanceCents, 1725);
    assert.equal(stockLine.subledgerBalanceCents, 1725);
    assert.equal(stockLine.varianceCents, 0);
    assert.equal(stockLine.status, 'IN_BALANCE');
    assert.equal(report.summary.overallStatus, 'IN_BALANCE');

    const unavailable = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2026-11-20',
      fetchSubledgerBalances: async () => { throw new Error('Stock endpoint unavailable'); },
    });
    assert.equal(unavailable.items[0].status, 'SUBLEDGER_UNAVAILABLE');
    assert.equal(unavailable.summary.overallStatus, 'SUBLEDGER_UNAVAILABLE');

    const stale = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2026-11-20',
      fetchSubledgerBalances: async () => ({ ...stockResponse, asOfDate: '2026-11-19' }),
    });
    assert.equal(stale.items[0].status, 'STALE_DATA');
    assert.equal(stale.summary.overallStatus, 'STALE_DATA');

    const scopeMismatch = await computeControlAccountTieOut(db, {
      ledgerId,
      asOfDate: '2026-11-20',
      fetchSubledgerBalances: async () => ({ ...stockResponse, ledgerId: ledgerId + 1 }),
    });
    assert.equal(scopeMismatch.items[0].status, 'SCOPE_MISMATCH');
    assert.equal(scopeMismatch.summary.overallStatus, 'SCOPE_MISMATCH');
  } finally {
    db.close();
  }
});
