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

let spotlightEl = null;
let spotlightTarget = null;
let spotlightSubStepIndex = null;
let spotlightSequence = [];
let spotlightSeqIdx = 0;
let spotlightRetryTimer = null;
let spotlightArriveTimer = null;
let spotlightInitializedPos = false;

const SPOTLIGHT_POS_KEY = 'entry.tutSpotlightPos';

function ensureSpotlightEl() {
  if (spotlightEl || typeof document === 'undefined' || !document.body) return spotlightEl;
  spotlightEl = document.createElement('div');
  spotlightEl.id = 'tutorial-spotlight-ring';
  spotlightEl.className = 'tutorial-spotlight-ring';
  spotlightEl.setAttribute('aria-hidden', 'true');
  const glow = document.createElement('div');
  glow.className = 'tutorial-spotlight-glow';
  spotlightEl.appendChild(glow);
  document.body.appendChild(spotlightEl);

  // Start from last saved coordinates so the circle glides smoothly even across page navigations
  try {
    const saved = JSON.parse(sessionStorage.getItem(SPOTLIGHT_POS_KEY) || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      spotlightEl.style.transition = 'none';
      spotlightEl.style.transform = `translate3d(${Math.round(saved.x)}px, ${Math.round(saved.y)}px, 0)`;
      if (Number.isFinite(saved.d)) {
        spotlightEl.style.width = `${Math.round(saved.d)}px`;
        spotlightEl.style.height = `${Math.round(saved.d)}px`;
      }
      void spotlightEl.offsetWidth;
      spotlightEl.style.transition = '';
      spotlightInitializedPos = true;
    }
  } catch {
    // ignore storage errors
  }

  return spotlightEl;
}

function positionSpotlightOnTarget(el, { scroll = false, glide = true } = {}) {
  const ring = ensureSpotlightEl();
  if (!ring || !el || !document.body.contains(el)) {
    if (ring) {
      ring.classList.remove('is-visible', 'is-pulsing');
    }
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    ring.classList.remove('is-visible', 'is-pulsing');
    return false;
  }
  if (scroll) {
    const inView =
      rect.top >= 64 &&
      rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) - 32;
    if (!inView) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  const r = el.getBoundingClientRect();
  const diameter = Math.round(Math.max(58, Math.min(Math.max(r.width, r.height) + 18, 132)));
  const cx = Math.round(r.left + r.width / 2 - diameter / 2);
  const cy = Math.round(r.top + r.height / 2 - diameter / 2);

  if (!spotlightInitializedPos) {
    // Seed initial glide origin near top-left of viewport so first appearance glides visibly
    ring.style.transition = 'none';
    ring.style.transform = `translate3d(24px, 24px, 0)`;
    void ring.offsetWidth;
    ring.style.transition = '';
    spotlightInitializedPos = true;
  }

  if (spotlightArriveTimer) {
    clearTimeout(spotlightArriveTimer);
    spotlightArriveTimer = null;
  }

  if (glide) {
    // Pause pulsing while gliding across the screen; start pulsing once it arrives
    ring.classList.remove('is-pulsing');
    const onArrive = () => {
      ring.removeEventListener('transitionend', onTransitionEnd);
      if (spotlightArriveTimer) {
        clearTimeout(spotlightArriveTimer);
        spotlightArriveTimer = null;
      }
      if (ring.classList.contains('is-visible')) {
        ring.classList.add('is-pulsing');
      }
    };
    const onTransitionEnd = (ev) => {
      if (ev.target === ring && ev.propertyName === 'transform') {
        onArrive();
      }
    };
    ring.addEventListener('transitionend', onTransitionEnd);
    spotlightArriveTimer = setTimeout(onArrive, 700);
  } else {
    ring.style.transition = 'none';
  }

  ring.style.width = `${diameter}px`;
  ring.style.height = `${diameter}px`;
  ring.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
  ring.classList.add('is-visible');

  if (!glide) {
    void ring.offsetWidth;
    ring.style.transition = '';
  }

  try {
    sessionStorage.setItem(SPOTLIGHT_POS_KEY, JSON.stringify({ x: cx, y: cy, d: diameter }));
  } catch {
    // ignore storage errors
  }
  return true;
}

function findVisibleSelector(selectors) {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  for (const sel of list) {
    if (!sel || typeof sel !== 'string') continue;
    try {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) return el;
      }
    } catch {
      // ignore invalid selector
    }
  }
  return null;
}

function isTextOrSelectControl(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const t = String(el.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(t);
  }
  return false;
}

