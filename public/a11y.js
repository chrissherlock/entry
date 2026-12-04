/* CSRF X-Requested-With fetch wrapper */
(() => {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = String(init?.method || (typeof input !== 'string' ? input?.method : '') || 'GET').toUpperCase();
    const isSameOriginApi = url.startsWith('/api/') || url.startsWith(window.location.origin + '/api/');
    if (isSameOriginApi && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const headers = new Headers(init?.headers || (typeof input !== 'string' ? input?.headers : undefined) || {});
      if (!headers.has('X-Requested-With')) {
        headers.set('X-Requested-With', 'fetch');
      }
      return origFetch(input, { ...init, headers });
    }
    return origFetch(input, init);
  };
})();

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
let isDemoPlaybackRunning = false;
let demoPlaybackRunId = 0;
let demoCalloutEl = null;
let demoSelectPopoverEl = null;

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

function prefersReducedMotion() {
  try {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function demoWait(ms, runId) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(runId === demoPlaybackRunId), ms);
  });
}

function ensureDemoCalloutEl() {
  if (demoCalloutEl || typeof document === 'undefined' || !document.body) return demoCalloutEl;
  demoCalloutEl = document.createElement('div');
  demoCalloutEl.id = 'tutorial-demo-callout';
  demoCalloutEl.className = 'tutorial-demo-callout';
  demoCalloutEl.setAttribute('role', 'status');
  demoCalloutEl.setAttribute('aria-live', 'polite');
  demoCalloutEl.innerHTML =
    '<span class="tutorial-demo-dot" aria-hidden="true"></span>' +
    '<span class="tutorial-demo-label"></span>' +
    '<span class="tutorial-demo-arrow" aria-hidden="true">&rarr;</span>' +
    '<span class="tutorial-demo-value"></span>';
  document.body.appendChild(demoCalloutEl);
  return demoCalloutEl;
}

function hideDemoCallout() {
  if (demoCalloutEl) {
    demoCalloutEl.classList.remove('is-visible');
  }
}

function showDemoCallout(el, label, valueText) {
  const pill = ensureDemoCalloutEl();
  if (!pill || !el || !document.body.contains(el)) return;
  const labelSpan = pill.querySelector('.tutorial-demo-label');
  const arrowSpan = pill.querySelector('.tutorial-demo-arrow');
  const valSpan = pill.querySelector('.tutorial-demo-value');
  if (labelSpan) labelSpan.textContent = label || 'Updating';
  if (valueText) {
    if (arrowSpan) arrowSpan.style.display = '';
    if (valSpan) {
      valSpan.style.display = '';
      valSpan.textContent = valueText;
    }
  } else {
    if (arrowSpan) arrowSpan.style.display = 'none';
    if (valSpan) {
      valSpan.style.display = 'none';
      valSpan.textContent = '';
    }
  }
  pill.classList.add('is-visible');

  const rect = el.getBoundingClientRect();
  const pw = pill.offsetWidth || 220;
  const ph = pill.offsetHeight || 34;
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;

  let left = Math.round(rect.left + rect.width / 2 - pw / 2);
  left = Math.max(12, Math.min(left, vw - pw - 12));

  // Prefer above the field; if too close to top, place below
  let top = Math.round(rect.top - ph - 12);
  if (top < 12) {
    top = Math.min(vh - ph - 12, Math.round(rect.bottom + 12));
  }
  pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}

function ensureDemoSelectPopoverEl() {
  if (demoSelectPopoverEl || typeof document === 'undefined' || !document.body) {
    return demoSelectPopoverEl;
  }
  demoSelectPopoverEl = document.createElement('div');
  demoSelectPopoverEl.id = 'tutorial-select-preview';
  demoSelectPopoverEl.className = 'tutorial-select-preview';
  demoSelectPopoverEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(demoSelectPopoverEl);
  return demoSelectPopoverEl;
}

function hideDemoSelectPopover() {
  if (demoSelectPopoverEl) {
    demoSelectPopoverEl.classList.remove('is-visible');
  }
}

function positionDemoSelectPopover(selectEl) {
  if (!demoSelectPopoverEl || !selectEl || !document.body.contains(selectEl)) return;
  const rect = selectEl.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const width = Math.max(220, Math.min(Math.round(rect.width), 360));
  demoSelectPopoverEl.style.width = `${width}px`;
  const ph = demoSelectPopoverEl.offsetHeight || 180;

  let left = Math.round(rect.left);
  left = Math.max(12, Math.min(left, vw - width - 12));

  let top = Math.round(rect.bottom + 6);
  if (top + ph > vh - 12 && rect.top - ph - 6 > 12) {
    top = Math.round(rect.top - ph - 6);
  }
  demoSelectPopoverEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}

