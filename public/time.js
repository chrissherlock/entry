const FALLBACK_TIMEZONES = [
  'UTC',
  'Australia/Sydney',
  'Australia/Melbourne',
  'Australia/Brisbane',
  'Australia/Perth',
  'Pacific/Auckland',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Singapore',
];

export function getSupportedTimezones() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      const list = Intl.supportedValuesOf('timeZone');
      return ['UTC', ...list.filter((tz) => tz !== 'UTC')];
    }
  } catch {
    // fallback below
  }
  return FALLBACK_TIMEZONES;
}

export function getBrowserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function normalizeUtcIso(value) {
  if (!value) return '';
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(str)) {
    return new Date(str).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
    return `${str.replace(' ', 'T')}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return `${str}T00:00:00.000Z`;
  }
  return str;
}

function resolvePrefs(prefsOrZone) {
  if (typeof prefsOrZone === 'string') {
    return {
      timezone: prefsOrZone || 'UTC',
      locale: 'en-US',
      dateFormat: 'DMY_TEXT',
      timeFormat: '24h',
    };
  }
  return {
    timezone: prefsOrZone?.timezone || 'UTC',
    locale: prefsOrZone?.locale || 'en-US',
    dateFormat: prefsOrZone?.dateFormat || 'YMD',
    timeFormat: prefsOrZone?.timeFormat || '24h',
  };
}

function getZoneOffsetMs(epochMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs));

  const map = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  const zonedAsUtc = Date.UTC(map.year, map.month - 1, map.day, map.hour, map.minute, map.second);
  return zonedAsUtc - epochMs;
}

/**
 * Converts a YYYY-MM-DD date chosen in the user's timezone to canonical UTC ISO-8601.
 */
export function localDateToUtcIso(dateStr, timeZone = 'UTC') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    return new Date().toISOString();
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const guessMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const off1 = getZoneOffsetMs(guessMs, timeZone);
  const candidate = guessMs - off1;
  const off2 = getZoneOffsetMs(candidate, timeZone);
  return new Date(guessMs - off2).toISOString();
}

/**
 * Converts a stored UTC ISO timestamp into YYYY-MM-DD in the user's timezone (for <input type="date">).
 */
export function utcIsoToLocalDateInput(utcIso, timeZone = 'UTC') {
  const iso = normalizeUtcIso(utcIso);
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function todayInZone(timeZone = 'UTC') {
  return utcIsoToLocalDateInput(new Date().toISOString(), timeZone);
}

export function formatDateInZone(utcIso, prefsOrZone = 'UTC') {
  const iso = normalizeUtcIso(utcIso);
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(utcIso);

  const { timezone, locale, dateFormat } = resolvePrefs(prefsOrZone);

  const numParts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const np = Object.fromEntries(numParts.map((p) => [p.type, p.value]));

  if (dateFormat === 'YMD') return `${np.year}-${np.month}-${np.day}`;
  if (dateFormat === 'DMY') return `${np.day}/${np.month}/${np.year}`;
  if (dateFormat === 'MDY') return `${np.month}/${np.day}/${np.year}`;

  const textParts = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).formatToParts(date);
  const tp = Object.fromEntries(textParts.map((p) => [p.type, p.value]));

  if (dateFormat === 'MDY_TEXT') {
    return `${tp.month} ${tp.day}, ${tp.year}`;
  }
  return `${tp.day} ${tp.month} ${tp.year}`;
}

export function formatDateTimeInZone(utcIso, prefsOrZone = 'UTC') {
  const iso = normalizeUtcIso(utcIso);
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(utcIso);

  const prefs = resolvePrefs(prefsOrZone);
  const datePart = formatDateInZone(iso, prefs);
  const timePart = new Intl.DateTimeFormat(prefs.locale, {
    timeZone: prefs.timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: prefs.timeFormat === '12h',
    timeZoneName: 'short',
  }).format(date);

  return `${datePart}, ${timePart}`;
}

export function formatCurrencyCents(cents, currency = 'AUD', locale = 'en-AU') {
  const value = (cents || 0) / 100;
  try {
    return new Intl.NumberFormat(locale || 'en-AU', {
      style: 'currency',
      currency: currency || 'AUD',
      currencyDisplay: 'code',
      minimumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency || 'AUD'} ${value.toFixed(2)}`;
  }
}

export function buildTimezoneOptionsHtml(selectedTimezone = 'UTC') {
  const zones = getSupportedTimezones();
  const browserTz = getBrowserTimezone();
  return zones
    .map((tz) => {
      const label = tz === browserTz && tz !== 'UTC' ? `${tz} (Browser)` : tz;
      const selected = tz === selectedTimezone ? 'selected' : '';
      return `<option value="${tz}" ${selected}>${label}</option>`;
    })
    .join('');
}