function attachCurrentSequenceTarget() {
  if (spotlightRetryTimer) {
    clearTimeout(spotlightRetryTimer);
    spotlightRetryTimer = null;
  }
  const sel = spotlightSequence[spotlightSeqIdx];
  if (!sel) {
    spotlightTarget = null;
    if (spotlightEl) spotlightEl.classList.remove('is-visible', 'is-pulsing');
    return;
  }
  let attempts = 0;
  const tryAttach = () => {
    const el = findVisibleSelector([sel]);
    if (el) {
      spotlightTarget = el;
      positionSpotlightOnTarget(el, { scroll: true, glide: true });
      return;
    }
    attempts += 1;
    if (attempts < 10) {
      spotlightRetryTimer = setTimeout(tryAttach, 250);
    } else if (spotlightSeqIdx < spotlightSequence.length - 1) {
      // Skip missing optional element in sequence and glide to the next one
      spotlightSeqIdx += 1;
      attachCurrentSequenceTarget();
    } else {
      spotlightTarget = null;
      if (spotlightEl) spotlightEl.classList.remove('is-visible', 'is-pulsing');
    }
  };
  tryAttach();
}

function advanceSpotlightSequence() {
  if (!spotlightTarget) return;
  if (spotlightSeqIdx < spotlightSequence.length - 1) {
    spotlightSeqIdx += 1;
    spotlightTarget = null;
    attachCurrentSequenceTarget();
    return;
  }
  // Completed the final element in the sequence — dismiss red circle & notify tutorial shell
  const completedSubIdx = spotlightSubStepIndex;
  spotlightTarget = null;
  spotlightSubStepIndex = null;
  spotlightSequence = [];
  spotlightSeqIdx = 0;
  if (spotlightEl) spotlightEl.classList.remove('is-visible', 'is-pulsing');
  try {
    window.parent.postMessage(
      { type: 'TUTORIAL_TARGET_CLICKED', subStepIndex: completedSubIdx },
      window.location.origin
    );
  } catch {
    // ignore
  }
}

function initTutorialSpotlightListener() {
  if (typeof window === 'undefined' || window.parent === window) return;

  const reposition = () => {
    if (spotlightTarget) {
      positionSpotlightOnTarget(spotlightTarget, { scroll: false, glide: false });
    }
  };
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  // Buttons, tabs, links, checkboxes, radios advance on click
  document.addEventListener(
    'click',
    (e) => {
      if (!spotlightTarget || isTextOrSelectControl(spotlightTarget)) return;
      const clickedEl = e.target instanceof Element ? e.target : null;
      if (!clickedEl) return;
      if (clickedEl === spotlightTarget || spotlightTarget.contains(clickedEl)) {
        advanceSpotlightSequence();
      }
    },
    true
  );

  // Inputs, selects, textareas advance when changed or blurred after having a value (or on Tab/Enter)
  document.addEventListener(
    'change',
    (e) => {
      if (!spotlightTarget || !isTextOrSelectControl(spotlightTarget)) return;
      if (e.target === spotlightTarget) {
        advanceSpotlightSequence();
      }
    },
    true
  );

  document.addEventListener(
    'blur',
    (e) => {
      if (!spotlightTarget || !isTextOrSelectControl(spotlightTarget)) return;
      if (e.target === spotlightTarget && String(e.target.value || '').trim() !== '') {
        advanceSpotlightSequence();
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (!spotlightTarget || !isTextOrSelectControl(spotlightTarget)) return;
      if (
        e.target === spotlightTarget &&
        (e.key === 'Tab' || e.key === 'Enter') &&
        String(e.target.value || '').trim() !== ''
      ) {
        advanceSpotlightSequence();
      }
    },
    true
  );

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const msg = event.data || {};
    if (msg.type !== 'TUTORIAL_SPOTLIGHT') return;

    if (spotlightRetryTimer) {
      clearTimeout(spotlightRetryTimer);
      spotlightRetryTimer = null;
    }

    const seq = Array.isArray(msg.sequence) && msg.sequence.length
      ? msg.sequence
      : Array.isArray(msg.selectors) && msg.selectors.length
        ? msg.selectors
        : msg.selector
          ? [msg.selector]
          : [];

    spotlightSubStepIndex = msg.subStepIndex ?? null;
    spotlightSequence = seq.filter(Boolean);
    spotlightSeqIdx = 0;

    if (!spotlightSequence.length) {
      spotlightTarget = null;
      if (spotlightEl) spotlightEl.classList.remove('is-visible', 'is-pulsing');
      return;
    }

    attachCurrentSequenceTarget();
  });
}

export function initA11y() {
  if (typeof document === 'undefined') return;
  ensureLiveRegions();
  initTablistKeyboard();
  initFormAccessibility();
  initSkipLinks();
  initTutorialSpotlightListener();
}
