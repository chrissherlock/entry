import crypto from 'node:crypto';
import { DEFAULT_TIMEZONE, normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError } from './ledger.js';
import { hashPassword, verifyPassword } from './password.js';
import { COUNTRY_PRESETS, DATE_FORMATS, TIME_FORMATS } from '../public/regional.js';

export { hashPassword, verifyPassword };
export const SESSION_COOKIE_NAME = 'entry_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const USER_ROLES = ['admin', 'user'];

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookies(headerValue) {
  const cookies = {};
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return cookies;
  }
  for (const part of headerValue.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function validateTimezone(tz) {
  const clean = typeof tz === 'string' && tz.trim() ? tz.trim() : DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean });
    return clean;
  } catch {
    throw new LedgerError(`Invalid IANA timezone "${tz}".`);
  }
}

export function validateCountry(country) {
  const clean = typeof country === 'string' && country.trim() ? country.trim().toUpperCase() : 'INTL';
  if (!COUNTRY_PRESETS[clean]) {
    throw new LedgerError(`Unsupported country code "${country}".`);
  }
  return clean;
}

export function validateLocale(locale) {
  const clean = typeof locale === 'string' && locale.trim() ? locale.trim() : 'en-US';
  if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(clean)) {
    throw new LedgerError(`Invalid locale "${locale}".`);
  }
  try {
    new Intl.NumberFormat(clean);
    return clean;
  } catch {
    throw new LedgerError(`Unsupported locale "${locale}".`);
  }
}

export function validateDateFormat(dateFormat) {
  const clean = typeof dateFormat === 'string' && dateFormat.trim() ? dateFormat.trim() : 'YMD';
  if (!DATE_FORMATS.includes(clean)) {
    throw new LedgerError(`Date format must be one of: ${DATE_FORMATS.join(', ')}.`);
  }
  return clean;
}

export function validateTimeFormat(timeFormat) {
  const clean = typeof timeFormat === 'string' && timeFormat.trim() ? timeFormat.trim() : '24h';
  if (!TIME_FORMATS.includes(clean)) {
    throw new LedgerError(`Time format must be one of: ${TIME_FORMATS.join(', ')}.`);
  }
  return clean;
}

export function validateCurrencyCode(currency) {
  const clean = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : 'USD';
  if (!/^[A-Z]{3}$/.test(clean)) {
    throw new LedgerError('Currency must be a 3-letter ISO code (e.g. AUD, USD, GBP).');
  }
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: clean });
    return clean;
  } catch {
    throw new LedgerError(`Unsupported currency "${currency}".`);
  }
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username,
    displayName: row.displayName || row.username,
    role: row.role || 'user',
    isDisabled: Boolean(row.isDisabled),
    country: row.country || 'INTL',
    timezone: row.timezone || DEFAULT_TIMEZONE,
    locale: row.locale || 'en-US',
    dateFormat: row.dateFormat || 'YMD',
    timeFormat: row.timeFormat || '24h',
    defaultCurrency: row.defaultCurrency || 'USD',
    createdAt: normalizeUtcTimestamp(row.createdAt),
  };
}

function validateUsername(username) {
  const clean = typeof username === 'string' ? username.trim() : '';
  if (clean.length < 3 || clean.length > 80 || /\s/.test(clean)) {
    throw new LedgerError('Username or email must be 3–80 characters with no spaces.');
  }
  return clean;
}

function validateDisplayName(displayName) {
  const clean = typeof displayName === 'string' ? displayName.trim() : '';
  if (clean.length > 80) {
    throw new LedgerError('Display name must be 80 characters or fewer.');
  }
  return clean;
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new LedgerError('Password must be 8–128 characters long.');
  }
  return password;
}

function validateRole(role) {
  const clean = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (!USER_ROLES.includes(clean)) {
    throw new LedgerError(`Role must be one of: ${USER_ROLES.join(', ')}.`);
  }
  return clean;
}

