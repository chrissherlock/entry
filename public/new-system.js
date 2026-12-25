import {
  formatCurrencyCents,
  formatDateInZone,
  localDateToUtcIso,
  todayInZone,
} from '/time.js';
import { initTheme } from '/theme.js';
import { initA11y } from '/a11y.js';

const ACTIVE_LEDGER_KEY = 'entry.activeLedgerId';
const GROUP_ORDER = ['asset', 'liability', 'equity', 'income', 'expense'];
const BALANCE_SHEET_TYPES = new Set(['asset', 'liability', 'equity']);
const GROUP_LABELS = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expenses',
};
const FISCAL_YEAR_BY_CURRENCY = {
  AUD: { month: 7, day: 1, label: 'Australia (1 Jul – 30 Jun)' },
  GBP: { month: 4, day: 6, label: 'United Kingdom (6 Apr – 5 Apr)' },
  NZD: { month: 4, day: 1, label: 'New Zealand (1 Apr – 31 Mar)' },
  JPY: { month: 4, day: 1, label: 'Japan (1 Apr – 31 Mar)' },
  USD: { month: 1, day: 1, label: 'United States (1 Jan – 31 Dec)' },
  EUR: { month: 1, day: 1, label: 'Eurozone (1 Jan – 31 Dec)' },
  CAD: { month: 1, day: 1, label: 'Canada (1 Jan – 31 Dec)' },
  SGD: { month: 1, day: 1, label: 'Singapore (1 Jan – 31 Dec)' },
};

let currentUser = null;
let isCatalogMode = false;
let defaultAccountsTemplate = [];
let existingLedgers = [];
let currentStep = 1;
let maxVisitedStep = 1;

let wizardAccounts = [];
const openingDrafts = new Map(); // accountCode -> raw amount string

