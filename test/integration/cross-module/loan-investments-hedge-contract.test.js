import test from 'node:test';
import assert from 'node:assert/strict';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';
import { openLoanDatabase } from '../../../apps/loans/db.js';
import { createCorporateLoanService } from '../../../apps/loans/corporate-debt-service.js';
import {
  linkTrancheToHedge,
  listHedgeLinks,
  refreshHedgeInstrumentLink,
  unlinkHedgeLink,
  getFixedVsFloatingExposure,
  reconcileHedgeInstrumentLinks,
} from '../../../apps/loans/hedge-and-collateral.js';
import { fetchInvestmentsInstrument } from '../../../apps/loans/investments-api-client.js';
import { CROSS_MODULE_ENVELOPE_HEADER } from '../../../packages/shared-config/index.js';

function activeSnapshot(overrides = {}) {
  return {
    id: 7,
    bookId: 'default',
    ticker: 'AUD-IRS-2029',
    name: 'AUD Interest Rate Swap 2029',
    instrumentType: 'INTEREST_RATE_SWAP',
    lifecycleStatus: 'ACTIVE',
    version: 1,
    effectiveFrom: '2025-01-01',
    effectiveTo: '2030-12-31',
    ...overrides,
  };
}

test('#1124 AC-02/AC-03: Investments instrument lifecycle and signed read client enforce authority', async () => {
  const db = openInvestmentsDatabase(':memory:');
  try {
    const service = createInvestmentsService(db);
    const created = service.createSecurity({
      bookId: 'default',
      ticker: 'AUD-IRS-2029',
      name: 'AUD Interest Rate Swap 2029',
      instrumentType: 'INTEREST_RATE_SWAP',
      lifecycleStatus: 'ACTIVE',
      effectiveFrom: '2025-01-01',
      effectiveTo: '2030-12-31',
    });
    assert.equal(created.instrumentType, 'INTEREST_RATE_SWAP');
    assert.equal(created.lifecycleStatus, 'ACTIVE');
    assert.equal(created.version, 1);
    const retired = service.updateSecurityLifecycle(created.id, { lifecycleStatus: 'RETIRED' });
    assert.equal(retired.lifecycleStatus, 'RETIRED');
    assert.equal(retired.version, 2);
    assert.throws(() => service.createSecurity({ ticker: 'BAD', instrumentType: 'NOT_A_SWAP' }), (err) => err.code === 'INVESTMENT_INSTRUMENT_TYPE_INVALID');
  } finally {
    db.close();
  }

  const captured = [];
  const fetchImpl = async (url, options) => {
    captured.push({ url, headers: options.headers });
    return { ok: true, status: 200, async json() { return { instrument: activeSnapshot() }; } };
  };
  const instrument = await fetchInvestmentsInstrument({
    req: { socket: { localPort: 45679 }, headers: { cookie: 'session=test' } },
    instrumentId: 7,
    bookId: 'default',
    entityId: 'default',
    ledgerId: 1,
    moduleGuid: '11111111-2222-4333-8444-555555555555',
    fetchImpl,
  });
  assert.equal(instrument.id, 7);
  assert.match(captured[0].url, /\/investments\/api\/v1\/securities\/7\?/);
  assert.match(String(captured[0].headers[CROSS_MODULE_ENVELOPE_HEADER]), /^v2\./);
  assert.equal(captured[0].headers['X-Entry-Module-Key'], 'entry.loans');
  assert.equal(captured[0].headers['X-Entity-Id'], 'default');
});

