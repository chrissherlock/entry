import { withTransaction } from '../../packages/shared-runtime/index.js';
import { LedgerError } from '../../src/models/ledger/ledger.js';
import { normalizeIsoDate } from './novated-lease-engine.js';

function positiveAccountId(value, field, required = false) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new LedgerError(field + ' must be explicitly selected before posting.', 400);
    return null;
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new LedgerError(field + ' must be a positive account ID.', 400);
  return id;
}

export function createNovatedOpeningService(db, {
  rbac,
  enqueueOutbox,
  getPackagingProfileOrThrow,
  getProfileContract,
  assertProfileScope,
}) {
  function resolveLatestOutboxEvent(eventId) {
    if (!eventId) return null;
    let event = db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(Number(eventId)) || null;
    const visited = new Set();
    while (event?.superseded_by_event_id) {
      if (visited.has(Number(event.id))) {
        throw new LedgerError('Novated opening outbox correction chain contains a cycle.', 500, 'NOVATED_OPENING_OUTBOX_CHAIN_INVALID');
      }
      visited.add(Number(event.id));
      event = db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(Number(event.superseded_by_event_id)) || null;
    }
    return event;
  }

  function readState(profile) {
    const opening = resolveLatestOutboxEvent(profile.opening_outbox_event_id);
    const reversal = resolveLatestOutboxEvent(profile.opening_reversal_outbox_event_id);
    if ((profile.opening_outbox_event_id && !opening) || (profile.opening_reversal_outbox_event_id && !reversal)) {
      throw new LedgerError('Novated opening state references a missing outbox event; refusing to create another posting.', 500, 'NOVATED_OPENING_OUTBOX_REFERENCE_MISSING');
    }
    let status = 'not_posted';
    if (opening) {
      if (reversal) {
        status = reversal.status === 'posted' ? 'reversed'
          : reversal.status === 'dead_letter' ? 'reversal_dead_letter' : 'reversal_pending';
      } else {
        status = opening.status === 'posted' ? 'posted'
          : opening.status === 'dead_letter' ? 'dead_letter' : 'pending';
      }
    }
    return {
      status,
      openingVersion: Number(profile.opening_balance_version || 0),
      openingOutboxEventId: opening ? Number(opening.id) : null,
      openingLedgerEventId: opening?.ledger_event_id ? Number(opening.ledger_event_id) : null,
      openingJournalEntryId: opening?.journal_entry_id ? Number(opening.journal_entry_id) : null,
      openingOutboxStatus: opening?.status || null,
      reversalOutboxEventId: reversal ? Number(reversal.id) : null,
      reversalLedgerEventId: reversal?.ledger_event_id ? Number(reversal.ledger_event_id) : null,
      reversalJournalEntryId: reversal?.journal_entry_id ? Number(reversal.journal_entry_id) : null,
      reversalOutboxStatus: reversal?.status || null,
      reversalReason: profile.opening_reversal_reason || '',
    };
  }

  function assertAuthorized(profile, context = {}, action = 'NOVATED_OPENING_POST') {
    const contract = getProfileContract(profile.id);
    return rbac.assertAuthorized({
      userId: context.userId || 'system',
      bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract,
      action,
    });
  }

  function postOpeningBalance(profileId, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    assertAuthorized(profile, context);
    const state = readState(profile);
    if (state.status !== 'not_posted' && state.status !== 'reversed') {
      throw new LedgerError(
        'This packaging profile already has an opening posting in progress or on the Books ledger. Resolve or reverse that posting before creating another version.',
        409,
        'NOVATED_OPENING_ALREADY_IN_PROGRESS',
        state
      );
    }

    const deeds = db.prepare(
      "SELECT id, opening_residual_savings_cents, residual_asset_account_id, midterm_as_of_date " +
      "FROM novated_deeds WHERE profile_id = ? AND status = 'ACTIVE' ORDER BY id"
    ).all(profile.id);
    const openingPoolCents = Number(profile.opening_packaging_pool_cents || 0);
    if (profile.opening_pool_migration_status === 'REVIEW_REQUIRED') {
      throw new LedgerError('Legacy profile-wide opening pool data is ambiguous and must be explicitly reconciled before posting.', 409, 'NOVATED_OPENING_MIGRATION_REVIEW_REQUIRED');
    }
    if (openingPoolCents > 0 && profile.pool_account_migration_status === 'REVIEW_REQUIRED') {
      throw new LedgerError('The legacy pool account selection must be explicitly re-selected as an asset control account before posting.', 409, 'NOVATED_POOL_ACCOUNT_REVIEW_REQUIRED');
    }
    if (!Number.isSafeInteger(openingPoolCents) || openingPoolCents < 0) {
      throw new LedgerError('Profile opening packaging pool must be a non-negative integer number of cents.', 400);
    }
    const poolAccountId = positiveAccountId(profile.pool_asset_account_id, 'poolAssetAccountId', openingPoolCents > 0);
    const equityAccountId = positiveAccountId(profile.opening_balance_equity_account_id, 'openingBalanceEquityAccountId', true);
    const deedPayload = deeds.map((deed) => {
      const residualSavingsCents = Number(deed.opening_residual_savings_cents || 0);
      if (!Number.isSafeInteger(residualSavingsCents) || residualSavingsCents < 0) {
        throw new LedgerError('Deed #' + deed.id + ' opening residual savings must be a non-negative integer number of cents.', 400);
      }
      return {
        deedId: Number(deed.id),
        residualSavingsCents,
        residualAssetAccountId: positiveAccountId(
          deed.residual_asset_account_id,
          'deed #' + deed.id + ' residualAssetAccountId',
          residualSavingsCents > 0
        ),
        asOfDate: deed.midterm_as_of_date || null,
      };
    });
    const totalResidualCents = deedPayload.reduce((sum, deed) => sum + deed.residualSavingsCents, 0);
    if (!Number.isSafeInteger(totalResidualCents) || totalResidualCents + openingPoolCents <= 0) {
      throw new LedgerError('Enter a positive opening residual-savings or packaging-pool balance before posting.', 400);
    }

    const profileDate = profile.opening_pool_as_of_date ? normalizeIsoDate(profile.opening_pool_as_of_date) : null;
    const deedDates = [...new Set(deedPayload
      .filter((deed) => deed.residualSavingsCents > 0)
      .map((deed) => normalizeIsoDate(deed.asOfDate))
      .filter(Boolean))];
    if (deedPayload.some((deed) => deed.residualSavingsCents > 0 && !normalizeIsoDate(deed.asOfDate))) {
      throw new LedgerError('Every deed with an opening residual-savings balance requires its mid-term as-of date.', 400);
    }
    const effectiveDates = [...new Set([...(openingPoolCents > 0 ? [profileDate] : []), ...deedDates].filter(Boolean))];
    if ((openingPoolCents > 0 && !profileDate) || effectiveDates.length !== 1 ||
        (openingPoolCents > 0 && profileDate && deedDates.some((date) => date !== profileDate))) {
      throw new LedgerError(
        'A single profile opening journal must use one common as-of date. Align the profile pool date and all deed residual opening dates before posting.',
        400,
        'NOVATED_OPENING_DATE_MISMATCH',
        { profileDate, deedDates }
      );
    }
    const effectiveDate = effectiveDates[0];
    if (!effectiveDate) throw new LedgerError('An opening-balance as-of date is required.', 400);

    const openingVersion = Number(profile.opening_balance_version || 0) + 1;
    if (!Number.isSafeInteger(openingVersion) || openingVersion <= 0) {
      throw new LedgerError('Opening-balance version exceeds the supported integer range.', 409, 'NOVATED_OPENING_VERSION_EXHAUSTED');
    }
    const payload = {
      profileId: Number(profile.id),
      openingVersion,
      openingPoolCents,
      poolAssetAccountId: poolAccountId,
      openingBalanceEquityAccountId: equityAccountId,
      deeds: deedPayload.map(({ deedId, residualSavingsCents, residualAssetAccountId }) => ({
        deedId, residualSavingsCents, residualAssetAccountId,
      })),
    };
    return withTransaction(db, () => {
      const latest = getPackagingProfileOrThrow(profile.id);
      const latestState = readState(latest);
      if (latestState.status !== state.status ||
          Number(latest.opening_balance_version || 0) !== Number(profile.opening_balance_version || 0)) {
        throw new LedgerError('The opening-balance state changed while this request was being prepared. Refresh and retry.', 409);
      }
      const outboxEvent = enqueueOutbox(db, {
        contractId: getProfileContract(profile.id)?.id || null,
        entityId: profile.entity_id,
        ledgerId: profile.ledger_id,
        effectiveDate,
        eventType: 'LEASE_NOVATED_OPENING_RECORDED',
        externalRef: 'NOVATED-PROFILE-' + profile.id + '-OPENING-' + openingVersion,
        description: 'Novated packaging profile #' + profile.id + ' opening balances v' + openingVersion,
        idempotencyKey: 'leasing:novated-profile:' + profile.id + ':opening:v' + openingVersion,
        requestId: String(context.requestId || ''),
        payload,
      });
      db.prepare(
        'UPDATE novated_packaging_profiles SET opening_balance_version = ?, opening_outbox_event_id = ?, ' +
        "opening_reversal_outbox_event_id = NULL, opening_reversal_reason = '', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(openingVersion, Number(outboxEvent.id), profile.id);
      return { profileId: Number(profile.id), openingVersion, status: 'pending', outboxEvent, payload };
    });
  }

  function reverseOpeningBalance(profileId, input = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    assertAuthorized(profile, context, 'NOVATED_OPENING_REVERSE');
    const state = readState(profile);
    if (state.status !== 'posted' || !state.openingLedgerEventId) {
      throw new LedgerError('Only a successfully posted Novated opening balance can be reversed. The original Books event acknowledgement is required.', 409,
        'NOVATED_OPENING_NOT_POSTED', state);
    }
    const reason = String(input.reason || '').trim();
    if (reason.length < 5) throw new LedgerError('A reversal reason of at least five characters is required.', 400);
    const correctionDate = normalizeIsoDate(input.reversalDate || input.correctionDate);
    if (!correctionDate) throw new LedgerError('A valid reversalDate (YYYY-MM-DD) is required.', 400);
    return withTransaction(db, () => {
      const latest = getPackagingProfileOrThrow(profile.id);
      const latestState = readState(latest);
      if (latestState.status !== 'posted' || latestState.openingLedgerEventId !== state.openingLedgerEventId) {
        throw new LedgerError('The opening posting changed while this reversal was being prepared. Refresh and retry.', 409);
      }
      const outboxEvent = enqueueOutbox(db, {
        contractId: getProfileContract(profile.id)?.id || null,
        entityId: profile.entity_id,
        ledgerId: profile.ledger_id,
        effectiveDate: correctionDate,
        eventType: 'LEASE_NOVATED_OPENING_REVERSED',
        externalRef: 'NOVATED-PROFILE-' + profile.id + '-OPENING-' + state.openingVersion + '-REVERSAL',
        description: 'Reverse Novated packaging profile #' + profile.id + ' opening balances v' + state.openingVersion,
        idempotencyKey: 'leasing:novated-profile:' + profile.id + ':opening:v' + state.openingVersion + ':reversal',
        requestId: String(context.requestId || ''),
        payload: {
          profileId: Number(profile.id),
          openingVersion: state.openingVersion,
          originalEventId: state.openingLedgerEventId,
          reason,
        },
      });
      db.prepare(
        'UPDATE novated_packaging_profiles SET opening_reversal_outbox_event_id = ?, opening_reversal_reason = ?, ' +
        "updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(Number(outboxEvent.id), reason, profile.id);
      return { profileId: Number(profile.id), openingVersion: state.openingVersion, status: 'reversal_pending', outboxEvent };
    });
  }

  function getOpeningBalanceState(profileId, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    return readState(profile);
  }

  function assertProfileOpeningFieldsMutable(profile) {
    const status = readState(profile).status;
    if (['pending', 'posted', 'dead_letter', 'reversal_pending', 'reversal_dead_letter'].includes(status)) {
      throw new LedgerError('Opening-balance amounts and account selections are locked while a Books posting is unresolved or posted. Reverse the posting before changing them.', 409,
        'NOVATED_OPENING_FIELDS_LOCKED', { status });
    }
  }

  return {
    postNovatedOpeningBalance: postOpeningBalance,
    reverseNovatedOpeningBalance: reverseOpeningBalance,
    getNovatedOpeningBalanceState: getOpeningBalanceState,
    assertProfileOpeningFieldsMutable,
  };
}
