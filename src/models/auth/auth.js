/**
 * Authentication, session management, role-based access control (RBAC),
 * separation-of-duties enforcement, regional/system settings, user profiles,
 * and scoped API service tokens.
 */

import crypto from 'node:crypto';
import {
  DEFAULT_TIMEZONE,
  normalizeUtcTimestamp,
  runInTransaction,
  retireFirstRunSetupTokenFile,
  utcNowIso,
  verifySetupTokenHash,
} from '../ledger/db.js';
import { LedgerError } from '../ledger/ledger.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  validatePasswordPolicy,
  isDevelopmentWeakPasswordMode,
  getEffectiveMinPasswordLength,
} from './password-policy.js';
import {
  DEFAULT_USER_ROLE,
  LEGACY_ROLE_ALIASES,
  normalizePermissionsList,
  PERMISSIONS,
  PREDEFINED_ROLES,
} from './permissions.js';
import { COUNTRY_PRESETS, DATE_FORMATS, TIME_FORMATS } from '../../../public/regional.js';

export { hashPassword, verifyPassword, PERMISSIONS, PREDEFINED_ROLES };
export const SESSION_COOKIE_NAME = 'entry_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const USER_ROLES = PREDEFINED_ROLES.map((r) => r.key);
export const NAME_ORDERS = ['given_first', 'family_first'];
export const ERP_APP_KEYS = ['entry', 'leases', 'loans', 'stock', 'payroll', 'leasing', 'receivables'];
export const ERP_APP_LABELS = {
  entry: 'Entry.Books',
  leases: 'Entry.Lease',
  loans: 'Entry.Loan',
  stock: 'Entry.Stock',
  payroll: 'Entry.Pay',
  leasing: 'erp.leasing',
  receivables: 'Entry.Receivables',
};

const PREDEFINED_ROLE_ORDER = new Map(PREDEFINED_ROLES.map((r, i) => [r.key, i]));
const PREDEFINED_ROLE_CATEGORY = new Map(PREDEFINED_ROLES.map((r) => [r.key, r.category || 'operations']));
const ADMIN_ROLE_KEYS = new Set(
  PREDEFINED_ROLES.filter((r) => r.category === 'administration').map((r) => r.key)
);
const ADMIN_DUTY_PERMISSIONS = new Set([
  'users.manage',
  'roles.manage',
  'settings.system',
  'tokens.manage',
  'systems.create',
  'systems.delete',
  'audit.view',
]);
const ADMIN_ONLY_PERMISSIONS = new Set([
  'users.manage',
  'roles.manage',
  'settings.system',
  'tokens.manage',
  'systems.create',
  'systems.delete',
]);

function parseRolePermissions(jsonStr) {
  try {
    const parsed = JSON.parse(jsonStr || '[]');
    return normalizePermissionsList(parsed);
  } catch {
    return [];
  }
}

function mapRoleRow(row) {
  if (!row) return null;
  const isSystem = Boolean(row.isSystem);
  return {
    key: row.key,
    name: row.name,
    category: PREDEFINED_ROLE_CATEGORY.get(row.key) || (isSystem ? 'operations' : 'custom'),
    description: row.description || '',
    isSystem,
    permissions: parseRolePermissions(row.permissionsJson),
    userCount: row.userCount !== undefined ? Number(row.userCount) : undefined,
    createdAt: normalizeUtcTimestamp(row.createdAt),
    updatedAt: normalizeUtcTimestamp(row.updatedAt),
  };
}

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
  const clean = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : 'AUD';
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

export const MAX_SYSTEM_LOGO_BYTES = 512 * 1024;

function detectLogoMimeFromMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return '';
}

export function parseAndValidateLogoDataUrl(raw) {
  if (raw === null || raw === undefined || raw === '') {
    return { dataUrl: '', mimeType: '', buffer: null, byteLength: 0 };
  }
  if (typeof raw !== 'string') {
    throw new LedgerError('Logo must be a PNG, JPEG, WebP, or GIF image.', 400);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { dataUrl: '', mimeType: '', buffer: null, byteLength: 0 };
  }
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) {
    throw new LedgerError(
      'Unsupported logo format. Please upload a PNG, JPEG, WebP, or GIF image (SVG is not allowed).',
      400
    );
  }
  const declaredMime = match[1].toLowerCase();
  const base64Clean = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Clean, 'base64');
  if (!buffer.length) {
    throw new LedgerError('Logo image is empty.', 400);
  }
  if (buffer.length > MAX_SYSTEM_LOGO_BYTES) {
    throw new LedgerError(
      `Logo image is too large (${Math.ceil(buffer.length / 1024)} KB). Maximum allowed size is 512 KB.`,
      400
    );
  }
  const detectedMime = detectLogoMimeFromMagic(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    throw new LedgerError(
      'Logo file content does not match a valid PNG, JPEG, WebP, or GIF image.',
      400
    );
  }
  return {
    dataUrl: `data:${detectedMime};base64,${buffer.toString('base64')}`,
    mimeType: detectedMime,
    buffer,
    byteLength: buffer.length,
  };
}