function findMatchingSelectOption(selectEl, step) {
  const opts = Array.from(selectEl.options || []);
  if (step.value !== undefined && step.value !== null && String(step.value) !== '') {
    const byVal = opts.find((o) => String(o.value) === String(step.value));
    if (byVal) return byVal;
  }
  if (step.matchCode) {
    const code = String(step.matchCode).trim();
    const byCode = opts.find((o) => {
      const t = String(o.textContent || '').trim();
      return t.startsWith(`${code} `) || t.startsWith(`${code}—`) || t.startsWith(`${code} -`);
    });
    if (byCode) return byCode;
  }
  if (step.matchText) {
    const needle = String(step.matchText).trim().toLowerCase();
    const byText = opts.find((o) => String(o.textContent || '').toLowerCase().includes(needle));
    if (byText) return byText;
  }
  return null;
}

function renderDemoSelectPreview(selectEl, targetOption, highlightTarget) {
  const pop = ensureDemoSelectPopoverEl();
  if (!pop || !selectEl) return;
  const opts = Array.from(selectEl.options || []).filter((o) => !o.disabled);
  const targetIdx = opts.indexOf(targetOption);
  const start = Math.max(0, targetIdx - 2);
  const end = Math.min(opts.length, start + 5);
  const slice = opts.slice(Math.max(0, end - 5), end);

  const optgroupLabel =
    targetOption?.parentElement?.tagName === 'OPTGROUP'
      ? targetOption.parentElement.getAttribute('label') || ''
      : '';

  pop.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'tutorial-select-preview-header';
  header.textContent = optgroupLabel ? `Dropdown · ${optgroupLabel}` : 'Selecting from dropdown…';
  pop.appendChild(header);

  const list = document.createElement('div');
  list.className = 'tutorial-select-preview-list';
  for (const opt of slice) {
    const row = document.createElement('div');
    const isTarget = opt === targetOption;
    const isCurrent = opt.value === selectEl.value;
    row.className =
      'tutorial-select-preview-item' +
      (highlightTarget && isTarget ? ' is-selected' : !highlightTarget && isCurrent ? ' is-current' : '');

    const check = document.createElement('span');
    check.className = 'tutorial-select-preview-check';
    check.textContent = highlightTarget && isTarget ? '✓' : '';

    const label = document.createElement('span');
    label.className = 'tutorial-select-preview-text';
    label.textContent = String(opt.textContent || '').trim();

    row.appendChild(check);
    row.appendChild(label);
    list.appendChild(row);
  }
  pop.appendChild(list);
  pop.classList.add('is-visible');
  positionDemoSelectPopover(selectEl);
}

function flashAutofillChanged(el) {
  if (!el) return;
  el.classList.remove('tutorial-autofill-active');
  el.classList.add('tutorial-autofill-changed');
  setTimeout(() => {
    el.classList.remove('tutorial-autofill-changed');
  }, 900);
}

async function waitForSelectorVisible(selector, runId, maxAttempts = 12) {
  for (let i = 0; i < maxAttempts; i += 1) {
    if (runId !== demoPlaybackRunId) return null;
    const el = findVisibleSelector([selector]);
    if (el) return el;
    const ok = await demoWait(150, runId);
    if (!ok) return null;
  }
  return null;
}

export function cancelTutorialDemoPlayback() {
  demoPlaybackRunId += 1;
  isDemoPlaybackRunning = false;
  hideDemoCallout();
  hideDemoSelectPopover();
  document
    .querySelectorAll('.tutorial-autofill-active, .tutorial-autofill-clicking')
    .forEach((n) => n.classList.remove('tutorial-autofill-active', 'tutorial-autofill-clicking'));
}

