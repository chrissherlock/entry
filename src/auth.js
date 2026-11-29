import crypto from 'node:crypto';
import { DEFAULT_TIMEZONE, normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError } from './ledger.js';
import { hashPassword, verifyPassword } from './password.js';
import { COUNTRY_PRESETS, DATE_FORMATS, TIME_FORMATS } from '../public/regional.js';

export { hashPassword, verifyPassword };
export const SESSION_COOKIE_NAME = 'entry_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const USER_ROLES = ['admin', 'user'];
export const NAME_ORDERS = ['given_first', 'family_first'];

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

function mapSystemSettings(row) {
  return {
    country: row?.country || 'INTL',
    timezone: row?.timezone || DEFAULT_TIMEZONE,
    locale: row?.locale || 'en-US',
    dateFormat: row?.dateFormat || 'YMD',
    timeFormat: row?.timeFormat || '24h',
    defaultCurrency: row?.defaultCurrency || 'USD',
    updatedAt: normalizeUtcTimestamp(row?.updatedAt),
  };
}

export function formatPersonalName({
  title = '',
  givenName = '',
  middleNames = '',
  familyName = '',
  suffix = '',
  isMononym = false,
  nameOrder = 'given_first',
  fallbackUsername = '',
} = {}) {
  const t = typeof title === 'string' ? title.trim() : '';
  const g = typeof givenName === 'string' ? givenName.trim() : '';
  const m = isMononym ? '' : typeof middleNames === 'string' ? middleNames.trim() : '';
  const f = isMononym ? '' : typeof familyName === 'string' ? familyName.trim() : '';
  const s = typeof suffix === 'string' ? suffix.trim() : '';

  const coreParts = isMononym
    ? [g]
    : nameOrder === 'family_first'
      ? [f, g, m]
      : [g, m, f];

  const core = coreParts.filter(Boolean).join(' ');
  if (!core) return fallbackUsername || '';
  return [t, core, s].filter(Boolean).join(' ');
}

function splitLegacyName(rawName) {
  const clean = typeof rawName === 'string' ? rawName.trim() : '';
  if (!clean) {
    return { givenName: '', middleNames: '', familyName: '', isMononym: false };
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 1) {
    return { givenName: parts[0], middleNames: '', familyName: '', isMononym: true };
  }
  if (parts.length === 2) {
    return { givenName: parts[0], middleNames: '', familyName: parts[1], isMononym: false };
  }
  return {
    givenName: parts[0],
    middleNames: parts.slice(1, -1).join(' '),
    familyName: parts[parts.length - 1],
    isMononym: false,
  };
}

function mapUser(row, sysSettings) {
  if (!row) return null;
  const useSystemRegional = Boolean(row.useSystemRegional);
  const effective = useSystemRegional && sysSettings ? sysSettings : row;
  const title = row.title || '';
  const isMononym = Boolean(row.isMononym);
  const nameOrder = NAME_ORDERS.includes(row.nameOrder) ? row.nameOrder : 'given_first';
  const givenName = row.givenName || '';
  const middleNames = isMononym ? '' : row.middleNames || '';
  const familyName = isMononym ? '' : row.familyName || '';
  const suffix = row.suffix || '';

  const formattedName =
    formatPersonalName({
      title,
      givenName,
      middleNames,
      familyName,
      suffix,
      isMononym,
      nameOrder,
      fallbackUsername: '',
    }) ||
    row.fullName ||
    row.displayName ||
    row.username;

  const fullNameWithoutTitle =
    formatPersonalName({
      givenName,
      middleNames,
      familyName,
      isMononym,
      nameOrder,
      fallbackUsername: row.fullName || row.username,
    });

  return {
    id: Number(row.id),
    username: row.username,
    title,
    givenName,
    middleNames,
    familyName,
    suffix,
    isMononym,
    nameOrder,
    fullName: fullNameWithoutTitle,
    formattedName,
    displayName: formattedName,
    role: row.role || 'user',
    isDisabled: Boolean(row.isDisabled),
    hasDefaultPassword: Boolean(row.hasDefaultPassword),
    useSystemRegional,
    country: effective.country || 'INTL',
    timezone: effective.timezone || DEFAULT_TIMEZONE,
    locale: effective.locale || 'en-US',
    dateFormat: effective.dateFormat || 'YMD',
    timeFormat: effective.timeFormat || '24h',
    defaultCurrency: effective.defaultCurrency || 'USD',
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

function validateNamePart(value, label, maxLen = 80) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > maxLen) {
    throw new LedgerError(`${label} must be ${maxLen} characters or fewer.`);
  }
  return clean;
}

