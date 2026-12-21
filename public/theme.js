/**
 * Shared Light / Dark / Auto (Day/Night) theme controller for Entry.
 * Defaults strictly to Light Mode; persists user preference in localStorage
 * and syncs across tabs / split-screen tutorial iframe.
 *
 * Auto mode schedule (local or user-configured timezone):
 *   Daytime   (06:00 – 18:59) -> Light Mode
 *   Nighttime (19:00 – 05:59) -> Dark Mode
 */

import { announce } from './a11y.js';

export const THEME_STORAGE_KEY = 'entry.theme';
export const AUTO_DAY_START_HOUR = 6;
export const AUTO_NIGHT_START_HOUR = 19;

const SUN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';

const MOON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

const AUTO_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" opacity="0.28"/></svg>';

let activePreference = 'light';
let activeTimezone = null;
let autoTimerId = null;

export function normalizeTheme(value) {
  if (value === 'dark' || value === 'auto') return value;
  return 'light';
}

export function getHourForTimezone(timezone, now = new Date()) {
  if (timezone && typeof timezone === 'string') {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        hour12: false,
        timeZone: timezone,
      }).formatToParts(now);
      const hourPart = parts.find((p) => p.type === 'hour');
      if (hourPart) {
        const parsed = Number(hourPart.value);
        if (Number.isFinite(parsed)) {
          return parsed === 24 ? 0 : parsed;
        }
      }
    } catch {
      // Fall back to browser local time if timezone is invalid
    }
  }
  return now.getHours();
}

export function resolveTheme(preference, { timezone = activeTimezone, now } = {}) {
  const pref = normalizeTheme(preference);
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  // In a browser, follow the OS appearance (including OS Auto sunrise/sunset schedules)
  if (!now && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  const hour = getHourForTimezone(timezone, now || new Date());
  return hour >= AUTO_DAY_START_HOUR && hour < AUTO_NIGHT_START_HOUR ? 'light' : 'dark';
}

export function getStoredTheme() {
  try {
    return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

export function updateThemeToggleButtons(preference, resolved) {
  const pref = normalizeTheme(preference);
  const eff = resolved || resolveTheme(pref);
  let icon = SUN_SVG;
  let label = 'Theme: Light (click for Dark)';
  if (pref === 'dark') {
    icon = MOON_SVG;
    label = 'Theme: Dark (click for Auto Day/Night)';
  } else if (pref === 'auto') {
    icon = AUTO_SVG;
    const effLabel = eff === 'dark' ? 'Dark' : 'Light';
    label = `Theme: Auto (Follows OS: ${effLabel} — click for Light)`;
  }

  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    btn.innerHTML = icon;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-pressed', eff === 'dark' ? 'true' : 'false');
    btn.dataset.themePref = pref;
  }
}

let osMediaQuery = null;
let osMediaListener = null;

function syncAutoTimer() {
  if (autoTimerId !== null) {
    clearInterval(autoTimerId);
    autoTimerId = null;
  }
  if (osMediaQuery && osMediaListener) {
    osMediaQuery.removeEventListener('change', osMediaListener);
    osMediaQuery = null;
    osMediaListener = null;
  }
  if (activePreference === 'auto') {
    const refreshAuto = () => {
      const resolved = resolveTheme('auto', { timezone: activeTimezone });
      if (document.documentElement.dataset.theme !== resolved) {
        document.documentElement.dataset.theme = resolved;
        document.documentElement.style.colorScheme = resolved;
        updateThemeToggleButtons('auto', resolved);
      }
    };
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      osMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      osMediaListener = refreshAuto;
      osMediaQuery.addEventListener('change', osMediaListener);
    } else {
      autoTimerId = setInterval(refreshAuto, 60_000);
    }
  }
}

export function applyTheme(theme, { persist = true, timezone } = {}) {
  const pref = normalizeTheme(theme);
  activePreference = pref;
  if (timezone !== undefined) {
    activeTimezone = timezone || null;
  }
  const resolved = resolveTheme(pref, { timezone: activeTimezone });
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = pref;
  document.documentElement.style.colorScheme = resolved;

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {
      // ignore storage errors
    }
  }
  updateThemeToggleButtons(pref, resolved);
  syncAutoTimer();
  return pref;
}

export function toggleTheme() {
  const current = normalizeTheme(
    document.documentElement.dataset.themePref || getStoredTheme()
  );
  const next = current === 'light' ? 'dark' : current === 'dark' ? 'auto' : 'light';
  const pref = applyTheme(next);
  const resolved = resolveTheme(pref, { timezone: activeTimezone });
  announce(
    pref === 'auto'
      ? `Theme set to Auto (follows system appearance), currently ${resolved} mode.`
      : `Theme set to ${pref} mode.`
  );
  return pref;
}

export function initTheme({ onToggle, timezone } = {}) {
  if (timezone !== undefined) {
    activeTimezone = timezone || null;
  }
  applyTheme(getStoredTheme(), { persist: false, timezone: activeTimezone });

  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    if (btn.dataset.themeBound === '1') continue;
    btn.dataset.themeBound = '1';
    btn.addEventListener('click', () => {
      const next = toggleTheme();
      if (typeof onToggle === 'function') {
        onToggle(next);
      }
    });
  }

  // Keep split-screen iframe and open tabs in sync
  window.addEventListener('storage', (e) => {
    if (e.key === THEME_STORAGE_KEY) {
      applyTheme(e.newValue, { persist: false });
    }
  });
}
