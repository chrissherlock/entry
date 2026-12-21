/**
 * Entry User Colour Palettes (`packages/shared-ui/palettes.js`)
 *
 * Calibrated AAA-contrast (>= 7:1) colour schemes inspired by classic OS
 * usability themes and Australian landscapes. Each palette pairs cleanly with
 * both Light and Dark modes via `[data-palette="..."]` in `tokens.css`.
 */

const PALETTE_STORAGE_KEY = 'entry_palette';

export const COLOR_PALETTES = Object.freeze([
  Object.freeze({
    id: 'default',
    name: 'Entry Slate',
    tagline: 'Crisp cool slate & cobalt blue',
    swatches: ['hsl(214, 32%, 97%)', 'hsl(0, 0%, 100%)', 'hsl(224, 78%, 30%)'],
  }),
  Object.freeze({
    id: 'daintree',
    name: 'Daintree Forest',
    tagline: 'Calm eucalyptus & botanical sage',
    swatches: ['hsl(152, 26%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(158, 72%, 22%)'],
  }),
  Object.freeze({
    id: 'uluru',
    name: 'Uluru Warm Paper',
    tagline: 'Gentle sepia cream & sandstone (low glare)',
    swatches: ['hsl(36, 38%, 95%)', 'hsl(38, 42%, 99%)', 'hsl(16, 74%, 30%)'],
  }),
  Object.freeze({
    id: 'coral',
    name: 'Coral Sea',
    tagline: 'Deep ocean teal & coastal mist',
    swatches: ['hsl(192, 34%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(194, 80%, 24%)'],
  }),
  Object.freeze({
    id: 'jacaranda',
    name: 'Jacaranda',
    tagline: 'Royal plum & soft lavender canvas',
    swatches: ['hsl(268, 30%, 96%)', 'hsl(0, 0%, 100%)', 'hsl(268, 66%, 32%)'],
  }),
  Object.freeze({
    id: 'high-contrast',
    name: 'High Contrast',
    tagline: 'Maximum clarity borders & AAA+ focus rings',
    swatches: ['hsl(0, 0%, 98%)', 'hsl(0, 0%, 100%)', 'hsl(228, 92%, 24%)'],
  }),
]);

const VALID_IDS = new Set(COLOR_PALETTES.map((p) => p.id));

export function getSavedPalette() {
  try {
    const saved = localStorage.getItem(PALETTE_STORAGE_KEY);
    if (saved && VALID_IDS.has(saved)) return saved;
  } catch {
    // ignore storage restrictions
  }
  return 'default';
}

export function applyPalette(paletteId) {
  const clean = VALID_IDS.has(paletteId) ? paletteId : 'default';
  if (clean === 'default') {
    document.documentElement.removeAttribute('data-palette');
  } else {
    document.documentElement.setAttribute('data-palette', clean);
  }
  try {
    localStorage.setItem(PALETTE_STORAGE_KEY, clean);
  } catch {
    // ignore
  }
  return clean;
}

export function initPalette() {
  return applyPalette(getSavedPalette());
}