function validateNameOrder(order) {
  const clean = typeof order === 'string' && order.trim() ? order.trim().toLowerCase() : 'given_first';
  if (!NAME_ORDERS.includes(clean)) {
    throw new LedgerError(`Name order must be one of: ${NAME_ORDERS.join(', ')}.`);
  }
  return clean;
}

function normalizeStructuredName(input = {}, fallback = null) {
  const hasStructured =
    input.givenName !== undefined ||
    input.middleNames !== undefined ||
    input.familyName !== undefined ||
    input.isMononym !== undefined ||
    input.suffix !== undefined ||
    input.nameOrder !== undefined;

  let base = fallback || {
    title: '',
    givenName: '',
    middleNames: '',
    familyName: '',
    suffix: '',
    isMononym: false,
    nameOrder: 'given_first',
  };

  if (!hasStructured && (input.fullName !== undefined || input.displayName !== undefined)) {
    const legacy = splitLegacyName(input.fullName !== undefined ? input.fullName : input.displayName);
    base = { ...base, ...legacy };
  }

  const title =
    input.title !== undefined ? validateNamePart(input.title, 'Title', 30) : base.title || '';
  const isMononym =
    input.isMononym !== undefined ? Boolean(input.isMononym) : Boolean(base.isMononym);
  const nameOrder =
    input.nameOrder !== undefined
      ? validateNameOrder(input.nameOrder)
      : validateNameOrder(base.nameOrder);
  const givenName =
    input.givenName !== undefined
      ? validateNamePart(input.givenName, isMononym ? 'Name' : 'First / given name', 80)
      : base.givenName || '';
  const middleNames = isMononym
    ? ''
    : input.middleNames !== undefined
      ? validateNamePart(input.middleNames, 'Middle name(s)', 100)
      : base.middleNames || '';
  const familyName = isMononym
    ? ''
    : input.familyName !== undefined
      ? validateNamePart(input.familyName, 'Surname / family name', 80)
      : base.familyName || '';
  const suffix =
    input.suffix !== undefined ? validateNamePart(input.suffix, 'Suffix', 40) : base.suffix || '';

  return {
    title,
    givenName,
    middleNames,
    familyName,
    suffix,
    isMononym,
    nameOrder,
  };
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
  const selectSystemSettings = db.prepare(`
    SELECT
      country,
      timezone,
      locale,
      date_format AS dateFormat,
      time_format AS timeFormat,
      default_currency AS defaultCurrency,
      updated_at AS updatedAt
    FROM system_settings
    WHERE id = 1
  `);

  function getSystemSettings() {
    return mapSystemSettings(selectSystemSettings.get());
  }

  function resolveUserRow(row) {
    if (!row) return null;
    return mapUser(row, getSystemSettings());
  }

  const selectUserById = db.prepare(`
    SELECT
      id,
      username,
      title,
      given_name AS givenName,
      middle_names AS middleNames,
      family_name AS familyName,
      suffix,
      is_mononym AS isMononym,
      name_order AS nameOrder,
      full_name AS fullName,
      display_name AS displayName,
      role,
      is_disabled AS isDisabled,
      has_default_password AS hasDefaultPassword,
      use_system_regional AS useSystemRegional,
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
      title,
      given_name AS givenName,
      middle_names AS middleNames,
      family_name AS familyName,
      suffix,
      is_mononym AS isMononym,
      name_order AS nameOrder,
      full_name AS fullName,
      display_name AS displayName,
      password_hash AS passwordHash,
      role,
      is_disabled AS isDisabled,
      has_default_password AS hasDefaultPassword,
      use_system_regional AS useSystemRegional,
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
      title,
      given_name AS givenName,
      middle_names AS middleNames,
      family_name AS familyName,
      suffix,
      is_mononym AS isMononym,
      name_order AS nameOrder,
      full_name AS fullName,
      display_name AS displayName,
      role,
      is_disabled AS isDisabled,
      has_default_password AS hasDefaultPassword,
      use_system_regional AS useSystemRegional,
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
      u.title,
      u.given_name AS givenName,
      u.middle_names AS middleNames,
      u.family_name AS familyName,
      u.suffix,
      u.is_mononym AS isMononym,
      u.name_order AS nameOrder,
      u.full_name AS fullName,
      u.display_name AS displayName,
      u.role,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.use_system_regional AS useSystemRegional,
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

  function insertUserRecord(params) {
    const { username, password, role, timezone } = params;
    const cleanUsername = validateUsername(username);
    validatePassword(password);
    const cleanRole = validateRole(role);

    const name = normalizeStructuredName(params);
    if (!name.givenName && !name.familyName) {
      name.givenName = cleanUsername;
      name.isMononym = true;
    }

    const fullName = formatPersonalName({
      givenName: name.givenName,
      middleNames: name.middleNames,
      familyName: name.familyName,
      isMononym: name.isMononym,
      nameOrder: name.nameOrder,
      fallbackUsername: cleanUsername,
    });
    const formatted = formatPersonalName({ ...name, fallbackUsername: cleanUsername });

    const sys = getSystemSettings();
    const hasExplicitTz = typeof timezone === 'string' && timezone.trim() !== '';
    const cleanTimezone = hasExplicitTz ? validateTimezone(timezone) : sys.timezone;
    const useSystemRegional = hasExplicitTz && cleanTimezone !== sys.timezone ? 0 : 1;

    const passwordHash = hashPassword(password);
    const createdAt = utcNowIso();

    try {
      const info = db
        .prepare(
          'INSERT INTO users (username, title, given_name, middle_names, family_name, suffix, is_mononym, name_order, full_name, display_name, password_hash, role, is_disabled, use_system_regional, country, timezone, locale, date_format, time_format, default_currency, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          cleanUsername,
          name.title,
          name.givenName,
          name.middleNames,
          name.familyName,
          name.suffix,
          name.isMononym ? 1 : 0,
          name.nameOrder,
          fullName,
          formatted,
          passwordHash,
          cleanRole,
          useSystemRegional,
          sys.country,
          cleanTimezone,
          sys.locale,
          sys.dateFormat,
          sys.timeFormat,
          sys.defaultCurrency,
          createdAt
        );
      return resolveUserRow(selectUserById.get(Number(info.lastInsertRowid)));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That username or email is already registered.', 409);
      }
      throw err;
    }
  }

  function register(params) {
    const role = hasUsers() ? 'user' : 'admin';
    const user = insertUserRecord({ ...params, role });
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
      user: resolveUserRow(row),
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

    return resolveUserRow(row);
  }

  function logout(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return;
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
  }

  function listUsers() {
    const sys = getSystemSettings();
    return selectAllUsers.all().map((row) => mapUser(row, sys));
  }

  function createUser(params = {}) {
    return insertUserRecord({ role: 'user', ...params });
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
    const existing = resolveUserRow(existingRow);

    const nextUsername =
      updates.username !== undefined ? validateUsername(updates.username) : existing.username;

    const nextName = normalizeStructuredName(updates, existing);
    if (!nextName.givenName && !nextName.familyName) {
      nextName.givenName = nextUsername;
      nextName.isMononym = true;
    }
    const nextFullName = formatPersonalName({
      givenName: nextName.givenName,
      middleNames: nextName.middleNames,
      familyName: nextName.familyName,
      isMononym: nextName.isMononym,
      nameOrder: nextName.nameOrder,
      fallbackUsername: nextUsername,
    });
    const nextFormattedName = formatPersonalName({ ...nextName, fallbackUsername: nextUsername });

    const nextRole = updates.role !== undefined ? validateRole(updates.role) : existing.role;
    const nextIsDisabled =
      updates.isDisabled !== undefined ? Boolean(updates.isDisabled) : existing.isDisabled;
    const nextTimezone =
      updates.timezone !== undefined ? validateTimezone(updates.timezone) : existing.timezone;
    const nextUseSystemRegional =
      updates.timezone !== undefined && nextTimezone !== existing.timezone
        ? 0
        : existing.useSystemRegional
          ? 1
          : 0;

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
    Object.assign(changes, diffStructuredName(existing, nextName, nextFormattedName));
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
          'UPDATE users SET username = ?, title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?, role = ?, is_disabled = ?, has_default_password = 0, use_system_regional = ?, timezone = ?, password_hash = ? WHERE id = ?'
        ).run(
          nextUsername,
          nextName.title,
          nextName.givenName,
          nextName.middleNames,
          nextName.familyName,
          nextName.suffix,
          nextName.isMononym ? 1 : 0,
          nextName.nameOrder,
          nextFullName,
          nextFormattedName,
          nextRole,
          nextIsDisabled ? 1 : 0,
          nextUseSystemRegional,
          nextTimezone,
          nextPasswordHash,
          id
        );
      } else {
        db.prepare(
          'UPDATE users SET username = ?, title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?, role = ?, is_disabled = ?, use_system_regional = ?, timezone = ? WHERE id = ?'
        ).run(
          nextUsername,
          nextName.title,
          nextName.givenName,
          nextName.middleNames,
          nextName.familyName,
          nextName.suffix,
          nextName.isMononym ? 1 : 0,
          nextName.nameOrder,
          nextFullName,
          nextFormattedName,
          nextRole,
          nextIsDisabled ? 1 : 0,
          nextUseSystemRegional,
          nextTimezone,
          id
        );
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
      user: resolveUserRow(selectUserById.get(id)),
      previous: existing,
      changes,
    };
  }

  function updateUser(targetUserId, updates = {}, actingUserId = null) {
    return updateUserWithDiff(targetUserId, updates, actingUserId).user;
  }

  function computeRegionalValues(existing, updates) {
    const hasCountryChange = updates.country !== undefined;
    const nextCountry = hasCountryChange ? validateCountry(updates.country) : existing.country;
    const preset = COUNTRY_PRESETS[nextCountry];
    const usePresetFallback = hasCountryChange && nextCountry !== existing.country;

    return {
      country: nextCountry,
      timezone:
        updates.timezone !== undefined
          ? validateTimezone(updates.timezone)
          : usePresetFallback
            ? preset.timezone
            : existing.timezone,
      locale:
        updates.locale !== undefined
          ? validateLocale(updates.locale)
          : usePresetFallback
            ? preset.locale
            : existing.locale,
      dateFormat:
        updates.dateFormat !== undefined
          ? validateDateFormat(updates.dateFormat)
          : usePresetFallback
            ? preset.dateFormat
            : existing.dateFormat,
      timeFormat:
        updates.timeFormat !== undefined
          ? validateTimeFormat(updates.timeFormat)
          : usePresetFallback
            ? preset.timeFormat
            : existing.timeFormat,
      defaultCurrency:
        updates.defaultCurrency !== undefined
          ? validateCurrencyCode(updates.defaultCurrency)
          : usePresetFallback
            ? preset.defaultCurrency
            : existing.defaultCurrency,
    };
  }

  function updateSystemSettingsWithDiff(updates = {}) {
    const existing = getSystemSettings();
    const next = computeRegionalValues(existing, updates);

    const changes = {};
    for (const key of [
      'country',
      'timezone',
      'locale',
      'dateFormat',
      'timeFormat',
      'defaultCurrency',
    ]) {
      if (next[key] !== existing[key]) {
        changes[key] = { from: existing[key], to: next[key] };
      }
    }

    db.prepare(`
      UPDATE system_settings
      SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?, updated_at = ?
      WHERE id = 1
    `).run(
      next.country,
      next.timezone,
      next.locale,
      next.dateFormat,
      next.timeFormat,
      next.defaultCurrency,
      utcNowIso()
    );

    return {
      systemSettings: getSystemSettings(),
      changes,
    };
  }

  function diffStructuredName(existing, nextName, nextFormattedName) {
    const changes = {};
    if (nextName.title !== existing.title) {
      changes.title = { from: existing.title || '(none)', to: nextName.title || '(none)' };
    }
    if (nextName.givenName !== existing.givenName) {
      changes.givenName = {
        from: existing.givenName || '(none)',
        to: nextName.givenName || '(none)',
      };
    }
    if (nextName.middleNames !== existing.middleNames) {
      changes.middleNames = {
        from: existing.middleNames || '(none)',
        to: nextName.middleNames || '(none)',
      };
    }
    if (nextName.familyName !== existing.familyName) {
      changes.familyName = {
        from: existing.familyName || '(none)',
        to: nextName.familyName || '(none)',
      };
    }
    if (nextName.suffix !== existing.suffix) {
      changes.suffix = { from: existing.suffix || '(none)', to: nextName.suffix || '(none)' };
    }
    if (Boolean(nextName.isMononym) !== Boolean(existing.isMononym)) {
      changes.isMononym = { from: Boolean(existing.isMononym), to: Boolean(nextName.isMononym) };
    }
    if (nextName.nameOrder !== existing.nameOrder) {
      changes.nameOrder = { from: existing.nameOrder, to: nextName.nameOrder };
    }
    if (nextFormattedName !== existing.formattedName) {
      changes.fullName = { from: existing.formattedName, to: nextFormattedName };
    }
    return changes;
  }

  function updateUserRegionalSettingsWithDiff(userId, updates = {}) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    const existingRow = selectUserById.get(id);
    if (!existingRow) {
      throw new LedgerError('User not found.', 404);
    }

    const existing = resolveUserRow(existingRow);
    const changes = {};

    if (updates.useSystemRegional === true) {
      const sys = getSystemSettings();
      if (!existing.useSystemRegional) {
        changes.useSystemRegional = { from: false, to: true };
      }
      for (const key of [
        'country',
        'timezone',
        'locale',
        'dateFormat',
        'timeFormat',
        'defaultCurrency',
      ]) {
        if (sys[key] !== existing[key]) {
          changes[key] = { from: existing[key], to: sys[key] };
        }
      }

      db.prepare(`
        UPDATE users
        SET use_system_regional = 1, country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?
        WHERE id = ?
      `).run(
        sys.country,
        sys.timezone,
        sys.locale,
        sys.dateFormat,
        sys.timeFormat,
        sys.defaultCurrency,
        id
      );
      return { user: resolveUserRow(selectUserById.get(id)), changes };
    }

    const next = computeRegionalValues(existing, updates);
    if (existing.useSystemRegional) {
      changes.useSystemRegional = { from: true, to: false };
    }
    for (const key of [
      'country',
      'timezone',
      'locale',
      'dateFormat',
      'timeFormat',
      'defaultCurrency',
    ]) {
      if (next[key] !== existing[key]) {
        changes[key] = { from: existing[key], to: next[key] };
      }
    }

    db.prepare(`
      UPDATE users
      SET use_system_regional = 0, country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?
      WHERE id = ?
    `).run(
      next.country,
      next.timezone,
      next.locale,
      next.dateFormat,
      next.timeFormat,
      next.defaultCurrency,
      id
    );

    return { user: resolveUserRow(selectUserById.get(id)), changes };
  }

  function updateUserRegionalSettings(userId, updates = {}) {
    return updateUserRegionalSettingsWithDiff(userId, updates).user;
  }

  function updateMyProfileWithDiff(userId, updates = {}) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    const existingRow = selectUserById.get(id);
    if (!existingRow) {
      throw new LedgerError('User not found.', 404);
    }
    const existing = resolveUserRow(existingRow);

    const nextName = normalizeStructuredName(updates, existing);
    if (nextName.isMononym && !nextName.givenName) {
      throw new LedgerError('Name is required.');
    }
    if (!nextName.isMononym && !nextName.givenName && !nextName.familyName) {
      throw new LedgerError('Enter at least a first/given name or surname.');
    }

    const fullName = formatPersonalName({
      givenName: nextName.givenName,
      middleNames: nextName.middleNames,
      familyName: nextName.familyName,
      isMononym: nextName.isMononym,
      nameOrder: nextName.nameOrder,
      fallbackUsername: existing.username,
    });
    const formatted = formatPersonalName({ ...nextName, fallbackUsername: existing.username });
    const changes = diffStructuredName(existing, nextName, formatted);

    db.prepare(`
      UPDATE users
      SET title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?
      WHERE id = ?
    `).run(
      nextName.title,
      nextName.givenName,
      nextName.middleNames,
      nextName.familyName,
      nextName.suffix,
      nextName.isMononym ? 1 : 0,
      nextName.nameOrder,
      fullName,
      formatted,
      id
    );
    return { user: resolveUserRow(selectUserById.get(id)), changes };
  }

  function updateMyProfile(userId, updates = {}) {
    return updateMyProfileWithDiff(userId, updates).user;
  }

  function changeMyPassword(userId, { currentPassword, newPassword } = {}, currentRawToken = '') {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw new LedgerError('Current password is required.');
    }
    validatePassword(newPassword);

    const row = db
      .prepare(
        'SELECT id, password_hash AS passwordHash, has_default_password AS hasDefaultPassword FROM users WHERE id = ?'
      )
      .get(id);
    if (!row) {
      throw new LedgerError('User not found.', 404);
    }

    if (!verifyPassword(currentPassword, row.passwordHash)) {
      throw new LedgerError('Current password is incorrect.', 401);
    }

    const clearedDefaultPassword = Boolean(row.hasDefaultPassword);
    let otherSessionsRevoked = 0;

    const nextHash = hashPassword(newPassword);
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare('UPDATE users SET password_hash = ?, has_default_password = 0 WHERE id = ?').run(
        nextHash,
        id
      );
      if (currentRawToken) {
        const delInfo = db
          .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
          .run(id, hashToken(currentRawToken));
        otherSessionsRevoked = Number(delInfo?.changes || 0);
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    return {
      ok: true,
      user: resolveUserRow(selectUserById.get(id)),
      clearedDefaultPassword,
      otherSessionsRevoked,
    };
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
    getSystemSettings,
    updateSystemSettingsWithDiff,
    updateUserRegionalSettings,
    updateUserRegionalSettingsWithDiff,
    updateMyProfile,
    updateMyProfileWithDiff,
    changeMyPassword,
  };
}
