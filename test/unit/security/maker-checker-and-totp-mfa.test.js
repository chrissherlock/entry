import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { createMakerCheckerService } from '../../../packages/shared-runtime/maker-checker.js';
import { createTotpMfaService, generateTotpCode } from '../../../src/models/auth/totp-mfa.js';

test('#928: shared maker-checker enforces SoD, immutable payload digest, idempotency, self-attestation, and append-only events', () => {
  const db = new DatabaseSync(':memory:');
  const mc = createMakerCheckerService(db);

  const submitted = mc.submitRequest({
    idempotencyKey: 'mc-pay-1',
    moduleKey: 'entry.books.ap',
    entityId: 'ent-1',
    ledgerId: 1,
    actionType: 'PAYMENT_BATCH_APPROVAL',
    targetType: 'payables_payment_batch',
    targetId: '42',
    payload: { totalCents: 250000, currency: 'AUD' },
    makerId: 'maker-alice',
    governanceMode: 'MULTI_USER_SOD',
  });
  assert.equal(submitted.idempotentReplay, false);
  assert.equal(submitted.request.status, 'PENDING_APPROVAL');

  // Replay with identical payload succeeds idempotently; mutated payload fails
  const replay = mc.submitRequest({
    idempotencyKey: 'mc-pay-1',
    moduleKey: 'entry.books.ap',
    entityId: 'ent-1',
    ledgerId: 1,
    actionType: 'PAYMENT_BATCH_APPROVAL',
    targetType: 'payables_payment_batch',
    targetId: '42',
    payload: { totalCents: 250000, currency: 'AUD' },
    makerId: 'maker-alice',
    governanceMode: 'MULTI_USER_SOD',
  });
  assert.equal(replay.idempotentReplay, true);
  assert.throws(
    () => mc.submitRequest({
      idempotencyKey: 'mc-pay-1',
      moduleKey: 'entry.books.ap',
      entityId: 'ent-1',
      ledgerId: 1,
      actionType: 'PAYMENT_BATCH_APPROVAL',
      targetType: 'payables_payment_batch',
      targetId: '42',
      payload: { totalCents: 999999, currency: 'AUD' },
      makerId: 'maker-alice',
    }),
    (err) => err.code === 'APPROVAL_IDEMPOTENCY_CONFLICT'
  );

  // Self-approval blocked in MULTI_USER_SOD
  assert.throws(
    () => mc.decideRequest({ requestId: submitted.request.id, decision: 'APPROVED', checkerId: 'maker-alice' }),
    (err) => err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
  );

  // Mismatched payload digest blocked
  assert.throws(
    () => mc.decideRequest({
      requestId: submitted.request.id,
      decision: 'APPROVED',
      checkerId: 'checker-bob',
      expectedPayloadSha256: '0'.repeat(64),
    }),
    (err) => err.code === 'PAYLOAD_HASH_MISMATCH'
  );

  // Independent checker approves
  const approved = mc.decideRequest({
    requestId: submitted.request.id,
    decision: 'APPROVED',
    checkerId: 'checker-bob',
    expectedPayloadSha256: submitted.request.payloadSha256,
    entityId: 'ent-1',
    ledgerId: 1,
  });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.checkerId, 'checker-bob');
  assert.equal(approved.selfAttested, false);

  // Append-only audit trail has SUBMITTED + APPROVED and blocks UPDATE/DELETE
  const events = mc.listRequestEvents(submitted.request.id);
  assert.deepEqual(events.map((e) => e.eventType), ['SUBMITTED', 'APPROVED']);
  assert.throws(() => db.prepare('DELETE FROM maker_checker_events').run(), /MAKER_CHECKER_EVENTS_APPEND_ONLY/);

  // Personal/Sole-trader mode permits self-attestation only with explicit reason
  const personal = mc.submitRequest({
    idempotencyKey: 'mc-personal-1',
    moduleKey: 'entry.treasury',
    actionType: 'PAYMENT_RELEASE',
    targetType: 'treasury_payment',
    targetId: '7',
    payload: { amountCents: 5000 },
    makerId: 'solo-owner',
    governanceMode: 'SOLE_TRADER',
  });
  const selfApproved = mc.decideRequest({
    requestId: personal.request.id,
    decision: 'APPROVED',
    checkerId: 'solo-owner',
    reason: 'Sole-trader verified supplier invoice',
  });
  assert.equal(selfApproved.status, 'APPROVED');
  assert.equal(selfApproved.selfAttested, true);
  db.close();
});

test('#158: TOTP MFA enrollment, replay protection, single-use recovery codes, and time-bounded step-up', () => {
  const db = new DatabaseSync(':memory:');
  const mfa = createTotpMfaService(db);
  const t0 = Date.UTC(2026, 2, 15, 10, 0, 0);

  const enroll = mfa.beginTotpEnrollment({ userId: 'usr-1', accountLabel: 'alice@example.com' });
  assert.match(enroll.otpauthUri, /^otpauth:\/\/totp\//);

  // Confirm enrollment with live TOTP code
  const { code: code1 } = generateTotpCode(enroll.secretBase32, { timestampMs: t0 });
  const confirmed = mfa.confirmTotpEnrollment({ userId: 'usr-1', code: code1, timestampMs: t0 });
  assert.equal(confirmed.status, 'ENABLED');
  assert.equal(confirmed.recoveryCodes.length, 10);

  // Replaying the exact same TOTP step is rejected
  assert.throws(
    () => mfa.verifyMfaChallenge({ userId: 'usr-1', totpCode: code1, timestampMs: t0 }),
    (err) => err.code === 'TOTP_CODE_REPLAYED'
  );

  // Next 30s step succeeds and grants step-up for session
  const t1 = t0 + 30_000;
  const { code: code2 } = generateTotpCode(enroll.secretBase32, { timestampMs: t1 });
  const res = mfa.verifyMfaChallenge({
    userId: 'usr-1',
    totpCode: code2,
    sessionKey: 'sess-abc',
    actionScope: 'control_override',
    stepUpTtlSeconds: 120,
    timestampMs: t1,
  });
  assert.equal(res.verified, true);
  assert.equal(res.method, 'totp');

  // Step-up passes within TTL, rejects wrong scope, and expires after TTL
  assert.equal(mfa.assertFreshStepUp({ sessionKey: 'sess-abc', userId: 'usr-1', actionScope: 'control_override', timestampMs: t1 + 30_000 }).valid, true);
  assert.throws(
    () => mfa.assertFreshStepUp({ sessionKey: 'sess-abc', userId: 'usr-1', actionScope: 'other_action', timestampMs: t1 + 30_000 }),
    (err) => err.code === 'MFA_STEP_UP_SCOPE_MISMATCH'
  );
  assert.throws(
    () => mfa.assertFreshStepUp({ sessionKey: 'sess-abc', userId: 'usr-1', actionScope: 'control_override', timestampMs: t1 + 125_000 }),
    (err) => err.code === 'MFA_STEP_UP_EXPIRED'
  );

  // Single-use recovery code works once and cannot be reused
  const rc = confirmed.recoveryCodes[0];
  const recRes = mfa.verifyMfaChallenge({ userId: 'usr-1', recoveryCode: rc, timestampMs: t1 + 60_000 });
  assert.equal(recRes.method, 'recovery_code');
  assert.equal(recRes.remainingRecoveryCodes, 9);
  assert.throws(
    () => mfa.verifyMfaChallenge({ userId: 'usr-1', recoveryCode: rc, timestampMs: t1 + 65_000 }),
    (err) => err.code === 'INVALID_RECOVERY_CODE'
  );
  db.close();
});
