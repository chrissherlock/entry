/**
 * Entry User Colour Palettes (`packages/shared-ui/palettes.js`)
 *
 * Supports:
 * - Dual-mode themes (calibrated for BOTH Light and Dark modes, >= 7:1 AAA)
 * - Mode-specific themes (Light-only or Dark-only signature palettes)
 * - Independent Light Mode & Dark Mode palette preferences so users can pair
 *   e.g. Uluru Warm Paper during the day with Midnight Harbour at night, or
 *   use the same dual-mode palette across both.
 */

const LIGHT_STORAGE_KEY = 'entry_palette_light';
const DARK_STORAGE_KEY = 'entry_palette_dark';
const LEGACY_STORAGE_KEY = 'entry_palette';

export const COLOR_PALETTES = Object.freeze([
  Object.freeze({
    id: 'default',
    name: 'Entry Slate',
    tagline: 'Crisp cool slate & cobalt blue',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(214, 32%, 97%)', 'hsl(0, 0%, 100%)', 'hsl(224, 78%, 30%)'],
    darkSwatches: ['hsl(222, 42%, 8%)', 'hsl(222, 36%, 13%)', 'hsl(214, 92%, 68%)'],
  }),
  Object.freeze({
    id: 'daintree',
    name: 'Daintree Forest',
    tagline: 'Calm eucalyptus & botanical sage',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(152, 26%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(158, 72%, 22%)'],
    darkSwatches: ['hsl(162, 36%, 8%)', 'hsl(162, 30%, 13%)', 'hsl(152, 68%, 64%)'],
  }),
  Object.freeze({
    id: 'uluru',
    name: 'Uluru Warm Paper',
    tagline: 'Gentle sepia cream & sandstone (low glare)',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(36, 38%, 95%)', 'hsl(38, 42%, 99%)', 'hsl(16, 74%, 30%)'],
    darkSwatches: ['hsl(24, 30%, 9%)', 'hsl(24, 26%, 14%)', 'hsl(24, 88%, 68%)'],
  }),
  Object.freeze({
    id: 'coral',
    name: 'Coral Sea',
    tagline: 'Deep ocean teal & coastal mist',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(192, 34%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(194, 80%, 24%)'],
    darkSwatches: ['hsl(200, 42%, 8%)', 'hsl(200, 36%, 13%)', 'hsl(188, 80%, 64%)'],
  }),
  Object.freeze({
    id: 'jacaranda',
    name: 'Jacaranda',
    tagline: 'Royal plum & soft lavender canvas',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(268, 30%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(268, 66%, 32%)'],
    darkSwatches: ['hsl(268, 36%, 9%)', 'hsl(268, 30%, 14%)', 'hsl(266, 90%, 79%)'],
  }),
  Object.freeze({
    id: 'high-contrast',
    name: 'High Contrast',
    tagline: 'Maximum clarity borders & AAA+ focus rings',
    modes: ['light', 'dark'],
    lightSwatches: ['hsl(0, 0%, 98%)', 'hsl(0, 0%, 100%)', 'hsl(228, 92%, 24%)'],
    darkSwatches: ['hsl(222, 48%, 5%)', 'hsl(222, 42%, 10%)', 'hsl(52, 96%, 68%)'],
  }),
  Object.freeze({
    id: 'linen-light',
    name: 'Warm Linen',
    tagline: 'Light-only sunlit paper & deep olive ink',
    modes: ['light'],
    lightSwatches: ['hsl(44, 36%, 95%)', 'hsl(45, 50%, 99%)', 'hsl(88, 46%, 24%)'],
    darkSwatches: ['hsl(44, 36%, 95%)', 'hsl(45, 50%, 99%)', 'hsl(88, 46%, 24%)'],
  }),
  Object.freeze({
    id: 'midnight-harbour',
    name: 'Midnight Harbour',
    tagline: 'Dark-only deep navy & luminous gold accent',
    modes: ['dark'],
    lightSwatches: ['hsl(226, 48%, 7%)', 'hsl(226, 40%, 12%)', 'hsl(42, 96%, 68%)'],
    darkSwatches: ['hsl(226, 48%, 7%)', 'hsl(226, 40%, 12%)', 'hsl(42, 96%, 68%)'],
  }),
]);

const PALETTE_BY_ID = new Map(COLOR_PALETTES.map((p) => [p.id, p]));

export function getPalettesForMode(mode) {
  const m = mode === 'dark' ? 'dark' : 'light';
  return COLOR_PALETTES.filter((p) => p.modes.includes(m));
}

export function getCurrentThemeMode() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

export function getSavedPaletteForMode(mode) {
  const m = mode === 'dark' ? 'dark' : 'light';
  const key = m === 'dark' ? DARK_STORAGE_KEY : LIGHT_STORAGE_KEY;
  try {
    const saved = localStorage.getItem(key);
    if (saved && PALETTE_BY_ID.get(saved)?.modes.includes(m)) return saved;
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy && PALETTE_BY_ID.get(legacy)?.modes.includes(m)) return legacy;
  } catch {
    // ignore storage restrictions
  }
  return 'default';
}

export function getSavedPalette() {
  return getSavedPaletteForMode(getCurrentThemeMode());
}

export function applyPaletteForCurrentMode() {
  const activeMode = getCurrentThemeMode();
  const paletteId = getSavedPaletteForMode(activeMode);
  if (paletteId === 'default') {
    document.documentElement.removeAttribute('data-palette');
  } else {
    document.documentElement.setAttribute('data-palette', paletteId);
  }
  return paletteId;
}

export function setPaletteForMode(mode, paletteId, { applyToBoth = false } = {}) {
  const m = mode === 'dark' ? 'dark' : 'light';
  const pal = PALETTE_BY_ID.get(paletteId);
  const clean = pal && pal.modes.includes(m) ? paletteId : 'default';
  try {
    localStorage.setItem(m === 'dark' ? DARK_STORAGE_KEY : LIGHT_STORAGE_KEY, clean);
    if (applyToBoth && pal && pal.modes.includes('light') && pal.modes.includes('dark')) {
      localStorage.setItem(LIGHT_STORAGE_KEY, clean);
      localStorage.setItem(DARK_STORAGE_KEY, clean);
    }
  } catch {
    // ignore
  }
  applyPaletteForCurrentMode();
  return clean;
}

export function applyPalette(paletteId) {
  return setPaletteForMode(getCurrentThemeMode(), paletteId, { applyToBoth: false });
}

let themeObserverAttached = false;

export function initPalette() {
  applyPaletteForCurrentMode();
  if (!themeObserverAttached && typeof MutationObserver !== 'undefined') {
    themeObserverAttached = true;
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'data-theme') {
          applyPaletteForCurrentMode();
          break;
        }
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  return getSavedPalette();
}
