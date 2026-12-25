import { formatCurrencyCents } from '/time.js';
import { initTheme } from '/theme.js';
import { initA11y, initKeyboardSplitResizer } from '/a11y.js';

const els = {
  splitLeft: document.getElementById('split-left'),
  resizer: document.getElementById('split-resizer'),
  appFrame: document.getElementById('tutorial-app-frame'),
  courseTitle: document.getElementById('tut-course-title'),
  courseSelect: document.getElementById('tut-course-select'),
  spotlightToggleBtn: document.getElementById('tut-spotlight-toggle-btn'),
  progressText: document.getElementById('tut-progress-text'),
  progressFill: document.getElementById('tut-progress-bar-fill'),
  badgesStrip: document.getElementById('tut-badges-strip'),
  controlsBar: document.getElementById('tut-controls-bar'),
  replayMonth: document.getElementById('tut-replay-month'),
  replayBtn: document.getElementById('tut-replay-btn'),
  resetBtn: document.getElementById('tut-reset-btn'),
  factoryResetBtn: document.getElementById('tut-factory-reset-btn'),
  toast: document.getElementById('tut-toast'),
  monthStepper: document.getElementById('tut-month-stepper'),
  affectedStrip: document.getElementById('tut-affected-strip'),
  stageCard: document.getElementById('tut-stage-card'),
  quizDialog: document.getElementById('tutorial-quiz-dialog'),
  quizQuarterPill: document.getElementById('tut-quiz-quarter-pill'),
  quizHeading: document.getElementById('tut-quiz-heading'),
  quizQuestion: document.getElementById('tut-quiz-question'),
  quizOptions: document.getElementById('tut-quiz-options'),
  quizFeedback: document.getElementById('tut-quiz-feedback'),
  quizSubmitBtn: document.getElementById('tut-quiz-submit-btn'),
  quizContinueBtn: document.getElementById('tut-quiz-continue-btn'),
  closeQuizDialog: document.getElementById('close-tut-quiz-dialog'),
};

let currentUser = null;
let authMode = null; // null | 'catalog' | 'wrong_system' | 'tutorial'
let existingMazoSystem = null; // cached from /api/auth/systems when signed out
let availableTutorials = [];
let activeTutorialId = new URLSearchParams(window.location.search).get('tutorial') || 'mazo_resells_y1';
let dslMeta = null; // live metadata loaded from GET /api/tutorials (.tutorial DSL)
let tutorial = null;

function tutApiUrl(suffix) {
  return `/api/v1/tutorial/${encodeURIComponent(activeTutorialId || 'mazo_resells_y1')}/${suffix}`;
}

function getActiveTutorialSpec() {
  const meta = dslMeta || {};
  const id = meta.id || activeTutorialId || 'mazo_resells_y1';
  const isMazo = id === 'mazo_resells_y1' || id === 'mazo';
  const title = meta.title || (isMazo ? 'Mazo Resells — Year 1 (AUD)' : id);
  const businessName = meta.businessName || meta.background?.businessName || (isMazo ? 'Mazo Resells' : title);
  const founderName = meta.founderName || meta.background?.founderName || (isMazo ? 'Matthew Sherlock' : '');
  const founderParts = founderName.trim().split(/\s+/).filter(Boolean);
  const defaultAdminGivenName = meta.defaultAdminGivenName || founderParts[0] || (isMazo ? 'Matthew' : 'Learner');
  const defaultAdminFamilyName =
    meta.defaultAdminFamilyName !== undefined
      ? meta.defaultAdminFamilyName
      : founderParts.length > 1
        ? founderParts.slice(1).join(' ')
        : isMazo
          ? 'Sherlock'
          : '';
  const defaultAdminUsername =
    meta.defaultAdminUsername ||
    (isMazo ? 'matthew' : defaultAdminGivenName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'learner');
  const defaultOperationalPassword = meta.defaultOperationalPassword || (isMazo ? 'mazoresells' : 'tutorialpass');
  const systemName = meta.systemName || (isMazo ? 'Tutorial: Mazo Resells (Year 1)' : `Tutorial: ${businessName}`);
  const systemSlug =
    meta.systemSlug ||
    (isMazo ? 'tutorial-mazo-resells' : `tutorial-${id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`);

  return {
    id,
    isMazo,
    title,
    businessName,
    founderName,
    currency: meta.currency || 'AUD',
    fiscalYearStart: meta.fiscalYearStart || '2026-07-01',
    fiscalYearEnd: meta.fiscalYearEnd || '2027-06-30',
    systemName,
    systemSlug,
    defaultAdminUsername,
    defaultAdminGivenName,
    defaultAdminFamilyName,
    defaultOperationalPassword,
    accountCount: Number(meta.accountCount || (isMazo ? 44 : 21)),
  };
}

function doesSystemMatchActiveTutorial(sys) {
  if (!sys) return false;
  const spec = getActiveTutorialSpec();
  const slug = String(sys.slug || '').trim().toLowerCase();
  const name = String(sys.name || '').trim().toLowerCase();
  const expectedSlug = spec.systemSlug.toLowerCase();
  const expectedName = spec.systemName.toLowerCase();
  const biz = spec.businessName.trim().toLowerCase();
  const title = spec.title.trim().toLowerCase();

  if (expectedSlug && (slug === expectedSlug || slug.startsWith(`${expectedSlug}-`))) {
    return true;
  }
  if (spec.isMazo && /mazo\s*resells/i.test(name)) {
    return true;
  }
  if (expectedName && name === expectedName) {
    return true;
  }
  if (sys.isTutorial && biz && name.includes(biz)) {
    return true;
  }
  if (sys.isTutorial && title && name.includes(title)) {
    return true;
  }
  return false;
}
let ledgerAccounts = [];
let viewingPhase = 'background'; // 'background' | 'setup' | 1..12
let actionMode = 'auto'; // 'auto' | 'manual'
let showManualHints = false;
let manualValidationErrors = [];
let setupValidationErrors = [];
let highlightedAccountIds = [];
let activeQuizQuarter = null;
let selectedQuizOption = '';
let toastTimer = null;

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Safe inline Markdown renderer for DSL text (`code`, **bold**, *italic*).
 * Escapes all HTML first so `.tutorial` files remain 100% XSS-safe.
 */
function formatDslText(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\n/g, '<br/>');
}

function formatAud(cents) {
  return formatCurrencyCents(Number(cents || 0), 'AUD', 'en-AU');
}

function showToast(msg, type = 'ok') {
  if (!els.toast) return;
  els.toast.textContent = msg;
  els.toast.className = `tut-toast ${type}`;
  const scrollWrap = els.toast.closest('.split-left-scroll');
  if (scrollWrap) {
    scrollWrap.scrollTo({ top: 0, behavior: 'smooth' });
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 6500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    if (Array.isArray(data.validationErrors)) {
      err.validationErrors = data.validationErrors;
    }
    throw err;
  }
  return data;
}

const SPOTLIGHT_PREF_KEY = 'entry.tutSpotlight';
let activeSpotlightSelectors = [];
let activeSpotlightSubIndex = null;
let activeSubStepKey = '';
let activeSubStepIndex = 0;
let currentSubSteps = [];
let currentStepSpotlightAllowed = true;
let userSpotlightOverride = (() => {
  try {
    const raw = localStorage.getItem(SPOTLIGHT_PREF_KEY);
    if (raw === 'off') return false;
    if (raw === 'on') return true;
  } catch {
    // ignore
  }
  return null;
})();

function isSpotlightGloballyEnabled() {
  if (userSpotlightOverride !== null) return userSpotlightOverride;
  if (tutorial && tutorial.spotlightEnabled === false) return false;
  if (dslMeta && dslMeta.spotlightEnabled === false) return false;
  return true;
}

function updateSpotlightToggleUi() {
  if (!els.spotlightToggleBtn) return;
  const on = isSpotlightGloballyEnabled();
  els.spotlightToggleBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  els.spotlightToggleBtn.innerHTML = on
    ? '<span class="tut-substep-dot" style="margin-left:0;margin-right:6px;"></span>Spotlight: On'
    : 'Spotlight: Off';
  els.spotlightToggleBtn.title = on
    ? 'Click to disable the red spotlight circle'
    : 'Click to enable the red spotlight circle';
}

let frameReplySeq = 0;
const pendingFrameReplies = new Map();

function postToFrame(type, payload = {}) {
  try {
    els.appFrame?.contentWindow?.postMessage({ type, ...payload }, window.location.origin);
  } catch {
    // ignore cross-origin or unloading errors
  }
}

function resolveFrameReply(requestId, payload) {
  if (!requestId || !pendingFrameReplies.has(requestId)) return;
  const entry = pendingFrameReplies.get(requestId);
  pendingFrameReplies.delete(requestId);
  clearTimeout(entry.timer);
  entry.resolve(payload);
}

function waitForFrameReply(requestId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingFrameReplies.delete(requestId);
      resolve({ timedOut: true });
    }, timeoutMs);
    pendingFrameReplies.set(requestId, { resolve, timer });
  });
}

function ensureFrameLoadedAt(targetUrl) {
  return new Promise((resolve) => {
    let currentPath = '/';
    let currentHash = '';
    try {
      currentPath = els.appFrame?.contentWindow?.location?.pathname || '/';
      currentHash = els.appFrame?.contentWindow?.location?.hash || '';
    } catch {
      // ignore
    }
    const [targetPath, targetHashRaw] = String(targetUrl || '/').split('#');
    const targetHash = targetHashRaw ? `#${targetHashRaw}` : '';
    const samePath = currentPath === (targetPath || '/');
    if (samePath && (!targetHash || currentHash === targetHash)) {
      resolve();
      return;
    }
    const onLoad = () => {
      setTimeout(resolve, 260);
    };
    els.appFrame.addEventListener('load', onLoad, { once: true });
    navigateFrame(targetUrl);
    if (samePath && targetHash) {
      // Hash-only change does not always fire iframe 'load'; trigger hash & resolve shortly
      try {
        els.appFrame.contentWindow.location.hash = targetHash;
      } catch {
        // ignore
      }
      els.appFrame.removeEventListener('load', onLoad);
      setTimeout(resolve, 260);
    }
  });
}

async function playDemoInFrame(steps, { endSelector = '', fast = false, timeoutMs = 35000 } = {}) {
  if (!Array.isArray(steps) || !steps.length) return;
  const requestId = `demo-${++frameReplySeq}`;
  const promise = waitForFrameReply(requestId, timeoutMs);
  postToFrame('TUTORIAL_DEMO_PLAYBACK', { requestId, steps, endSelector, fast });
  await promise;
}

async function prepareEmptyJournalInFrame(ledgerId, lineCount) {
  await ensureFrameLoadedAt('/');
  const requestId = `jprep-${++frameReplySeq}`;
  const promise = waitForFrameReply(requestId, 6000);
  postToFrame('TUTORIAL_PREPARE_JOURNAL', {
    requestId,
    ledgerId,
    lineCount,
    empty: true,
  });
  await promise;
}