test('#1124 AC-03/AC-04: Loan validates authoritative instruments, persists lineage, handles replay, replacement, unlink and reconciliation', () => {
  const loanDb = openLoanDatabase(':memory:');
  try {
    const corp = createCorporateLoanService(loanDb);
    const fac = corp.createMasterFacility({ facilityCode: 'HEDGE1124', name: 'Hedge Facility', facilityType: 'TERM', totalCommitmentCents: 100_000_000, expiryDate: '2030-12-31' });
    const draw = corp.drawTranche(fac.id, { trancheCode: 'HEDGE-T1', drawdownDate: '2026-07-01', principalCents: 50_000_000, annualRateBps: 600, termMonths: 36 });
    const trancheId = draw.tranche.id;
    const snapshot = activeSnapshot();

    assert.throws(() => linkTrancheToHedge(loanDb, trancheId, { notionalCents: 10_000_000, fixedSwapRateBps: 610 }), (err) => err.code === 'INVESTMENTS_INSTRUMENT_SNAPSHOT_REQUIRED');
    assert.throws(() => linkTrancheToHedge(loanDb, trancheId, { investmentsInstrumentId: 7, instrumentSnapshot: activeSnapshot({ instrumentType: 'EQUITY' }), notionalCents: 10_000_000, fixedSwapRateBps: 610 }), (err) => err.code === 'INVESTMENTS_INSTRUMENT_TYPE_INELIGIBLE');
    assert.throws(() => linkTrancheToHedge(loanDb, trancheId, { investmentsInstrumentId: 7, instrumentSnapshot: activeSnapshot({ lifecycleStatus: 'RETIRED' }), notionalCents: 10_000_000, fixedSwapRateBps: 610 }), (err) => err.code === 'INVESTMENTS_INSTRUMENT_NOT_ACTIVE');
    assert.throws(() => linkTrancheToHedge(loanDb, trancheId, { investmentsInstrumentId: 7, instrumentSnapshot: activeSnapshot({ bookId: 'other' }), bookId: 'default', notionalCents: 10_000_000, fixedSwapRateBps: 610 }), (err) => err.code === 'INVESTMENTS_INSTRUMENT_SCOPE_FORBIDDEN');

    const first = linkTrancheToHedge(loanDb, trancheId, {
      investmentsInstrumentId: 7,
      instrumentSnapshot: snapshot,
      notionalCents: 40_000_000,
      fixedSwapRateBps: 610,
      operationKey: 'hedge-op-1',
      actor: 'maker',
      correlationId: 'corr-1',
    });
    assert.equal(first.investmentsInstrumentId, 7);
    assert.equal(first.instrumentVersion, 1);
    assert.equal(first.instrumentLifecycleStatus, 'ACTIVE');
    assert.equal(first.instrumentSnapshot.ticker, 'AUD-IRS-2029');
    assert.ok(first.instrumentRetrievedAt);
    const replay = linkTrancheToHedge(loanDb, trancheId, {
      investmentsInstrumentId: 7,
      instrumentSnapshot: snapshot,
      notionalCents: 40_000_000,
      fixedSwapRateBps: 610,
      operationKey: 'hedge-op-1',
    });
    assert.equal(replay.id, first.id);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(listHedgeLinks(loanDb, trancheId).length, 1);
    assert.throws(() => linkTrancheToHedge(loanDb, trancheId, {
      investmentsInstrumentId: 7,
      instrumentSnapshot: snapshot,
      notionalCents: 41_000_000,
      fixedSwapRateBps: 610,
      operationKey: 'hedge-op-1',
    }), (err) => err.code === 'HEDGE_LINK_IDEMPOTENCY_CONFLICT');

    const refreshed = refreshHedgeInstrumentLink(loanDb, first.id, activeSnapshot({ version: 2, fixedRateBps: 615 }), { asOfDate: '2026-07-01' });
    assert.equal(refreshed.instrumentVersion, 2);
    const okRecon = reconcileHedgeInstrumentLinks(loanDb, { asOfDate: '2026-07-01', currentInstruments: new Map([[7, activeSnapshot({ version: 2 })]]) });
    assert.equal(okRecon.activeValid, 1);
    const staleRecon = reconcileHedgeInstrumentLinks(loanDb, { asOfDate: '2026-07-01', currentInstruments: new Map([[7, activeSnapshot({ version: 3 })]]) });
    assert.equal(staleRecon.issues[0].outcome, 'VERSION_CHANGED');
    const retiredRecon = reconcileHedgeInstrumentLinks(loanDb, { asOfDate: '2026-07-01', currentInstruments: new Map([[7, activeSnapshot({ version: 2, lifecycleStatus: 'RETIRED' })]]) });
    assert.equal(retiredRecon.issues[0].outcome, 'INSTRUMENT_NOT_ACTIVE');
    const missingRecon = reconcileHedgeInstrumentLinks(loanDb, { asOfDate: '2026-07-01', currentInstruments: new Map([[7, null]]) });
    assert.equal(missingRecon.issues[0].outcome, 'INSTRUMENT_MISSING');
    assert.ok(getFixedVsFloatingExposure(loanDb, { asOfDate: '2026-07-01' }).floatingHedgedCents > 0);

    const replacement = linkTrancheToHedge(loanDb, trancheId, {
      investmentsInstrumentId: 8,
      instrumentSnapshot: activeSnapshot({ id: 8, ticker: 'AUD-IRS-2030', version: 1 }),
      notionalCents: 35_000_000,
      fixedSwapRateBps: 620,
      replacesHedgeId: first.id,
      operationKey: 'hedge-op-2',
    });
    const links = listHedgeLinks(loanDb, trancheId);
    assert.equal(links.find((l) => l.id === first.id).linkStatus, 'REPLACED');
    assert.equal(links.find((l) => l.id === first.id).replacementHedgeId, replacement.id);
    const unlinked = unlinkHedgeLink(loanDb, replacement.id);
    assert.equal(unlinked.linkStatus, 'UNLINKED');
    assert.equal(getFixedVsFloatingExposure(loanDb, { asOfDate: '2026-07-01' }).floatingHedgedCents, 0);
  } finally {
    loanDb.close();
  }
});
