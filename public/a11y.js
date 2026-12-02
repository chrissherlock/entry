/**
 * Shared WCAG 2.2 Level AAA accessibility helpers for Entry.
 *
 * Provides:
 * - Screen-reader polite & assertive live announcements (4.1.3 Status Messages)
 * - Full keyboard roving navigation for all [role="tablist"] bars (2.1.3)
 * - Automatic aria-required / aria-invalid synchronization on forms (3.3.1 / 3.3.3)
 * - Reliable Skip-to-Main-Content focus management (2.4.1)
 * - Keyboard-operable split-pane resizer (2.1.3 & 2.5.7 Dragging Movements)
 */

let politeRegion = null;
let assertiveRegion = null;

function ensureLiveRegions() {
  if (typeof document === 'undefined' || !document.body) return;
  if (!politeRegion) {
    politeRegion = document.createElement('div');
    politeRegion.id = 'a11y-live-polite';
    politeRegion.className = 'sr-only';
    politeRegion.setAttribute('role', 'status');
    politeRegion.setAttribute('aria-live', 'polite');
    politeRegion.setAttribute('aria-atomic', 'true');
    document.body.appendChild(politeRegion);
  }
  if (!assertiveRegion) {
    assertiveRegion = document.createElement('div');
    assertiveRegion.id = 'a11y-live-assertive';
    assertiveRegion.className = 'sr-only';
    assertiveRegion.setAttribute('role', 'alert');
    assertiveRegion.setAttribute('aria-live', 'assertive');
    assertiveRegion.setAttribute('aria-atomic', 'true');
    document.body.appendChild(assertiveRegion);
  }
}

export function announce(message, politeness = 'polite') {
  if (!message || typeof document === 'undefined') return;
  ensureLiveRegions();
  const region = politeness === 'assertive' ? assertiveRegion : politeRegion;
  if (!region) return;
  region.textContent = '';
  requestAnimationFrame(() => {
    region.textContent = String(message);
  });
}

function initTablistKeyboard() {
  for (const tablist of document.querySelectorAll('[role="tablist"]')) {
    if (tablist.dataset.a11yBound === '1') continue;
    tablist.dataset.a11yBound = '1';

    tablist.addEventListener('keydown', (e) => {
      const tabs = Array.from(tablist.querySelectorAll('[role="tab"]')).filter(
        (el) => !el.classList.contains('hidden') && !el.disabled && el.offsetParent !== null
      );
      if (tabs.length < 2) return;

      const idx = tabs.indexOf(document.activeElement);
      if (idx === -1) return;

      let nextIdx = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (idx + 1) % tabs.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (idx - 1 + tabs.length) % tabs.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = tabs.length - 1;
      }

      if (nextIdx !== null) {
        e.preventDefault();
        tabs[nextIdx].focus();
        tabs[nextIdx].click();
      }
    });
  }
}

function initFormAccessibility() {
  for (const field of document.querySelectorAll('input[required], select[required], textarea[required]')) {
    if (!field.hasAttribute('aria-required')) {
      field.setAttribute('aria-required', 'true');
    }
  }

  document.addEventListener(
    'invalid',
    (e) => {
      const el = e.target;
      if (el instanceof HTMLElement) {
        el.setAttribute('aria-invalid', 'true');
      }
    },
    true
  );

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLTextAreaElement
    ) {
      if (el.getAttribute('aria-invalid') === 'true' && el.checkValidity()) {
        el.removeAttribute('aria-invalid');
      }
    }
  });
}

function initSkipLinks() {
  for (const link of document.querySelectorAll('a.skip-link[href^="#"]')) {
    if (link.dataset.a11yBound === '1') continue;
    link.dataset.a11yBound = '1';
    link.addEventListener('click', (e) => {
      const targetId = link.getAttribute('href').slice(1);
      let target = document.getElementById(targetId);
      // If #main-content is hidden (e.g. on sign-in screen), focus the visible auth card
      if (!target || target.offsetParent === null) {
        target = document.querySelector('main:not(.hidden), .auth-card');
      }
      if (target) {
        e.preventDefault();
        if (!target.hasAttribute('tabindex')) {
          target.setAttribute('tabindex', '-1');
        }
        target.focus();
      }
    });
  }
}

export function initKeyboardSplitResizer(resizerEl, leftPaneEl, { min = 340, max = 640, step = 24, defaultWidth = 420 } = {}) {
  if (!resizerEl || !leftPaneEl || resizerEl.dataset.a11yBound === '1') return;
  resizerEl.dataset.a11yBound = '1';
  resizerEl.setAttribute('role', 'separator');
  resizerEl.setAttribute('tabindex', '0');
  resizerEl.setAttribute('aria-orientation', 'vertical');
  resizerEl.setAttribute('aria-label', 'Resize tutorial pane');
  resizerEl.setAttribute('aria-valuemin', String(min));
  resizerEl.setAttribute('aria-valuemax', String(max));

  const setWidth = (w) => {
    const clamped = Math.max(min, Math.min(max, Math.round(w)));
    leftPaneEl.style.width = `${clamped}px`;
    resizerEl.setAttribute('aria-valuenow', String(clamped));
    announce(`Tutorial pane width set to ${clamped} pixels.`);
  };

  resizerEl.setAttribute('aria-valuenow', String(Math.round(leftPaneEl.getBoundingClientRect().width || defaultWidth)));

  resizerEl.addEventListener('keydown', (e) => {
    const current = Math.round(leftPaneEl.getBoundingClientRect().width || defaultWidth);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setWidth(current + step);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setWidth(current - step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setWidth(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      setWidth(max);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setWidth(defaultWidth);
    }
  });
}

export function initA11y() {
  if (typeof document === 'undefined') return;
  ensureLiveRegions();
  initTablistKeyboard();
  initFormAccessibility();
  initSkipLinks();
}