const els = {
  pageView: document.getElementById('wizard-page-view'),
  userName: document.getElementById('user-name'),
  userTz: document.getElementById('user-tz'),
  defaultPasswordBanner: document.getElementById('default-password-banner'),
  settingsBtn: document.getElementById('settings-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  feedback: document.getElementById('wizard-feedback'),
  modeBar: document.getElementById('wiz-mode-bar'),
  modeBtns: document.querySelectorAll('[data-wiz-mode]'),
  stepper: document.getElementById('wiz-stepper'),
  backupPanel: document.getElementById('wiz-backup-panel'),
  backupForm: document.getElementById('wiz-backup-form'),
  backupFile: document.getElementById('wiz-backup-file'),
  backupName: document.getElementById('wiz-backup-name'),
  backupSubmitBtn: document.getElementById('wiz-backup-submit-btn'),
  stepperItems: document.querySelectorAll('[data-step-indicator]'),
  panels: {
    1: document.getElementById('step-1'),
    2: document.getElementById('step-2'),
    3: document.getElementById('step-3'),
    4: document.getElementById('step-4'),
  },
  // Step 1
  name: document.getElementById('wiz-name'),
  currency: document.getElementById('wiz-currency'),
  openingDate: document.getElementById('wiz-opening-date'),
  fyStart: document.getElementById('wiz-fy-start'),
  fyEnd: document.getElementById('wiz-fy-end'),
  fiscalHint: document.getElementById('wiz-fiscal-hint'),
  method: document.getElementById('wiz-method'),
  description: document.getElementById('wiz-description'),
  envWrap: document.getElementById('wiz-env-wrap'),
  environment: document.getElementById('wiz-environment'),
  isTutorialWrap: document.getElementById('wiz-tutorial-flag-wrap'),
  isTutorial: document.getElementById('wiz-is-tutorial'),
  masterAdminSection: document.getElementById('wiz-master-admin-section'),
  adminGiven: document.getElementById('wiz-admin-given'),
  adminFamily: document.getElementById('wiz-admin-family'),
  adminUsername: document.getElementById('wiz-admin-username'),
  adminRole: document.getElementById('wiz-admin-role'),
  adminPassword: document.getElementById('wiz-admin-password'),
  adminPasswordConfirm: document.getElementById('wiz-admin-password-confirm'),
  cancelLink: document.getElementById('wiz-cancel-link'),
  // Step 2
  accountsTbody: document.getElementById('wiz-accounts-tbody'),
  addAccountBtn: document.getElementById('wiz-add-account'),
  resetAccountsBtn: document.getElementById('wiz-reset-accounts'),
  // Step 3
  obAdminNote: document.getElementById('wiz-ob-admin-note'),
  toggleAllTypes: document.getElementById('wiz-toggle-all-types'),
  obDate: document.getElementById('wiz-ob-date'),
  obDesc: document.getElementById('wiz-ob-desc'),
  obTbody: document.getElementById('wiz-ob-tbody'),
  previewEntered: document.getElementById('wiz-preview-entered'),
  previewOffset: document.getElementById('wiz-preview-offset'),
  previewTotal: document.getElementById('wiz-preview-total'),
  // Step 4
  reviewDetails: document.getElementById('wiz-review-details'),
  reviewAccCount: document.getElementById('wiz-review-acc-count'),
  reviewAccSummary: document.getElementById('wiz-review-acc-summary'),
  reviewOb: document.getElementById('wiz-review-ob'),
  createBtn: document.getElementById('wiz-create-btn'),
  // Existing systems
  existingCard: document.getElementById('existing-systems-card'),
  existingList: document.getElementById('existing-systems-list'),
};

function hasPerm(permission) {
  if (isCatalogMode) return true;
  return Array.isArray(currentUser?.permissions) && currentUser.permissions.includes(permission);
}

function canSetOpeningBalances() {
  return hasPerm('opening_balances.manage');
}

function userTimezone() {
  return currentUser?.timezone || 'UTC';
}

function selectedCurrency() {
  return els.currency.value || 'AUD';
}

function formatYMD(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addOneYearMinusOneDay(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const end = new Date(Date.UTC(y + 1, m - 1, d - 1));
  return formatYMD(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate());
}

function computeCurrencyFiscalDates(currency, refDateStr) {
  const preset = FISCAL_YEAR_BY_CURRENCY[currency] || { month: 7, day: 1 };
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(String(refDateStr || ''))
    ? refDateStr
    : todayInZone(userTimezone());
  const [ry, rm, rd] = ref.split('-').map(Number);
  const beforeStart = rm < preset.month || (rm === preset.month && rd < preset.day);
  const startYear = beforeStart ? ry - 1 : ry;
  const startStr = formatYMD(startYear, preset.month, preset.day);
  const endStr = addOneYearMinusOneDay(startStr);
  return { startStr, endStr, preset };
}

function updateFiscalHint() {
  const cur = selectedCurrency();
  const { startStr, endStr, preset } = computeCurrencyFiscalDates(cur, els.openingDate.value);
  if (els.fyStart.value === startStr && els.fyEnd.value === endStr && preset.label) {
    els.fiscalHint.textContent = `Standard financial year for ${cur}: ${preset.label}`;
  } else {
    els.fiscalHint.textContent = 'Custom fiscal year dates';
  }
}

function applyDefaultFiscalYearForCurrency() {
  const cur = selectedCurrency();
  const { startStr, endStr } = computeCurrencyFiscalDates(cur, els.openingDate.value);
  els.fyStart.value = startStr;
  els.fyEnd.value = endStr;
  updateFiscalHint();
}

function isDebitNormal(type) {
  return type === 'asset' || type === 'expense';
}

function formatCents(cents) {
  return formatCurrencyCents(cents, selectedCurrency(), currentUser?.locale || 'en-US');
}

function parseInputToCents(raw) {
  const cleaned = String(raw ?? '').trim().replace(/[$,£€¥\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '+') {
    return { valid: true, cents: 0 };
  }
  if (!/^[+-]?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(cleaned)) {
    return { valid: false, cents: 0 };
  }
  const negative = cleaned.startsWith('-');
  const unsigned = cleaned.replace(/^[+-]/, '');
  const [whole = '0', frac = ''] = unsigned.split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return { valid: Number.isSafeInteger(cents), cents: negative && cents !== 0 ? -cents : cents };
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showFeedback(message, type = 'err') {
  els.feedback.textContent = message;
  els.feedback.className = `toast toast-${type}`;
}

function hideFeedback() {
  els.feedback.classList.add('hidden');
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.replace('/');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/* ---------------- Step Validation ---------------- */

function validateStep1() {
  const name = els.name.value.trim();
  if (!name) {
    showFeedback('Please enter a name for the bookkeeping system.');
    els.name.focus();
    return false;
  }
  const dup = existingLedgers.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (dup) {
    showFeedback(`A bookkeeping system named "${dup.name}" already exists.`);
    els.name.focus();
    return false;
  }
  if (!els.openingDate.value) {
    showFeedback('Please choose an opening / books start date.');
    els.openingDate.focus();
    return false;
  }
  if (!els.fyStart.value || !els.fyEnd.value) {
    showFeedback('Please choose both a fiscal year start date and end date.');
    return false;
  }
  if (els.fyEnd.value <= els.fyStart.value) {
    showFeedback('Fiscal year end date must be after the fiscal year start date.');
    els.fyEnd.focus();
    return false;
  }
  if (isCatalogMode) {
    const adminUser = (els.adminUsername?.value || '').trim();
    const adminPass = els.adminPassword?.value || '';
    const adminPassConfirm = els.adminPasswordConfirm?.value || '';
    if (adminUser.length < 3 || adminUser.length > 80 || /\s/.test(adminUser)) {
      showFeedback('Master System Admin username must be 3–80 characters with no spaces.');
      els.adminUsername?.focus();
      return false;
    }
    if (adminPass.length < 1 || adminPass.length > 128) {
      showFeedback('Master System Admin password is required (1–128 characters).');
      els.adminPassword?.focus();
      return false;
    }
    if (adminPass !== adminPassConfirm) {
      showFeedback('Master System Admin passwords do not match.');
      els.adminPasswordConfirm?.focus();
      return false;
    }
  }
  return true;
}

function validateStep2() {
  if (!wizardAccounts.length) {
    showFeedback('Add at least one account to your Chart of Accounts.');
    return false;
  }
  const seenCodes = new Set();
  for (let i = 0; i < wizardAccounts.length; i++) {
    const acc = wizardAccounts[i];
    const code = acc.code.trim();
    const name = acc.name.trim();
    if (!code) {
      showFeedback(`Row ${i + 1}: account code is required.`);
      return false;
    }
    if (!name) {
      showFeedback(`Account "${code}": account name is required.`);
      return false;
    }
    if (seenCodes.has(code)) {
      showFeedback(`Duplicate account code "${code}". Every account must have a unique code.`);
      return false;
    }
    seenCodes.add(code);
  }
  return true;
}

function validateStep3() {
  for (const acc of wizardAccounts) {
    if (acc.isSystem) continue;
    const raw = openingDrafts.get(acc.code.trim()) ?? '';
    const parsed = parseInputToCents(raw);
    if (!parsed.valid) {
      showFeedback(`Invalid opening balance for "${acc.name}". Use up to 2 decimal places.`);
      return false;
    }
  }
  return true;
}

/* ---------------- Step Rendering ---------------- */

function renderStep2Accounts() {
  els.accountsTbody.innerHTML = wizardAccounts
    .map((acc, idx) => {
      const normalLabel = isDebitNormal(acc.type) ? 'Debit (DR)' : 'Credit (CR)';
      if (acc.isSystem) {
        return `
          <tr>
            <td class="code">${escapeHtml(acc.code)}</td>
            <td>
              <strong>${escapeHtml(acc.name)}</strong>
              <span class="badge badge-system">System · Required</span>
            </td>
            <td><span class="badge badge-equity">Equity</span></td>
            <td class="muted">${normalLabel}</td>
            <td class="num"><span class="muted">Locked</span></td>
          </tr>
        `;
      }

      return `
        <tr data-acc-idx="${idx}">
          <td>
            <input
              type="text"
              class="wiz-code-input"
              data-acc-field="code"
              value="${escapeHtml(acc.code)}"
              maxlength="20"
              aria-label="Account code"
            />
          </td>
          <td>
            <input
              type="text"
              class="wiz-name-input"
              data-acc-field="name"
              value="${escapeHtml(acc.name)}"
              maxlength="100"
              placeholder="Account name"
              aria-label="Account name"
            />
          </td>
          <td>
            <select data-acc-field="type" aria-label="Account type">
              <option value="asset" ${acc.type === 'asset' ? 'selected' : ''}>Asset</option>
              <option value="liability" ${acc.type === 'liability' ? 'selected' : ''}>Liability</option>
              <option value="equity" ${acc.type === 'equity' ? 'selected' : ''}>Equity</option>
              <option value="income" ${acc.type === 'income' ? 'selected' : ''}>Income</option>
              <option value="expense" ${acc.type === 'expense' ? 'selected' : ''}>Expense</option>
            </select>
          </td>
          <td class="muted" data-normal-cell="${idx}">${normalLabel}</td>
          <td class="num">
            <button type="button" class="btn-danger-sm" data-remove-acc="${idx}">Remove</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function computeOpeningLines() {
  const lines = [];
  let totalDebit = 0;
  let totalCredit = 0;

  for (const acc of wizardAccounts) {
    if (acc.isSystem) continue;
    const code = acc.code.trim();
    const parsed = parseInputToCents(openingDrafts.get(code) ?? '');
    if (!parsed.valid || parsed.cents === 0) continue;

    const debitNormal = isDebitNormal(acc.type);
    const debitCents = debitNormal ? (parsed.cents > 0 ? parsed.cents : 0) : parsed.cents < 0 ? -parsed.cents : 0;
    const creditCents = debitNormal ? (parsed.cents < 0 ? -parsed.cents : 0) : parsed.cents > 0 ? parsed.cents : 0;

    totalDebit += debitCents;
    totalCredit += creditCents;
    lines.push({
      accountCode: code,
      accountName: acc.name.trim(),
      debitCents,
      creditCents,
      balanceCents: parsed.cents,
      isOffset: false,
    });
  }

  const diff = totalDebit - totalCredit;
  let offsetLine = null;
  if (lines.length > 0 && diff !== 0) {
    const sysAcc = wizardAccounts.find((a) => a.isSystem) || {
      code: '3900',
      name: 'Opening Balance Equity',
    };
    offsetLine = {
      accountCode: sysAcc.code,
      accountName: sysAcc.name,
      debitCents: diff < 0 ? -diff : 0,
      creditCents: diff > 0 ? diff : 0,
      isOffset: true,
    };
  }

  const balancedTotal = Math.max(totalDebit, totalCredit);
  return { lines, offsetLine, totalDebit, totalCredit, balancedTotal };
}

function updateOpeningPreview() {
  for (const acc of wizardAccounts) {
    if (acc.isSystem) continue;
    const code = acc.code.trim();
    const parsed = parseInputToCents(openingDrafts.get(code) ?? '');
    const input = els.obTbody.querySelector(`input[data-ob-code="${CSS.escape(code)}"]`);
    const cell = els.obTbody.querySelector(`td[data-ob-preview="${CSS.escape(code)}"]`);

    if (input) input.classList.toggle('invalid', !parsed.valid);
    if (!cell) continue;

    if (!parsed.valid) {
      cell.textContent = 'Invalid';
    } else if (parsed.cents === 0) {
      cell.textContent = '—';
    } else {
      const debitNormal = isDebitNormal(acc.type);
      const isDebit = debitNormal ? parsed.cents > 0 : parsed.cents < 0;
      cell.textContent = `${isDebit ? 'DR' : 'CR'} ${formatCents(Math.abs(parsed.cents))}`;
    }
  }

  const { offsetLine, totalDebit, totalCredit, balancedTotal } = computeOpeningLines();
  els.previewEntered.textContent = `${formatCents(totalDebit)} DR  |  ${formatCents(totalCredit)} CR`;
  if (offsetLine) {
    els.previewOffset.textContent =
      offsetLine.creditCents > 0
        ? `CR ${formatCents(offsetLine.creditCents)}`
        : `DR ${formatCents(offsetLine.debitCents)}`;
  } else {
    els.previewOffset.textContent = `No offset needed (${formatCents(0)})`;
  }
  els.previewTotal.textContent = `${formatCents(balancedTotal)} DR = ${formatCents(balancedTotal)} CR`;
}

function renderStep3OpeningBalances() {
  if (!els.obDate.value) {
    els.obDate.value = els.openingDate.value;
  }

  const showAll = els.toggleAllTypes.checked;
  const visibleTypes = GROUP_ORDER.filter((t) => showAll || BALANCE_SHEET_TYPES.has(t));
  const rows = [];

  for (const type of visibleTypes) {
    const matching = wizardAccounts.filter((a) => !a.isSystem && a.type === type);
    if (!matching.length) continue;

    rows.push(`<tr class="group-row"><td colspan="6">${GROUP_LABELS[type]}</td></tr>`);
    for (const acc of matching) {
      const code = acc.code.trim();
      const val = openingDrafts.get(code) ?? '';
      rows.push(`
        <tr>
          <td class="code">${escapeHtml(code)}</td>
          <td>${escapeHtml(acc.name.trim())}</td>
          <td><span class="badge badge-${acc.type}">${acc.type}</span></td>
          <td class="muted">${isDebitNormal(acc.type) ? 'Debit (DR)' : 'Credit (CR)'}</td>
          <td class="num">
            <input
              type="text"
              inputmode="decimal"
              class="amount-input"
              data-ob-code="${escapeHtml(code)}"
              value="${canSetOpeningBalances() ? escapeHtml(val) : ''}"
              placeholder="0.00"
              aria-label="Opening balance for ${escapeHtml(acc.name)}"
              ${canSetOpeningBalances() ? '' : 'disabled'}
            />
          </td>
          <td class="num money muted" data-ob-preview="${escapeHtml(code)}">—</td>
        </tr>
      `);
    }
  }

  els.obTbody.innerHTML = rows.join('');
  updateOpeningPreview();
}

function renderStep4Review() {
  const tz = userTimezone();
  const methodLabel = els.method.value === 'cash' ? 'Cash' : 'Accrual';
  const desc = els.description.value.trim();
  const fyStartLabel = formatDateInZone(localDateToUtcIso(els.fyStart.value, tz), currentUser);
  const fyEndLabel = formatDateInZone(localDateToUtcIso(els.fyEnd.value, tz), currentUser);
  const openDateLabel = formatDateInZone(
    localDateToUtcIso(els.obDate.value || els.openingDate.value, tz),
    currentUser
  );

  els.reviewDetails.innerHTML = `
    <div class="review-item">
      <span class="stat-label">System Name</span>
      <strong>${escapeHtml(els.name.value.trim())}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Currency</span>
      <strong>${escapeHtml(selectedCurrency())}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Opening Date</span>
      <strong class="code">${escapeHtml(openDateLabel)}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Fiscal Year</span>
      <strong class="code">${escapeHtml(fyStartLabel)} &ndash; ${escapeHtml(fyEndLabel)}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Accounting Method</span>
      <strong>${escapeHtml(methodLabel)}</strong>
    </div>
    <div class="review-item">
      <span class="stat-label">Notes</span>
      <span>${desc ? escapeHtml(desc) : '<span class="muted">None</span>'}</span>
    </div>
    ${
      isCatalogMode
        ? `
      <div class="review-item">
        <span class="stat-label">Master System Admin</span>
        <strong>${escapeHtml(
          [els.adminGiven?.value.trim(), els.adminFamily?.value.trim()].filter(Boolean).join(' ') ||
            els.adminUsername?.value.trim() ||
            'Administrator'
        )} (<code>${escapeHtml(els.adminUsername?.value.trim() || 'admin')}</code>)</strong>
      </div>
      <div class="review-item">
        <span class="stat-label">Admin Duty Role</span>
        <strong>${escapeHtml(
          els.adminRole?.options[els.adminRole.selectedIndex]?.text || 'Super Administrator'
        )}</strong>
      </div>
    `
        : ''
    }
  `;

  els.reviewAccCount.textContent = String(wizardAccounts.length);
  const counts = GROUP_ORDER.map((type) => {
    const n = wizardAccounts.filter((a) => a.type === type).length;
    return n > 0 ? `${n} ${GROUP_LABELS[type]}` : null;
  }).filter(Boolean);
  els.reviewAccSummary.textContent = counts.join(' · ');

  const { lines, offsetLine, balancedTotal } = computeOpeningLines();
  const allLines = offsetLine ? [...lines, offsetLine] : lines;

  if (!allLines.length) {
    els.reviewOb.innerHTML = `
      <p class="muted">
        No opening balances entered — this system will start cleanly at ${formatCents(0)}.
        You can still add opening balances anytime from Chart of Accounts.
      </p>
    `;
    return;
  }

  const rowsHtml = allLines
    .map(
      (l) => `
      <tr>
        <td class="code">${escapeHtml(l.accountCode)}</td>
        <td>
          ${escapeHtml(l.accountName)}
          ${l.isOffset ? '<span class="muted"> — Auto-offset</span>' : ''}
        </td>
        <td class="num money">${l.debitCents ? formatCents(l.debitCents) : ''}</td>
        <td class="num money">${l.creditCents ? formatCents(l.creditCents) : ''}</td>
      </tr>
    `
    )
    .join('');

  els.reviewOb.innerHTML = `
    <div class="table-wrap">
      <table class="ledger-table">
        <thead>
          <tr>
            <th>Code</th>
            <th>Account</th>
            <th class="num">Debit</th>
            <th class="num">Credit</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr class="total-row">
            <td colspan="2">Balanced Opening Entry (${escapeHtml(els.obDate.value || els.openingDate.value)})</td>
            <td class="num money">${formatCents(balancedTotal)}</td>
            <td class="num money">${formatCents(balancedTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function goToStep(targetStep) {
  hideFeedback();

  // Validate forward jumps step-by-step
  if (targetStep > currentStep) {
    if (currentStep <= 1 && targetStep >= 2 && !validateStep1()) return;
    if (currentStep <= 2 && targetStep >= 3 && !validateStep2()) return;
    if (currentStep <= 3 && targetStep >= 4 && !validateStep3()) return;
  }

  // Keep Step 3 opening date synced with Step 1 when moving from Step 1 -> 2 -> 3
  if (currentStep === 1 && targetStep > 1) {
    els.obDate.value = els.openingDate.value;
  }

  currentStep = targetStep;
  maxVisitedStep = Math.max(maxVisitedStep, currentStep);

  for (const [stepNum, panel] of Object.entries(els.panels)) {
    panel.classList.toggle('hidden', Number(stepNum) !== currentStep);
  }

  for (const item of els.stepperItems) {
    const n = Number(item.dataset.stepIndicator);
    item.classList.toggle('active', n === currentStep);
    item.classList.toggle('done', n < currentStep);
  }

  if (currentStep === 2) renderStep2Accounts();
  if (currentStep === 3) renderStep3OpeningBalances();
  if (currentStep === 4) renderStep4Review();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderExistingSystems() {
  if (!existingLedgers.length) {
    els.existingCard.classList.add('hidden');
    return;
  }
  els.existingCard.classList.remove('hidden');
  const canDeletePerm = hasPerm('systems.delete');
  const canDelete = canDeletePerm && existingLedgers.length > 1;
  els.existingList.innerHTML = existingLedgers
    .map((l) => {
      const entries = l.entryCount === 1 ? '1 entry' : `${l.entryCount} entries`;
      const deleteBtnHtml = canDeletePerm
        ? `<button
              type="button"
              class="btn-danger-sm"
              data-delete-ledger="${l.id}"
              ${canDelete ? '' : 'disabled title="At least one bookkeeping system is required"'}
            >Delete</button>`
        : '';
      return `
        <li class="system-item">
          <div class="system-item-info">
            <span class="system-item-name">${escapeHtml(l.name)} <span class="tz-pill">${escapeHtml(l.currency || 'AUD')}</span></span>
            <span class="muted">${entries} &middot; ${escapeHtml(l.accountingMethod || 'accrual')}</span>
          </div>
          <div class="system-item-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-open-ledger="${l.id}">Open</button>
            ${deleteBtnHtml}
          </div>
        </li>
      `;
    })
    .join('');
}

/* ---------------- Events ---------------- */

document.addEventListener('click', (e) => {
  const nextBtn = e.target.closest('[data-next-step]');
  if (nextBtn) {
    goToStep(Number(nextBtn.dataset.nextStep));
    return;
  }
  const prevBtn = e.target.closest('[data-prev-step]');
  if (prevBtn) {
    goToStep(Number(prevBtn.dataset.prevStep));
    return;
  }
  const jumpBtn = e.target.closest('[data-jump-step]');
  if (jumpBtn) {
    const step = Number(jumpBtn.dataset.jumpStep);
    if (step <= maxVisitedStep || step === currentStep + 1) {
      goToStep(step);
    }
  }
});

// Step 1: Currency & opening date drive sane fiscal year start/end dates
let userCustomizedFy = false;

els.currency.addEventListener('change', () => {
  userCustomizedFy = false;
  applyDefaultFiscalYearForCurrency();
});

els.openingDate.addEventListener('change', () => {
  if (!userCustomizedFy) {
    applyDefaultFiscalYearForCurrency();
  }
});

els.fyStart.addEventListener('change', () => {
  userCustomizedFy = true;
  if (els.fyStart.value) {
    els.fyEnd.value = addOneYearMinusOneDay(els.fyStart.value);
  }
  updateFiscalHint();
});

els.fyEnd.addEventListener('change', () => {
  userCustomizedFy = true;
  updateFiscalHint();
});

// Step 2: Account editing / adding / removing
els.accountsTbody.addEventListener('input', (e) => {
  const row = e.target.closest('tr[data-acc-idx]');
  if (!row) return;
  const idx = Number(row.dataset.accIdx);
  const field = e.target.dataset.accField;
  if (!field) return;

  if (field === 'code') {
    const oldCode = wizardAccounts[idx].code.trim();
    const newCode = e.target.value;
    if (openingDrafts.has(oldCode) && oldCode !== newCode.trim()) {
      openingDrafts.set(newCode.trim(), openingDrafts.get(oldCode));
      openingDrafts.delete(oldCode);
    }
  }
  wizardAccounts[idx][field] = e.target.value;
});

els.accountsTbody.addEventListener('change', (e) => {
  const row = e.target.closest('tr[data-acc-idx]');
  if (!row) return;
  const idx = Number(row.dataset.accIdx);
  const field = e.target.dataset.accField;
  if (field !== 'type') return;

  wizardAccounts[idx].type = e.target.value;
  const cell = row.querySelector(`td[data-normal-cell="${idx}"]`);
  if (cell) {
    cell.textContent = isDebitNormal(e.target.value) ? 'Debit (DR)' : 'Credit (CR)';
  }
});

els.accountsTbody.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-remove-acc]');
  if (!btn) return;
  const idx = Number(btn.dataset.removeAcc);
  const removed = wizardAccounts[idx];
  if (removed && !removed.isSystem) {
    openingDrafts.delete(removed.code.trim());
    wizardAccounts.splice(idx, 1);
    renderStep2Accounts();
  }
});

els.addAccountBtn.addEventListener('click', () => {
  wizardAccounts.push({ code: '', name: '', type: 'expense', isSystem: false });
  renderStep2Accounts();
  const lastRow = els.accountsTbody.querySelector('tr:last-child input[data-acc-field="code"]');
  if (lastRow) lastRow.focus();
});

els.resetAccountsBtn.addEventListener('click', () => {
  wizardAccounts = defaultAccountsTemplate.map((a) => ({ ...a }));
  openingDrafts.clear();
  renderStep2Accounts();
});

// Step 3: Opening balances inputs
els.obTbody.addEventListener('input', (e) => {
  const input = e.target.closest('input[data-ob-code]');
  if (!input) return;
  openingDrafts.set(input.dataset.obCode, input.value);
  updateOpeningPreview();
});

els.toggleAllTypes.addEventListener('change', renderStep3OpeningBalances);

// Step 4: Submit atomic system creation
els.createBtn.addEventListener('click', async () => {
  hideFeedback();
  if (!validateStep1() || !validateStep2() || !validateStep3()) return;

  const { lines } = canSetOpeningBalances() ? computeOpeningLines() : { lines: [] };
  const openingBalances = canSetOpeningBalances()
    ? lines.map((l) => ({
        accountCode: l.accountCode,
        code: l.accountCode,
        balanceCents: l.balanceCents,
        balance: (l.balanceCents / 100).toFixed(2),
      }))
    : [];

  const chosenDate = els.obDate.value || els.openingDate.value || todayInZone(userTimezone());

  const payload = {
    name: els.name.value.trim(),
    currency: selectedCurrency(),
    fiscalYearStart: els.fyStart.value,
    fiscalYearEnd: els.fyEnd.value,
    accountingMethod: els.method.value,
    description: els.description.value.trim(),
    isTutorial: Boolean(els.isTutorial?.checked),
    accounts: wizardAccounts.map((a) => ({
      code: a.code.trim(),
      name: a.name.trim(),
      type: a.type,
      isSystem: Boolean(a.isSystem),
    })),
    openingDate: localDateToUtcIso(chosenDate, userTimezone()),
    openingDescription: els.obDesc.value.trim() || 'Opening Balances',
    openingBalances,
    environment: els.environment?.value || 'prod',
  };

  const initUser = els.adminUsername?.value.trim() || '';
  const initPass = els.adminPassword?.value || '';
  if (initUser || initPass) {
    const givenName = els.adminGiven?.value.trim() || '';
    const familyName = els.adminFamily?.value.trim() || '';
    const displayName = [givenName, familyName].filter(Boolean).join(' ').trim();
    payload.initialAdmin = {
      username: initUser || 'admin',
      password: initPass,
      givenName,
      familyName,
      displayName,
      adminRole: els.adminRole?.value || 'admin',
    };
  }

  if (isCatalogMode) {
    payload.enabledModules = [...document.querySelectorAll('input[name="wizModKey"]:checked')].map((cb) => cb.value);
    payload.provisionModulesNow = document.getElementById('wiz-provision-now')?.checked !== false;
  }

  els.createBtn.disabled = true;
  els.createBtn.textContent = 'Creating...';

  try {
    if (isCatalogMode) {
      await api('/api/v1/catalog/systems', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (payload.isTutorial && payload.initialAdmin?.password) {
        try {
          sessionStorage.setItem('entry_tut_last_admin_user', payload.initialAdmin.username || 'matthew');
          sessionStorage.setItem('entry_tut_last_admin_pw', payload.initialAdmin.password);
        } catch {
          // ignore storage errors
        }
      }
      if (window.parent && window.parent !== window) {
        try {
          window.parent.postMessage({ type: 'ENTRY_SYSTEM_CREATED' }, window.location.origin);
        } catch {
          // ignore
        }
      }
      window.location.assign('/systems');
      return;
    }
    const data = await api('/api/v1/ledgers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    try {
      localStorage.setItem(ACTIVE_LEDGER_KEY, String((data.ledger || data.state?.activeLedger || data.activeLedger).id));
    } catch {
      // ignore storage errors
    }
    window.location.assign('/');
  } catch (err) {
    showFeedback(err.message, 'err');
    els.createBtn.disabled = false;
    els.createBtn.textContent = 'Create Bookkeeping System';
  }
});

// Existing systems open / delete
els.existingList.addEventListener('click', async (e) => {
  const openBtn = e.target.closest('button[data-open-ledger]');
  if (openBtn) {
    try {
      localStorage.setItem(ACTIVE_LEDGER_KEY, String(openBtn.dataset.openLedger));
    } catch {
      // ignore
    }
    window.location.assign('/');
    return;
  }

  const delBtn = e.target.closest('button[data-delete-ledger]');
  if (delBtn) {
    const id = Number(delBtn.dataset.deleteLedger);
    const target = existingLedgers.find((l) => l.id === id);
    const label = target ? target.name : `System #${id}`;
    if (!window.confirm(`Delete "${label}" and all of its accounts and journal entries?`)) {
      return;
    }
    try {
      const data = isCatalogMode
        ? await api(`/api/v1/catalog/systems/${id}`, {
            method: 'DELETE',
            headers: { 'Idempotency-Key': crypto.randomUUID() },
            body: JSON.stringify({ confirmArchived: target?.isArchived === true }),
          })
        : await api(`/api/v1/ledgers/${id}`, { method: 'DELETE' });
      existingLedgers = data.systems || data.ledgers || [];
      renderExistingSystems();
      showFeedback(`Deleted "${label}".`, 'ok');
    } catch (err) {
      showFeedback(err.message, 'err');
    }
  }
});

els.logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    window.location.replace('/');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/v1/auth/me');
    if (!me.authenticated) {
      window.location.replace('/?mode=systems');
      return;
    }
    currentUser = me.user;
    isCatalogMode = me.mode === 'catalog';
    els.masterAdminSection?.classList.toggle('hidden', !isCatalogMode);
    els.isTutorialWrap?.classList.toggle('hidden', !isCatalogMode);
    if (!isCatalogMode && !hasPerm('systems.create')) {
      window.location.replace('/');
      return;
    }
    if (els.cancelLink) {
      els.cancelLink.href = isCatalogMode ? '/systems' : '/';
    }
    const tz = isCatalogMode ? me.systemSettings?.timezone || 'Australia/Sydney' : userTimezone();
    els.userName.textContent = currentUser.formattedName || currentUser.displayName || currentUser.username;
    els.userTz.textContent = isCatalogMode ? 'Catalog Admin' : tz;
    const hasSettingsArea =
      !isCatalogMode &&
      (hasPerm('settings.system') ||
        hasPerm('users.manage') ||
        hasPerm('roles.manage') ||
        hasPerm('audit.view'));
    if (els.settingsBtn) {
      els.settingsBtn.classList.toggle('hidden', !hasSettingsArea);
    }
    if (els.defaultPasswordBanner) {
      const showWarning = hasPerm('users.manage') && Boolean(currentUser.hasDefaultPassword);
      els.defaultPasswordBanner.classList.toggle('hidden', !showWarning);
    }
    if (els.obAdminNote) {
      const restricted = !canSetOpeningBalances();
      els.obAdminNote.classList.toggle('hidden', !restricted);
      els.obDate.disabled = restricted;
      els.obDesc.disabled = restricted;
      els.toggleAllTypes.disabled = restricted;
    }

    const today = todayInZone(tz);
    els.openingDate.value = today;
    els.obDate.value = today;

    // Prefer configured regional default currency
    const prefCur = isCatalogMode ? me.systemSettings?.defaultCurrency : currentUser.defaultCurrency;
    if (prefCur && [...els.currency.options].some((o) => o.value === prefCur)) {
      els.currency.value = prefCur;
    } else {
      els.currency.value = 'AUD';
    }
    applyDefaultFiscalYearForCurrency();

    const [defaultsData, ledgersData] = isCatalogMode
      ? await Promise.all([api('/api/v1/catalog/defaults'), api('/api/v1/catalog/systems')])
      : await Promise.all([api('/api/v1/ledgers/defaults'), api('/api/v1/ledgers')]);

    defaultAccountsTemplate = defaultsData.defaultAccounts || [];
    wizardAccounts = defaultAccountsTemplate.map((a) => ({ ...a }));
    existingLedgers = ledgersData.systems || ledgersData.ledgers || [];

    renderExistingSystems();
    if (isCatalogMode) {
      els.modeBar?.classList.remove('hidden');
      const setWizMode = (mode) => {
        const isBackup = mode === 'backup';
        for (const btn of els.modeBtns || []) {
          const active = btn.dataset.wizMode === mode;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
        }
        els.stepper?.classList.toggle('hidden', isBackup);
        els.backupPanel?.classList.toggle('hidden', !isBackup);
        for (const key of [1, 2, 3, 4]) {
          els.panels[key]?.classList.toggle('hidden', isBackup || currentStep !== key);
        }
      };
      for (const btn of els.modeBtns || []) {
        btn.addEventListener('click', () => setWizMode(btn.dataset.wizMode));
      }
      els.backupForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = els.backupFile?.files?.[0];
        if (!file) {
          showFeedback('Select a .zip backup archive first.', 'err');
          return;
        }
        const customName = els.backupName?.value.trim() || '';
        const params = new URLSearchParams();
        if (customName) params.set('name', customName);

        if (els.backupSubmitBtn) {
          els.backupSubmitBtn.disabled = true;
          els.backupSubmitBtn.textContent = 'Creating System...';
        }
        try {
          const buf = await file.arrayBuffer();
          const url = `/api/v1/catalog/systems/restore${params.toString() ? `?${params.toString()}` : ''}`;
          const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/zip' },
            body: buf,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || `Restore failed (${res.status})`);
          }
          if (window.parent && window.parent !== window) {
            try {
              window.parent.postMessage({ type: 'ENTRY_SYSTEM_CREATED' }, window.location.origin);
            } catch {
              // ignore
            }
          }
          window.location.assign('/systems');
        } catch (err) {
          showFeedback(err.message, 'err');
          if (els.backupSubmitBtn) {
            els.backupSubmitBtn.disabled = false;
            els.backupSubmitBtn.textContent = 'Create System from Backup';
          }
        }
      });
    }

    els.pageView.classList.remove('hidden');
    els.name.focus();
  } catch (err) {
    showFeedback(err.message, 'err');
  }
}

initA11y();
initTheme();
document.getElementById('wiz-mod-select-all')?.addEventListener('click', () => {
  for (const cb of document.querySelectorAll('input[name="wizModKey"]')) cb.checked = true;
});
document.getElementById('wiz-mod-books-only')?.addEventListener('click', () => {
  for (const cb of document.querySelectorAll('input[name="wizModKey"]')) cb.checked = false;
});

bootstrap();
