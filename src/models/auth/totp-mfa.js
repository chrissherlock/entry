/**
 * TOTP Multi-Factor Authentication, Single-Use Recovery Codes, and Step-Up Guard (#158).
 *
 * Pure Node.js RFC-6238 / RFC-4226 TOTP (HMAC-SHA1, 6 digits, 30-second window) with
 * replay prevention (last_verified_step), salted hashed single-use recovery codes,
 * and time-bounded step-up verification for privileged actions.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const DEFAULT_STEP_UP_TTL_SECONDS = 300;

export class MfaError extends Error {
  constructor(message, status = 400, code = 'MFA_ERROR') {
    super(message);
    this.name = 'MfaError';
    this.status = status;
    this.code = code;
  }
}

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(base32Secret, { timestampMs = Date.now(), periodSeconds = TOTP_PERIOD_SECONDS, digits = TOTP_DIGITS } = {}) {
  const step = Math.floor(timestampMs / 1000 / periodSeconds);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const key = base32Decode(base32Secret);
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return {
    code: String(binary % (10 ** digits)).padStart(digits, '0'),
    step,
  };
}

function hashRecoveryCode(code, salt) {
  return crypto.createHmac('sha256', salt).update(String(code).trim().toUpperCase()).digest('hex');
}

export function ensureTotpMfaSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_mfa_totp (
      user_id            TEXT PRIMARY KEY,
      secret_base32      TEXT NOT NULL,
      status             TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ENABLED', 'DISABLED')),
      last_verified_step INTEGER NOT NULL DEFAULT -1,
      enrolled_at        TEXT,
      updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     TEXT NOT NULL,
      code_salt   TEXT NOT NULL,
      code_hash   TEXT NOT NULL UNIQUE,
      used_at     TEXT,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS user_mfa_step_up_grants (
      session_key TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      action_scope TEXT NOT NULL DEFAULT '*',
      verified_at TEXT NOT NULL,
      expires_at  TEXT NOT NULL
    );
  `);
}

export function createTotpMfaService(db, { issuer = 'Entry.ERP' } = {}) {
  ensureTotpMfaSchema(db);

  function beginTotpEnrollment({ userId, accountLabel } = {}) {
    const uid = String(userId || '').trim();
    if (!uid) throw new MfaError('userId is required.', 400, 'MFA_USER_REQUIRED');
    const secretBase32 = base32Encode(crypto.randomBytes(20));
    const now = utcNowIso();
    db.prepare(`
      INSERT INTO user_mfa_totp (user_id, secret_base32, status, last_verified_step, updated_at)
      VALUES (?, ?, 'PENDING', -1, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        secret_base32 = excluded.secret_base32,
        status = 'PENDING',
        last_verified_step = -1,
        updated_at = excluded.updated_at
    `).run(uid, secretBase32, now);
    const label = encodeURIComponent(`${issuer}:${String(accountLabel || uid)}`);
    const otpauthUri = `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
    return { userId: uid, secretBase32, otpauthUri, status: 'PENDING' };
  }

  function verifyTotpForRow(row, code, { timestampMs = Date.now(), windowSteps = 1 } = {}) {
    const cleanCode = String(code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanCode)) return { valid: false, reason: 'INVALID_FORMAT' };
    const currentStep = Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS);
    for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
      const candidateStep = currentStep + delta;
      if (candidateStep < 0) continue;
      const expected = generateTotpCode(row.secret_base32, { timestampMs: candidateStep * TOTP_PERIOD_SECONDS * 1000 }).code;
      if (crypto.timingSafeEqual(Buffer.from(cleanCode), Buffer.from(expected))) {
        if (candidateStep <= Number(row.last_verified_step)) {
          return { valid: false, reason: 'TOTP_CODE_REPLAYED' };
        }
        return { valid: true, step: candidateStep };
      }
    }
    return { valid: false, reason: 'INVALID_TOTP_CODE' };
  }

  function confirmTotpEnrollment({ userId, code, timestampMs = Date.now() } = {}) {
    const uid = String(userId || '').trim();
    return withTransaction(db, () => {
      const row = db.prepare('SELECT * FROM user_mfa_totp WHERE user_id = ?').get(uid);
      if (!row || row.status !== 'PENDING') {
        throw new MfaError('No pending TOTP enrollment found for this user.', 409, 'MFA_ENROLLMENT_NOT_PENDING');
      }
      const check = verifyTotpForRow(row, code, { timestampMs });
      if (!check.valid) {
        throw new MfaError('Invalid TOTP verification code.', 401, check.reason);
      }
      const now = utcNowIso();
      db.prepare("UPDATE user_mfa_totp SET status = 'ENABLED', last_verified_step = ?, enrolled_at = ?, updated_at = ? WHERE user_id = ?")
        .run(check.step, now, now, uid);

      // Generate 10 single-use recovery codes (returned once, stored strictly as salted hashes)
      db.prepare('DELETE FROM user_mfa_recovery_codes WHERE user_id = ?').run(uid);
      const recoveryCodes = [];
      for (let i = 0; i < 10; i += 1) {
        const raw = `${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = hashRecoveryCode(raw, salt);
        db.prepare('INSERT INTO user_mfa_recovery_codes (user_id, code_salt, code_hash, created_at) VALUES (?, ?, ?, ?)')
          .run(uid, salt, hash, now);
        recoveryCodes.push(raw);
      }
      return { userId: uid, status: 'ENABLED', recoveryCodes };
    });
  }

  function verifyMfaChallenge({ userId, totpCode = '', recoveryCode = '', sessionKey = '', actionScope = '*', stepUpTtlSeconds = DEFAULT_STEP_UP_TTL_SECONDS, timestampMs = Date.now() } = {}) {
    const uid = String(userId || '').trim();
    return withTransaction(db, () => {
      const row = db.prepare("SELECT * FROM user_mfa_totp WHERE user_id = ? AND status = 'ENABLED'").get(uid);
      if (!row) throw new MfaError('TOTP MFA is not enabled for this user.', 409, 'MFA_NOT_ENABLED');

      let method = null;
      if (totpCode) {
        const check = verifyTotpForRow(row, totpCode, { timestampMs });
        if (!check.valid) {
          throw new MfaError(
            check.reason === 'TOTP_CODE_REPLAYED' ? 'TOTP code was already used.' : 'Invalid TOTP verification code.',
            401,
            check.reason
          );
        }
        db.prepare('UPDATE user_mfa_totp SET last_verified_step = ?, updated_at = ? WHERE user_id = ?')
          .run(check.step, utcNowIso(), uid);
        method = 'totp';
      } else if (recoveryCode) {
        const unused = db.prepare('SELECT id, code_salt, code_hash FROM user_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL').all(uid);
        const matched = unused.find((r) => {
          const candidate = hashRecoveryCode(recoveryCode, r.code_salt);
          return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(r.code_hash));
        });
        if (!matched) {
          throw new MfaError('Invalid or already-used recovery code.', 401, 'INVALID_RECOVERY_CODE');
        }
        db.prepare('UPDATE user_mfa_recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
          .run(utcNowIso(), Number(matched.id));
        method = 'recovery_code';
      } else {
        throw new MfaError('A TOTP code or recovery code is required.', 400, 'MFA_CODE_REQUIRED');
      }

      if (sessionKey) {
        const nowIso = new Date(timestampMs).toISOString();
        const expiresIso = new Date(timestampMs + Math.max(30, Number(stepUpTtlSeconds)) * 1000).toISOString();
        db.prepare(`
          INSERT INTO user_mfa_step_up_grants (session_key, user_id, action_scope, verified_at, expires_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(session_key) DO UPDATE SET
            user_id = excluded.user_id,
            action_scope = excluded.action_scope,
            verified_at = excluded.verified_at,
            expires_at = excluded.expires_at
        `).run(String(sessionKey), uid, String(actionScope || '*'), nowIso, expiresIso);
      }

      const remainingRecoveryCodes = Number(
        db.prepare('SELECT COUNT(*) AS cnt FROM user_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL').get(uid).cnt
      );
      return { verified: true, method, remainingRecoveryCodes };
    });
  }

  function assertFreshStepUp({ sessionKey, userId, actionScope = '*', timestampMs = Date.now() } = {}) {
    const row = db.prepare('SELECT * FROM user_mfa_step_up_grants WHERE session_key = ? AND user_id = ?')
      .get(String(sessionKey || ''), String(userId || ''));
    if (!row) {
      throw new MfaError('Step-up MFA verification is required for this privileged action.', 403, 'MFA_STEP_UP_REQUIRED');
    }
    if (Date.parse(row.expires_at) <= timestampMs) {
      throw new MfaError('Step-up MFA verification has expired; re-authenticate with MFA.', 403, 'MFA_STEP_UP_EXPIRED');
    }
    if (row.action_scope !== '*' && row.action_scope !== String(actionScope || '*')) {
      throw new MfaError('Step-up MFA grant does not cover this privileged action scope.', 403, 'MFA_STEP_UP_SCOPE_MISMATCH');
    }
    return { valid: true, verifiedAt: row.verified_at, expiresAt: row.expires_at };
  }

  return {
    beginTotpEnrollment,
    confirmTotpEnrollment,
    verifyMfaChallenge,
    assertFreshStepUp,
  };
}