function formatCentsPlain(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

async function demonstrateMonthStepInFrame(step) {
  if (!step || step.isYearEndClose || !tutorial?.ledgerId) return;
  const lines = Array.isArray(step.lines) ? step.lines : [];
  if (!lines.length) return;

  // Start with the default 2 rows so multi-line (3+) demos visually click "+ Add Line" for each extra row
  await prepareEmptyJournalInFrame(tutorial.ledgerId, Math.min(2, lines.length));

  const demoSteps = [
    {
      selector: '#custom-date',
      action: 'date',
      label: 'Entry Date',
      value: step.entryDate,
    },
    {
      selector: '#custom-description',
      action: 'type',
      label: 'Description',
      value: `[Mazo ${step.id}] ${step.description}`,
    },
  ];

  lines.forEach((line, idx) => {
    if (idx >= 2) {
      demoSteps.push({
        selector: '#add-custom-line',
        action: 'click',
        label: `+ Add Line (Row ${idx + 1})`,
        performClick: true,
      });
    }
    const rowSel = `#custom-lines-tbody tr[data-line-index="${idx}"]`;
    demoSteps.push({
      selector: `${rowSel} select[data-field="accountId"]`,
      action: 'select',
      label: `Line ${idx + 1} Account`,
      matchCode: line.code,
      matchText: line.accountName,
    });
    if (line.memo) {
      demoSteps.push({
        selector: `${rowSel} input[data-field="memo"]`,
        action: 'type',
        label: `Line ${idx + 1} Memo`,
        value: line.memo,
      });
    }
    const amt = formatCentsPlain(line.amountCents);
    if (line.side === 'debit') {
      demoSteps.push({
        selector: `${rowSel} input[data-field="debit"]`,
        action: 'type',
        label: `Line ${idx + 1} Debit`,
        value: amt,
      });
    } else {
      demoSteps.push({
        selector: `${rowSel} input[data-field="credit"]`,
        action: 'type',
        label: `Line ${idx + 1} Credit`,
        value: amt,
      });
    }
  });

  demoSteps.push({
    selector: '#custom-tx-submit',
    action: 'click',
    label: 'Post Journal Entry',
    performClick: false,
  });

  await playDemoInFrame(demoSteps);
}

async function demonstrateYearEndCloseInFrame(step) {
  await ensureFrameLoadedAt('/');
  postToFrame('TUTORIAL_ACTIVATE_TAB', { tab: 'operations' });
  await playDemoInFrame([
    { selector: '[data-tab="operations"]', action: 'click', label: 'Operations Tab', performClick: true },
    { selector: '#open-period-btn', action: 'click', label: 'Fiscal Periods & Year-End Close', performClick: true },
    {
      selector: '#period-close-desc',
      action: 'type',
      label: 'Closing Entry Description',
      value: step?.description || 'FY2026–27 Year-End Closing Entry',
    },
    {
      selector: '#run-year-end-close-btn',
      action: 'click',
      label: 'Close Fiscal Year & Lock Period',
      performClick: false,
    },
  ]);
}

async function demonstrateSetupStepInFrame(stepId) {
  if (stepId === '0.1' || stepId === '0.2' || stepId === '0.3') {
    await ensureFrameLoadedAt('/settings#system');
    await playDemoInFrame([
      { selector: '#sys-toggle-edit-btn', action: 'click', label: 'Edit Settings', performClick: true },
      { selector: '#sys-country', action: 'select', label: 'Default Country / Region', value: 'AU', matchText: 'Australia' },
      { selector: '#sys-timezone', action: 'select', label: 'Timezone', value: 'Australia/Sydney', matchText: 'Sydney' },
      { selector: '#sys-date-format', action: 'select', label: 'Date Format', value: 'DMY_TEXT', matchText: '29 Nov 2026' },
      { selector: '#sys-currency', action: 'select', label: 'Currency', value: 'AUD', matchText: 'AUD' },
      { selector: '#save-system-btn', action: 'click', label: 'Save System Settings', performClick: false },
    ]);
  } else if (stepId === '0.4') {
    await ensureFrameLoadedAt('/settings#users');
    await playDemoInFrame([
      { selector: '#new-user-username', action: 'type', label: 'Username', value: 'matthew' },
      { selector: '#new-user-given', action: 'type', label: 'First Name', value: 'Matthew' },
      { selector: '#new-user-role', action: 'select', label: 'Operational Role', value: 'owner', matchText: 'Business Owner' },
      { selector: '#new-user-password', action: 'type', label: 'Operational Password', value: 'mazoresells', maskDisplay: true },
      { selector: '#create-user-form button[type="submit"]', action: 'click', label: 'Create User', performClick: false },
    ]);
  } else if (stepId === '0.5') {
    await ensureFrameLoadedAt('/');
    postToFrame('TUTORIAL_ACTIVATE_TAB', { tab: 'accounts' });
    const reqAccounts = Array.isArray(tutorial?.requiredAccounts) && tutorial.requiredAccounts.length
      ? tutorial.requiredAccounts
      : [{ code: '1200', name: 'Merchandise Inventory', type: 'asset', subtype: 'current_asset' }];
    const total = reqAccounts.length;
    const demoSteps = [
      { selector: '[data-tab="accounts"]', action: 'click', label: 'Chart of Accounts', performClick: true },
    ];
    reqAccounts.forEach((acc, idx) => {
      const progress = `${idx + 1}/${total}`;
      demoSteps.push(
        { selector: '#acc-code', action: 'type', label: `Account Code (${progress})`, value: String(acc.code) },
        { selector: '#acc-name', action: 'type', label: `Account Name (${progress})`, value: String(acc.name) },
        { selector: '#acc-type', action: 'select', label: `Account Type (${progress})`, value: String(acc.type) }
      );
      if (acc.subtype) {
        demoSteps.push({
          selector: '#acc-subtype',
          action: 'select',
          label: `Account Subtype (${progress})`,
          value: String(acc.subtype),
        });
      }
      demoSteps.push({
        selector: '#account-form button[type="submit"]',
        action: 'click',
        label: `Add Account (${progress}): ${acc.code} ${acc.name}`,
        performClick: false,
      });
    });
    await playDemoInFrame(demoSteps, { fast: total > 3, timeoutMs: Math.max(45000, total * 1500) });
  }
}

function setFrameSpotlight(sequence = [], subStepIndex = null) {
  activeSpotlightSelectors = (Array.isArray(sequence) ? sequence : [sequence]).filter(Boolean);
  activeSpotlightSubIndex = subStepIndex;
  postToFrame('TUTORIAL_SPOTLIGHT', {
    sequence: activeSpotlightSelectors,
    subStepIndex: activeSpotlightSubIndex,
  });
}

els.appFrame?.addEventListener('load', () => {
  if (activeSpotlightSelectors.length) {
    setTimeout(() => {
      postToFrame('TUTORIAL_SPOTLIGHT', {
        sequence: activeSpotlightSelectors,
        subStepIndex: activeSpotlightSubIndex,
      });
    }, 180);
  }
});

function normalizeSubSteps(rawSteps, fallbackInstructions = []) {
  const source =
    Array.isArray(rawSteps) && rawSteps.length
      ? rawSteps
      : Array.isArray(fallbackInstructions)
        ? fallbackInstructions
        : [];
  return source.map((s) => {
    if (typeof s === 'string') {
      return { text: s, target: '', targets: [], spotlight: true };
    }
    const tgts =
      Array.isArray(s?.targets) && s.targets.length
        ? s.targets.map(String).filter(Boolean)
        : s?.target
          ? [String(s.target)]
          : [];
    return {
      text: String(s?.text || ''),
      target: tgts[0] || '',
      targets: tgts,
      spotlight: s?.spotlight !== false,
    };
  });
}

function scrollTutorialPaneToTop() {
  const scrollWrap = document.querySelector('.split-left-scroll');
  if (scrollWrap) {
    scrollWrap.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function renderInteractiveSubSteps(stepKey, subSteps, { stepSpotlightAllowed = true } = {}) {
  if (stepKey !== activeSubStepKey) {
    activeSubStepKey = stepKey;
    activeSubStepIndex = 0;
    scrollTutorialPaneToTop();
  }
  currentSubSteps = subSteps;
  currentStepSpotlightAllowed = stepSpotlightAllowed;
  if (activeSubStepIndex >= subSteps.length) {
    activeSubStepIndex = Math.max(0, subSteps.length - 1);
  }
  if (!subSteps.length) return '';

  const hasNextSub = activeSubStepIndex < subSteps.length - 1;
  const hasPrevSub = activeSubStepIndex > 0;
  const itemsHtml = subSteps
    .map((sub, idx) => {
      const isDone = idx < activeSubStepIndex;
      const isActive = idx === activeSubStepIndex;
      const cls = isDone ? 'is-done' : isActive ? 'is-active' : 'is-upcoming';
      const numIcon = isDone ? '&#10003;' : String(idx + 1);
      const redDot =
        isActive && sub.target && sub.spotlight !== false && stepSpotlightAllowed && isSpotlightGloballyEnabled()
          ? '<span class="tut-substep-dot" title="Red spotlight highlights this control on the right"></span>'
          : '';
      return `
        <li class="tut-substep-item ${cls}" data-tut-substep-jump="${idx}" role="button" tabindex="0">
          <span class="tut-substep-num" aria-hidden="true">${numIcon}</span>
          <span>${formatDslText(sub.text)}${redDot}</span>
        </li>
      `;
    })
    .join('');

  return `
    <ol class="tut-substeps-list" aria-label="Step-by-step instructions">
      ${itemsHtml}
    </ol>
    ${
      subSteps.length > 1
        ? `
      <div class="actions" style="justify-content: space-between; margin: 0 0 12px 0;">
        <button type="button" class="btn btn-ghost btn-sm" data-tut-substep-prev="1" ${hasPrevSub ? '' : 'disabled'}>
          &larr; Prev Sub-Step
        </button>
        <span class="muted" style="font-size: 12px;">Sub-step ${activeSubStepIndex + 1} of ${subSteps.length}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-tut-substep-next="1" ${hasNextSub ? '' : 'disabled'}>
          Next Sub-Step &rarr;
        </button>
      </div>
    `
        : ''
    }
  `;
}

function navigateFrame(pathWithQuery) {
  if (!els.appFrame) return;
  const sep = pathWithQuery.includes('?') ? '&' : '?';
  const [beforeHash, hashPart] = pathWithQuery.split('#');
  const target = `${beforeHash}${beforeHash.includes('tutorialEmbed=1') ? '' : `${sep}tutorialEmbed=1`}${hashPart ? `#${hashPart}` : ''}`;
  els.appFrame.src = target;
}

function getActiveStep() {
  if (!tutorial?.steps) return null;
  return tutorial.steps.find((s) => !s.completed) || null;
}

function getActiveSetupStep() {
  if (!tutorial?.setupSteps) return null;
  return tutorial.setupSteps.find((s) => !s.completed) || null;
}

function isSetupComplete() {
  if (!tutorial?.setupSteps) return false;
  return tutorial.setupSteps.every((s) => s.completed);
}

function renderBadges() {
  if (!els.badgesStrip) return;
  const passed = new Set(tutorial?.passedQuizzes || []);
  els.badgesStrip.innerHTML = [1, 2, 3, 4]
    .map((q) => {
      const earned = passed.has(q);
      return `
        <button
          type="button"
          class="tut-quarter-badge ${earned ? 'earned' : ''}"
          data-tut-open-quiz="${q}"
          title="${earned ? `Q${q} Mastered — click to review` : `Quarter ${q} Quiz`}"
        >
          ${earned ? `&#9733; Q${q}` : `Q${q}`}
        </button>
      `;
    })
    .join('');
}

function renderAffectedStrip() {
  if (!els.affectedStrip) return;
  if (!highlightedAccountIds.length || !ledgerAccounts.length) {
    els.affectedStrip.classList.add('hidden');
    els.affectedStrip.innerHTML = '';
    return;
  }
  const byId = new Map(ledgerAccounts.map((a) => [Number(a.id), a]));
  const chips = highlightedAccountIds
    .map((id) => byId.get(Number(id)))
    .filter(Boolean)
    .map(
      (acc) => `
      <button
        type="button"
        class="tut-affected-chip"
        data-tut-open-account="${acc.id}"
        title="Click to inspect T-Account / Ledger in the right pane"
      >
        <span class="code">${escapeHtml(acc.code)}</span>
        <span>${escapeHtml(acc.name)}</span>
        <strong class="money">${escapeHtml(formatAud(acc.balanceCents))}</strong>
      </button>
    `
    )
    .join('');
  if (!chips) {
    els.affectedStrip.classList.add('hidden');
    return;
  }
  els.affectedStrip.innerHTML = `
    <span class="tut-affected-label">Updated Accounts (click to inspect):</span>
    <div class="tut-affected-chips">${chips}</div>
  `;
  els.affectedStrip.classList.remove('hidden');
}

function renderBackgroundStage() {
  const isSignedIn = Boolean(currentUser);
  const nextBtnLabel = isSignedIn
    ? isSetupComplete()
      ? `Continue to Month ${getActiveStep()?.month || 1} →`
      : 'Start Setup: Australian Business Config →'
    : 'Start Setup: Step 0.1 (Sign In) →';
  const nextPhase = isSignedIn && isSetupComplete() ? String(getActiveStep()?.month || 1) : 'setup';

  const bg = dslMeta?.background || {};
  const businessName = bg.businessName || 'Mazo Resells';
  const founderName = bg.founderName || 'Matthew Sherlock';
  const tagline = bg.tagline || 'Built the Right Way From Day 1';
  const location = bg.location || 'Australia · AUD · Financial Year 1 Jul 2026 – 30 Jun 2027';
  const founderBio = bg.founderBio || '';
  const businessRundown = bg.businessRundown || '';
  const highlights = Array.isArray(bg.highlights) ? bg.highlights : [];
  const dslBadge = dslMeta?.filename
    ? `<span class="code muted" style="font-size: 11px; margin-left: 8px;" title="Loaded live from tutorials/${escapeHtml(dslMeta.filename)}">DSL: ${escapeHtml(dslMeta.filename)}</span>`
    : '';

  els.stageCard.innerHTML = `
    <div class="tut-month-header">
      <div>
        <span class="tut-month-kicker">Background · Meet the Founder</span>${dslBadge}
        <h3 style="margin: 4px 0 2px 0;">${escapeHtml(businessName)} — ${escapeHtml(tagline)}</h3>
        <span class="muted" style="font-size: 12.5px;">${escapeHtml(location)}</span>
      </div>
    </div>

    <div class="tut-left-two-stack">
      <div class="tut-story-box">
        <div class="tut-box-label">Meet the Owner — ${escapeHtml(founderName)}</div>
        <p style="margin: 0;">${formatDslText(founderBio)}</p>
      </div>

      <div class="tut-concept-box">
        <div class="tut-box-label">What ${escapeHtml(businessName)} Does</div>
        <p style="margin: 0;">${formatDslText(businessRundown)}</p>
      </div>
    </div>

    ${
      highlights.length
        ? `
      <div class="tut-story-box" style="margin-bottom: 12px;">
        <div class="tut-box-label">What You'll Master Across Year 1</div>
        <ul style="margin: 4px 0 0 0; padding-left: 18px; font-size: 13px; line-height: 1.55;">
          ${highlights.map((h) => `<li>${formatDslText(h)}</li>`).join('')}
        </ul>
      </div>
    `
        : ''
    }

    <div class="actions">
      <button type="button" class="btn btn-primary" data-tut-phase="${escapeHtml(nextPhase)}">
        ${escapeHtml(nextBtnLabel)}
      </button>
    </div>
  `;
}

function renderMonthStepper() {
  if (!els.monthStepper) return;
  const bgPill = `
    <button
      type="button"
      class="tut-month-pill ${viewingPhase === 'background' ? 'current viewing' : 'done'}"
      data-tut-phase="background"
      title="Background: Meet Matthew Sherlock & Mazo Resells"
    >
      <span class="tut-month-num">About</span>
      <span class="tut-month-cal">Story</span>
    </button>
  `;

  if (!currentUser || !tutorial) {
    els.monthStepper.innerHTML = `
      ${bgPill}
      <button type="button" class="tut-month-pill ${viewingPhase === 'setup' ? 'current viewing' : ''}" data-tut-phase="setup">
        <span class="tut-month-num">Setup</span>
        <span class="tut-month-cal">M0</span>
      </button>
    `;
    return;
  }

  const completedSet = new Set(tutorial.completedSteps || []);
  const passedQuizzes = new Set(tutorial.passedQuizzes || []);
  const setupDone = isSetupComplete();
  const activeStep = getActiveStep();
  const activeMonth = activeStep ? activeStep.month : 12;

  const html = [
    bgPill,
    `
      <button
        type="button"
        class="tut-month-pill ${setupDone ? 'done' : 'current'} ${viewingPhase === 'setup' ? 'viewing' : ''}"
        data-tut-phase="setup"
        title="Month 0: Australian Business Setup (Admin, Settings, System, Accounts & Users)"
      >
        <span class="tut-month-num">${setupDone ? '&#10003; ' : ''}Setup</span>
        <span class="tut-month-cal">M0</span>
      </button>
    `,
  ];

  for (const m of tutorial.months) {
    const mSteps = tutorial.steps.filter((s) => s.month === m.month);
    const doneCount = mSteps.filter((s) => completedSet.has(s.id)).length;
    const allDone = doneCount === mSteps.length && mSteps.length > 0;
    const locked = m.quarter > 1 && !passedQuizzes.has(m.quarter - 1);
    const isCurrent = setupDone && m.month === activeMonth && !tutorial.isFinished;
    const isViewing = viewingPhase === m.month;

    html.push(`
      <button
        type="button"
        class="tut-month-pill ${allDone ? 'done' : ''} ${isCurrent ? 'current' : ''} ${isViewing ? 'viewing' : ''} ${locked ? 'locked' : ''}"
        data-tut-phase="${m.month}"
        ${locked ? 'disabled title="Pass the prior Quarter Quiz to unlock"' : `title="Month ${m.month}: ${escapeHtml(m.title)}"`}
      >
        <span class="tut-month-num">${locked ? '&#128274;' : allDone ? '&#10003;' : ''} M${m.month}</span>
        <span class="tut-month-cal">${escapeHtml(m.calendarLabel.split(' ')[0])}</span>
      </button>
    `);

    if (m.month % 3 === 0) {
      const q = m.month / 3;
      const quizPassed = passedQuizzes.has(q);
      const quizPending = tutorial.pendingQuizQuarter === q;
      html.push(`
        <button
          type="button"
          class="tut-quiz-pill ${quizPassed ? 'passed' : ''} ${quizPending ? 'pending' : ''}"
          data-tut-open-quiz="${q}"
          ${!quizPassed && !quizPending ? 'disabled title="Finish Q' + q + ' steps to unlock"' : ''}
        >
          ${quizPassed ? `&#9733; Q${q}` : quizPending ? `Q${q} Quiz!` : `Q${q}`}
        </button>
      `);
    }
  }

  els.monthStepper.innerHTML = html.join('');
}

function renderScorecardHtml(sc) {
  if (!sc) return '';
  return `
    <div class="tut-scorecard">
      <span class="tutorial-badge-tag">Year 1 Complete</span>
      <h3 style="margin: 6px 0 4px 0;">Mazo Resells — Year 1 Financial Scorecard</h3>
      <p class="muted" style="margin: 0; font-size: 13px;">
        Compare accrual Net Profit vs. physical Cash at Bank, Unsold Inventory, and the refundable Store Bond!
      </p>
      <div class="tut-scorecard-grid">
        <div class="tut-score-box">
          <span class="stat-label">Total Net Revenue</span>
          <strong class="money">${escapeHtml(formatAud(sc.totalRevenueCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Cost of Goods Sold</span>
          <strong class="money">${escapeHtml(formatAud(sc.cogsCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Gross Profit</span>
          <strong class="money">${escapeHtml(formatAud(sc.grossProfitCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Operating Expenses</span>
          <strong class="money">${escapeHtml(formatAud(sc.operatingExpensesCents))}</strong>
        </div>
        <div class="tut-score-box tut-score-highlight">
          <span class="stat-label">Year 1 Net Profit</span>
          <strong class="money">${escapeHtml(formatAud(sc.netProfitCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Cash at Bank (30 Jun)</span>
          <strong class="money">${escapeHtml(formatAud(sc.cashAtBankCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Cash on Hand (Till)</span>
          <strong class="money">${escapeHtml(formatAud(sc.cashOnHandCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Unsold Inventory</span>
          <strong class="money">${escapeHtml(formatAud(sc.inventoryCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Refundable Store Bond</span>
          <strong class="money">${escapeHtml(formatAud(sc.securityBondCents))}</strong>
        </div>
        <div class="tut-score-box">
          <span class="stat-label">Retained Earnings</span>
          <strong class="money">${escapeHtml(formatAud(sc.retainedEarningsCents))}</strong>
        </div>
      </div>
    </div>
  `;
}

function getSetupBreadcrumbDefs() {
  const src = tutorial?.setupSteps?.length ? tutorial.setupSteps : dslMeta?.setupSteps || [];
  if (src.length) {
    return src.map((s) => ({ id: s.id, short: s.short || s.title }));
  }
  return [
    { id: '0.1', short: 'Catalog Admin' },
    { id: '0.2', short: 'Create DB & AU Defaults' },
    { id: '0.3', short: 'Sign Into Mazo' },
    { id: '0.4', short: 'Matthew User' },
    { id: '0.5', short: '44 AU Accounts' },
  ];
}

function renderSubstepBreadcrumbs(items) {
  if (!items || !items.length) return '';
  const rows = items.map((item) => {
    const cls = item.done ? 'done' : item.current ? 'current' : 'upcoming';
    const icon = item.done ? '&#10003;' : item.current ? '&#9654;' : '&bull;';
    const ariaCurrent = item.current ? ' aria-current="step"' : '';
    const statusText = item.done ? 'Done' : item.current ? 'Current' : '';
    return `
      <li class="tut-stepper-item ${cls}"${ariaCurrent} title="${escapeHtml(item.fullTitle || item.label)}">
        <span class="tut-stepper-node" aria-hidden="true">${icon}</span>
        <span class="tut-stepper-label">${escapeHtml(item.label)}</span>
        ${statusText ? `<span class="tut-stepper-state">${statusText}</span>` : ''}
      </li>
    `;
  });
  return `<nav class="tut-breadcrumbs tut-stepper-wrap" aria-label="Step progress"><ol class="tut-stepper">${rows.join('')}</ol></nav>`;
}

function renderSetupBreadcrumbs(activeId, doneSet = null) {
  const defs = getSetupBreadcrumbDefs();
  const activeIdx = defs.findIndex((d) => d.id === activeId);
  return renderSubstepBreadcrumbs(
    defs.map((d, idx) => ({
      label: `${d.id} ${d.short}`,
      fullTitle: `Step ${d.id}: ${d.short}`,
      done: doneSet ? doneSet.has(d.id) : activeIdx > -1 && idx < activeIdx,
      current: d.id === activeId,
    }))
  );
}

function renderSignedOutSetupStage() {
  const awaitingMatthew =
    Boolean(existingMazoSystem) &&
    sessionStorage.getItem('entry_tut_awaiting_matthew') === '1';

  if (awaitingMatthew) {
    els.stageCard.innerHTML = `
      ${renderSetupBreadcrumbs('0.5')}
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Setup · Step 0.5 of 5 · Sign In as Business Owner</span>
          <h3 style="margin: 4px 0 0 0;">Sign In as Matthew Sherlock (<code>matthew</code>)</h3>
        </div>
      </div>
      <div class="tut-left-two-stack">
        <div class="tut-story-box">
          <div class="tut-box-label">Handover Complete — Now Sign In as Matthew!</div>
          <p style="margin: 0;">
            You've signed out of the local Admin account. Now sign into <strong>${escapeHtml(existingMazoSystem.name)}</strong> as <strong>Matthew Sherlock (Business Owner)</strong> to set up Mazo Resells' 44-account Australian Chart of Accounts and begin Month 1!
          </p>
        </div>
        <div class="tut-concept-box">
          <div class="tut-box-label">Matthew's Login Credentials</div>
          <p style="margin: 0;">
            <strong>ERP Username or Email:</strong> <code>matthew</code><br/>
            <strong>Operator Password:</strong> <code>mazoresells</code> <em>(if auto-created, or the password you chose in Step 0.4)</em>
          </p>
        </div>
      </div>
      ${renderInteractiveSubSteps('signedout-matthew', [
        {
          text: 'In the right pane, click the **ERP System** tab at the top of the sign-in card.',
          targets: ['#auth-mode-system-btn'],
        },
        {
          text: `Select **${existingMazoSystem.name}** in the **ERP System** dropdown and ensure **Operational Duty** is selected under **Sign In Duty**.`,
          targets: ['#auth-system', '#auth-duty-operator-btn'],
        },
        {
          text: 'Enter **ERP Username or Email:** `matthew` and Matthew\'s **Operator Password**, then click **Sign In as Operator**!',
          targets: ['#auth-username', '#auth-password', '#auth-submit-btn'],
        },
      ])}
      <div class="actions">
        <button type="button" class="btn btn-primary btn-sm" id="tut-check-login-btn">
          I've Signed In as Matthew — Check Now
        </button>
      </div>
    `;
    return;
  }

  if (existingMazoSystem) {
    const savedAdminPw = sessionStorage.getItem('entry_tut_last_admin_pw') || '';
    const savedAdminUser = sessionStorage.getItem('entry_tut_last_admin_user') || 'matthew';
    els.stageCard.innerHTML = `
      ${renderSetupBreadcrumbs('0.2')}
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Setup · Step 0.2b · Sign Into Mazo Resells</span>
          <h3 style="margin: 4px 0 0 0;">Sign Into "${escapeHtml(existingMazoSystem.name)}"</h3>
        </div>
      </div>
      <div class="tut-left-two-stack">
        <div class="tut-story-box">
          <div class="tut-box-label">Great — You're Signed Out of Catalog Admin!</div>
          <p style="margin: 0;">
            Your isolated <strong>${escapeHtml(existingMazoSystem.name)}</strong> ERP system is ready. Now sign into it on the right pane as <strong>Matthew Sherlock (<code>${escapeHtml(savedAdminUser)}</code>)</strong> under <strong>Admin Duty</strong> using the Admin Duty password you set in Step 0.2!
          </p>
        </div>
        <div class="tut-concept-box">
          <div class="tut-box-label">Two-Layer Security &amp; Dual-Duty Admin</div>
          <p style="margin: 0;">
            Catalog Admin creates ERP systems; <strong>Matthew (<code>${escapeHtml(savedAdminUser)}</code>)</strong> is the Master System Administrator inside Mazo Resells. Signing in under <strong>Admin Duty</strong> lets Matthew configure system defaults and enable his Operational Duty separately.
          </p>
        </div>
      </div>
      ${renderInteractiveSubSteps('signedout-mazo-admin', [
        {
          text: 'In the right pane, select the **ERP System** tab at the top of the sign-in card.',
          targets: ['#auth-mode-system-btn'],
        },
        {
          text: `Select **${existingMazoSystem.name}** from the **ERP System** dropdown.`,
          targets: ['#auth-system'],
        },
        {
          text: 'Choose **Admin Duty** under **Sign In Duty** for Matthew (Master System Administrator).',
          targets: ['#auth-duty-admin-btn'],
        },
        {
          text: `Enter **ERP Username or Email:** \`${savedAdminUser}\` and Matthew's **Admin Duty password** from Step 0.2, then click **Sign In as Admin**!`,
          targets: ['#auth-username', '#auth-password', '#auth-submit-btn'],
        },
      ])}
      <div class="tut-auto-action-box" style="margin-bottom: 12px;">
        <div class="tut-action-group-head">
          <span class="tut-auto-kicker">&#9889; Automated Shortcut</span>
          <span class="muted" style="font-size: 12px;">Sign in automatically as <code>${escapeHtml(savedAdminUser)}</code> (Admin Duty) and advance to the next step.</span>
        </div>
        <div class="actions" style="margin-top: 8px; flex-wrap: wrap; align-items: center; gap: 8px;">
          ${
            savedAdminPw
              ? ''
              : `<input id="tut-auto-signin-admin-pw" type="password" placeholder="Admin Duty password from Step 0.2" style="flex: 1; min-width: 180px;" aria-label="Matthew Admin Duty password" />`
          }
          <button type="button" class="btn btn-auto-action btn-sm" id="tut-auto-signin-admin-btn">
            &#9889; Do it for me
          </button>
        </div>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-primary btn-sm" id="tut-check-login-btn">
          I've Signed In — Check Now
        </button>
      </div>
    `;
    return;
  }

  const step01 = (dslMeta?.setupSteps || []).find((s) => s.id === '0.1');
  const s01Title = step01?.title || 'Sign In as Catalog Administrator';
  const s01Story =
    step01?.story ||
    'Welcome to **Mazo Resells (Year 1)**! First sign in as the **Catalog Administrator** on the right pane.';
  const s01Concept =
    step01?.concept ||
    'The Catalog Administrator (`catalog.db`) creates, backs up, and manages isolated bookkeeping databases.';
  const s01SubSteps = normalizeSubSteps(step01?.instructionSteps, step01?.instructions?.length ? step01.instructions : [
    {
      text: 'In the right pane, click the **Catalog Admin** tab at the top of the sign-in card.',
      targets: ['#auth-mode-catalog-btn'],
    },
    {
      text: 'Enter your **Catalog Administrator** username (e.g. `admin`) and password, then click **Sign In to Catalog Admin**.',
      targets: ['#auth-username', '#auth-password', '#auth-submit-btn'],
    },
    {
      text: 'This left pane will immediately advance to Step 0.2 and open the New System Wizard for **Mazo Resells**!',
      targets: [],
    },
  ]);

  els.stageCard.innerHTML = `
    ${renderSetupBreadcrumbs('0.1')}
    <div class="tut-month-header">
      <div>
        <span class="tut-month-kicker">Setup · Step 0.1 of ${getSetupBreadcrumbDefs().length}</span>
        <h3 style="margin: 4px 0 0 0;">${escapeHtml(s01Title)}</h3>
      </div>
    </div>
    <div class="tut-left-two-stack">
      <div class="tut-story-box">
        <div class="tut-box-label">The Story</div>
        <p style="margin: 0;">${formatDslText(s01Story)}</p>
      </div>
      <div class="tut-concept-box">
        <div class="tut-box-label">Why Catalog Admin First?</div>
        <p style="margin: 0;">${formatDslText(s01Concept)}</p>
      </div>
    </div>
    ${renderInteractiveSubSteps('signedout-0.1', s01SubSteps, {
      stepSpotlightAllowed: step01?.spotlightEnabled !== false,
    })}
    <div class="actions">
      <button type="button" class="btn btn-primary btn-sm" id="tut-check-login-btn">
        I've Signed In — Check Now
      </button>
    </div>
  `;
}

function renderSetupStage() {
  const steps = tutorial.setupSteps || [];
  const activeSetup = getActiveSetupStep();

  const miniList = steps
    .map((s) => {
      const isCur = activeSetup && s.id === activeSetup.id;
      return `
        <div class="tut-mini-step ${s.completed ? 'done' : ''} ${isCur ? 'current' : ''}">
          <span class="tut-mini-step-id">${s.completed ? '&#10003;' : isCur ? '&#9654;' : '&bull;'} ${escapeHtml(s.id)}</span>
          <span>${escapeHtml(s.title)}</span>
        </div>
      `;
    })
    .join('');

  if (!activeSetup) {
    els.stageCard.innerHTML = `
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Setup Complete (5 / 5)</span>
          <h3 style="margin: 4px 0 0 0;">Australian Business Ready!</h3>
        </div>
      </div>
      <p style="margin: 0 0 12px 0; font-size: 13.5px;">
        Australian settings, the <strong>Mazo Resells</strong> ERP system (<strong>Entry.Books</strong>), all 44 Australian accounts, and Matthew's <strong>Business Owner</strong> user account are all configured. Time to start Month 1!
      </p>
      <div class="actions">
        <button type="button" class="btn btn-primary" data-tut-phase="1">
          Start Month 1: Bedroom Setup &rarr;
        </button>
      </div>
      <div class="tut-step-nav-bar">
        <button type="button" class="btn btn-ghost btn-sm" data-tut-phase="background">
          &larr; Previous
        </button>
        <button type="button" class="btn btn-primary btn-sm" data-tut-phase="1">
          Next: Month 1 &rarr;
        </button>
      </div>

      <div class="tut-mini-steps-list" style="margin-top: 14px;">${miniList}</div>
    `;
    return;
  }

  const isAdmin = currentUser?.role === 'admin' || currentUser?.activeDuty === 'admin';
  const isMatthewOperator =
    String(currentUser?.username || '').toLowerCase() === 'matthew' &&
    currentUser?.activeDuty !== 'admin';
  const needsAdminNote =
    activeSetup.requiresAdmin && !isAdmin
      ? `<p class="muted" style="font-size: 12.5px; margin: 8px 0 0 0;">Note: You are signed in as <strong>${escapeHtml(currentUser?.roleName || currentUser?.role)}</strong>. You can skip this admin step to continue straight to Month 1.</p>`
      : '';

  const handoverToMatthewBox =
    activeSetup.id === '0.5' && !isMatthewOperator
      ? `
      <div class="tut-concept-box" style="margin-bottom: 12px; border-left: 3px solid var(--primary);">
        <div class="tut-box-label">Switch to Matthew's Operational Duty (Business Owner)</div>
        <p style="margin: 0 0 8px 0; font-size: 13px;">
          You are currently signed in as <strong>${escapeHtml(currentUser?.username || 'matthew')}</strong> under <strong>${currentUser?.activeDuty === 'admin' ? 'Admin Duty' : 'non-operator'}</strong>. To run Mazo Resells with proper Separation of Duties, sign out of Admin Duty and sign back in under <strong>ERP System → Mazo Resells → Operational Duty</strong> using:
        </p>
        <p style="margin: 0 0 10px 0; font-size: 13px;">
          <strong>ERP Username or Email:</strong> <code>matthew</code> &nbsp;·&nbsp; <strong>Operator Password:</strong> <code>mazoresells</code> <em>(if auto-created, or the password you chose)</em>
        </p>
        <button type="button" class="btn btn-primary btn-sm" id="tut-switch-to-matthew-btn">
          Sign Out of Admin &rarr; Sign In as Matthew
        </button>
      </div>
    `
      : '';

  const setupDoneSet = new Set(steps.filter((s) => s.completed).map((s) => s.id));
  els.stageCard.innerHTML = `
    ${renderSetupBreadcrumbs(activeSetup.id, setupDoneSet)}
    <div class="tut-month-header">
      <div>
        <span class="tut-month-kicker">Australian Setup · Step ${escapeHtml(activeSetup.id)} (${activeSetup.index + 1} of ${steps.length})</span>
        <h3 style="margin: 4px 0 0 0;">${escapeHtml(activeSetup.title)}</h3>
      </div>
    </div>

    ${handoverToMatthewBox}

    <div class="tut-left-two-stack">
      <div class="tut-story-box">
        <div class="tut-box-label">Why This Matters</div>
        <p style="margin: 0;">${formatDslText(activeSetup.story)}</p>
      </div>
      <div class="tut-concept-box">
        <div class="tut-box-label">Accounting &amp; Controls Concept</div>
        <p style="margin: 0;">${formatDslText(activeSetup.concept)}</p>
      </div>
    </div>

    ${renderInteractiveSubSteps(
      `setup-${activeSetup.id}`,
      normalizeSubSteps(activeSetup.instructionSteps, activeSetup.instructions),
      { stepSpotlightAllowed: activeSetup.spotlightEnabled !== false }
    )}

    ${
      setupValidationErrors.length
        ? `
      <div class="tut-validation-box" role="alert" style="margin-bottom: 12px;">
        <strong>Not quite ready yet — here's what needs fixing:</strong>
        <ul>
          ${setupValidationErrors.map((msg) => `<li>${escapeHtml(msg)}</li>`).join('')}
        </ul>
      </div>
    `
        : ''
    }

    <div class="tut-action-group">
      <div class="tut-action-group-head">
        <span class="tut-action-kicker">Do It Yourself</span>
        <span class="muted" style="font-size: 12px;">Complete the steps on the right, then verify.</span>
      </div>
      <div class="actions" style="flex-wrap: wrap; margin-top: 8px;">
        <button type="button" class="btn btn-primary btn-sm" data-tut-verify-setup="${escapeHtml(activeSetup.id)}">
          Check My Work &#10003;
        </button>
        <button type="button" class="btn btn-ghost btn-sm" data-tut-open-frame="${escapeHtml(activeSetup.targetUrl)}">
          Open Screen on Right
        </button>
      </div>
    </div>

    <div class="tut-auto-action-box">
      <div class="tut-action-group-head">
        <span class="tut-auto-kicker">&#9889; Automated Shortcut</span>
        <span class="muted" style="font-size: 12px;">Let Entry perform this setup step for you automatically.</span>
      </div>
      <div class="actions" style="margin-top: 8px;">
        <button type="button" class="btn btn-auto-action btn-sm" data-tut-run-setup="${escapeHtml(activeSetup.id)}">
          &#9889; Auto-Run: ${escapeHtml(activeSetup.actionLabel)}
        </button>
      </div>
    </div>
    ${needsAdminNote}

    <div class="tut-step-nav-bar">
      <button type="button" class="btn btn-ghost btn-sm" data-tut-phase="background">
        &larr; Previous
      </button>
      <button type="button" class="btn btn-ghost btn-sm" data-tut-skip-setup="${escapeHtml(activeSetup.id)}" title="Skip this setup step without checking">
        Skip Step
      </button>
      <button type="button" class="btn btn-ghost btn-sm" data-tut-next-setup="${escapeHtml(activeSetup.id)}">
        Next Step &rarr;
      </button>
    </div>

    <div class="tut-mini-steps-list" style="margin-top: 14px;">${miniList}</div>
  `;
}

function renderMonthStage() {
  const activeStep = getActiveStep();

  if (tutorial.isFinished && viewingPhase === 12) {
    els.stageCard.innerHTML = `
      ${renderScorecardHtml(tutorial.scorecard)}
      <div class="tut-nav-jump-row" style="margin-top: 12px;">
        <button type="button" class="btn btn-primary btn-sm" data-tut-frame-tab="reports">
          View Financial Statements on Right
        </button>
        <button type="button" class="btn btn-ghost btn-sm" data-tut-frame-tab="accounts">
          View Trial Balance
        </button>
      </div>
    `;
    return;
  }

  if (tutorial.pendingQuizQuarter) {
    const q = tutorial.quizzes.find((item) => item.quarter === tutorial.pendingQuizQuarter);
    els.stageCard.innerHTML = `
      <div class="tut-quiz-banner">
        <div>
          <span class="tutorial-badge-tag">End of Quarter ${q.quarter} Checkpoint</span>
          <h3 style="margin: 6px 0 4px 0;">Quarter ${q.quarter} Complete!</h3>
          <p class="muted" style="margin: 0; font-size: 13px;">
            Topic: <strong>${escapeHtml(q.topic)}</strong> — Pass this quiz to earn <strong>${escapeHtml(q.badgeTitle)}</strong>${q.quarter < 4 ? ` and unlock Month ${q.afterMonth + 1}` : ''}.
          </p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-tut-open-quiz="${q.quarter}">
          Take Q${q.quarter} Quiz &rarr;
        </button>
      </div>
      ${tutorial.scorecard ? `<div style="margin-top: 12px;">${renderScorecardHtml(tutorial.scorecard)}</div>` : ''}
    `;
    return;
  }

  const monthMeta = tutorial.months.find((m) => m.month === viewingPhase) || tutorial.months[0];
  const monthSteps = tutorial.steps.filter((s) => s.month === monthMeta.month);
  const isViewingActiveMonth = activeStep && activeStep.month === monthMeta.month;

  const stepListHtml = monthSteps
    .map((s) => {
      const isCurrent = activeStep && s.id === activeStep.id;
      return `
        <div class="tut-mini-step ${s.completed ? 'done' : ''} ${isCurrent ? 'current' : ''}">
          <span class="tut-mini-step-id">${s.completed ? '&#10003;' : isCurrent ? '&#9654;' : '&bull;'} ${escapeHtml(s.id)}</span>
          <span>${escapeHtml(s.title)}</span>
        </div>
      `;
    })
    .join('');

  if (!isViewingActiveMonth) {
    const allDone = monthSteps.every((s) => s.completed);
    els.stageCard.innerHTML = `
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Month ${monthMeta.month} · ${escapeHtml(monthMeta.calendarLabel)} · Q${monthMeta.quarter}</span>
          <h3 style="margin: 4px 0 0 0;">${escapeHtml(monthMeta.title)}</h3>
        </div>
      </div>
      <p style="font-size: 13.5px; margin: 0 0 12px 0;">${escapeHtml(monthMeta.story)}</p>
      <div class="actions" style="margin-bottom: 12px;">
        ${activeStep ? `<button type="button" class="btn btn-primary btn-sm" data-tut-jump-active="1">Back to Step ${escapeHtml(activeStep.id)}</button>` : ''}
        ${allDone ? `<button type="button" class="btn btn-ghost btn-sm" data-tut-replay-this="${monthMeta.month}">Replay Month ${monthMeta.month}</button>` : ''}
      </div>
      <div class="tut-step-nav-bar">
        <button type="button" class="btn btn-ghost btn-sm" data-tut-phase="${monthMeta.month > 1 ? monthMeta.month - 1 : 'setup'}">
          &larr; Previous
        </button>
        ${
          monthMeta.month < 12
            ? `<button type="button" class="btn btn-primary btn-sm" data-tut-phase="${monthMeta.month + 1}">Next Month &rarr;</button>`
            : activeStep
              ? `<button type="button" class="btn btn-primary btn-sm" data-tut-jump-active="1">Next: Step ${escapeHtml(activeStep.id)} &rarr;</button>`
              : ''
        }
      </div>
      <div class="tut-mini-steps-list">${stepListHtml}</div>
    `;
    return;
  }

function getTutorialOperatorUser() {
  const setupSteps = tutorial?.setupSteps || [];
  for (const s of setupSteps) {
    if (s.auto?.action === 'create_user' && s.auto.username) {
      const fullName = [s.auto.givenName, s.auto.familyName].filter(Boolean).join(' ').trim();
      return {
        username: String(s.auto.username),
        displayName: fullName || String(s.auto.username),
        defaultPassword: s.auto.password ? String(s.auto.password) : '',
        role: s.auto.role || 'owner',
      };
    }
    const userExpect = (s.expects || []).find((ex) => ex.kind === 'user' && ex.username);
    if (userExpect) {
      return {
        username: String(userExpect.username),
        displayName: String(userExpect.username),
        defaultPassword: '',
        role: userExpect.role || 'owner',
      };
    }
  }
  return null;
}

  const operator = getTutorialOperatorUser();
  if (
    operator &&
    (String(currentUser?.username || '').toLowerCase() !== operator.username.toLowerCase() ||
      currentUser?.activeDuty === 'admin')
  ) {
    const pwHint = operator.defaultPassword
      ? ` &nbsp;·&nbsp; <strong>Password:</strong> <code>${escapeHtml(operator.defaultPassword)}</code> <em>(if auto-created, or the password you chose)</em>`
      : '';
    els.stageCard.innerHTML = `
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Month ${monthMeta.month} · ${escapeHtml(monthMeta.calendarLabel)} · Role Handover Required</span>
          <h3 style="margin: 4px 0 0 0;">Sign In as ${escapeHtml(operator.displayName)} (<code>${escapeHtml(operator.username)}</code>)</h3>
        </div>
      </div>

      <div class="tut-validation-box" style="margin-bottom: 12px;">
        <strong>Wrong account signed in:</strong> You are currently signed in as
        <code>${escapeHtml(currentUser?.username || 'admin')}</code>
        (${escapeHtml(currentUser?.roleName || currentUser?.role || 'Admin')}).
        Month ${monthMeta.month} bookkeeping must be posted as <strong>${escapeHtml(operator.displayName)}</strong>
        (<code>${escapeHtml(operator.username)}</code>) to practice real-world separation of duties.
      </div>

      <div class="tut-concept-box" style="margin-bottom: 12px;">
        <div class="tut-box-label">How to Switch to ${escapeHtml(operator.displayName)}</div>
        <p style="margin: 0 0 8px 0; font-size: 13px;">
          Click the button below to sign out of <code>${escapeHtml(currentUser?.username || 'admin')}</code>, then sign back in under <strong>ERP System → Operational Duty</strong> using:
        </p>
        <p style="margin: 0; font-size: 13px;">
          <strong>Username:</strong> <code>${escapeHtml(operator.username)}</code>${pwHint}
        </p>
      </div>

      <div class="actions" style="flex-wrap: wrap;">
        <button type="button" class="btn btn-primary" id="tut-switch-to-matthew-btn">
          Sign Out of ${escapeHtml(currentUser?.username || 'Admin')} &rarr; Sign In as ${escapeHtml(operator.displayName)}
        </button>
        <button type="button" class="btn btn-ghost btn-sm" id="tut-check-login-btn">
          I've Signed In — Refresh
        </button>
      </div>
    `;
    return;
  }

  const stepPos = monthSteps.findIndex((s) => s.id === activeStep.id) + 1;
  const linesTableHtml = activeStep.isYearEndClose
    ? `
      <div class="tut-yearend-box" style="font-size: 13px;">
        <strong>Year-End Closing Routine (30 June 2027)</strong>
        <p class="muted" style="margin: 6px 0 0 0;">
          Run Entry's Year-End Close to transfer Year 1 Revenue, Expenses, and Owner's Drawings into <code>3200 Retained Earnings</code> and unlock Matthew's Scorecard.
        </p>
      </div>
    `
    : `
      <div class="table-wrap" style="margin: 8px 0;">
        <table class="ledger-table" style="font-size: 12.5px;">
          <thead>
            <tr>
              <th>Account</th>
              <th class="num">DR</th>
              <th class="num">CR</th>
            </tr>
          </thead>
          <tbody>
            ${activeStep.lines
              .map(
                (l) => `
              <tr>
                <td><span class="code">${escapeHtml(l.code)}</span> ${escapeHtml(l.accountName)}</td>
                <td class="num money">${l.side === 'debit' ? escapeHtml(formatAud(l.amountCents)) : ''}</td>
                <td class="num money">${l.side === 'credit' ? escapeHtml(formatAud(l.amountCents)) : ''}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

  const validationHtml = manualValidationErrors.length
    ? `
      <div class="tut-validation-box">
        <strong>Check these details:</strong>
        <ul>
          ${manualValidationErrors.map((msg) => `<li>${escapeHtml(msg)}</li>`).join('')}
        </ul>
      </div>
    `
    : '';

  const hintsHtml = showManualHints
    ? `
      <div class="tut-hint-box">
        <strong>Accounts needed:</strong>
        ${activeStep.lines
          .map(
            (l) =>
              `<span class="perm-pill">${l.side === 'debit' ? 'DR' : 'CR'} ${escapeHtml(l.code)} ${escapeHtml(l.accountName)}</span>`
          )
          .join(' ')}
      </div>
    `
    : '';

  const actionHtml = activeStep.isYearEndClose
    ? `
      ${linesTableHtml}
      <div class="actions" style="margin-top: 10px;">
        <button type="button" class="btn btn-primary" id="tut-autopost-btn">
          Run Year-End Close &rarr;
        </button>
      </div>
    `
    : `
      <div class="tut-mode-bar">
        <div class="segmented" role="group" aria-label="Action mode">
          <button type="button" class="seg-btn ${actionMode === 'auto' ? 'active' : ''}" data-tut-mode="auto">
            Auto-Post
          </button>
          <button type="button" class="seg-btn ${actionMode === 'manual' ? 'active' : ''}" data-tut-mode="manual">
            Try It Yourself
          </button>
        </div>
      </div>

      ${
        actionMode === 'auto'
          ? `
        ${linesTableHtml}
        <div class="actions" style="margin-top: 10px;">
          <button type="button" class="btn btn-primary" id="tut-autopost-btn">
            Auto-Post Step ${escapeHtml(activeStep.id)} &rarr;
          </button>
        </div>
      `
          : `
        <div class="tut-manual-box">
          <p style="margin: 0 0 8px 0; font-size: 13px;">
            Fill in the <strong>${activeStep.lines.length} Debit/Credit lines</strong> in Entry's Journal form on the right, then click <strong>Post Journal Entry</strong> (or Validate below)!
          </p>
          ${hintsHtml}
          ${validationHtml}
          <div class="actions" style="margin-top: 10px; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="tut-validate-manual-btn">
              Validate &amp; Post Entry
            </button>
            <button type="button" class="btn btn-ghost btn-sm" id="tut-toggle-hint-btn">
              ${showManualHints ? 'Hide Hints' : 'Show Account Hints'}
            </button>
          </div>
        </div>
      `
      }
    `;

  const monthBreadcrumbs = renderSubstepBreadcrumbs(
    monthSteps.map((s) => ({
      label: `${s.id} ${s.title}`,
      fullTitle: `Step ${s.id}: ${s.title}`,
      done: Boolean(s.completed),
      current: Boolean(activeStep && s.id === activeStep.id),
    }))
  );

  const buildDefaultJournalSubSteps = (step) => {
    const sub = [
      {
        text: `Open the **Transactions** tab and select **Journal** mode on the right for **${step.title}** (${step.entryDate || ''}).`,
        targets: ['[data-tab="transactions"]', '[data-tx-mode="custom"]'],
      },
    ];
    const stepLines = step.lines || [];
    let totalDr = 0;
    let totalCr = 0;
    stepLines.forEach((line, idx) => {
      const lineNum = idx + 1;
      const isDr = Number(line.debitCents || 0) > 0;
      const amtCents = isDr ? Number(line.debitCents || 0) : Number(line.creditCents || 0);
      if (isDr) totalDr += amtCents;
      else totalCr += amtCents;
      const acct = ledgerAccounts.find((a) => String(a.code) === String(line.accountCode));
      const acctLabel = acct
        ? `${acct.code} ${acct.name}${acct.isContra ? ' [Contra]' : ''}`
        : `${line.accountCode}${line.accountName ? ` ${line.accountName}` : ''}`;
      if (lineNum === 3) {
        const extra = stepLines.length - 2;
        sub.push({
          text:
            extra === 1
              ? 'Click **+ Add Line** at the bottom of the journal table to create a 3rd row.'
              : `Click **+ Add Line** at the bottom of the journal table **${extra} times** so the table has **${stepLines.length} rows**.`,
          target: '#add-custom-line',
        });
      }
      sub.push({
        text: `**Line ${lineNum}:** Select \`${acctLabel}\` and enter \`${(amtCents / 100).toFixed(2)}\` in **${isDr ? 'Debit ($)' : 'Credit ($)'}**.`,
        target: '#custom-lines-tbody',
      });
    });
    const fmtTotal = (c) =>
      `$${(c / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    sub.push({
      text: `Verify that total **Debits (${fmtTotal(totalDr)}) = Credits (${fmtTotal(totalCr)})**, then click **Post Journal Entry** (or click **Auto-Post Step ${step.id} →** below).`,
      target: '#custom-tx-form button[type="submit"]',
    });
    return sub;
  };

  const defaultMonthSubSteps = activeStep.isYearEndClose
    ? [
        { text: 'Open the **Operations** tab on the right to review Fiscal Periods.', target: '[data-tab="operations"]' },
        { text: 'Click **Run Year-End Close →** below to close Year 1 and unlock the Scorecard.', target: '' },
      ]
    : actionMode === 'manual'
      ? buildDefaultJournalSubSteps(activeStep)
      : [
          { text: 'Review the Debit/Credit journal lines below in the **Transactions** view on the right.', target: '[data-tab="transactions"]' },
          { text: `Click **Auto-Post Step ${activeStep.id} →** (or **Next Step →**) to post this entry and move to the next step.`, target: '' },
        ];
  const monthSubSteps = normalizeSubSteps(activeStep.instructionSteps, []);
  const effectiveMonthSubSteps = monthSubSteps.length ? monthSubSteps : defaultMonthSubSteps;

  const buildStepExplanation = (step) => {
    if (step.explanation) return step.explanation;
    if (step.isYearEndClose) {
      return `Matthew is closing out **Year 1** on **${step.entryDate || '30 Jun'}** — sweeping all Revenue and Expense accounts into **Retained Earnings** and locking the fiscal year so Year 2 starts with clean P&L accounts.`;
    }
    const lines = step.lines || [];
    const fmtAmt = (c) => `$${(Number(c || 0) / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const totalCents = lines
      .filter((l) => l.side === 'debit' || Number(l.debitCents || 0) > 0)
      .reduce((s, l) => s + Number(l.amountCents || l.debitCents || 0), 0);
    const totalPart = totalCents > 0 ? ` (**${fmtAmt(totalCents)}** total)` : '';
    const datePart = step.entryDate ? `On **${step.entryDate}**, ` : '';
    return `${datePart}**${step.title}**: ${step.description || 'Record this transaction in Entry.Books'}${totalPart}. Follow the line-by-line steps below to post this event cleanly.`;
  };

  els.stageCard.innerHTML = `
    ${monthBreadcrumbs}
    <div class="tut-month-header">
      <div>
        <span class="tut-month-kicker">Month ${monthMeta.month} · ${escapeHtml(monthMeta.calendarLabel)} · Step ${escapeHtml(activeStep.id)} (${stepPos}/${monthSteps.length})</span>
        <h3 style="margin: 4px 0 0 0;">${escapeHtml(monthMeta.title)}</h3>
      </div>
    </div>

    <div class="tut-left-two-stack tut-left-three-stack">
      <div class="tut-story-box">
        <div class="tut-box-label">The Business Story</div>
        <p style="margin: 0;">${formatDslText(monthMeta.story)}</p>
      </div>
      <div class="tut-step-explain-box">
        <div class="tut-box-label">What's Happening in Step ${escapeHtml(activeStep.id)}</div>
        <p style="margin: 0;">${formatDslText(buildStepExplanation(activeStep))}</p>
      </div>
      <div class="tut-concept-box">
        <div class="tut-box-label">Accounting Concept — ${escapeHtml(activeStep.title)}</div>
        <p style="margin: 0;">${formatDslText(activeStep.concept)}</p>
      </div>
    </div>

    ${renderInteractiveSubSteps(`month-${activeStep.id}-${actionMode}`, effectiveMonthSubSteps, {
      stepSpotlightAllowed: activeStep.spotlightEnabled !== false,
    })}

    ${actionHtml}

    <div class="tut-nav-jump-row">
      <button type="button" class="btn btn-ghost btn-sm" data-tut-frame-tab="accounts">Chart of Accounts</button>
      <button type="button" class="btn btn-ghost btn-sm" data-tut-frame-tab="journal">Journal</button>
      <button type="button" class="btn btn-ghost btn-sm" data-tut-frame-tab="reports">Reports</button>
    </div>

    <div class="tut-step-nav-bar">
      <button type="button" class="btn btn-ghost btn-sm" data-tut-phase="${monthMeta.month > 1 ? monthMeta.month - 1 : 'setup'}">
        &larr; Previous
      </button>
      <button type="button" class="btn btn-primary btn-sm" data-tut-next-month-step="1">
        Next Step &rarr;
      </button>
    </div>

    <div class="tut-mini-steps-list" style="margin-top: 12px;">${stepListHtml}</div>
  `;
}

function syncTutorialSpotlight() {
  updateSpotlightToggleUi();
  if (viewingPhase === 'background' || !isSpotlightGloballyEnabled() || !currentStepSpotlightAllowed) {
    setFrameSpotlight([], null);
    return;
  }

  // Prefer the active sub-step's explicit target sequence!
  if (currentSubSteps.length > 0) {
    const activeSub = currentSubSteps[activeSubStepIndex];
    if (activeSub) {
      const seq =
        Array.isArray(activeSub.targets) && activeSub.targets.length
          ? activeSub.targets
          : activeSub.target
            ? [activeSub.target]
            : [];
      if (activeSub.spotlight === false || !seq.length) {
        setFrameSpotlight([], activeSubStepIndex);
        return;
      }
      setFrameSpotlight(seq, activeSubStepIndex);
      return;
    }
  }

  if (!currentUser || !tutorial) {
    if (authMode === 'catalog') {
      setFrameSpotlight(['#sys-new-btn', '#wiz-name', '#wiz-create-btn'], null);
    } else {
      setFrameSpotlight([], null);
    }
    return;
  }

  setFrameSpotlight([], null);
}

function renderAll() {
  if (!currentUser || !tutorial) {
    if (viewingPhase !== 'background' && (authMode === 'catalog' || authMode === 'wrong_system')) {
      refreshAuthAndTutorial();
      return;
    }
    const awaitingMatthew =
      Boolean(existingMazoSystem) &&
      sessionStorage.getItem('entry_tut_awaiting_matthew') === '1';
    els.progressText.textContent =
      viewingPhase === 'background'
        ? 'Background · Meet Matthew'
        : awaitingMatthew
          ? 'Step 0.5 · Sign In as Matthew'
          : existingMazoSystem
            ? 'Step 0.2b · Sign Into Mazo Resells'
            : 'Step 0.1 · Sign In';
    els.progressFill.style.width = '0%';
    els.controlsBar?.classList.add('hidden');
    renderBadges();
    renderMonthStepper();
    renderAffectedStrip();
    if (viewingPhase === 'background') {
      renderBackgroundStage();
    } else {
      renderSignedOutSetupStage();
    }
    syncTutorialSpotlight();
    return;
  }

  els.controlsBar?.classList.remove('hidden');
  const totalAll = (tutorial.setupSteps?.length || 0) + (tutorial.totalSteps || 50);
  const doneAll = (tutorial.setupCompletedCount || 0) + (tutorial.completedCount || 0);
  const pct = Math.round((doneAll / Math.max(1, totalAll)) * 100);
  els.progressText.textContent = `${doneAll} / ${totalAll} steps (${pct}%)`;
  els.progressFill.style.width = `${pct}%`;

  const activeStep = getActiveStep();
  if (activeStep && els.replayMonth) {
    els.replayMonth.value = String(activeStep.month);
  }

  renderBadges();
  renderMonthStepper();
  renderAffectedStrip();
  if (viewingPhase === 'background') {
    renderBackgroundStage();
  } else if (viewingPhase === 'setup') {
    renderSetupStage();
  } else {
    renderMonthStage();
  }
  syncTutorialSpotlight();
}

function syncManualJournalInFrame() {
  const step = getActiveStep();
  if (!step || step.isYearEndClose || !tutorial?.ledgerId) return;
  const ensureOnMain = () => {
    postToFrame('TUTORIAL_PREPARE_JOURNAL', {
      ledgerId: tutorial.ledgerId,
      entryDate: step.entryDate,
      description: `[Mazo ${step.id}] ${step.description}`,
      lineCount: step.lines.length,
    });
  };
  const framePath = els.appFrame?.contentWindow?.location?.pathname || '/';
  if (framePath !== '/') {
    navigateFrame('/');
    els.appFrame.addEventListener('load', ensureOnMain, { once: true });
  } else {
    ensureOnMain();
  }
}

function openQuizModal(quarter) {
  if (!tutorial || !els.quizDialog) return;
  const quiz = tutorial.quizzes.find((q) => q.quarter === Number(quarter));
  if (!quiz) return;

  activeQuizQuarter = quiz.quarter;
  selectedQuizOption = '';
  els.quizQuarterPill.textContent = `Quarter ${quiz.quarter} Checkpoint · End of Month ${quiz.afterMonth}`;
  els.quizHeading.textContent = quiz.topic;
  els.quizQuestion.textContent = quiz.question;
  els.quizFeedback.classList.add('hidden');
  els.quizFeedback.innerHTML = '';

  els.quizOptions.innerHTML = quiz.options
    .map(
      (opt) => `
      <label class="tut-quiz-option" data-quiz-opt="${escapeHtml(opt.key)}">
        <input type="radio" name="tutQuizOption" value="${escapeHtml(opt.key)}" />
        <span class="tut-quiz-opt-key">${escapeHtml(opt.key)}</span>
        <span>${escapeHtml(opt.text)}</span>
      </label>
    `
    )
    .join('');

  if (quiz.passed && quiz.explanation) {
    els.quizFeedback.className = 'tut-quiz-feedback ok';
    els.quizFeedback.innerHTML = `<strong>&#9733; ${escapeHtml(quiz.badgeTitle)} Earned!</strong><p style="margin: 6px 0 0 0;">${escapeHtml(quiz.explanation)}</p>`;
    els.quizFeedback.classList.remove('hidden');
    els.quizSubmitBtn.classList.add('hidden');
    els.quizContinueBtn.classList.remove('hidden');
    els.quizContinueBtn.textContent = 'Close';
  } else {
    els.quizSubmitBtn.classList.remove('hidden');
    els.quizSubmitBtn.disabled = false;
    els.quizContinueBtn.classList.add('hidden');
  }

  if (!els.quizDialog.open) {
    els.quizDialog.showModal();
  }
}

async function handleRunSetupStep(stepId, { skip = false, verifyOnly = false } = {}) {
  setupValidationErrors = [];
  try {
    const data = await api(tutApiUrl('setup-step'), {
      method: 'POST',
      body: JSON.stringify({ stepId, skip, verifyOnly }),
    });
    tutorial = data.tutorial;
    if (stepId === '0.4' && String(currentUser?.username || '').toLowerCase() !== 'matthew') {
      sessionStorage.setItem('entry_tut_awaiting_matthew', '1');
    }
    if (data.state?.accounts) {
      ledgerAccounts = data.state.accounts;
    }
    showToast(data.message || `Completed Step ${stepId}.`, 'ok');

    const nextSetup = getActiveSetupStep();
    if (nextSetup) {
      viewingPhase = 'setup';
      if (nextSetup.targetUrl) {
        navigateFrame(nextSetup.targetUrl);
      }
    } else {
      viewingPhase = getActiveStep()?.month || 1;
      navigateFrame(
        stepId === '0.5'
          ? `/?ledgerId=${tutorial.ledgerId}&tab=accounts`
          : `/?ledgerId=${tutorial.ledgerId}`
      );
    }
    renderAll();
  } catch (err) {
    if (Array.isArray(err.validationErrors) && err.validationErrors.length) {
      setupValidationErrors = err.validationErrors;
      renderAll();
      showToast('Check the setup hints in the left pane.', 'err');
    } else {
      showToast(err.message, 'err');
    }
  }
}

async function handlePostStep(mode, manualLines = null) {
  const step = getActiveStep();
  if (!step) return;
  manualValidationErrors = [];

  try {
    if (!tutorial?.started) {
      const started = await api(tutApiUrl('start'), { method: 'POST' });
      tutorial = started.tutorial;
    }

    const data = await api(tutApiUrl('post-step'), {
      method: 'POST',
      body: JSON.stringify({
        stepId: step.id,
        mode,
        lines: mode === 'manual' ? manualLines : undefined,
      }),
    });

    tutorial = data.tutorial;
    ledgerAccounts = data.state?.accounts || [];
    highlightedAccountIds = data.affectedAccountIds || [];
    showManualHints = false;

    const nextStep = getActiveStep();
    viewingPhase = nextStep ? nextStep.month : 12;
    renderAll();

    // Refresh right pane & highlight affected accounts
    const framePath = els.appFrame?.contentWindow?.location?.pathname || '/';
    if (framePath !== '/') {
      navigateFrame('/');
      els.appFrame.addEventListener(
        'load',
        () => {
          postToFrame('TUTORIAL_RELOAD_STATE', {
            ledgerId: tutorial.ledgerId,
            highlightedAccountIds,
          });
          if (mode === 'manual' && nextStep && !nextStep.isYearEndClose && !data.quizRequired) {
            syncManualJournalInFrame();
          }
        },
        { once: true }
      );
    } else {
      postToFrame('TUTORIAL_RELOAD_STATE', {
        ledgerId: tutorial.ledgerId,
        highlightedAccountIds,
      });
      if (mode === 'manual' && nextStep && !nextStep.isYearEndClose && !data.quizRequired) {
        syncManualJournalInFrame();
      }
    }

    showToast(
      step.isYearEndClose
        ? 'Year 1 Closed! Review Matthew\'s Financial Scorecard.'
        : `Posted Step ${step.id}: ${step.title}`,
      'ok'
    );

    if (data.quizRequired) {
      openQuizModal(data.quizRequired);
    }
  } catch (err) {
    if (Array.isArray(err.validationErrors) && err.validationErrors.length) {
      manualValidationErrors = err.validationErrors;
      renderAll();
      showToast('Check the validation hints in the left pane.', 'err');
    } else {
      showToast(err.message, 'err');
    }
  }
}

async function refreshAuthAndTutorial() {
  try {
    if (!dslMeta) {
      try {
        const tutList = await api('/api/v1/tutorials');
        availableTutorials = tutList.tutorials || [];
        dslMeta =
          availableTutorials.find((t) => t.id === activeTutorialId) ||
          availableTutorials[0] ||
          null;
        if (dslMeta) {
          activeTutorialId = dslMeta.id;
          if (els.courseTitle) els.courseTitle.textContent = dslMeta.title || dslMeta.businessName || 'Interactive Tutorial';
          document.title = `Interactive Tutorial: ${dslMeta.title || dslMeta.businessName} — Entry`;
        }
        if (els.courseSelect && availableTutorials.length > 1) {
          els.courseSelect.innerHTML = availableTutorials
            .map(
              (t) =>
                `<option value="${escapeHtml(t.id)}"${t.id === activeTutorialId ? ' selected' : ''}>${escapeHtml(t.title)}</option>`
            )
            .join('');
          els.courseSelect.classList.remove('hidden');
        }
      } catch {
        // ignore
      }
    }
    const me = await api('/api/v1/auth/me');
    if (!me.authenticated) {
      currentUser = null;
      authMode = null;
      tutorial = null;
      existingMazoSystem = null;
      try {
        const pubSys = await api('/api/v1/auth/systems');
        existingMazoSystem =
          (pubSys.systems || []).find((s) => doesSystemMatchActiveTutorial(s)) || null;
      } catch {
        // ignore
      }
      if (existingMazoSystem && viewingPhase === 'background') {
        viewingPhase = 'setup';
      }
      renderAll();
      return;
    }
    if (me.mode === 'catalog') {
      const spec = getActiveTutorialSpec();
      currentUser = me.user;
      authMode = 'catalog';
      tutorial = null;
      viewingPhase = 'setup';
      els.controlsBar?.classList.add('hidden');
      renderMonthStepper();

      let existingTutSys = null;
      try {
        const sysList = await api('/api/v1/catalog/systems');
        existingTutSys = (sysList.systems || []).find(
          (s) => !s.isArchived && doesSystemMatchActiveTutorial(s)
        );
      } catch {
        // ignore
      }

      if (!existingTutSys) {
        // Step 0.2: Walk the user through creating the isolated tutorial database in /systems/new!
        els.progressText.textContent = 'Setup 0.2 · Create Tutorial DB';
        const framePath = els.appFrame?.contentWindow?.location?.pathname || '';
        if (framePath !== '/systems/new') {
          navigateFrame('/systems/new');
        }
        const founderDisplay = spec.founderName || spec.defaultAdminGivenName;
        els.stageCard.innerHTML = `
          ${renderSetupBreadcrumbs('0.2')}
          <div class="tut-month-header">
            <div>
              <span class="tut-month-kicker">Setup · Step 0.2 of 5 · Catalog Administrator</span>
              <h3 style="margin: 4px 0 0 0;">Create the "${escapeHtml(spec.businessName)}" System Database</h3>
            </div>
          </div>
          <div class="tut-story-box" style="margin-bottom: 12px;">
            <div class="tut-box-label">Walk Through the New System Wizard</div>
            <p style="margin: 0;">
              You are signed in as <strong>Catalog Administrator</strong> (<code>${escapeHtml(me.user.username)}</code>). Use the <strong>New ERP System Wizard</strong> in the right pane to create a brand-new, isolated tutorial ERP system for <strong>${escapeHtml(spec.businessName)}</strong>:
            </p>
          </div>
          ${renderInteractiveSubSteps('catalog-0.2', [
            {
              text: `**Step 1 (System Details):** Enter **Name:** \`${spec.systemName}\`, **Currency:** \`${spec.currency}\`, **Method:** \`Accrual\`, **Fiscal Year:** \`${spec.fiscalYearStart}\` to \`${spec.fiscalYearEnd}\`, and check **Tutorial System**.`,
              targets: ['#wiz-name', '#wiz-currency', '#wiz-fy-start', '#wiz-fy-end', '#wiz-method', '#wiz-is-tutorial'],
            },
            {
              text: `**Step 1 (Master System Admin):** Set up **${founderDisplay}** (\`${spec.defaultAdminUsername}\`) under **Master System Administrator (Admin Duties)**, enter an 8+ char Admin Duty password, re-enter it in **Confirm Admin Duty Password**, then click **Next: Chart of Accounts →**.`,
              targets: ['#wiz-admin-given', '#wiz-admin-family', '#wiz-admin-username', '#wiz-admin-password', '#wiz-admin-password-confirm', '[data-next-step="2"]'],
            },
            {
              text: `**Step 2 (Chart of Accounts):** Leave the starter accounts as-is (we load all ${spec.accountCount} accounts in Step 0.5) and click **Next: Opening Balances →**.`,
              targets: ['[data-next-step="3"]'],
            },
            {
              text: `**Step 3 (Opening Balances):** Leave all opening balances at \`$0.00\` (this tutorial starts fresh on ${spec.fiscalYearStart}) and click **Next: Review & Create →**.`,
              targets: ['[data-next-step="4"]'],
            },
            {
              text: '**Step 4 (Review & Create):** Click **Create Bookkeeping System** in the right pane — this tutorial will automatically advance to Step 0.3!',
              targets: ['#wiz-create-btn'],
            },
          ])}
          <div id="tut-catalog-check-err" class="tut-validation-box hidden" role="alert" style="margin-bottom: 12px;"></div>
          <div class="actions" style="flex-wrap: wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="tut-check-created-btn">
              I Created It — Check Now
            </button>
            <button type="button" class="btn btn-ghost btn-sm" id="tut-open-wizard-btn">
              Open /systems/new Wizard
            </button>
          </div>
          <details style="margin-top: 12px; font-size: 13px;">
            <summary class="muted" style="cursor: pointer;">Or quick-provision ${escapeHtml(spec.businessName)} with ${escapeHtml(founderDisplay)} as Master System Admin</summary>
            <div style="margin-top: 10px; display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap;">
              <div class="field" style="margin: 0; min-width: 130px;">
                <label for="tut-quick-admin-user" style="font-size: 12px;">Master Admin Username</label>
                <input id="tut-quick-admin-user" type="text" value="${escapeHtml(spec.defaultAdminUsername)}" placeholder="${escapeHtml(spec.defaultAdminUsername)}" />
              </div>
              <div class="field" style="margin: 0; flex: 1; min-width: 170px;">
                <label for="tut-quick-admin-pw" style="font-size: 12px;">Admin Duty Password (min 8 chars)</label>
                <input id="tut-quick-admin-pw" type="password" placeholder="Choose Admin Duty password" />
              </div>
              <button type="button" class="btn btn-ghost btn-sm" id="tut-provision-only-btn">
                Quick-Create DB
              </button>
            </div>
          </details>
        `;
        document.getElementById('tut-check-created-btn')?.addEventListener('click', async () => {
          const errBox = document.getElementById('tut-catalog-check-err');
          try {
            const checkList = await api('/api/v1/catalog/systems');
            const found = (checkList.systems || []).find(
              (s) => !s.isArchived && doesSystemMatchActiveTutorial(s)
            );
            if (!found) {
              if (errBox) {
                errBox.innerHTML =
                  `<strong>Not found yet:</strong> No system named <code>${escapeHtml(spec.systemName)}</code> exists yet. Complete Steps 1–4 of the wizard on the right and click <strong>Create Bookkeeping System</strong>.`;
                errBox.classList.remove('hidden');
              }
              showToast(`No ${spec.businessName} system found yet — finish Step 4 of the wizard.`, 'err');
              return;
            }
            await refreshAuthAndTutorial();
          } catch (err) {
            showToast(err.message, 'err');
          }
        });
        document.getElementById('tut-open-wizard-btn')?.addEventListener('click', () => navigateFrame('/systems/new'));
        document.getElementById('tut-provision-only-btn')?.addEventListener('click', async (ev) => {
          const btn = ev.currentTarget;
          const uname = (document.getElementById('tut-quick-admin-user')?.value || spec.defaultAdminUsername).trim() || spec.defaultAdminUsername;
          const pw = document.getElementById('tut-quick-admin-pw')?.value.trim() || '';
          if (pw.length < 8) {
            showToast('Enter an Admin Duty password of at least 8 characters.', 'err');
            return;
          }
          const origLabel = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Filling wizard fields…';
          try {
            await ensureFrameLoadedAt('/systems/new');
            const demoSteps = [
              { selector: '#wiz-name', action: 'type', label: 'System Name', value: spec.systemName },
              { selector: '#wiz-currency', action: 'select', label: 'Currency', value: spec.currency, matchText: spec.currency },
              { selector: '#wiz-fy-start', action: 'date', label: 'Fiscal Year Start', value: spec.fiscalYearStart },
              { selector: '#wiz-fy-end', action: 'date', label: 'Fiscal Year End', value: spec.fiscalYearEnd },
              { selector: '#wiz-method', action: 'select', label: 'Accounting Method', value: 'accrual', matchText: 'Accrual' },
              { selector: '#wiz-is-tutorial', action: 'check', label: 'Tutorial System', checked: true },
              { selector: '#wiz-admin-given', action: 'type', label: 'Master Admin First Name', value: spec.defaultAdminGivenName },
            ];
            if (spec.defaultAdminFamilyName) {
              demoSteps.push({ selector: '#wiz-admin-family', action: 'type', label: 'Master Admin Surname', value: spec.defaultAdminFamilyName });
            }
            demoSteps.push(
              { selector: '#wiz-admin-username', action: 'type', label: 'Master Admin Username', value: uname },
              { selector: '#wiz-admin-role', action: 'select', label: 'Admin Role', value: 'admin', matchText: 'System Administrator' },
              { selector: '#wiz-admin-password', action: 'type', label: 'Admin Duty Password', value: pw, maskDisplay: true },
              { selector: '#wiz-admin-password-confirm', action: 'type', label: 'Confirm Admin Duty Password', value: pw, maskDisplay: true }
            );
            await playDemoInFrame(demoSteps);
            btn.textContent = 'Creating DB…';
            const provRes = await api('/api/v1/catalog/tutorial/provision', {
              method: 'POST',
              body: JSON.stringify({
                tutorialId: spec.id,
                adminUsername: uname,
                givenName: spec.defaultAdminGivenName,
                familyName: spec.defaultAdminFamilyName,
                adminRole: 'admin',
                adminPassword: pw,
              }),
            });
            const createdFile = provRes?.system?.dbFilename || `${spec.systemSlug}.db`;
            try {
              sessionStorage.setItem('entry_tut_last_admin_user', uname);
              sessionStorage.setItem('entry_tut_last_admin_pw', pw);
            } catch {
              // ignore storage errors
            }
            showToast(`Created ${createdFile} with Master System Admin "${uname}"! Sign out of Catalog Admin and sign into ${spec.systemName} under Admin Duty.`, 'ok');
            navigateFrame('/systems');
            await refreshAuthAndTutorial();
          } catch (err) {
            showToast(err.message, 'err');
          } finally {
            btn.disabled = false;
            btn.textContent = origLabel;
          }
        });
        syncTutorialSpotlight();
        return;
      }

      // Step 0.2b: System exists, still signed in as Catalog Admin -> explicitly instruct to SIGN OUT and log into this tutorial's DB!
      els.progressText.textContent = 'Setup 0.2b · Sign Out & Log In';
      els.stageCard.innerHTML = `
        ${renderSetupBreadcrumbs('0.2')}
        <div class="tut-month-header">
          <div>
            <span class="tut-month-kicker">Setup · Step 0.2b · Switch From Catalog Admin</span>
            <h3 style="margin: 4px 0 0 0;">Sign Out of Catalog Admin &amp; Sign Into "${escapeHtml(existingTutSys.name)}"</h3>
          </div>
        </div>
        <div class="tut-story-box" style="margin-bottom: 12px;">
          <div class="tut-box-label">ERP System Ready (${escapeHtml(existingTutSys.dbFilename || '')})</div>
          <p style="margin: 0;">
            Great! Your isolated ERP system <strong>${escapeHtml(existingTutSys.name)}</strong> is created and listed in Catalog Admin. Because the Catalog Administrator only manages ERP systems (and cannot post transactions inside a business), you now need to <strong>sign out of Catalog Admin</strong> and sign into <strong>${escapeHtml(existingTutSys.name)}</strong>.
          </p>
        </div>
        ${renderInteractiveSubSteps('catalog-0.2b', [
          {
            text: 'Click **Sign Out** in the top-right of the Catalog Admin console (or click **Sign Out →** below).',
            target: '#sys-logout-btn',
          },
          {
            text: `On the Sign In card, select the **ERP System** tab, choose **${existingTutSys.name}** from the **ERP System** dropdown, and select **Admin Duty**.`,
            target: '',
          },
          {
            text: `Enter the Master System Admin username (\`${spec.defaultAdminUsername}\`) & Admin Duty password from Step 0.2, then click **Sign In as Admin**!`,
            target: '',
          },
        ])}
        <div class="tut-action-group">
          <div class="actions" style="flex-wrap: wrap; gap: 10px;">
            <button type="button" class="btn btn-primary btn-sm" id="tut-catalog-signout-btn">
              Sign Out &rarr;
            </button>
            <button type="button" class="btn btn-ghost btn-sm" id="tut-check-signin-btn">
              Check Sign-In
            </button>
          </div>
        </div>
      `;
      document.getElementById('tut-catalog-signout-btn')?.addEventListener('click', async () => {
        try {
          await api('/api/v1/auth/logout', { method: 'POST' });
          navigateFrame(`/?reset=${Date.now()}`);
          await refreshAuthAndTutorial();
        } catch (err) {
          showToast(err.message, 'err');
        }
      });
      document.getElementById('tut-check-signin-btn')?.addEventListener('click', () => refreshAuthAndTutorial());
      syncTutorialSpotlight();
      return;
    }

    // In Database-Per-System mode, never pollute a user's real business DB OR another tutorial's DB!
    const activeSpec = getActiveTutorialSpec();
    const isMatchingTutorialSystem = Boolean(
      me.system?.isTutorial && doesSystemMatchActiveTutorial(me.system)
    );
    if (me.multiDb && me.mode === 'system' && me.system && !isMatchingTutorialSystem) {
      currentUser = me.user;
      authMode = 'wrong_system';
      tutorial = null;
      viewingPhase = 'setup';
      els.controlsBar?.classList.add('hidden');
      renderMonthStepper();
      els.progressText.textContent = 'Switch to Tutorial Database';
      els.stageCard.innerHTML = `
        <div class="tut-month-header">
          <div>
            <span class="tut-month-kicker">Database-Per-System Protection</span>
            <h3 style="margin: 4px 0 0 0;">Signed Into "${escapeHtml(me.system.name)}"</h3>
          </div>
        </div>
        <div class="tut-story-box" style="margin-bottom: 12px;">
          <div class="tut-box-label">Dedicated Database Required</div>
          <p style="margin: 0;">
            You are currently signed into <strong>${escapeHtml(me.system.name)}</strong> (<code>${escapeHtml(me.system.dbFilename || '')}</code>). To keep each tutorial and your real books completely separate, <strong>${escapeHtml(activeSpec.title)}</strong> must run in its own dedicated SQLite database (<code>${escapeHtml(activeSpec.systemName)}</code>).
          </p>
        </div>
        ${renderInteractiveSubSteps('wrong-system', [
          {
            text: 'Click **Sign Out** in the top-right (or click **Sign Out & Switch to Catalog Admin →** below).',
            target: '#logout-btn',
          },
          {
            text: `Sign into **Catalog Admin** to create the **${activeSpec.systemName}** database — or sign directly into **${activeSpec.systemName}** if it already exists.`,
            target: '',
          },
        ])}
        <div class="actions">
          <button type="button" class="btn btn-primary btn-sm" id="tut-signout-switch-btn">
            Sign Out &amp; Switch to Catalog Admin &rarr;
          </button>
        </div>
      `;
      document.getElementById('tut-signout-switch-btn')?.addEventListener('click', async () => {
        try {
          await api('/api/v1/auth/logout', { method: 'POST' });
          navigateFrame('/');
          await refreshAuthAndTutorial();
        } catch (err) {
          showToast(err.message, 'err');
        }
      });
      syncTutorialSpotlight();
      return;
    }
    currentUser = me.user;
    authMode = 'tutorial';
    if (String(me.user?.username || '').toLowerCase() === 'matthew') {
      sessionStorage.removeItem('entry_tut_awaiting_matthew');
    }
    const data = await api(tutApiUrl('state'));
    tutorial = data.tutorial;

    // Auto-mark Step 0.1 done once signed into Mazo Resells, and auto-verify 0.2 & 0.3
    // if the user already created the system with Australian defaults in Catalog Admin!
    if (tutorial) {
      if (!tutorial.setupSteps?.find((s) => s.id === '0.1')?.completed) {
        const s01 = await api(tutApiUrl('setup-step'), {
          method: 'POST',
          body: JSON.stringify({ stepId: '0.1' }),
        });
        tutorial = s01.tutorial;
        if (s01.state?.accounts) ledgerAccounts = s01.state.accounts;
      }
      if (me.multiDb && !tutorial.setupSteps?.find((s) => s.id === '0.2')?.completed) {
        try {
          const s02 = await api(tutApiUrl('setup-step'), {
            method: 'POST',
            body: JSON.stringify({ stepId: '0.2', verifyOnly: true }),
          });
          tutorial = s02.tutorial;
          if (s02.state?.accounts) ledgerAccounts = s02.state.accounts;
        } catch {
          // Leave on 0.2 so the user can configure Australian Regional Settings
        }
      }
      if (
        me.multiDb &&
        tutorial.setupSteps?.find((s) => s.id === '0.2')?.completed &&
        !tutorial.setupSteps?.find((s) => s.id === '0.3')?.completed
      ) {
        try {
          const s03 = await api(tutApiUrl('setup-step'), {
            method: 'POST',
            body: JSON.stringify({ stepId: '0.3', verifyOnly: true }),
          });
          tutorial = s03.tutorial;
          if (s03.state?.accounts) ledgerAccounts = s03.state.accounts;
        } catch {
          // Leave on 0.3 so the user can see what needs fixing
        }
      }
    }
    if (tutorial?.ledgerId && !ledgerAccounts.length) {
      try {
        const st = await api(`/api/v1/state?ledgerId=${tutorial.ledgerId}`);
        ledgerAccounts = st.accounts || [];
      } catch {
        // ignore
      }
    }

    if (isSetupComplete()) {
      const nextStep = getActiveStep();
      viewingPhase = nextStep ? nextStep.month : 12;
      if (tutorial.ledgerId) {
        postToFrame('TUTORIAL_RELOAD_STATE', {
          ledgerId: tutorial.ledgerId,
          highlightedAccountIds,
        });
      }
    } else {
      viewingPhase = 'setup';
      const activeSetup = getActiveSetupStep();
      if (activeSetup?.targetUrl) {
        navigateFrame(activeSetup.targetUrl);
      }
    }
    renderAll();
  } catch (err) {
    showToast(err.message, 'err');
  }
}

/* ---------------- Draggable Split-Pane Resizer ---------------- */

let isDragging = false;
els.resizer?.addEventListener('mousedown', () => {
  isDragging = true;
  els.resizer.classList.add('dragging');
  els.appFrame.style.pointerEvents = 'none';
});
window.addEventListener('mousemove', (e) => {
  if (!isDragging) return;
  const clamped = Math.max(340, Math.min(640, e.clientX));
  els.splitLeft.style.width = `${clamped}px`;
});
window.addEventListener('mouseup', () => {
  if (!isDragging) return;
  isDragging = false;
  els.resizer.classList.remove('dragging');
  els.appFrame.style.pointerEvents = '';
});

/* ---------------- Frame <-> Tutorial Message Bridge ---------------- */

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  const msg = event.data || {};
  if (msg.type === 'TUTORIAL_DEMO_DONE' || msg.type === 'TUTORIAL_JOURNAL_READY') {
    resolveFrameReply(msg.requestId, msg);
    return;
  }
  if (msg.type === 'TUTORIAL_TARGET_CLICKED') {
    if (currentSubSteps.length > 0 && activeSubStepIndex < currentSubSteps.length - 1) {
      activeSubStepIndex += 1;
      if (authMode === 'catalog' || authMode === 'wrong_system') {
        refreshAuthAndTutorial();
      } else {
        renderAll();
      }
    }
    return;
  }
  if (msg.type === 'ENTRY_AUTH_CHANGED' || msg.type === 'ENTRY_SYSTEM_CREATED') {
    refreshAuthAndTutorial();
  } else if (msg.type === 'ENTRY_MANUAL_JOURNAL_SUBMIT') {
    if (actionMode === 'manual' && viewingPhase !== 'setup') {
      handlePostStep('manual', msg.lines || []);
    }
  } else if (msg.type === 'ENTRY_CUSTOM_LINES_REPLY') {
    handlePostStep('manual', msg.lines || []);
  }
});

/* ---------------- UI Event Listeners ---------------- */

els.monthStepper?.addEventListener('click', (e) => {
  const phaseBtn = e.target.closest('[data-tut-phase]');
  if (phaseBtn && !phaseBtn.disabled) {
    const val = phaseBtn.dataset.tutPhase;
    viewingPhase = val === 'background' || val === 'setup' ? val : Number(val);
    renderAll();
    if (viewingPhase === 'setup') {
      const s = getActiveSetupStep();
      if (s?.targetUrl) navigateFrame(s.targetUrl);
    } else if (viewingPhase !== 'background' && tutorial?.ledgerId) {
      const framePath = els.appFrame?.contentWindow?.location?.pathname || '/';
      if (framePath !== '/') {
        navigateFrame('/');
        els.appFrame.addEventListener(
          'load',
          () => postToFrame('TUTORIAL_RELOAD_STATE', { ledgerId: tutorial.ledgerId }),
          { once: true }
        );
      } else {
        postToFrame('TUTORIAL_RELOAD_STATE', { ledgerId: tutorial.ledgerId });
      }
    }
    return;
  }
  const qBtn = e.target.closest('[data-tut-open-quiz]');
  if (qBtn && !qBtn.disabled) {
    openQuizModal(Number(qBtn.dataset.tutOpenQuiz));
  }
});

els.badgesStrip?.addEventListener('click', (e) => {
  const qBtn = e.target.closest('[data-tut-open-quiz]');
  if (qBtn) {
    const q = Number(qBtn.dataset.tutOpenQuiz);
    const quizObj = tutorial?.quizzes?.find((item) => item.quarter === q);
    if (quizObj && (quizObj.passed || tutorial.pendingQuizQuarter === q)) {
      openQuizModal(q);
    }
  }
});

els.affectedStrip?.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-tut-open-account]');
  if (chip) {
    postToFrame('TUTORIAL_OPEN_ACCOUNT', { accountId: Number(chip.dataset.tutOpenAccount) });
  }
});

els.spotlightToggleBtn?.addEventListener('click', () => {
  const next = !isSpotlightGloballyEnabled();
  userSpotlightOverride = next;
  try {
    localStorage.setItem(SPOTLIGHT_PREF_KEY, next ? 'on' : 'off');
  } catch {
    // ignore
  }
  renderAll();
});

els.stageCard?.addEventListener('click', async (e) => {
  const subJump = e.target.closest('[data-tut-substep-jump]');
  if (subJump) {
    activeSubStepIndex = Number(subJump.dataset.tutSubstepJump) || 0;
    if (authMode === 'catalog' || authMode === 'wrong_system') {
      await refreshAuthAndTutorial();
    } else {
      renderAll();
    }
    scrollTutorialPaneToTop();
    return;
  }
  if (e.target.closest('[data-tut-substep-prev]')) {
    if (activeSubStepIndex > 0) {
      activeSubStepIndex -= 1;
      if (authMode === 'catalog' || authMode === 'wrong_system') {
        await refreshAuthAndTutorial();
      } else {
        renderAll();
      }
      scrollTutorialPaneToTop();
    }
    return;
  }
  if (e.target.closest('[data-tut-substep-next]')) {
    if (activeSubStepIndex < currentSubSteps.length - 1) {
      activeSubStepIndex += 1;
      if (authMode === 'catalog' || authMode === 'wrong_system') {
        await refreshAuthAndTutorial();
      } else {
        renderAll();
      }
      scrollTutorialPaneToTop();
    }
    return;
  }

  if (e.target.closest('#tut-check-login-btn')) {
    await refreshAuthAndTutorial();
    return;
  }

  if (e.target.closest('#tut-auto-signin-admin-btn')) {
    const btn = e.target.closest('#tut-auto-signin-admin-btn');
    if (!existingMazoSystem?.slug) {
      showToast('Tutorial ERP system not found yet.', 'err');
      return;
    }
    const uname = sessionStorage.getItem('entry_tut_last_admin_user') || 'matthew';
    const inlinePw = document.getElementById('tut-auto-signin-admin-pw')?.value?.trim() || '';
    const pw = sessionStorage.getItem('entry_tut_last_admin_pw') || inlinePw;
    if (!pw) {
      showToast('Enter Matthew\'s Admin Duty password from Step 0.2 first.', 'err');
      document.getElementById('tut-auto-signin-admin-pw')?.focus();
      return;
    }
    const origLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Signing in as Admin…';
    try {
      await playDemoInFrame([
        { selector: '#auth-mode-system-btn', action: 'click', label: 'ERP System tab' },
        { selector: '#auth-system', action: 'select', label: 'ERP System', value: existingMazoSystem.slug, matchText: existingMazoSystem.name },
        { selector: '#auth-duty-admin-btn', action: 'click', label: 'Admin Duty' },
        { selector: '#auth-username', action: 'type', label: 'ERP Username or Email', value: uname },
        { selector: '#auth-password', action: 'type', label: 'Admin Duty Password', value: pw, maskDisplay: true },
      ]);
      await api('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          systemSlug: existingMazoSystem.slug,
          username: uname,
          password: pw,
          duty: 'admin',
        }),
      });
      try {
        sessionStorage.removeItem('entry_tut_last_admin_pw');
      } catch {
        // ignore
      }
      navigateFrame('/settings#system');
      await refreshAuthAndTutorial();
      showToast(`Signed in as ${uname} (Admin Duty).`, 'ok');
    } catch (err) {
      showToast(err.message || 'Auto sign-in failed.', 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = origLabel;
    }
    return;
  }

  if (e.target.closest('#tut-switch-to-matthew-btn')) {
    try {
      sessionStorage.setItem('entry_tut_awaiting_matthew', '1');
      await api('/api/v1/auth/logout', { method: 'POST' });
      navigateFrame('/');
      await refreshAuthAndTutorial();
      showToast('Signed out of Admin! Sign in as matthew (password: mazoresells) on the right.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  const verifySetup = e.target.closest('[data-tut-verify-setup]');
  if (verifySetup) {
    verifySetup.disabled = true;
    await handleRunSetupStep(verifySetup.dataset.tutVerifySetup, { verifyOnly: true });
    verifySetup.disabled = false;
    return;
  }

  const nextSetup = e.target.closest('[data-tut-next-setup]');
  if (nextSetup) {
    nextSetup.disabled = true;
    await handleRunSetupStep(nextSetup.dataset.tutNextSetup, { verifyOnly: true });
    nextSetup.disabled = false;
    return;
  }

  if (e.target.closest('[data-tut-next-month-step]')) {
    const autoBtn = els.stageCard.querySelector('#tut-autopost-btn');
    const manualBtn = els.stageCard.querySelector('#tut-validate-manual-btn');
    if (autoBtn) {
      autoBtn.click();
    } else if (manualBtn) {
      manualBtn.click();
    }
    return;
  }

  const runSetup = e.target.closest('[data-tut-run-setup]');
  if (runSetup) {
    const stepId = runSetup.dataset.tutRunSetup;
    const origText = runSetup.textContent;
    runSetup.disabled = true;
    runSetup.textContent = 'Filling fields…';
    try {
      await demonstrateSetupStepInFrame(stepId);
      await handleRunSetupStep(stepId, { skip: false });
    } finally {
      runSetup.disabled = false;
      runSetup.textContent = origText;
    }
    return;
  }

  const skipSetup = e.target.closest('[data-tut-skip-setup]');
  if (skipSetup) {
    await handleRunSetupStep(skipSetup.dataset.tutSkipSetup, { skip: true });
    return;
  }

  const openFrameBtn = e.target.closest('[data-tut-open-frame]');
  if (openFrameBtn) {
    navigateFrame(openFrameBtn.dataset.tutOpenFrame);
    return;
  }

  const phaseBtn = e.target.closest('[data-tut-phase]');
  if (phaseBtn) {
    const val = phaseBtn.dataset.tutPhase;
    viewingPhase = val === 'background' || val === 'setup' ? val : Number(val);
    if (viewingPhase === 'setup') {
      const s = getActiveSetupStep();
      if (s?.targetUrl) navigateFrame(s.targetUrl);
    } else if (viewingPhase !== 'background' && tutorial?.ledgerId) {
      const framePath = els.appFrame?.contentWindow?.location?.pathname || '/';
      if (framePath !== '/') {
        navigateFrame('/');
        els.appFrame.addEventListener(
          'load',
          () => postToFrame('TUTORIAL_RELOAD_STATE', { ledgerId: tutorial.ledgerId }),
          { once: true }
        );
      } else {
        postToFrame('TUTORIAL_RELOAD_STATE', { ledgerId: tutorial.ledgerId });
      }
    }
    renderAll();
    return;
  }

  const modeBtn = e.target.closest('[data-tut-mode]');
  if (modeBtn) {
    actionMode = modeBtn.dataset.tutMode;
    manualValidationErrors = [];
    renderAll();
    postToFrame('TUTORIAL_SET_MANUAL_MODE', { active: actionMode === 'manual' });
    if (actionMode === 'manual') {
      syncManualJournalInFrame();
    }
    return;
  }

  if (e.target.closest('#tut-autopost-btn')) {
    const btn = e.target.closest('#tut-autopost-btn');
    const step = getActiveStep();
    const origText = btn.textContent;
    btn.disabled = true;
    if (step) {
      btn.textContent = step.isYearEndClose ? 'Demonstrating Year-End Close…' : 'Demonstrating data entry…';
      if (step.isYearEndClose) {
        await demonstrateYearEndCloseInFrame(step);
      } else {
        await demonstrateMonthStepInFrame(step);
      }
    }
    btn.textContent = step?.isYearEndClose ? 'Closing Year…' : 'Posting…';
    await handlePostStep('auto');
    btn.disabled = false;
    btn.textContent = origText;
    return;
  }

  if (e.target.closest('#tut-validate-manual-btn')) {
    postToFrame('TUTORIAL_REQUEST_CUSTOM_LINES');
    return;
  }

  if (e.target.closest('#tut-toggle-hint-btn')) {
    showManualHints = !showManualHints;
    renderAll();
    return;
  }

  const quizBtn = e.target.closest('[data-tut-open-quiz]');
  if (quizBtn) {
    openQuizModal(Number(quizBtn.dataset.tutOpenQuiz));
    return;
  }

  if (e.target.closest('[data-tut-jump-active]')) {
    const activeStep = getActiveStep();
    if (activeStep) {
      viewingPhase = activeStep.month;
      renderAll();
    }
    return;
  }

  const replayThis = e.target.closest('[data-tut-replay-this]');
  if (replayThis) {
    els.replayMonth.value = replayThis.dataset.tutReplayThis;
    els.replayBtn.click();
    return;
  }

  const frameTabBtn = e.target.closest('[data-tut-frame-tab]');
  if (frameTabBtn) {
    const tab = frameTabBtn.dataset.tutFrameTab;
    const framePath = els.appFrame?.contentWindow?.location?.pathname || '/';
    if (framePath !== '/') {
      navigateFrame('/');
      els.appFrame.addEventListener(
        'load',
        () => {
          postToFrame('TUTORIAL_RELOAD_STATE', {
            ledgerId: tutorial?.ledgerId,
            highlightedAccountIds,
          });
          postToFrame('TUTORIAL_ACTIVATE_TAB', { tab });
        },
        { once: true }
      );
    } else {
      postToFrame('TUTORIAL_ACTIVATE_TAB', { tab });
    }
  }
});

els.replayBtn?.addEventListener('click', async () => {
  const month = Number(els.replayMonth?.value || 1);
  if (
    !window.confirm(
      `Replay from Month ${month}? This clears tutorial entries from Month ${month} onward so you can practice them again.`
    )
  ) {
    return;
  }
  try {
    const data = await api(tutApiUrl('replay-month'), {
      method: 'POST',
      body: JSON.stringify({ month }),
    });
    tutorial = data.tutorial;
    ledgerAccounts = data.state?.accounts || [];
    viewingPhase = month;
    highlightedAccountIds = [];
    manualValidationErrors = [];
    renderAll();
    postToFrame('TUTORIAL_RELOAD_STATE', {
      ledgerId: tutorial.ledgerId,
      highlightedAccountIds: [],
    });
    showToast(`Replaying from Month ${month}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

async function handleFactoryResetTutorialDb() {
  if (
    !window.confirm(
      'Factory-reset the tutorial system to its initial state? This permanently deletes the tutorial database (Tutorial: Mazo Resells) and takes you back to Step 0.1. Your real ERP systems will NOT be touched.'
    )
  ) {
    return;
  }
  const origLabel = els.factoryResetBtn?.textContent || 'Factory Reset DB';
  if (els.factoryResetBtn) {
    els.factoryResetBtn.disabled = true;
    els.factoryResetBtn.textContent = 'Resetting…';
  }
  try {
    const res = await api('/api/v1/catalog/tutorial/reset', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ signOut: true }),
    });
    // Belt-and-suspenders: explicitly call /api/auth/logout so session state is guaranteed cleared
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // ignore if already logged out
    }
    sessionStorage.removeItem('entry_tut_awaiting_matthew');
    currentUser = null;
    authMode = null;
    activeSubStepKey = '';
    activeSubStepIndex = 0;
    tutorial = null;
    existingMazoSystem = null;
    viewingPhase = 'setup';
    actionMode = 'auto';
    highlightedAccountIds = [];
    manualValidationErrors = [];
    setupValidationErrors = [];
    // Cache-bust query forces the iframe to reload even if already on /?tutorialEmbed=1
    navigateFrame(`/?reset=${Date.now()}`);
    await refreshAuthAndTutorial();
    const deletedInfo =
      res.deletedCount > 0
        ? `Reset intent for ${res.deletedCount} tutorial system${res.deletedCount === 1 ? '' : 's'} committed; storage cleanup continues in the background.`
        : 'Tutorial reset to Step 0.1! Sign in as Catalog Admin on the right to begin.';
    showToast(deletedInfo, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    if (els.factoryResetBtn) {
      els.factoryResetBtn.disabled = false;
      els.factoryResetBtn.textContent = origLabel;
    }
  }
}

els.factoryResetBtn?.addEventListener('click', () => {
  document.getElementById('tut-options-menu')?.removeAttribute('open');
  handleFactoryResetTutorialDb();
});

// Close Options ▾ menu when clicking outside or pressing Escape
document.addEventListener('click', (e) => {
  const menu = document.getElementById('tut-options-menu');
  if (menu?.open && !menu.contains(e.target)) {
    menu.removeAttribute('open');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.getElementById('tut-options-menu')?.removeAttribute('open');
  }
});

els.resetBtn?.addEventListener('click', async () => {
  if (
    !window.confirm(
      'Reset the entire Mazo Resells tutorial (including Setup steps, journal entries, and quiz badges)?'
    )
  ) {
    return;
  }
  try {
    const data = await api(tutApiUrl('reset'), { method: 'POST' });
    tutorial = data.tutorial;
    ledgerAccounts = data.state?.accounts || [];
    viewingPhase = 'setup';
    actionMode = 'auto';
    highlightedAccountIds = [];
    manualValidationErrors = [];
    renderAll();
    postToFrame('TUTORIAL_RELOAD_STATE', {
      ledgerId: tutorial.ledgerId,
      highlightedAccountIds: [],
    });
    showToast('Tutorial reset to Setup Step 0.1.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Quiz Modal
els.quizOptions?.addEventListener('change', (e) => {
  const radio = e.target.closest('input[name="tutQuizOption"]');
  if (radio) selectedQuizOption = radio.value;
});

els.quizSubmitBtn?.addEventListener('click', async () => {
  if (!selectedQuizOption) {
    showToast('Select an answer first.', 'err');
    return;
  }
  els.quizSubmitBtn.disabled = true;
  try {
    const data = await api(tutApiUrl('quiz'), {
      method: 'POST',
      body: JSON.stringify({ quarter: activeQuizQuarter, selectedKey: selectedQuizOption }),
    });
    tutorial = data.tutorial;

    for (const card of els.quizOptions.querySelectorAll('.tut-quiz-option')) {
      const key = card.dataset.quizOpt;
      card.classList.remove('is-correct', 'is-wrong');
      if (key === data.selectedKey) {
        card.classList.add(data.correct ? 'is-correct' : 'is-wrong');
      }
    }

    if (data.correct) {
      els.quizFeedback.className = 'tut-quiz-feedback ok';
      els.quizFeedback.innerHTML = `
        <strong>&#9733; Correct! ${escapeHtml(data.badgeTitle)} Badge Awarded!</strong>
        <p style="margin: 6px 0 0 0;">${escapeHtml(data.explanation)}</p>
      `;
      els.quizSubmitBtn.classList.add('hidden');
      els.quizContinueBtn.classList.remove('hidden');
      els.quizContinueBtn.textContent =
        activeQuizQuarter < 4
          ? `Unlock Month ${activeQuizQuarter * 3 + 1} →`
          : 'View Year 1 Scorecard →';
      renderAll();
    } else {
      els.quizFeedback.className = 'tut-quiz-feedback err';
      els.quizFeedback.innerHTML = `
        <strong>Not quite — try again!</strong>
        <p style="margin: 6px 0 0 0;">${escapeHtml(data.explanation)}</p>
      `;
      els.quizSubmitBtn.disabled = false;
    }
    els.quizFeedback.classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'err');
    els.quizSubmitBtn.disabled = false;
  }
});

els.quizContinueBtn?.addEventListener('click', () => {
  els.quizDialog.close();
  const activeStep = getActiveStep();
  viewingPhase = activeStep ? activeStep.month : 12;
  renderAll();
});

els.closeQuizDialog?.addEventListener('click', () => {
  els.quizDialog.close();
});

els.courseSelect?.addEventListener('change', () => {
  const nextId = els.courseSelect.value;
  if (!nextId) return;
  const u = new URL(window.location.href);
  u.searchParams.set('tutorial', nextId);
  window.location.assign(u.toString());
});

initA11y();
initKeyboardSplitResizer(els.resizer, els.splitLeft);
initTheme();
refreshAuthAndTutorial();
