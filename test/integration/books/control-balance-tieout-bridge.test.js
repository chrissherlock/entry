import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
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
