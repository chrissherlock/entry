/**
 * Shared Light / Dark theme controller for Entry.
 * Defaults strictly to Light Mode; persists user preference in localStorage
 * and syncs across tabs / split-screen tutorial iframe.
 */

export const THEME_STORAGE_KEY = 'entry.theme';

const SUN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';

const MOON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

export function normalizeTheme(value) {
  return value === 'dark' ? 'dark' : 'light';
}

export function getStoredTheme() {
  try {
    return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

export function updateThemeToggleButtons(theme) {
  const isDark = theme === 'dark';
  for (const btn of document.querySelectorAll('[data-theme-toggle]')) {
    btn.innerHTML = isDark ? SUN_SVG : MOON_SVG;
    const label = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
  }
}

export function applyTheme(theme, { persist = true } = {}) {
  const clean = normalizeTheme(theme);
  document.documentElement.dataset.theme = clean;
  document.documentElement.style.colorScheme = clean;
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, clean);
    } catch {
      // ignore storage errors
    }
  }
  updateThemeToggleButtons(clean);
  return clean;
}

export function toggleTheme() {
  const current = normalizeTheme(document.documentElement.dataset.theme || getStoredTheme());
  return applyTheme(current === 'dark' ? 'light' : 'dark');
}

export function initTheme({ onToggle } = {}) {
  applyTheme(getStoredTheme(), { persist: false });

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