export async function runTutorialDemoPlayback(steps, { endSelector = '' } = {}) {
  cancelTutorialDemoPlayback();
  if (!Array.isArray(steps) || !steps.length) return true;

  const runId = ++demoPlaybackRunId;
  const reduced = prefersReducedMotion();
  isDemoPlaybackRunning = true;

  try {
    for (const step of steps) {
      if (runId !== demoPlaybackRunId) return false;
      const el = await waitForSelectorVisible(step.selector, runId);
      if (!el || runId !== demoPlaybackRunId) continue;

      spotlightTarget = el;
      positionSpotlightOnTarget(el, { scroll: true, glide: true });
      if (!(await demoWait(reduced ? 70 : 320, runId))) return false;

      // Re-anchor after smooth scroll finishes
      positionSpotlightOnTarget(el, { scroll: false, glide: false });
      try {
        el.focus({ preventScroll: true });
      } catch {
        // ignore focus errors
      }
      el.classList.add('tutorial-autofill-active');

      const action = step.action || 'type';
      const label = step.label || 'Field';

      if (action === 'select' && el.tagName === 'SELECT') {
        const targetOpt = findMatchingSelectOption(el, step);
        if (targetOpt) {
          const optText = String(targetOpt.textContent || '').trim();
          showDemoCallout(el, label, optText);
          // Show visual dropdown opening first, then highlight & select target option
          renderDemoSelectPreview(el, targetOpt, false);
          if (!(await demoWait(reduced ? 80 : 280, runId))) return false;

          el.value = targetOpt.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          renderDemoSelectPreview(el, targetOpt, true);
          if (!(await demoWait(reduced ? 120 : 520, runId))) return false;
          hideDemoSelectPopover();
        }
        flashAutofillChanged(el);
      } else if (action === 'date') {
        const val = String(step.value ?? '');
        showDemoCallout(el, label, val);
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (!(await demoWait(reduced ? 90 : 360, runId))) return false;
        flashAutofillChanged(el);
      } else if (action === 'type') {
        const val = String(step.value ?? '');
        const displayVal = step.maskDisplay ? '••••••••••' : val;
        showDemoCallout(el, label, displayVal);
        if (reduced || val.length <= 1) {
          el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          el.value = '';
          const perChar = Math.max(12, Math.min(28, Math.floor(480 / Math.max(1, val.length))));
          const chunk = val.length > 36 ? 2 : 1;
          for (let i = 0; i < val.length; i += chunk) {
            if (runId !== demoPlaybackRunId) return false;
            el.value = val.slice(0, i + chunk);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            if (!(await demoWait(perChar, runId))) return false;
          }
          el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (!(await demoWait(reduced ? 70 : 200, runId))) return false;
        flashAutofillChanged(el);
      } else if (action === 'check') {
        const nextChecked = step.checked !== false;
        showDemoCallout(el, label, nextChecked ? 'Checked' : 'Unchecked');
        el.checked = nextChecked;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        if (!(await demoWait(reduced ? 80 : 300, runId))) return false;
        flashAutofillChanged(el);
      } else if (action === 'click') {
        showDemoCallout(el, 'Click', step.label || String(el.textContent || '').trim());
        el.classList.add('tutorial-autofill-clicking');
        if (!(await demoWait(reduced ? 100 : 420, runId))) return false;
        if (step.performClick) {
          el.click();
        }
        el.classList.remove('tutorial-autofill-clicking');
        flashAutofillChanged(el);
        if (!(await demoWait(reduced ? 60 : 180, runId))) return false;
      }

      if (!(await demoWait(reduced ? 40 : 140, runId))) return false;
    }

    if (runId !== demoPlaybackRunId) return false;
    hideDemoCallout();
    hideDemoSelectPopover();

    if (endSelector) {
      const endEl = findVisibleSelector([endSelector]);
      if (endEl) {
        spotlightTarget = endEl;
        spotlightSequence = [endSelector];
        spotlightSeqIdx = 0;
        positionSpotlightOnTarget(endEl, { scroll: true, glide: true });
      }
    } else {
      spotlightTarget = null;
      if (spotlightEl) spotlightEl.classList.remove('is-visible', 'is-pulsing');
    }
    return true;
  } finally {
    if (runId === demoPlaybackRunId) {
      isDemoPlaybackRunning = false;
      hideDemoCallout();
      hideDemoSelectPopover();
    }
  }
}

function initTutorialSpotlightListener() {
  if (typeof window === 'undefined' || window.parent === window) return;

  const reposition = () => {
    if (spotlightTarget) {
      positionSpotlightOnTarget(spotlightTarget, { scroll: false, glide: false });
      if (demoSelectPopoverEl?.classList.contains('is-visible') && spotlightTarget.tagName === 'SELECT') {
        positionDemoSelectPopover(spotlightTarget);
      }
    }
  };
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  // Buttons, tabs, links, checkboxes, radios advance on click
  document.addEventListener(
    'click',
    (e) => {
      if (isDemoPlaybackRunning) return;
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
      if (isDemoPlaybackRunning) return;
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
      if (isDemoPlaybackRunning) return;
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
      if (isDemoPlaybackRunning) return;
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

  window.addEventListener('message', async (event) => {
    if (event.origin !== window.location.origin) return;
    const msg = event.data || {};

    if (msg.type === 'TUTORIAL_DEMO_CANCEL') {
      cancelTutorialDemoPlayback();
      return;
    }

    if (msg.type === 'TUTORIAL_DEMO_PLAYBACK') {
      const completed = await runTutorialDemoPlayback(msg.steps || [], {
        endSelector: msg.endSelector || '',
      });
      try {
        window.parent.postMessage(
          { type: 'TUTORIAL_DEMO_DONE', requestId: msg.requestId || null, completed },
          window.location.origin
        );
      } catch {
        // ignore
      }
      return;
    }

    if (msg.type !== 'TUTORIAL_SPOTLIGHT') return;
    if (isDemoPlaybackRunning) return;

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

export function renderEnvironmentBanner(system) {
  if (typeof document === 'undefined' || !document.body) return;
  const existing = document.getElementById('entry-env-banner');
  const existingPill = document.getElementById('entry-env-pill');

  if (!system) {
    existing?.remove();
    existingPill?.remove();
    return;
  }

  const isTut = Boolean(system.isTutorial);
  const env = isTut ? 'tutorial' : String(system.environment || 'prod').toLowerCase();

  // Header pill (always shown — subtle emerald PROD pill for Production, coloured for DEV/TEST/Tutorial)
  const pillLabel =
    env === 'tutorial'
      ? 'TUTORIAL'
      : env === 'dev'
        ? 'DEV'
        : env === 'test'
          ? 'TEST'
          : 'PROD';
  const dutyPill = document.getElementById('user-duty-pill');
  if (dutyPill && dutyPill.parentElement) {
    let pill = existingPill;
    if (!pill) {
      pill = document.createElement('span');
      pill.id = 'entry-env-pill';
      dutyPill.parentElement.insertBefore(pill, dutyPill);
    }
    pill.className = `env-pill env-${env}`;
    pill.textContent = pillLabel;
    pill.title = `Environment: ${pillLabel}${system.pipelineName ? ` · Pipeline: ${system.pipelineName}` : ''}`;
  }

  // Persistent top ribbon banner ONLY on DEV, TEST, and Tutorial (keep PROD uncluttered!)
  if (env === 'prod') {
    existing?.remove();
    return;
  }

  let banner = existing;
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'entry-env-banner';
    banner.setAttribute('role', 'status');
    document.body.insertBefore(banner, document.body.firstChild);
  }
  banner.className = `env-banner env-${env}`;
  const msg =
    env === 'dev'
      ? `DEVELOPMENT ENVIRONMENT — ${system.name} (Non-production sandbox · Changes promote DEV → TEST → PROD)`
      : env === 'test'
        ? `TEST / UAT ENVIRONMENT — ${system.name} (Verification stage before Production)`
        : `TUTORIAL SANDBOX — ${system.name}`;
  banner.textContent = msg;
}

export function renderOrganizationLogo(logoSrc, orgName = '', scope = null) {
  if (typeof document === 'undefined') return;
  const root = scope || document;
  const marks = root.querySelectorAll('.brand-mark');
  const cleanSrc = typeof logoSrc === 'string' ? logoSrc.trim() : '';
  const altText = orgName ? `${orgName} logo` : 'Organisation logo';

  for (const mark of marks) {
    if (!cleanSrc) {
      mark.classList.remove('has-custom-logo');
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = '⇄';
      continue;
    }

    mark.classList.add('has-custom-logo');
    mark.removeAttribute('aria-hidden');
    let img = mark.querySelector('img.brand-logo-img');
    if (!img) {
      mark.textContent = '';
      img = document.createElement('img');
      img.className = 'brand-logo-img';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        mark.classList.remove('has-custom-logo');
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = '⇄';
      });
      mark.appendChild(img);
    }
    if (img.getAttribute('src') !== cleanSrc) {
      img.setAttribute('src', cleanSrc);
    }
    img.setAttribute('alt', altText);
  }
}

export function initA11y() {
  if (typeof document === 'undefined') return;
  ensureLiveRegions();
  initTablistKeyboard();
  initFormAccessibility();
  initSkipLinks();
  initTutorialSpotlightListener();
}