export function createAuth(db) {
  const selectUserById = db.prepare(`
    SELECT
      id,
      username,
      display_name AS displayName,
      role,
      is_disabled AS isDisabled,
      country,
      timezone,
      locale,
      date_format AS dateFormat,
      time_format AS timeFormat,
      default_currency AS defaultCurrency,
      created_at AS createdAt
    FROM users
    WHERE id = ?
  `);

  const selectUserByUsername = db.prepare(`
    SELECT
      id,
      username,
      display_name AS displayName,
      password_hash AS passwordHash,
      role,
      is_disabled AS isDisabled,
      country,
      timezone,
      locale,
      date_format AS dateFormat,
      time_format AS timeFormat,
      default_currency AS defaultCurrency,
      created_at AS createdAt
    FROM users
    WHERE username = ?
  `);

  const selectAllUsers = db.prepare(`
    SELECT
      id,
      username,
      display_name AS displayName,
      role,
      is_disabled AS isDisabled,
      country,
      timezone,
      locale,
      date_format AS dateFormat,
      time_format AS timeFormat,
      default_currency AS defaultCurrency,
      created_at AS createdAt
    FROM users
    ORDER BY id ASC
  `);

  const selectSessionWithUser = db.prepare(`
    SELECT
      s.token_hash AS tokenHash,
      s.expires_at AS expiresAt,
      u.id,
      u.username,
      u.display_name AS displayName,
      u.role,
      u.is_disabled AS isDisabled,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.created_at AS createdAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `);

  function hasUsers() {
    const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
    return Number(row.count) > 0;
  }

  function createSession(userId) {
    const nowIso = utcNowIso();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);

    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
    ).run(tokenHash, userId, expiresAt, nowIso);

    return { token, expiresAt };
  }

  function insertUserRecord({
    username,
    displayName = '',
    password,
    role,
    timezone = DEFAULT_TIMEZONE,
  }) {
    const cleanUsername = validateUsername(username);
    const cleanDisplayName = validateDisplayName(displayName);
    validatePassword(password);
    const cleanRole = validateRole(role);
    const cleanTimezone = validateTimezone(timezone);

    const passwordHash = hashPassword(password);
    const finalDisplay = cleanDisplayName || cleanUsername;
    const createdAt = utcNowIso();

    try {
      const info = db
        .prepare(
          'INSERT INTO users (username, display_name, password_hash, role, is_disabled, timezone, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
        )
        .run(cleanUsername, finalDisplay, passwordHash, cleanRole, cleanTimezone, createdAt);
      return mapUser(selectUserById.get(Number(info.lastInsertRowid)));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That username or email is already registered.', 409);
      }
      throw err;
    }
  }

  function register({ username, displayName = '', password, timezone = DEFAULT_TIMEZONE }) {
    const role = hasUsers() ? 'user' : 'admin';
    const user = insertUserRecord({ username, displayName, password, role, timezone });
    const session = createSession(user.id);
    return { user, ...session };
  }

  function login({ username, password }) {
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (!cleanUsername || typeof password !== 'string' || !password) {
      throw new LedgerError('Enter both username/email and password.', 400);
    }

    const row = selectUserByUsername.get(cleanUsername);
    if (!row || !verifyPassword(password, row.passwordHash)) {
      throw new LedgerError('Invalid username or password.', 401);
    }

    if (row.isDisabled) {
      throw new LedgerError('This account has been disabled. Contact an administrator.', 403);
    }

    const session = createSession(Number(row.id));
    return {
      user: mapUser(row),
      ...session,
    };
  }

  function getSessionUser(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) {
      return null;
    }
    const tokenHash = hashToken(rawToken);
    const row = selectSessionWithUser.get(tokenHash);
    if (!row) return null;

    if (row.isDisabled || Date.parse(row.expiresAt) <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }

    return mapUser(row);
  }

  function logout(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return;
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
  }

  function listUsers() {
    return selectAllUsers.all().map(mapUser);
  }

  function createUser({
    username,
    displayName = '',
    password,
    role = 'user',
    timezone = DEFAULT_TIMEZONE,
  }) {
    return insertUserRecord({ username, displayName, password, role, timezone });
  }

  function updateUserWithDiff(targetUserId, updates = {}, actingUserId = null) {
    const id = Number(targetUserId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    const existingRow = selectUserById.get(id);
    if (!existingRow) {
      throw new LedgerError('User not found.', 404);
    }
    const existing = mapUser(existingRow);

    const nextUsername =
      updates.username !== undefined ? validateUsername(updates.username) : existing.username;

    let nextDisplayName = existing.displayName;
    if (updates.displayName !== undefined) {
      const cleaned = validateDisplayName(updates.displayName);
      nextDisplayName = cleaned || nextUsername;
    }

    const nextRole = updates.role !== undefined ? validateRole(updates.role) : existing.role;
    const nextIsDisabled =
      updates.isDisabled !== undefined ? Boolean(updates.isDisabled) : existing.isDisabled;
    const nextTimezone =
      updates.timezone !== undefined ? validateTimezone(updates.timezone) : existing.timezone;

    let nextPasswordHash = null;
    if (updates.password !== undefined && updates.password !== '') {
      validatePassword(updates.password);
      nextPasswordHash = hashPassword(updates.password);
    }

    if (actingUserId !== null && Number(actingUserId) === id && nextIsDisabled) {
      throw new LedgerError('You cannot disable your own account.', 400);
    }

    const wasActiveAdmin = existing.role === 'admin' && !existing.isDisabled;
    const willBeActiveAdmin = nextRole === 'admin' && !nextIsDisabled;
    if (wasActiveAdmin && !willBeActiveAdmin) {
      const otherActiveAdmins = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_disabled = 0 AND id != ?"
          )
          .get(id).count
      );
      if (otherActiveAdmins === 0) {
        throw new LedgerError('At least one active admin account is required.', 400);
      }
    }

    const changes = {};
    if (nextUsername !== existing.username) {
      changes.username = { from: existing.username, to: nextUsername };
    }
    if (nextDisplayName !== existing.displayName) {
      changes.displayName = { from: existing.displayName, to: nextDisplayName };
    }
    if (nextRole !== existing.role) {
      changes.role = { from: existing.role, to: nextRole };
    }
    if (nextTimezone !== existing.timezone) {
      changes.timezone = { from: existing.timezone, to: nextTimezone };
    }
    if (nextIsDisabled !== existing.isDisabled) {
      changes.isDisabled = { from: existing.isDisabled, to: nextIsDisabled };
    }
    if (nextPasswordHash) {
      changes.passwordChanged = true;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      if (nextPasswordHash) {
        db.prepare(
          'UPDATE users SET username = ?, display_name = ?, role = ?, is_disabled = ?, timezone = ?, password_hash = ? WHERE id = ?'
        ).run(
          nextUsername,
          nextDisplayName,
          nextRole,
          nextIsDisabled ? 1 : 0,
          nextTimezone,
          nextPasswordHash,
          id
        );
      } else {
        db.prepare(
          'UPDATE users SET username = ?, display_name = ?, role = ?, is_disabled = ?, timezone = ? WHERE id = ?'
        ).run(nextUsername, nextDisplayName, nextRole, nextIsDisabled ? 1 : 0, nextTimezone, id);
      }

      if (nextIsDisabled) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      }

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That username or email is already registered.', 409);
      }
      throw err;
    }

    return {
      user: mapUser(selectUserById.get(id)),
      previous: existing,
      changes,
    };
  }

  function updateUser(targetUserId, updates = {}, actingUserId = null) {
    return updateUserWithDiff(targetUserId, updates, actingUserId).user;
  }

  function updateUserRegionalSettings(userId, updates = {}) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    const existingRow = selectUserById.get(id);
    if (!existingRow) {
      throw new LedgerError('User not found.', 404);
    }
    const existing = mapUser(existingRow);

    const hasCountryChange = updates.country !== undefined;
    const nextCountry = hasCountryChange ? validateCountry(updates.country) : existing.country;
    const preset = COUNTRY_PRESETS[nextCountry];

    // If country changed and an individual field wasn't explicitly provided, apply that country's sane default
    const usePresetFallback = hasCountryChange && nextCountry !== existing.country;

    const nextTimezone =
      updates.timezone !== undefined
        ? validateTimezone(updates.timezone)
        : usePresetFallback
          ? preset.timezone
          : existing.timezone;

    const nextLocale =
      updates.locale !== undefined
        ? validateLocale(updates.locale)
        : usePresetFallback
          ? preset.locale
          : existing.locale;

    const nextDateFormat =
      updates.dateFormat !== undefined
        ? validateDateFormat(updates.dateFormat)
        : usePresetFallback
          ? preset.dateFormat
          : existing.dateFormat;

    const nextTimeFormat =
      updates.timeFormat !== undefined
        ? validateTimeFormat(updates.timeFormat)
        : usePresetFallback
          ? preset.timeFormat
          : existing.timeFormat;

    const nextCurrency =
      updates.defaultCurrency !== undefined
        ? validateCurrencyCode(updates.defaultCurrency)
        : usePresetFallback
          ? preset.defaultCurrency
          : existing.defaultCurrency;

    db.prepare(`
      UPDATE users
      SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?
      WHERE id = ?
    `).run(
      nextCountry,
      nextTimezone,
      nextLocale,
      nextDateFormat,
      nextTimeFormat,
      nextCurrency,
      id
    );

    return mapUser(selectUserById.get(id));
  }

  return {
    hasUsers,
    register,
    login,
    getSessionUser,
    logout,
    listUsers,
    createUser,
    updateUser,
    updateUserWithDiff,
    updateUserRegionalSettings,
  };
}