function mapSystemSettings(row) {
  return {
    country: row?.country || 'INTL',
    timezone: row?.timezone || DEFAULT_TIMEZONE,
    locale: row?.locale || 'en-US',
    dateFormat: row?.dateFormat || 'YMD',
    timeFormat: row?.timeFormat || '24h',
    defaultCurrency: row?.defaultCurrency || 'AUD',
    logoDataUrl: row?.logoDataUrl || '',
    minPasswordLength: isDevelopmentWeakPasswordMode() ? 1 : Number(row?.minPasswordLength ?? 8),
    rejectCommonPasswords: row?.rejectCommonPasswords === undefined ? true : Boolean(row.rejectCommonPasswords),
    loginMaxAttempts: Number(row?.loginMaxAttempts ?? 5),
    loginLockoutMinutes: Number(row?.loginLockoutMinutes ?? 15),
    disableLoginLockout: Boolean(row?.disableLoginLockout),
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

function mapUser(row, sysSettings, allowedLedgerIds = [], activeDutyOverride = null, allowedAppKeys = []) {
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

  const operationalRole = row.role || DEFAULT_USER_ROLE;
  const explicitAdminRole = row.adminRole || null;
  const effectiveAdminRole =
    explicitAdminRole || (ADMIN_ROLE_KEYS.has(operationalRole) ? operationalRole : null);
  const hasAdminDuty = Boolean(effectiveAdminRole);
  const isDedicatedMasterAdmin =
    ADMIN_ROLE_KEYS.has(operationalRole) && Boolean(explicitAdminRole) && Boolean(row.hasSeparateAdminPassword);
  const hasOperationalDuty =
    !isDedicatedMasterAdmin && (!ADMIN_ROLE_KEYS.has(operationalRole) || operationalRole === 'admin');

  const rawDuty = activeDutyOverride || row.activeDuty || null;
  const activeDuty =
    rawDuty === 'admin' && hasAdminDuty
      ? 'admin'
      : rawDuty === 'operator' && hasOperationalDuty
        ? 'operator'
        : hasOperationalDuty
          ? 'operator'
          : 'admin';

  const usingExplicitAdmin = activeDuty === 'admin' && Boolean(explicitAdminRole);
  const roleKey = usingExplicitAdmin ? explicitAdminRole : operationalRole;
  const roleName = usingExplicitAdmin
    ? row.adminRoleName || explicitAdminRole
    : row.roleName || operationalRole;
  const roleIsSystem = usingExplicitAdmin
    ? row.adminRoleIsSystem !== undefined
      ? Boolean(row.adminRoleIsSystem)
      : true
    : row.roleIsSystem !== undefined
      ? Boolean(row.roleIsSystem)
      : true;
  const permsJson = usingExplicitAdmin ? row.adminRolePermissionsJson : row.rolePermissionsJson;
  let permissions = permsJson ? parseRolePermissions(permsJson) : [];

  // Strict Separation of Duties enforcement per active duty session:
  // - Admin Duty sessions can NEVER perform operational bookkeeping tasks (posting, voiding, cash, AP/AR, payroll, etc.)
  // - Operational Duty sessions can NEVER perform administrative tasks (users, roles, system settings, creating/deleting systems)
  if (rawDuty === 'admin' || (activeDuty === 'admin' && isDedicatedMasterAdmin)) {
    if (roleKey !== 'compliance_officer') {
      permissions = permissions.filter((p) => ADMIN_DUTY_PERMISSIONS.has(p));
    }
  } else if (rawDuty === 'operator') {
    permissions = permissions.filter((p) => !ADMIN_ONLY_PERMISSIONS.has(p));
  }
  const allSystemsAccess =
    roleKey === 'admin' || activeDuty === 'admin'
      ? true
      : row.allSystemsAccess === undefined
        ? true
        : Boolean(row.allSystemsAccess);
  const normalizedLedgerIds =
    allSystemsAccess || !Array.isArray(allowedLedgerIds)
      ? []
      : allowedLedgerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  const allAppsAccess =
    roleKey === 'admin' || activeDuty === 'admin'
      ? true
      : row.allAppsAccess === undefined
        ? true
        : Boolean(row.allAppsAccess);
  const normalizedAppKeys =
    allAppsAccess || !Array.isArray(allowedAppKeys)
      ? []
      : allowedAppKeys
          .map((k) => String(k || '').trim().toLowerCase())
          .filter((k) => ERP_APP_KEYS.includes(k));

  return {
    id: Number(row.id),
    username: row.username,
    email: row.email || '',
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
    activeDuty,
    role: roleKey,
    roleName,
    roleIsSystem,
    operationalRole,
    operationalRoleName: row.roleName || operationalRole,
    adminRole: explicitAdminRole,
    adminRoleName: explicitAdminRole ? row.adminRoleName || explicitAdminRole : null,
    hasAdminDuty,
    hasOperationalDuty,
    hasSeparateAdminPassword: Boolean(row.hasSeparateAdminPassword),
    permissions,
    allSystemsAccess,
    allowedLedgerIds: normalizedLedgerIds,
    allAppsAccess,
    allowedAppKeys: normalizedAppKeys,
    isDisabled: Boolean(row.isDisabled),
    hasDefaultPassword: Boolean(row.hasDefaultPassword),
    mustChangePassword: Boolean(row.mustChangePassword),
    pendingAdminConfirmation: Boolean(row.pendingAdminConfirmation),
    useSystemRegional,
    country: effective.country || 'INTL',
    timezone: effective.timezone || DEFAULT_TIMEZONE,
    locale: effective.locale || 'en-US',
    dateFormat: effective.dateFormat || 'YMD',
    timeFormat: effective.timeFormat || '24h',
    defaultCurrency: effective.defaultCurrency || 'AUD',
    theme: row.theme === 'dark' || row.theme === 'auto' ? row.theme : 'light',
    createdAt: normalizeUtcTimestamp(row.createdAt),
  };
}

function validateUsername(username) {
  const clean = typeof username === 'string' ? username.trim() : '';
  if (clean.length < 3 || clean.length > 80 || /\s/.test(clean)) {
    throw new LedgerError('Username must be 3–80 characters with no spaces.');
  }
  return clean;
}

function validateEmail(email) {
  const clean = typeof email === 'string' ? email.trim() : '';
  if (!clean) return '';
  if (clean.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    throw new LedgerError('Enter a valid email address (or leave blank).');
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
  const minLen = getEffectiveMinPasswordLength(8);
  if (typeof password !== 'string' || password.length < minLen || password.length > 128) {
    throw new LedgerError(`Password must be ${minLen}–128 characters long.`);
  }
  return password;
}

function validateRoleKeyFormat(key) {
  const clean = typeof key === 'string' ? key.trim().toLowerCase() : '';
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(clean)) {
    throw new LedgerError(
      'Role key must be 2–32 lowercase characters starting with a letter (a-z, 0-9, -, _).'
    );
  }
  return clean;
}

export function createAuth(db) {
  const selectRoleByKey = db.prepare(`
    SELECT
      r.key,
      r.name,
      r.description,
      r.is_system AS isSystem,
      r.permissions_json AS permissionsJson,
      r.created_at AS createdAt,
      r.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM users u WHERE u.role = r.key) AS userCount
    FROM roles r
    WHERE r.key = ?
  `);

  const selectAllRoles = db.prepare(`
    SELECT
      r.key,
      r.name,
      r.description,
      r.is_system AS isSystem,
      r.permissions_json AS permissionsJson,
      r.created_at AS createdAt,
      r.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM users u WHERE u.role = r.key) AS userCount
    FROM roles r
  `);

  function listRoles() {
    const roles = selectAllRoles.all().map(mapRoleRow);
    return roles.sort((a, b) => {
      if (a.isSystem && !b.isSystem) return -1;
      if (!a.isSystem && b.isSystem) return 1;
      if (a.isSystem && b.isSystem) {
        return (PREDEFINED_ROLE_ORDER.get(a.key) ?? 99) - (PREDEFINED_ROLE_ORDER.get(b.key) ?? 99);
      }
      return a.name.localeCompare(b.name);
    });
  }

  function getRole(key) {
    const clean = typeof key === 'string' ? key.trim().toLowerCase() : '';
    if (!clean) return null;
    return mapRoleRow(selectRoleByKey.get(clean));
  }

  function validateRole(role) {
    const raw = typeof role === 'string' ? role.trim().toLowerCase() : '';
    const mapped = LEGACY_ROLE_ALIASES[raw] || raw;
    if (!mapped) {
      throw new LedgerError('Role is required.');
    }
    const existing = selectRoleByKey.get(mapped);
    if (!existing) {
      const validKeys = listRoles().map((r) => r.key).join(', ');
      throw new LedgerError(`Unknown role "${role}". Available roles: ${validKeys}.`);
    }
    return existing.key;
  }

  function createRole({ key, name, description = '', permissions = [] } = {}) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (cleanName.length < 2 || cleanName.length > 60) {
      throw new LedgerError('Role name must be 2–60 characters long.');
    }
    const derivedKey =
      typeof key === 'string' && key.trim()
        ? key
        : cleanName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
    const cleanKey = validateRoleKeyFormat(derivedKey);
    const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 300) : '';
    const cleanPerms = normalizePermissionsList(permissions);
    if (cleanPerms.length === 0) {
      throw new LedgerError('Select at least one permission for the custom role.');
    }

    if (selectRoleByKey.get(cleanKey)) {
      throw new LedgerError(`A role with key "${cleanKey}" already exists.`, 409);
    }

    const now = utcNowIso();
    db.prepare(`
      INSERT INTO roles (key, name, description, is_system, permissions_json, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?, ?)
    `).run(cleanKey, cleanName, cleanDesc, JSON.stringify(cleanPerms), now, now);

    return getRole(cleanKey);
  }

  function updateRoleWithDiff(key, updates = {}) {
    const cleanKey = typeof key === 'string' ? key.trim().toLowerCase() : '';
    const existing = getRole(cleanKey);
    if (!existing) {
      throw new LedgerError('Role not found.', 404);
    }
    if (existing.isSystem) {
      throw new LedgerError(
        'Predefined system roles cannot be modified. Create a custom role instead.',
        400
      );
    }

    const nextName =
      updates.name !== undefined ? String(updates.name).trim() : existing.name;
    if (nextName.length < 2 || nextName.length > 60) {
      throw new LedgerError('Role name must be 2–60 characters long.');
    }
    const nextDesc =
      updates.description !== undefined
        ? String(updates.description).trim().slice(0, 300)
        : existing.description;
    const nextPerms =
      updates.permissions !== undefined
        ? normalizePermissionsList(updates.permissions)
        : existing.permissions;
    if (nextPerms.length === 0) {
      throw new LedgerError('Select at least one permission for the custom role.');
    }

    const changes = {};
    if (nextName !== existing.name) {
      changes.name = { from: existing.name, to: nextName };
    }
    if (nextDesc !== existing.description) {
      changes.description = { from: existing.description || '(none)', to: nextDesc || '(none)' };
    }
    const prevSet = new Set(existing.permissions);
    const nextSet = new Set(nextPerms);
    const added = nextPerms.filter((p) => !prevSet.has(p));
    const removed = existing.permissions.filter((p) => !nextSet.has(p));
    if (added.length > 0) changes.permissionsAdded = added;
    if (removed.length > 0) changes.permissionsRemoved = removed;

    db.prepare(`
      UPDATE roles
      SET name = ?, description = ?, permissions_json = ?, updated_at = ?
      WHERE key = ?
    `).run(nextName, nextDesc, JSON.stringify(nextPerms), utcNowIso(), existing.key);

    return { role: getRole(existing.key), changes };
  }

  function deleteRole(key) {
    const cleanKey = typeof key === 'string' ? key.trim().toLowerCase() : '';
    const existing = getRole(cleanKey);
    if (!existing) {
      throw new LedgerError('Role not found.', 404);
    }
    if (existing.isSystem) {
      throw new LedgerError('Predefined system roles cannot be deleted.', 400);
    }
    if (existing.userCount > 0) {
      throw new LedgerError(
        `Cannot delete "${existing.name}" because ${existing.userCount} user(s) are assigned to it. Reassign those users first.`,
        409
      );
    }

    db.prepare('DELETE FROM roles WHERE key = ?').run(existing.key);
    return { deletedKey: existing.key, deletedName: existing.name };
  }
  const selectSystemSettings = db.prepare(`
    SELECT
      country,
      timezone,
      locale,
      date_format AS dateFormat,
      time_format AS timeFormat,
      default_currency AS defaultCurrency,
      logo_data_url AS logoDataUrl,
      min_password_length AS minPasswordLength,
      reject_common_passwords AS rejectCommonPasswords,
      login_max_attempts AS loginMaxAttempts,
      login_lockout_minutes AS loginLockoutMinutes,
      disable_login_lockout AS disableLoginLockout,
      updated_at AS updatedAt
    FROM system_settings
    WHERE id = 1
  `);

  function getSystemSettings() {
    return mapSystemSettings(selectSystemSettings.get());
  }

  function enforcePasswordPolicy(password, username = '') {
    const sys = getSystemSettings();
    const result = validatePasswordPolicy(password, {
      username,
      minLength: sys.minPasswordLength,
      rejectCommon: sys.rejectCommonPasswords,
    });
    if (!result.valid) {
      throw new LedgerError(result.error, 400);
    }
    return password;
  }

  const selectUserLedgerIds = db.prepare(`
    SELECT ledger_id AS ledgerId
    FROM user_ledger_access
    WHERE user_id = ?
    ORDER BY ledger_id ASC
  `);

  const selectAllUserLedgerAccess = db.prepare(`
    SELECT user_id AS userId, ledger_id AS ledgerId
    FROM user_ledger_access
    ORDER BY ledger_id ASC
  `);

  function getUserExplicitLedgerIds(userId) {
    return selectUserLedgerIds.all(Number(userId)).map((r) => Number(r.ledgerId));
  }

  function getAllUserLedgerAccessMap() {
    const map = new Map();
    for (const r of selectAllUserLedgerAccess.all()) {
      const uid = Number(r.userId);
      if (!map.has(uid)) map.set(uid, []);
      map.get(uid).push(Number(r.ledgerId));
    }
    return map;
  }

  function normalizeAllowedLedgerIds(ledgerIds) {
    if (!Array.isArray(ledgerIds)) {
      return [];
    }
    const unique = [
      ...new Set(
        ledgerIds
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ].sort((a, b) => a - b);

    if (unique.length === 0) {
      return [];
    }

    const existingRows = db.prepare('SELECT id FROM ledgers').all();
    const validSet = new Set(existingRows.map((r) => Number(r.id)));
    for (const id of unique) {
      if (!validSet.has(id)) {
        throw new LedgerError(`Bookkeeping system #${id} does not exist.`, 400);
      }
    }
    return unique;
  }

  function grantUserLedgerAccess(userId, ledgerId) {
    const uid = Number(userId);
    const lid = Number(ledgerId);
    if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(lid) || lid <= 0) {
      return;
    }
    db.prepare(
      'INSERT OR IGNORE INTO user_ledger_access (user_id, ledger_id, created_at) VALUES (?, ?, ?)'
    ).run(uid, lid, utcNowIso());
  }

  function userCanAccessLedger(user, ledgerId) {
    if (!user) return false;
    if (user.role === 'admin' || user.allSystemsAccess) return true;
    const lid = Number(ledgerId);
    if (!Number.isInteger(lid) || lid <= 0) return false;
    return Array.isArray(user.allowedLedgerIds) && user.allowedLedgerIds.includes(lid);
  }

  function filterLedgersForUser(user, allLedgers = []) {
    if (!user) return [];
    if (user.role === 'admin' || user.allSystemsAccess) return allLedgers;
    const allowed = new Set((user.allowedLedgerIds || []).map((id) => Number(id)));
    return allLedgers.filter((l) => allowed.has(Number(l.id)));
  }

  function describeSystemAccess(allSystemsAccess, ledgerIds, ledgerNameMap) {
    if (allSystemsAccess) return 'All systems';
    if (!ledgerIds || ledgerIds.length === 0) return 'No systems';
    return ledgerIds.map((id) => ledgerNameMap.get(id) || `#${id}`).join(', ');
  }

  function getUserExplicitAppKeys(userId) {
    return db
      .prepare('SELECT app_key AS appKey FROM user_app_access WHERE user_id = ? ORDER BY app_key ASC')
      .all(Number(userId))
      .map((r) => String(r.appKey));
  }

  function normalizeAllowedAppKeys(rawKeys) {
    if (!Array.isArray(rawKeys)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of rawKeys) {
      const key = String(raw || '').trim().toLowerCase();
      if (!ERP_APP_KEYS.includes(key)) {
        throw new LedgerError(`Unknown Entry.ERP app key "${raw}".`, 400);
      }
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
    return out;
  }

  function userCanAccessApp(user, appKey) {
    if (!user) return false;
    const key = String(appKey || '').trim().toLowerCase();
    if (!ERP_APP_KEYS.includes(key)) return false;
    if (user.role === 'admin' || user.activeDuty === 'admin' || user.allAppsAccess !== false) {
      return true;
    }
    return Array.isArray(user.allowedAppKeys) && user.allowedAppKeys.includes(key);
  }

  function describeAppAccess(allAppsAccess, appKeys) {
    if (allAppsAccess) return 'All Entry.ERP apps';
    if (!appKeys || appKeys.length === 0) return 'No apps';
    return appKeys.map((k) => ERP_APP_LABELS[k] || k).join(', ');
  }

  function resolveUserRow(row, activeDutyOverride = null) {
    if (!row) return null;
    return mapUser(
      row,
      getSystemSettings(),
      getUserExplicitLedgerIds(Number(row.id)),
      activeDutyOverride,
      getUserExplicitAppKeys(Number(row.id))
    );
  }

  const selectUserById = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.email,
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
      r.name AS roleName,
      r.is_system AS roleIsSystem,
      r.permissions_json AS rolePermissionsJson,
      u.admin_role AS adminRole,
      ar.name AS adminRoleName,
      ar.is_system AS adminRoleIsSystem,
      ar.permissions_json AS adminRolePermissionsJson,
      (u.admin_password_hash IS NOT NULL AND u.admin_password_hash != '') AS hasSeparateAdminPassword,
      u.all_systems_access AS allSystemsAccess,
      u.all_apps_access AS allAppsAccess,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.must_change_password AS mustChangePassword,
      u.pending_admin_confirmation AS pendingAdminConfirmation,
      u.use_system_regional AS useSystemRegional,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.theme AS theme,
      u.created_at AS createdAt
    FROM users u
    LEFT JOIN roles r ON r.key = u.role
    LEFT JOIN roles ar ON ar.key = u.admin_role
    WHERE u.id = ?
  `);

  const selectUserByUsername = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.email,
      u.title,
      u.given_name AS givenName,
      u.middle_names AS middleNames,
      u.family_name AS familyName,
      u.suffix,
      u.is_mononym AS isMononym,
      u.name_order AS nameOrder,
      u.full_name AS fullName,
      u.display_name AS displayName,
      u.password_hash AS passwordHash,
      u.admin_password_hash AS adminPasswordHash,
      u.role,
      r.name AS roleName,
      r.is_system AS roleIsSystem,
      r.permissions_json AS rolePermissionsJson,
      u.admin_role AS adminRole,
      ar.name AS adminRoleName,
      ar.is_system AS adminRoleIsSystem,
      ar.permissions_json AS adminRolePermissionsJson,
      (u.admin_password_hash IS NOT NULL AND u.admin_password_hash != '') AS hasSeparateAdminPassword,
      u.all_systems_access AS allSystemsAccess,
      u.all_apps_access AS allAppsAccess,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.must_change_password AS mustChangePassword,
      u.pending_admin_confirmation AS pendingAdminConfirmation,
      u.use_system_regional AS useSystemRegional,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.theme AS theme,
      u.created_at AS createdAt
    FROM users u
    LEFT JOIN roles r ON r.key = u.role
    LEFT JOIN roles ar ON ar.key = u.admin_role
    WHERE u.username = ?
  `);

  const selectUserByEmail = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.email,
      u.title,
      u.given_name AS givenName,
      u.middle_names AS middleNames,
      u.family_name AS familyName,
      u.suffix,
      u.is_mononym AS isMononym,
      u.name_order AS nameOrder,
      u.full_name AS fullName,
      u.display_name AS displayName,
      u.password_hash AS passwordHash,
      u.admin_password_hash AS adminPasswordHash,
      u.role,
      r.name AS roleName,
      r.is_system AS roleIsSystem,
      r.permissions_json AS rolePermissionsJson,
      u.admin_role AS adminRole,
      ar.name AS adminRoleName,
      ar.is_system AS adminRoleIsSystem,
      ar.permissions_json AS adminRolePermissionsJson,
      (u.admin_password_hash IS NOT NULL AND u.admin_password_hash != '') AS hasSeparateAdminPassword,
      u.all_systems_access AS allSystemsAccess,
      u.all_apps_access AS allAppsAccess,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.must_change_password AS mustChangePassword,
      u.pending_admin_confirmation AS pendingAdminConfirmation,
      u.use_system_regional AS useSystemRegional,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.theme AS theme,
      u.created_at AS createdAt
    FROM users u
    LEFT JOIN roles r ON r.key = u.role
    LEFT JOIN roles ar ON ar.key = u.admin_role
    WHERE u.email != '' AND LOWER(u.email) = LOWER(?)
  `);

  const selectAllUsers = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.email,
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
      r.name AS roleName,
      r.is_system AS roleIsSystem,
      r.permissions_json AS rolePermissionsJson,
      u.admin_role AS adminRole,
      ar.name AS adminRoleName,
      ar.is_system AS adminRoleIsSystem,
      ar.permissions_json AS adminRolePermissionsJson,
      (u.admin_password_hash IS NOT NULL AND u.admin_password_hash != '') AS hasSeparateAdminPassword,
      u.all_systems_access AS allSystemsAccess,
      u.all_apps_access AS allAppsAccess,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.must_change_password AS mustChangePassword,
      u.pending_admin_confirmation AS pendingAdminConfirmation,
      u.use_system_regional AS useSystemRegional,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.theme AS theme,
      u.created_at AS createdAt
    FROM users u
    LEFT JOIN roles r ON r.key = u.role
    LEFT JOIN roles ar ON ar.key = u.admin_role
    ORDER BY u.id ASC
  `);

  const selectSessionWithUser = db.prepare(`
    SELECT
      s.token_hash AS tokenHash,
      s.active_duty AS activeDuty,
      s.expires_at AS expiresAt,
      u.id,
      u.username,
      u.email,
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
      r.name AS roleName,
      r.is_system AS roleIsSystem,
      r.permissions_json AS rolePermissionsJson,
      u.admin_role AS adminRole,
      ar.name AS adminRoleName,
      ar.is_system AS adminRoleIsSystem,
      ar.permissions_json AS adminRolePermissionsJson,
      (u.admin_password_hash IS NOT NULL AND u.admin_password_hash != '') AS hasSeparateAdminPassword,
      u.all_systems_access AS allSystemsAccess,
      u.all_apps_access AS allAppsAccess,
      u.is_disabled AS isDisabled,
      u.has_default_password AS hasDefaultPassword,
      u.must_change_password AS mustChangePassword,
      u.pending_admin_confirmation AS pendingAdminConfirmation,
      u.use_system_regional AS useSystemRegional,
      u.country,
      u.timezone,
      u.locale,
      u.date_format AS dateFormat,
      u.time_format AS timeFormat,
      u.default_currency AS defaultCurrency,
      u.theme AS theme,
      u.created_at AS createdAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN roles r ON r.key = u.role
    LEFT JOIN roles ar ON ar.key = u.admin_role
    WHERE s.token_hash = ?
  `);

  function hasUsers() {
    const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
    return Number(row.count) > 0;
  }

  function createSession(userId, activeDuty = 'operator') {
    const nowIso = utcNowIso();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);

    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    const cleanDuty = activeDuty === 'admin' ? 'admin' : 'operator';

    db.prepare(
      'INSERT INTO sessions (token_hash, user_id, active_duty, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(tokenHash, userId, cleanDuty, expiresAt, nowIso);

    return { token, expiresAt, activeDuty: cleanDuty };
  }

  function insertUserRecord(params) {
    const { username, email, password, role, timezone } = params;
    const cleanUsername = validateUsername(username);
    const cleanEmail = validateEmail(email);
    enforcePasswordPolicy(password, cleanUsername);
    const cleanRole = validateRole(role);

    let cleanAdminRole = null;
    if (params.adminRole !== undefined && params.adminRole !== null && String(params.adminRole).trim() !== '') {
      cleanAdminRole = validateRole(params.adminRole);
    }
    let adminPasswordHash = null;
    if (cleanAdminRole) {
      const rawAdminPw = typeof params.adminPassword === 'string' ? params.adminPassword : '';
      if (!rawAdminPw) {
        throw new LedgerError(
          'A separate Admin Password (min 8 characters) is required when enabling Administrative duties.'
        );
      }
      enforcePasswordPolicy(rawAdminPw, cleanUsername);
      if (!isDevelopmentWeakPasswordMode() && rawAdminPw === password) {
        throw new LedgerError(
          'Admin Password must be different from the Operational Password for Separation of Duties.'
        );
      }
      adminPasswordHash = hashPassword(rawAdminPw);
    } else if (typeof params.adminPassword === 'string' && params.adminPassword.length > 0) {
      throw new LedgerError('Select an Administrative Role before setting an Admin Password.');
    }

    const requestedAllSystems =
      params.allSystemsAccess === undefined ? true : Boolean(params.allSystemsAccess);
    const effectiveAllSystems = cleanRole === 'admin' ? true : requestedAllSystems;
    const cleanAllowedLedgerIds = effectiveAllSystems
      ? []
      : normalizeAllowedLedgerIds(params.allowedLedgerIds);

    const requestedAllApps =
      params.allAppsAccess === undefined ? true : Boolean(params.allAppsAccess);
    const effectiveAllApps = cleanRole === 'admin' ? true : requestedAllApps;
    const cleanAllowedAppKeys = effectiveAllApps
      ? []
      : normalizeAllowedAppKeys(params.allowedAppKeys);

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
    const cleanTheme = params.theme === 'dark' || params.theme === 'auto' ? params.theme : 'light';

    const passwordHash = hashPassword(password);
    const createdAt = utcNowIso();

    try {
      const userId = runInTransaction(db, () => {
        const info = db
          .prepare(
            'INSERT INTO users (username, email, title, given_name, middle_names, family_name, suffix, is_mononym, name_order, full_name, display_name, password_hash, role, admin_role, admin_password_hash, all_systems_access, all_apps_access, is_disabled, use_system_regional, country, timezone, locale, date_format, time_format, default_currency, theme, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            cleanUsername,
            cleanEmail,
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
            cleanAdminRole,
            adminPasswordHash,
            effectiveAllSystems ? 1 : 0,
            effectiveAllApps ? 1 : 0,
            useSystemRegional,
            sys.country,
            cleanTimezone,
            sys.locale,
            sys.dateFormat,
            sys.timeFormat,
            sys.defaultCurrency,
            cleanTheme,
            createdAt
          );
        const insertedId = Number(info.lastInsertRowid);
        if (!effectiveAllSystems && cleanAllowedLedgerIds.length > 0) {
          const insertAccess = db.prepare(
            'INSERT INTO user_ledger_access (user_id, ledger_id, created_at) VALUES (?, ?, ?)'
          );
          for (const lid of cleanAllowedLedgerIds) {
            insertAccess.run(insertedId, lid, createdAt);
          }
        }
        if (!effectiveAllApps && cleanAllowedAppKeys.length > 0) {
          const insertAppAccess = db.prepare(
            'INSERT INTO user_app_access (user_id, app_key, created_at) VALUES (?, ?, ?)'
          );
          for (const appKey of cleanAllowedAppKeys) {
            insertAppAccess.run(insertedId, appKey, createdAt);
          }
        }
        return insertedId;
      });
      return resolveUserRow(selectUserById.get(userId));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError('That username or email is already registered.', 409);
      }
      throw err;
    }
  }

  function register(params) {
    const role = hasUsers() ? DEFAULT_USER_ROLE : 'admin';
    const user = insertUserRecord({ ...params, role });
    const session = createSession(user.id);
    return { user, ...session };
  }

  function login({ username, password, ledgerId, duty } = {}) {
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (!cleanUsername || typeof password !== 'string' || !password) {
      throw new LedgerError('Enter both username/email and password.', 400);
    }

    const row = selectUserByUsername.get(cleanUsername) || selectUserByEmail.get(cleanUsername);
    if (!row) {
      throw new LedgerError('Invalid username or password.', 401);
    }

    const hasAdminDuty = Boolean(row.adminRole) || ADMIN_ROLE_KEYS.has(row.role);
    const isDedicatedMasterAdmin =
      ADMIN_ROLE_KEYS.has(row.role) && Boolean(row.adminRole) && Boolean(row.adminPasswordHash);
    const hasOperationalDuty =
      !isDedicatedMasterAdmin && (!ADMIN_ROLE_KEYS.has(row.role) || row.role === 'admin');
    const rawDuty = typeof duty === 'string' ? duty.trim().toLowerCase() : '';
    let activeDuty;
    if (rawDuty === 'admin') {
      if (!hasAdminDuty) {
        throw new LedgerError(
          'This account does not have Administrative duties enabled. Select Operational Duty to sign in.',
          403
        );
      }
      activeDuty = 'admin';
    } else if (rawDuty === 'operator') {
      if (!hasOperationalDuty) {
        throw new LedgerError(
          'This account only has Administrative duties. Select Admin Duty to sign in.',
          403
        );
      }
      activeDuty = 'operator';
    } else {
      // Default when duty is omitted (backwards-compatible for CLI/legacy callers)
      activeDuty = !hasOperationalDuty || (row.role === 'admin' && !row.adminPasswordHash) ? 'admin' : 'operator';
    }

    const expectedHash =
      activeDuty === 'admin'
        ? row.adminPasswordHash || (ADMIN_ROLE_KEYS.has(row.role) ? row.passwordHash : null)
        : row.passwordHash;

    if (!expectedHash || !verifyPassword(password, expectedHash)) {
      throw new LedgerError(
        activeDuty === 'admin'
          ? 'Invalid username or Admin password.'
          : 'Invalid username or password.',
        401
      );
    }

    if (row.isDisabled) {
      throw new LedgerError(
        row.pendingAdminConfirmation
          ? 'This account is disabled pending confirmation by an administrator in this system.'
          : 'This account has been disabled. Contact an administrator.',
        403
      );
    }

    const user = resolveUserRow(row, activeDuty);
    const allLedgers = db
      .prepare('SELECT id, name FROM ledgers WHERE is_archived = 0 ORDER BY id ASC')
      .all();
    const accessible = filterLedgersForUser(user, allLedgers);

    if (allLedgers.length > 0 && accessible.length === 0) {
      throw new LedgerError(
        'You do not have access to any bookkeeping systems. Contact an administrator.',
        403
      );
    }

    let activeLedgerId = accessible[0] ? Number(accessible[0].id) : null;
    if (ledgerId !== undefined && ledgerId !== null && ledgerId !== '') {
      const requestedId = Number(ledgerId);
      const match = accessible.find((l) => Number(l.id) === requestedId);
      if (!match) {
        const target = allLedgers.find((l) => Number(l.id) === requestedId);
        const label = target ? `"${target.name}"` : 'the selected bookkeeping system';
        throw new LedgerError(
          `You do not have access to ${label}. Choose another system or contact an administrator.`,
          403
        );
      }
      activeLedgerId = Number(match.id);
    }

    const session = createSession(Number(row.id), activeDuty);
    return {
      user,
      activeLedgerId,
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
    const accessMap = getAllUserLedgerAccessMap();
    return selectAllUsers.all().map((row) => mapUser(row, sys, accessMap.get(Number(row.id)) || []));
  }

  function createUser(params = {}) {
    return insertUserRecord({ role: DEFAULT_USER_ROLE, ...params });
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
    const nextEmail =
      updates.email !== undefined ? validateEmail(updates.email) : existing.email || '';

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
    const nextTheme =
      updates.theme !== undefined
        ? updates.theme === 'dark' || updates.theme === 'auto'
          ? updates.theme
          : 'light'
        : existing.theme || 'light';
    const nextUseSystemRegional =
      updates.timezone !== undefined && nextTimezone !== existing.timezone
        ? 0
        : existing.useSystemRegional
          ? 1
          : 0;

    const hasSystemAccessUpdate =
      updates.allSystemsAccess !== undefined || updates.allowedLedgerIds !== undefined;
    let nextAllSystemsAccess =
      updates.allSystemsAccess !== undefined
        ? Boolean(updates.allSystemsAccess)
        : existing.allSystemsAccess;
    let nextAllowedLedgerIds =
      updates.allowedLedgerIds !== undefined
        ? normalizeAllowedLedgerIds(updates.allowedLedgerIds)
        : [...(existing.allowedLedgerIds || [])];
    if (nextRole === 'admin') {
      nextAllSystemsAccess = true;
      nextAllowedLedgerIds = [];
    } else if (nextAllSystemsAccess) {
      nextAllowedLedgerIds = [];
    }

    const hasAppAccessUpdate =
      updates.allAppsAccess !== undefined || updates.allowedAppKeys !== undefined;
    let nextAllAppsAccess =
      updates.allAppsAccess !== undefined
        ? Boolean(updates.allAppsAccess)
        : existing.allAppsAccess;
    let nextAllowedAppKeys =
      updates.allowedAppKeys !== undefined
        ? normalizeAllowedAppKeys(updates.allowedAppKeys)
        : [...(existing.allowedAppKeys || [])];
    if (nextRole === 'admin') {
      nextAllAppsAccess = true;
      nextAllowedAppKeys = [];
    } else if (nextAllAppsAccess) {
      nextAllowedAppKeys = [];
    }

    const wasDedicatedMasterAdmin =
      ADMIN_ROLE_KEYS.has(existingRow.role) &&
      Boolean(existingRow.adminRole) &&
      Boolean(existingRow.adminPasswordHash);

    let nextPasswordHash = null;
    if (updates.password !== undefined && updates.password !== '') {
      if (wasDedicatedMasterAdmin && ADMIN_ROLE_KEYS.has(nextRole)) {
        throw new LedgerError(
          'To enable Operational Duty sign-in, choose an Operational Role (such as Business Owner or Accountant) alongside the New Operational Password.',
          400
        );
      }
      enforcePasswordPolicy(updates.password, nextUsername);
      nextPasswordHash = hashPassword(updates.password);
    } else if (wasDedicatedMasterAdmin && !ADMIN_ROLE_KEYS.has(nextRole)) {
      throw new LedgerError(
        'Enter a New Operational Password (min 8 characters) to enable Operational Duty sign-in for this Admin-only account.',
        400
      );
    }

    let nextAdminRole = existing.adminRole || null;
    const hasAdminRoleUpdate = updates.adminRole !== undefined;
    if (hasAdminRoleUpdate) {
      const rawAr = updates.adminRole === null ? '' : String(updates.adminRole).trim();
      nextAdminRole = rawAr ? validateRole(rawAr) : null;
    }

    let nextAdminPasswordHash = undefined; // undefined = keep existing, null = clear, string = set
    if (!nextAdminRole && hasAdminRoleUpdate) {
      nextAdminPasswordHash = null;
    } else if (updates.adminPassword !== undefined && updates.adminPassword !== '') {
      if (!nextAdminRole) {
        throw new LedgerError('Select an Administrative Role before setting an Admin Password.');
      }
      enforcePasswordPolicy(updates.adminPassword, nextUsername);
      if (!isDevelopmentWeakPasswordMode() && updates.password && updates.adminPassword === updates.password) {
        throw new LedgerError(
          'Admin Password must be different from the Operational Password for Separation of Duties.'
        );
      }
      nextAdminPasswordHash = hashPassword(updates.adminPassword);
    } else if (nextAdminRole && !existing.hasSeparateAdminPassword && !ADMIN_ROLE_KEYS.has(nextRole)) {
      throw new LedgerError(
        'A separate Admin Password (min 8 characters) is required when enabling Administrative duties.'
      );
    }

    if (actingUserId !== null && Number(actingUserId) === id && nextIsDisabled) {
      throw new LedgerError('You cannot disable your own account.', 400);
    }

    const wasActiveAdmin =
      (existing.operationalRole === 'admin' || existing.adminRole === 'admin') && !existing.isDisabled;
    const willBeActiveAdmin = (nextRole === 'admin' || nextAdminRole === 'admin') && !nextIsDisabled;
    if (wasActiveAdmin && !willBeActiveAdmin) {
      const otherActiveAdmins = Number(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM users WHERE (role = 'admin' OR admin_role = 'admin') AND is_disabled = 0 AND id != ?"
          )
          .get(id).count
      );
      if (otherActiveAdmins === 0) {
        throw new LedgerError('At least one active admin account is required.', 400);
      }
    }

    const prevLedgerIdsKey = (existing.allowedLedgerIds || []).join(',');
    const nextLedgerIdsKey = nextAllowedLedgerIds.join(',');
    const systemAccessChanged =
      nextAllSystemsAccess !== existing.allSystemsAccess ||
      (!nextAllSystemsAccess && prevLedgerIdsKey !== nextLedgerIdsKey);

    const prevAppKeysKey = (existing.allowedAppKeys || []).slice().sort().join(',');
    const nextAppKeysKey = nextAllowedAppKeys.slice().sort().join(',');
    const appAccessChanged =
      nextAllAppsAccess !== existing.allAppsAccess ||
      (!nextAllAppsAccess && prevAppKeysKey !== nextAppKeysKey);

    const changes = {};
    if (nextUsername !== existing.username) {
      changes.username = { from: existing.username, to: nextUsername };
    }
    if (nextEmail !== (existing.email || '')) {
      changes.email = { from: existing.email || '(none)', to: nextEmail || '(none)' };
    }
    Object.assign(changes, diffStructuredName(existing, nextName, nextFormattedName));
    if (nextRole !== existing.role) {
      changes.role = { from: existing.role, to: nextRole };
    }
    if (nextTimezone !== existing.timezone) {
      changes.timezone = { from: existing.timezone, to: nextTimezone };
    }
    if (nextTheme !== (existing.theme || 'light')) {
      changes.theme = { from: existing.theme || 'light', to: nextTheme };
    }
    if (nextIsDisabled !== existing.isDisabled) {
      changes.isDisabled = { from: existing.isDisabled, to: nextIsDisabled };
      if (!nextIsDisabled && existing.pendingAdminConfirmation) {
        changes.confirmedByAdmin = true;
      }
    }
    if (systemAccessChanged) {
      const ledgerNameMap = new Map(
        db
          .prepare('SELECT id, name FROM ledgers')
          .all()
          .map((l) => [Number(l.id), l.name])
      );
      changes.systemAccess = {
        from: describeSystemAccess(
          existing.allSystemsAccess,
          existing.allowedLedgerIds,
          ledgerNameMap
        ),
        to: describeSystemAccess(nextAllSystemsAccess, nextAllowedLedgerIds, ledgerNameMap),
      };
    }
    if (appAccessChanged) {
      changes.appAccess = {
        from: describeAppAccess(existing.allAppsAccess, existing.allowedAppKeys),
        to: describeAppAccess(nextAllAppsAccess, nextAllowedAppKeys),
      };
    }
    if (nextPasswordHash) {
      changes.passwordChanged = true;
    }
    if (nextAdminRole !== (existing.adminRole || null)) {
      changes.adminRole = { from: existing.adminRole || null, to: nextAdminRole };
    }
    if (typeof nextAdminPasswordHash === 'string') {
      changes.adminPasswordChanged = true;
    }

    try {
      runInTransaction(db, () => {
        if (nextPasswordHash) {
          db.prepare(
            'UPDATE users SET username = ?, email = ?, title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?, role = ?, admin_role = ?, all_systems_access = ?, is_disabled = ?, pending_admin_confirmation = CASE WHEN ? = 0 THEN 0 ELSE pending_admin_confirmation END, has_default_password = 0, must_change_password = 0, use_system_regional = ?, timezone = ?, theme = ?, password_hash = ? WHERE id = ?'
          ).run(
            nextUsername,
            nextEmail,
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
            nextAdminRole,
            nextAllSystemsAccess ? 1 : 0,
            nextIsDisabled ? 1 : 0,
            nextIsDisabled ? 1 : 0,
            nextUseSystemRegional,
            nextTimezone,
            nextTheme,
            nextPasswordHash,
            id
          );
        } else {
          db.prepare(
            'UPDATE users SET username = ?, email = ?, title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?, role = ?, admin_role = ?, all_systems_access = ?, is_disabled = ?, pending_admin_confirmation = CASE WHEN ? = 0 THEN 0 ELSE pending_admin_confirmation END, use_system_regional = ?, timezone = ?, theme = ? WHERE id = ?'
          ).run(
            nextUsername,
            nextEmail,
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
            nextAdminRole,
            nextAllSystemsAccess ? 1 : 0,
            nextIsDisabled ? 1 : 0,
            nextIsDisabled ? 1 : 0,
            nextUseSystemRegional,
            nextTimezone,
            nextTheme,
            id
          );
        }

        if (nextAdminPasswordHash !== undefined) {
          db.prepare('UPDATE users SET admin_password_hash = ? WHERE id = ?').run(
            nextAdminPasswordHash,
            id
          );
        }
        if (!nextAdminRole && existing.adminRole) {
          db.prepare("DELETE FROM sessions WHERE user_id = ? AND active_duty = 'admin'").run(id);
        }

        if (hasSystemAccessUpdate || nextRole === 'admin') {
          db.prepare('DELETE FROM user_ledger_access WHERE user_id = ?').run(id);
          if (!nextAllSystemsAccess && nextAllowedLedgerIds.length > 0) {
            const nowIso = utcNowIso();
            const insertAccess = db.prepare(
              'INSERT INTO user_ledger_access (user_id, ledger_id, created_at) VALUES (?, ?, ?)'
            );
            for (const lid of nextAllowedLedgerIds) {
              insertAccess.run(id, lid, nowIso);
            }
          }
        }

        if (hasAppAccessUpdate || nextRole === 'admin') {
          db.prepare('UPDATE users SET all_apps_access = ? WHERE id = ?').run(
            nextAllAppsAccess ? 1 : 0,
            id
          );
          db.prepare('DELETE FROM user_app_access WHERE user_id = ?').run(id);
          if (!nextAllAppsAccess && nextAllowedAppKeys.length > 0) {
            const nowIso = utcNowIso();
            const insertAppAccess = db.prepare(
              'INSERT INTO user_app_access (user_id, app_key, created_at) VALUES (?, ?, ?)'
            );
            for (const appKey of nextAllowedAppKeys) {
              insertAppAccess.run(id, appKey, nowIso);
            }
          }
        }

        if (nextIsDisabled) {
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        }
      });
    } catch (err) {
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

  function validateBoundedInt(value, fallback, min, max, label) {
    if (value === undefined || value === null || value === '') return fallback;
    const num = Number(value);
    if (!Number.isInteger(num) || num < min || num > max) {
      throw new LedgerError(`${label} must be a whole number between ${min} and ${max}.`, 400);
    }
    return num;
  }

  function updateSystemSettingsWithDiff(updates = {}) {
    const existing = getSystemSettings();
    const next = {
      ...computeRegionalValues(existing, updates),
      minPasswordLength: validateBoundedInt(
        updates.minPasswordLength,
        existing.minPasswordLength,
        8,
        64,
        'Minimum password length'
      ),
      rejectCommonPasswords:
        updates.rejectCommonPasswords !== undefined
          ? Boolean(updates.rejectCommonPasswords)
          : existing.rejectCommonPasswords,
      loginMaxAttempts: validateBoundedInt(
        updates.loginMaxAttempts,
        existing.loginMaxAttempts,
        3,
        20,
        'Failed login lockout threshold'
      ),
      loginLockoutMinutes: validateBoundedInt(
        updates.loginLockoutMinutes,
        existing.loginLockoutMinutes,
        1,
        120,
        'Lockout duration (minutes)'
      ),
      disableLoginLockout:
        updates.disableLoginLockout !== undefined
          ? Boolean(updates.disableLoginLockout)
          : Boolean(existing.disableLoginLockout),
    };

    const changes = {};
    for (const key of [
      'country',
      'timezone',
      'locale',
      'dateFormat',
      'timeFormat',
      'defaultCurrency',
      'minPasswordLength',
      'rejectCommonPasswords',
      'loginMaxAttempts',
      'loginLockoutMinutes',
      'disableLoginLockout',
    ]) {
      if (next[key] !== existing[key]) {
        changes[key] = { from: existing[key], to: next[key] };
      }
    }

    db.prepare(`
      UPDATE system_settings
      SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?,
          min_password_length = ?, reject_common_passwords = ?, login_max_attempts = ?, login_lockout_minutes = ?,
          disable_login_lockout = ?, updated_at = ?
      WHERE id = 1
    `).run(
      next.country,
      next.timezone,
      next.locale,
      next.dateFormat,
      next.timeFormat,
      next.defaultCurrency,
      next.minPasswordLength,
      next.rejectCommonPasswords ? 1 : 0,
      next.loginMaxAttempts,
      next.loginLockoutMinutes,
      next.disableLoginLockout ? 1 : 0,
      utcNowIso()
    );

    return {
      systemSettings: getSystemSettings(),
      changes,
    };
  }

  function updateSystemLogo(rawLogoDataUrl) {
    const existing = getSystemSettings();
    const hadLogo = Boolean(existing.logoDataUrl);
    const parsed = parseAndValidateLogoDataUrl(rawLogoDataUrl);

    db.prepare(`
      UPDATE system_settings
      SET logo_data_url = ?, updated_at = ?
      WHERE id = 1
    `).run(parsed.dataUrl, utcNowIso());

    return {
      systemSettings: getSystemSettings(),
      hadLogo,
      hasLogo: Boolean(parsed.dataUrl),
      mimeType: parsed.mimeType,
      byteLength: parsed.byteLength,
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
    const nextEmail =
      updates.email !== undefined ? validateEmail(updates.email) : existing.email || '';
    if (nextEmail !== (existing.email || '')) {
      changes.email = { from: existing.email || '(none)', to: nextEmail || '(none)' };
    }
    const nextTheme =
      updates.theme !== undefined
        ? updates.theme === 'dark' || updates.theme === 'auto'
          ? updates.theme
          : 'light'
        : existing.theme || 'light';
    if (nextTheme !== (existing.theme || 'light')) {
      changes.theme = { from: existing.theme || 'light', to: nextTheme };
    }

    db.prepare(`
      UPDATE users
      SET email = ?, title = ?, given_name = ?, middle_names = ?, family_name = ?, suffix = ?, is_mononym = ?, name_order = ?, full_name = ?, display_name = ?, theme = ?
      WHERE id = ?
    `).run(
      nextEmail,
      nextName.title,
      nextName.givenName,
      nextName.middleNames,
      nextName.familyName,
      nextName.suffix,
      nextName.isMononym ? 1 : 0,
      nextName.nameOrder,
      fullName,
      formatted,
      nextTheme,
      id
    );
    return { user: resolveUserRow(selectUserById.get(id)), changes };
  }

  function updateMyProfile(userId, updates = {}) {
    return updateMyProfileWithDiff(userId, updates).user;
  }

  function changeMyPassword(userId, { currentPassword, newPassword, duty } = {}, currentRawToken = '') {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid user ID.');
    }

    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw new LedgerError('Current password is required.');
    }
    const row = db
      .prepare(
        'SELECT id, username, role, admin_role AS adminRole, password_hash AS passwordHash, admin_password_hash AS adminPasswordHash, has_default_password AS hasDefaultPassword FROM users WHERE id = ?'
      )
      .get(id);
    if (!row) {
      throw new LedgerError('User not found.', 404);
    }

    enforcePasswordPolicy(newPassword, row.username);

    const changingAdminPw = duty === 'admin' && Boolean(row.adminPasswordHash);
    const activeHash = changingAdminPw ? row.adminPasswordHash : row.passwordHash;

    if (!verifyPassword(currentPassword, activeHash)) {
      throw new LedgerError('Current password is incorrect.', 401);
    }

    const clearedDefaultPassword = !changingAdminPw && Boolean(row.hasDefaultPassword);
    let otherSessionsRevoked = 0;

    const nextHash = hashPassword(newPassword);
    const inOuterTx = Number(db._txDepth || 0) > 0;
    const sp = 'sp_change_my_password';
    db.exec(inOuterTx ? `SAVEPOINT ${sp};` : 'BEGIN IMMEDIATE;');
    try {
      if (changingAdminPw) {
        db.prepare('UPDATE users SET admin_password_hash = ?, must_change_password = 0 WHERE id = ?').run(
          nextHash,
          id
        );
      } else {
        db.prepare(
          'UPDATE users SET password_hash = ?, has_default_password = 0, must_change_password = 0 WHERE id = ?'
        ).run(nextHash, id);
      }
      if (currentRawToken) {
        const delInfo = db
          .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
          .run(id, hashToken(currentRawToken));
        otherSessionsRevoked = Number(delInfo?.changes || 0);
      }
      db.exec(inOuterTx ? `RELEASE SAVEPOINT ${sp};` : 'COMMIT;');
    } catch (err) {
      db.exec(inOuterTx ? `ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp};` : 'ROLLBACK;');
      throw err;
    }

    return {
      ok: true,
      duty: changingAdminPw ? 'admin' : 'operator',
      user: resolveUserRow(selectUserById.get(id), duty === 'admin' ? 'admin' : null),
      clearedDefaultPassword,
      otherSessionsRevoked,
    };
  }


  function parseTokenRow(row) {
    if (!row) return null;
    let permissions = [];
    let allowedLedgerIds = null;
    try {
      permissions = JSON.parse(row.permissions_json || '[]');
    } catch {
      permissions = [];
    }
    try {
      allowedLedgerIds = row.allowed_ledger_ids_json
        ? JSON.parse(row.allowed_ledger_ids_json)
        : null;
    } catch {
      allowedLedgerIds = null;
    }
    return {
      id: Number(row.id),
      name: row.name,
      tokenPrefix: row.token_prefix,
      permissions,
      allowedLedgerIds,
      allSystemsAccess: allowedLedgerIds === null,
      createdByUserId: row.created_by_user_id ?? null,
      createdByUsername: row.created_by_username,
      expiresAt: row.expires_at || null,
      lastUsedAt: row.last_used_at || null,
      revokedAt: row.revoked_at || null,
      createdAt: normalizeUtcTimestamp(row.created_at),
    };
  }

  function createServiceToken(input = {}, issuerUser, systemSlug = 'local') {
    const name = String(input.name || '').trim();
    if (!name || name.length > 80) {
      throw new LedgerError('Token name is required and must be 80 characters or fewer.', 400);
    }

    const requestedPerms = Array.isArray(input.permissions)
      ? [...new Set(input.permissions.map((p) => String(p).trim()).filter(Boolean))]
      : [];
    if (requestedPerms.length === 0) {
      throw new LedgerError('Select at least one permission for the service token.', 400);
    }

    const isSuperAdminIssuer =
      issuerUser?.role === 'admin' || issuerUser?.adminRole === 'admin';
    const issuerPerms = new Set(
      Array.isArray(issuerUser?.permissions) ? issuerUser.permissions : []
    );
    const validPermKeys = new Set(PERMISSIONS.map((p) => (typeof p === 'string' ? p : p.key)));
    for (const perm of requestedPerms) {
      if (!validPermKeys.has(perm)) {
        throw new LedgerError(`Unknown permission "${perm}".`, 400);
      }
      if (!isSuperAdminIssuer && !issuerPerms.has(perm)) {
        throw new LedgerError(
          `Cannot grant permission "${perm}" because your account does not hold it.`,
          403
        );
      }
    }

    let allowedLedgerIds = null;
    const isRestrictedIssuer = Boolean(
      issuerUser && !issuerUser.allSystemsAccess && issuerUser.role !== 'admin'
    );
    if (Array.isArray(input.allowedLedgerIds) && input.allowedLedgerIds.length > 0) {
      allowedLedgerIds = normalizeAllowedLedgerIds(input.allowedLedgerIds);
      if (isRestrictedIssuer) {
        const issuerLedgers = new Set((issuerUser.allowedLedgerIds || []).map(Number));
        for (const id of allowedLedgerIds) {
          if (!issuerLedgers.has(id)) {
            throw new LedgerError('Cannot scope token to a ledger you cannot access.', 403);
          }
        }
      }
    } else if (isRestrictedIssuer) {
      // Prevent ledger-restricted issuers from minting allSystemsAccess tokens when allowedLedgerIds is omitted/empty (#89)
      const inherited = normalizeAllowedLedgerIds(issuerUser.allowedLedgerIds || []);
      if (inherited.length === 0) {
        throw new LedgerError('Cannot mint a service token without accessible ledgers.', 403);
      }
      allowedLedgerIds = inherited;
    }

    let expiresAt = null;
    if (input.expiresAt) {
      const parsed = new Date(input.expiresAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        throw new LedgerError('expiresAt must be a valid future ISO timestamp.', 400);
      }
      expiresAt = parsed.toISOString();
    }

    const safeSlug = String(systemSlug || 'local').replace(/[^a-zA-Z0-9-]/g, '') || 'local';
    const secret = crypto.randomBytes(32).toString('base64url');
    const rawToken = `ent_${safeSlug}_${secret}`;
    const tokenPrefix = rawToken.slice(0, 12);
    const tokenHash = hashToken(rawToken);
    const nowIso = utcNowIso();

    const info = db
      .prepare(
        `INSERT INTO api_tokens (
          name, token_prefix, token_hash, permissions_json, allowed_ledger_ids_json,
          created_by_user_id, created_by_username, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        name,
        tokenPrefix,
        tokenHash,
        JSON.stringify(requestedPerms),
        allowedLedgerIds === null ? null : JSON.stringify(allowedLedgerIds),
        issuerUser?.id ?? null,
        issuerUser?.username || 'system',
        expiresAt,
        nowIso
      );

    const row = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(info.lastInsertRowid);
    return {
      token: rawToken,
      record: parseTokenRow(row),
    };
  }

  function listServiceTokens() {
    return db.prepare('SELECT * FROM api_tokens ORDER BY id DESC').all().map(parseTokenRow);
  }

  function revokeServiceToken(tokenId) {
    const id = Number(tokenId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid service token ID.', 400);
    }
    const existing = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);
    if (!existing) {
      throw new LedgerError('Service token not found.', 404);
    }
    if (!existing.revoked_at) {
      db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?').run(utcNowIso(), id);
    }
    return parseTokenRow(db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id));
  }

  function authenticateServiceToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith('ent_')) {
      return null;
    }
    const computedHex = hashToken(rawToken);
    const row = db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').get(computedHex);
    if (!row) {
      return null;
    }
    const storedBuf = Buffer.from(String(row.token_hash), 'hex');
    const computedBuf = Buffer.from(computedHex, 'hex');
    if (
      storedBuf.length !== computedBuf.length ||
      !crypto.timingSafeEqual(storedBuf, computedBuf)
    ) {
      return null;
    }
    if (row.revoked_at) {
      return null;
    }
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
      return null;
    }

    let integration = null;
    if (row.integration_id !== null && row.integration_id !== undefined) {
      const integrationId = Number(row.integration_id);
      if (!Number.isSafeInteger(integrationId) || integrationId <= 0) {
        return null;
      }
      try {
        integration = db
          .prepare(
            'SELECT id, slug, name, application_name AS applicationName, owner_entity AS ownerEntity, capability_tier AS capabilityTier, is_disabled AS isDisabled FROM integrations WHERE id = ?'
          )
          .get(integrationId);
      } catch {
        return null;
      }
      // A credential explicitly linked to an integration must never degrade
      // into a generic service token if its tenant-local principal is missing.
      if (
        !integration ||
        Number(integration.id) !== integrationId ||
        integration.isDisabled
      ) {
        return null;
      }
    }

    const nowIso = utcNowIso();
    db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(nowIso, row.id);
    if (integration) {
      db.prepare('UPDATE integrations SET last_used_at = ? WHERE id = ?').run(nowIso, integration.id);
    }

    const parsed = parseTokenRow(row);
    const sys = getSystemSettings();
    return {
      id: null,
      username: integration ? `int:${integration.slug}` : `svc:${parsed.name}`,
      displayName: integration ? `Integration: ${integration.name}` : `Service: ${parsed.name}`,
      formattedName: integration ? `Integration: ${integration.name}` : `Service: ${parsed.name}`,
      role: integration ? 'integration' : 'service_token',
      roleName: integration ? 'Integration Principal' : 'Service Token',
      principalType: integration ? 'integration' : 'service_token',
      isIntegration: Boolean(integration),
      integrationId: integration ? Number(integration.id) : null,
      integrationIsDisabled: integration ? Boolean(integration.isDisabled) : null,
      integrationSlug: integration ? integration.slug : null,
      integrationName: integration ? integration.name : null,
      applicationName: integration ? integration.applicationName : null,
      ownerEntity: integration ? integration.ownerEntity : null,
      capabilityTier: integration ? integration.capabilityTier : null,
      activeDuty: 'operator',
      permissions: parsed.permissions,
      allSystemsAccess: parsed.allSystemsAccess,
      allowedLedgerIds: parsed.allowedLedgerIds || [],
      isServiceToken: true,
      tokenId: parsed.id,
      timezone: sys.timezone || DEFAULT_TIMEZONE,
      locale: sys.locale || 'en-US',
      dateFormat: sys.dateFormat || 'YMD',
      timeFormat: sys.timeFormat || '24h',
      defaultCurrency: sys.defaultCurrency || 'AUD',
    };
  }

  function isSetupRequired() {
    return !hasUsers();
  }

  function completeFirstRunSetup({
    setupToken,
    username,
    givenName,
    familyName = '',
    displayName = '',
    email = '',
    password,
    timezone,
  } = {}) {
    if (hasUsers()) {
      throw new LedgerError('Initial administrator setup has already been completed.', 409);
    }
    const row = db
      .prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1')
      .get();
    if (!isDevelopmentWeakPasswordMode() && !verifySetupTokenHash(setupToken, row?.hash)) {
      throw new LedgerError('Invalid or missing first-run setup token.', 403);
    }
    if (String(password || '').trim().toLowerCase() === 'admin') {
      throw new LedgerError('The initial administrator password cannot be "admin".', 400);
    }
    const policy = validatePasswordPolicy(password, { username, minLength: 10 });
    if (!policy.valid) {
      throw new LedgerError(policy.error, 400);
    }

    const user = runInTransaction(db, () => {
      if (hasUsers()) {
        throw new LedgerError('Initial administrator setup has already been completed.', 409);
      }
      const created = insertUserRecord({
        username,
        givenName: givenName || displayName || username,
        familyName,
        email,
        password,
        role: 'admin',
        allSystemsAccess: true,
        timezone,
      });
      if (!db._setupTokenFilePath) {
        // Automated/bootstrap paths without a token file have nothing to retire.
        db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '', updated_at = ? WHERE id = 1").run(
          utcNowIso()
        );
      }
      return created;
    });

    if (db._setupTokenFilePath) {
      const tokenPath = db._setupTokenFilePath;
      try {
        const pendingHash = db
          .prepare('SELECT first_run_setup_token_hash AS hash FROM system_settings WHERE id = 1')
          .get()?.hash;
        retireFirstRunSetupTokenFile(tokenPath, pendingHash);
        runInTransaction(db, () => {
          db.prepare("UPDATE system_settings SET first_run_setup_token_hash = '', updated_at = ? WHERE id = 1")
            .run(utcNowIso());
        });
        db._setupTokenFilePath = null;
      } catch (error) {
        // Administrator creation is already committed. Keep the hash as a
        // cleanup identity marker so startup can retry without accepting setup.
        console.warn(
          '[Books setup] Administrator creation succeeded, but first-run setup-token retirement remains pending. Restart Entry after correcting the filesystem issue to retry.',
          {
            path: tokenPath,
            code: error?.code || 'SETUP_TOKEN_RETIREMENT_FAILED',
          },
        );
      }
    }
    db._initialSetupToken = null;

    const session = createSession(user.id, 'admin');
    return { user, ...session };
  }

  return {
    hasUsers,
    isSetupRequired,
    completeFirstRunSetup,
    register,
    login,
    createSession,
    getSessionUser,
    logout,
    listUsers,
    createUser,
    updateUser,
    updateUserWithDiff,
    listRoles,
    getRole,
    createRole,
    updateRoleWithDiff,
    deleteRole,
    getSystemSettings,
    updateSystemSettingsWithDiff,
    updateSystemLogo,
    updateUserRegionalSettings,
    updateUserRegionalSettingsWithDiff,
    updateMyProfile,
    updateMyProfileWithDiff,
    changeMyPassword,
    userCanAccessLedger,
    filterLedgersForUser,
    grantUserLedgerAccess,
    userCanAccessApp,
    createServiceToken,
    listServiceTokens,
    revokeServiceToken,
    authenticateServiceToken,
  };
}
