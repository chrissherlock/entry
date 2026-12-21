import {
  formatCurrencyCents,
  formatDateInZone,
  formatDateTimeInZone,
  localDateToUtcIso,
  todayInZone,
  utcIsoToLocalDateInput,
} from '/time.js';
import { initReportsUI } from '/reports.js';
import { initReconciliationUI } from '/reconcile.js';
import { initBudgetsUI } from '/budgets.js';
import { initRecurringAndAdjustingUI } from '/recurring.js';
import { initPeriodsManager } from '/periods.js';
import { initAssetsUI } from '/assets.js';
import { initPayablesUI } from '/payables.js';
import { initReceivablesUI } from '/receivables.js';
import { initEnterpriseUI } from '/enterprise.js';
import { calculateClientTaxBreakdown, initTaxUI } from '/tax.js';
import { initNovatedLeaseUI } from '/novated-lease.js';
import { applyTheme, initTheme } from '/theme.js';
import { initA11y, renderEnvironmentBanner, runTutorialDemoPlayback } from '/a11y.js';

const GROUP_ORDER = ['asset', 'liability', 'equity', 'income', 'expense'];
const BALANCE_SHEET_TYPES = new Set(['asset', 'liability', 'equity']);
const GROUP_LABELS = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expenses',
};

const QUICK_MODE_CONFIG = {
  expense: {
    debitLabel: 'Expense Account (Debit)',
    creditLabel: 'Paid From (Credit)',
    debitPreferred: ['expense'],
    creditPreferred: ['asset', 'liability'],
    placeholder: 'e.g. Groceries, rent, software subscription',
    submitText: 'Record Expense',
  },
  income: {
    debitLabel: 'Deposited Into (Debit)',
    creditLabel: 'Income Account (Credit)',
    debitPreferred: ['asset'],
    creditPreferred: ['income'],
    placeholder: 'e.g. Client payment, salary, interest',
    submitText: 'Record Income',
  },
  transfer: {
    debitLabel: 'To Account (Debit)',
    creditLabel: 'From Account (Credit)',
    debitPreferred: ['asset', 'liability', 'equity'],
    creditPreferred: ['asset', 'liability', 'equity'],
    placeholder: 'e.g. Move to savings or pay credit card',
    submitText: 'Record Transfer',
  },
};

const ACTIVE_LEDGER_KEY = 'entry.activeLedgerId';

let state = {
  user: null,
  ledgers: [],
  activeLedger: null,
  accounts: [],
  departments: [],
  accountMeta: null,
  totals: null,
  openingBalances: { entry: null, balances: [] },
  journalEntries: [],
  fiscalCloses: [],
};

let currentTxMode = 'expense';
const draftOpeningAmounts = new Map();
let customLines = [
  { accountId: '', memo: '', debit: '', credit: '' },
  { accountId: '', memo: '', debit: '', credit: '' },
];
let receiptItemsDraft = [
  { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
  { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
];

const els = {
  // Auth screen
  authView: document.getElementById('auth-view'),
  appView: document.getElementById('app-view'),
  authHint: document.getElementById('auth-hint'),
  authError: document.getElementById('auth-error'),
  authForm: document.getElementById('auth-form'),
  authUsername: document.getElementById('auth-username'),
  authPassword: document.getElementById('auth-password'),
  authSystemWrap: document.getElementById('auth-system-wrap'),
  authSystem: document.getElementById('auth-system'),
  authModeBtns: document.querySelectorAll('[data-auth-mode]'),
  authUsernameLabel: document.getElementById('auth-username-label'),
  authPasswordLabel: document.getElementById('auth-password-label'),
  authDutyWrap: document.getElementById('auth-duty-wrap'),
  authDutyBtns: document.querySelectorAll('[data-auth-duty]'),
  userDutyPill: document.getElementById('user-duty-pill'),
  authSubmitBtn: document.getElementById('auth-submit-btn'),
  userName: document.getElementById('user-name'),
  userTz: document.getElementById('user-tz'),
  defaultPasswordBanner: document.getElementById('default-password-banner'),
  settingsBtn: document.getElementById('settings-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  // Systems & topbar
  activeSystemBadge: document.getElementById('active-system-badge'),
  resumeTutorialBtn: document.getElementById('resume-tutorial-btn'),
  newSystemBtn: document.getElementById('new-system-btn'),
  balancePill: document.getElementById('balance-pill'),
  periodLockPill: document.getElementById('period-lock-pill'),
  statAssets: document.getElementById('stat-assets'),
  statLiabilities: document.getElementById('stat-liabilities'),
  statEquity: document.getElementById('stat-equity'),
  statNetIncome: document.getElementById('stat-net-income'),
  statTrial: document.getElementById('stat-trial'),
  toast: document.getElementById('toast'),
  tabs: document.querySelectorAll('.tab'),
  panels: {
    transactions: document.getElementById('panel-transactions'),
    accounts: document.getElementById('panel-accounts'),
    journal: document.getElementById('panel-journal'),
    reports: document.getElementById('panel-reports'),
    payables: document.getElementById('panel-payables'),
    receivables: document.getElementById('panel-receivables'),
    operations: document.getElementById('panel-operations'),
  },
  // Transactions tab
  recordTxCard: document.getElementById('record-tx-card'),
  txModeBtns: document.querySelectorAll('[data-tx-mode]'),
  quickTxForm: document.getElementById('quick-tx-form'),
  txDate: document.getElementById('tx-date'),
  txAmountWrap: document.getElementById('tx-amount-wrap'),
  txAmount: document.getElementById('tx-amount'),
  txMerchantWrap: document.getElementById('tx-merchant-wrap'),
  txMerchant: document.getElementById('tx-merchant'),
  txReceiptNoWrap: document.getElementById('tx-receipt-no-wrap'),
  txReceiptNumber: document.getElementById('tx-receipt-number'),
  txDescription: document.getElementById('tx-description'),
  txDebitWrap: document.getElementById('tx-debit-wrap'),
  txDebitLabel: document.getElementById('tx-debit-label'),
  txCreditLabel: document.getElementById('tx-credit-label'),
  txDebitAccount: document.getElementById('tx-debit-account'),
  txCreditAccount: document.getElementById('tx-credit-account'),
  txDepartmentWrap: document.getElementById('tx-department-wrap'),
  txDepartment: document.getElementById('tx-department'),
  txItemizeWrap: document.getElementById('tx-itemize-wrap'),
  txItemizeToggle: document.getElementById('tx-itemize-toggle'),
  txTaxRow: document.getElementById('tx-tax-row'),
  txTaxCode: document.getElementById('tx-tax-code'),
  txTaxCodeLabel: document.getElementById('tx-tax-code-label'),
  txPriceMode: document.getElementById('tx-price-mode'),
  ocrReviewBanner: document.getElementById('ocr-review-banner'),
  ocrReviewSummary: document.getElementById('ocr-review-summary'),
  ocrReviewRaw: document.getElementById('ocr-review-raw'),
  ocrReviewDismiss: document.getElementById('ocr-review-dismiss'),
  receiptItemsSection: document.getElementById('receipt-items-section'),
  receiptItemsTbody: document.getElementById('receipt-items-tbody'),
  addReceiptItemBtn: document.getElementById('add-receipt-item-btn'),
  receiptItemsTotal: document.getElementById('receipt-items-total'),
  txOcrWrap: document.getElementById('tx-ocr-wrap'),
  txOcrBtn: document.getElementById('tx-ocr-btn'),
  txOcrFile: document.getElementById('tx-ocr-file'),
  txReceiptFiles: document.getElementById('tx-receipt-files'),
  txQueuedFiles: document.getElementById('tx-queued-files'),
  quickTxPreviewText: document.getElementById('quick-tx-preview-text'),
  quickTxSubmit: document.getElementById('quick-tx-submit'),
  quickTxReset: document.getElementById('quick-tx-reset'),
  // Custom journal entry form
  customTxForm: document.getElementById('custom-tx-form'),
  customDate: document.getElementById('custom-date'),
  customDescription: document.getElementById('custom-description'),
  customLinesTbody: document.getElementById('custom-lines-tbody'),
  addCustomLineBtn: document.getElementById('add-custom-line'),
  customTotalDebit: document.getElementById('custom-total-debit'),
  customTotalCredit: document.getElementById('custom-total-credit'),
  customBalanceBadge: document.getElementById('custom-balance-badge'),
  customTxReset: document.getElementById('custom-tx-reset'),
  recentTxList: document.getElementById('recent-tx-list'),
  // Opening balances modal
  openingDialog: document.getElementById('opening-dialog'),
  openOpeningBtn: document.getElementById('open-opening-btn'),
  closeOpeningDialog: document.getElementById('close-opening-dialog'),
  toggleAllTypes: document.getElementById('toggle-all-types'),
  openingForm: document.getElementById('opening-form'),
  openingDate: document.getElementById('opening-date'),
  openingDescription: document.getElementById('opening-description'),
  openingTbody: document.getElementById('opening-tbody'),
  previewEntered: document.getElementById('preview-entered'),
  previewOffset: document.getElementById('preview-offset'),
  previewTotal: document.getElementById('preview-total'),
  clearOpeningBtn: document.getElementById('clear-opening-btn'),
  // Chart of accounts tab
  addAccountCard: document.getElementById('add-account-card'),
  accountForm: document.getElementById('account-form'),
  accType: document.getElementById('acc-type'),
  accSubtype: document.getElementById('acc-subtype'),
  accCashflow: document.getElementById('acc-cashflow'),
  accContra: document.getElementById('acc-contra'),
  accNoncashWrap: document.getElementById('acc-noncash-wrap'),
  accNoncash: document.getElementById('acc-noncash'),
  accParent: document.getElementById('acc-parent'),
  accountsShowArchived: document.getElementById('accounts-show-archived'),
  accountsTbody: document.getElementById('accounts-tbody'),
  tbTotalDebit: document.getElementById('tb-total-debit'),
  tbTotalCredit: document.getElementById('tb-total-credit'),
  tbStatus: document.getElementById('tb-status'),
  departmentsCard: document.getElementById('departments-card'),
  departmentForm: document.getElementById('department-form'),
  departmentsList: document.getElementById('departments-list'),
  // Edit account modal
  editAccountDialog: document.getElementById('edit-account-dialog'),
  closeEditAccountDialog: document.getElementById('close-edit-account-dialog'),
  cancelEditAccountBtn: document.getElementById('cancel-edit-account-btn'),
  editAccountForm: document.getElementById('edit-account-form'),
  editAccId: document.getElementById('edit-acc-id'),
  editAccCode: document.getElementById('edit-acc-code'),
  editAccName: document.getElementById('edit-acc-name'),
  editAccSubtype: document.getElementById('edit-acc-subtype'),
  editAccCashflow: document.getElementById('edit-acc-cashflow'),
  editAccContra: document.getElementById('edit-acc-contra'),
  editAccNoncashWrap: document.getElementById('edit-acc-noncash-wrap'),
  editAccNoncash: document.getElementById('edit-acc-noncash'),
  editAccActive: document.getElementById('edit-acc-active'),
  editAccParent: document.getElementById('edit-acc-parent'),
  editAccControlFieldset: document.getElementById('edit-acc-control-fieldset'),
  editAccControlNote: document.getElementById('edit-acc-control-note'),
  editAccIsControl: document.getElementById('edit-acc-is-control'),
  editAccOwnerModuleWrap: document.getElementById('edit-acc-owner-module-wrap'),
  editAccOwnerModule: document.getElementById('edit-acc-owner-module'),
  editAccAllowOverride: document.getElementById('edit-acc-allow-override'),
  saveEditAccountBtn: document.getElementById('save-edit-account-btn'),
  // Control Account Override on Custom Journal Form
  customControlOverridePanel: document.getElementById('custom-control-override-panel'),
  customControlOverrideToggle: document.getElementById('custom-control-override-toggle'),
  customControlOverrideFields: document.getElementById('custom-control-override-fields'),
  customOverrideCategory: document.getElementById('custom-override-category'),
  customOverrideReason: document.getElementById('custom-override-reason'),
  customTxErrorBanner: document.getElementById('custom-tx-error-banner'),
  customTxErrorMsg: document.getElementById('custom-tx-error-msg'),
  customTxErrorMeta: document.getElementById('custom-tx-error-meta'),
  customTxCopyError: document.getElementById('custom-tx-copy-error'),
  // Journal ledger tab
  journalList: document.getElementById('journal-list'),
  journalFilterCount: document.getElementById('journal-filter-count'),
  journalFilterAccount: document.getElementById('journal-filter-account'),
  journalFilterDepartmentWrap: document.getElementById('journal-filter-department-wrap'),
  journalFilterDepartment: document.getElementById('journal-filter-department'),
  journalFilterType: document.getElementById('journal-filter-type'),
  journalFilterFrom: document.getElementById('journal-filter-from'),
  journalFilterTo: document.getElementById('journal-filter-to'),
  journalFilterSearch: document.getElementById('journal-filter-search'),
  journalFilterHideVoided: document.getElementById('journal-filter-hide-voided'),
  journalFilterClear: document.getElementById('journal-filter-clear'),
  // Account ledger modal
  accountLedgerDialog: document.getElementById('account-ledger-dialog'),
  accountLedgerTitle: document.getElementById('account-ledger-title'),
  accountLedgerTypeBadge: document.getElementById('account-ledger-type-badge'),
  accountLedgerNormal: document.getElementById('account-ledger-normal'),
  accountLedgerOpenJournalBtn: document.getElementById('account-ledger-open-journal-btn'),
  closeAccountLedgerDialog: document.getElementById('close-account-ledger-dialog'),
  alTotalDebit: document.getElementById('al-total-debit'),
  alTotalCredit: document.getElementById('al-total-credit'),
  alClosingBalance: document.getElementById('al-closing-balance'),
  alEntryCount: document.getElementById('al-entry-count'),
  alFilterFrom: document.getElementById('al-filter-from'),
  alFilterTo: document.getElementById('al-filter-to'),
  alFilterSearch: document.getElementById('al-filter-search'),
  alIncludeSubaccountsWrap: document.getElementById('al-include-subaccounts-wrap'),
  alIncludeSubaccounts: document.getElementById('al-include-subaccounts'),
  alHideVoided: document.getElementById('al-hide-voided'),
  alFilterClear: document.getElementById('al-filter-clear'),
  alSubaccountBreakdown: document.getElementById('al-subaccount-breakdown'),
  accountLedgerTbody: document.getElementById('account-ledger-tbody'),
  // Receipt attachment viewer & uploader
  entryAttachInput: document.getElementById('entry-attach-input'),
  attachmentViewerDialog: document.getElementById('attachment-viewer-dialog'),
  attachmentViewerTitle: document.getElementById('attachment-viewer-title'),
  attachmentViewerMeta: document.getElementById('attachment-viewer-meta'),
  attachmentOcrBtn: document.getElementById('attachment-ocr-btn'),
  attachmentOpenTabLink: document.getElementById('attachment-open-tab-link'),
  attachmentDownloadLink: document.getElementById('attachment-download-link'),
  attachmentDeleteBtn: document.getElementById('attachment-delete-btn'),
  closeAttachmentViewer: document.getElementById('close-attachment-viewer'),
  attachmentViewerBody: document.getElementById('attachment-viewer-body'),
  attachmentOcrPanel: document.getElementById('attachment-ocr-panel'),
  // Void / reverse journal entry modal
  voidDialog: document.getElementById('void-dialog'),
  closeVoidDialog: document.getElementById('close-void-dialog'),
  cancelVoidBtn: document.getElementById('cancel-void-btn'),
  voidForm: document.getElementById('void-form'),
  voidEntrySummary: document.getElementById('void-entry-summary'),
  voidEntryAmount: document.getElementById('void-entry-amount'),
  voidReversalDate: document.getElementById('void-reversal-date'),
  voidReason: document.getElementById('void-reason'),
  confirmVoidBtn: document.getElementById('confirm-void-btn'),
  // Period locking & year-end close modal
  openPeriodBtn: document.getElementById('open-period-btn'),
  periodDialog: document.getElementById('period-dialog'),
  closePeriodDialog: document.getElementById('close-period-dialog'),
  periodLockStatusText: document.getElementById('period-lock-status-text'),
  periodLockForm: document.getElementById('period-lock-form'),
  periodLockDate: document.getElementById('period-lock-date'),
  savePeriodLockBtn: document.getElementById('save-period-lock-btn'),
  unlockPeriodBtn: document.getElementById('unlock-period-btn'),
  periodLockFloorHint: document.getElementById('period-lock-floor-hint'),
  periodFyLabel: document.getElementById('period-fy-label'),
  periodClosePreviewBox: document.getElementById('period-close-preview-box'),
  periodCloseForm: document.getElementById('period-close-form'),
  periodCloseDesc: document.getElementById('period-close-desc'),
  runYearEndCloseBtn: document.getElementById('run-year-end-close-btn'),
  periodClosesTbody: document.getElementById('period-closes-tbody'),
};

let pendingVoidEntryId = null;
let latestClosePreview = null;
let activeAccountLedgerId = null;
let activeAccountLedgerData = null;
let queuedReceiptFiles = [];
let pendingAttachEntryId = null;
let viewingAttachment = null;
let tutorialUI = null;
const isEmbeddedInTutorial =
  window.self !== window.top ||
  new URLSearchParams(window.location.search).get('tutorialEmbed') === '1';
let embeddedManualTutorialMode = false;
let embeddedHighlightedAccountIds = new Set();

if (isEmbeddedInTutorial) {
  document.getElementById('auth-tutorial-box')?.classList.add('hidden');
  document.getElementById('tutorial-toggle-btn')?.classList.add('hidden');
  document.getElementById('tutorial-dock')?.classList.add('hidden');
}

function applyStateFromResponse(data) {
  const nextState = data?.state ?? data;
  if (nextState && nextState.activeLedger) {
    state = nextState;
  }
}

function userTimezone() {
  return state.user?.timezone || 'UTC';
}

function todayISO() {
  return todayInZone(userTimezone());
}

function formatCents(cents) {
  const currency = state.activeLedger?.currency || state.user?.defaultCurrency || 'AUD';
  const locale = state.user?.locale || 'en-US';
  return formatCurrencyCents(cents, currency, locale);
}

function centsToInputString(cents) {
  if (!cents) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

function parseInputToCents(raw) {
  const cleaned = String(raw ?? '').trim().replace(/[$,\s]/g, '');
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

let toastTimer = null;
function showToast(message, type = 'ok') {
  els.toast.textContent = message;
  els.toast.className = `toast toast-${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 5000);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
    showAuthView('Your session has ended. Please sign in again.');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

let authLoginMode = 'system'; // 'system' | 'catalog'
let authDuty = 'operator'; // 'operator' | 'admin'

function setAuthDuty(duty) {
  authDuty = duty === 'admin' ? 'admin' : 'operator';
  const isAdminDuty = authDuty === 'admin';
  for (const btn of els.authDutyBtns || []) {
    const active = btn.dataset.authDuty === authDuty;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  if (authLoginMode === 'system') {
    if (els.authPasswordLabel) {
      els.authPasswordLabel.textContent = isAdminDuty ? 'Admin Password' : 'Operator Password';
    }
    if (els.authSubmitBtn) {
      els.authSubmitBtn.textContent = isAdminDuty ? 'Sign In as Admin' : 'Sign In as Operator';
    }
    if (els.authHint) {
      els.authHint.textContent = isAdminDuty
        ? 'Admin Duty: manage ERP users, roles, module grants, and settings using your Administrative password.'
        : 'Operational Duty: use your assigned Entry.ERP applications using your Operational password.';
    }
  }
  els.authError?.classList.add('hidden');
}


function applyEmptyCatalogState(hasSystems) {
  const systemModeBtn = document.querySelector('[data-auth-mode="system"]');
  const catalogModeBtn = document.querySelector('[data-auth-mode="catalog"]');
  const noticeEl = document.getElementById('no-systems-catalog-notice');
  const systemsEmpty = !hasSystems;

  if (systemModeBtn) {
    systemModeBtn.disabled = systemsEmpty;
    systemModeBtn.setAttribute('aria-disabled', systemsEmpty ? 'true' : 'false');
    systemModeBtn.classList.toggle('disabled', systemsEmpty);
  }
  if (noticeEl) {
    noticeEl.classList.toggle('hidden', !systemsEmpty);
  }
  if (systemsEmpty && authLoginMode !== 'catalog') {
    setAuthLoginMode('catalog');
    if (catalogModeBtn) {
      catalogModeBtn.classList.add('active');
    }
  }
}

function setAuthLoginMode(mode, { focus = false } = {}) {
  authLoginMode = mode === 'catalog' ? 'catalog' : 'system';
  const isCatalog = authLoginMode === 'catalog';
  for (const btn of els.authModeBtns || []) {
    const active = btn.dataset.authMode === authLoginMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  els.authSystemWrap?.classList.toggle('hidden', isCatalog);
  els.authDutyWrap?.classList.toggle('hidden', isCatalog);
  if (els.authHint) {
    els.authHint.textContent = isCatalog
      ? 'Sign in with your Catalog Administrator credentials to create ERP systems, provision module databases, manage pipelines, and inspect diagnostics.'
      : authDuty === 'admin'
        ? 'Admin Duty: manage ERP users, roles, module grants, and settings using your Administrative password.'
        : 'Operational Duty: use your assigned Entry.ERP applications using your Operational password.';
  }
  if (els.authUsernameLabel) {
    els.authUsernameLabel.textContent = isCatalog
      ? 'Catalog Admin Username'
      : 'ERP Username or Email';
  }
  if (els.authPasswordLabel) {
    els.authPasswordLabel.textContent = isCatalog
      ? 'Catalog Admin Password'
      : authDuty === 'admin'
        ? 'Admin Password'
        : 'Operator Password';
  }
  if (els.authUsername) {
    els.authUsername.placeholder = isCatalog ? 'e.g. chris.sherlock' : 'e.g. matthew, jane.doe';
  }
  if (els.authSubmitBtn) {
    els.authSubmitBtn.textContent = isCatalog
      ? 'Sign In to Catalog Admin'
      : authDuty === 'admin'
        ? 'Sign In as Admin'
        : 'Sign In as Operator';
  }
  els.authError?.classList.add('hidden');
  if (focus) els.authUsername?.focus();
}

function syncAuthSystemSelectStyle() {
  if (!els.authSystem) return;
  const opt = els.authSystem.options[els.authSystem.selectedIndex];
  const env = opt?.dataset?.env || '';
  els.authSystem.classList.remove(
    'is-prod-selected',
    'is-test-selected',
    'is-dev-selected',
    'is-tutorial-selected'
  );
  if (env === 'tutorial') els.authSystem.classList.add('is-tutorial-selected');
  else if (env === 'dev') els.authSystem.classList.add('is-dev-selected');
  else if (env === 'test') els.authSystem.classList.add('is-test-selected');
  else if (env === 'prod') els.authSystem.classList.add('is-prod-selected');
}

async function loadLoginSystems() {
  if (!els.authSystem) return;
  try {
    const res = await fetch('/api/v1/auth/systems', { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    const setupForm = document.getElementById('first-run-setup-form');
    const modeTabs = document.getElementById('auth-mode-tabs') || document.querySelector('.auth-mode-switch');
    const tutorialBox = document.getElementById('auth-tutorial-box');
    const authHeading = document.getElementById('auth-heading');
    if (data.setupRequired && setupForm) {
      const tokenRequired = data.setupTokenRequired !== false;
      const tokenInput = document.getElementById('setup-token');
      const tokenField = tokenInput?.closest('.field');
      if (tokenField) tokenField.classList.toggle('hidden', !tokenRequired);
      if (tokenInput) tokenInput.required = tokenRequired;
      setupForm.dataset.tokenRequired = tokenRequired ? '1' : '0';

      const adminTitle = data.multiDb ? 'Catalog Administrator' : 'System Administrator';
      els.authForm?.classList.add('hidden');
      modeTabs?.classList.add('hidden');
      tutorialBox?.classList.add('hidden');
      if (authHeading) authHeading.textContent = 'First-Run Setup';
      setupForm.classList.remove('hidden');
      if (els.authHint) {
        els.authHint.textContent = tokenRequired
          ? `First-run setup is required. Enter the one-time setup token from your server data folder (.first-run-setup-token) to create your named ${adminTitle} account.`
          : `Development mode: create your named ${adminTitle} account to get started (setup token skipped in development mode).`;
      }
      if (!setupForm.dataset.bound) {
        setupForm.dataset.bound = '1';
        setupForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const errEl = document.getElementById('auth-error');
          if (errEl) {
            errEl.textContent = '';
            errEl.classList.add('hidden');
          }
          const requiresToken = setupForm.dataset.tokenRequired !== '0';
          const setupToken = document.getElementById('setup-token')?.value?.trim() || '';
          const displayName = document.getElementById('setup-display-name')?.value?.trim() || '';
          const username = document.getElementById('setup-username')?.value?.trim() || '';
          const password = document.getElementById('setup-password')?.value || '';
          const confirm = document.getElementById('setup-password-confirm')?.value || '';
          if ((requiresToken && !setupToken) || !username || !password) {
            if (errEl) {
              errEl.textContent = requiresToken
                ? 'Setup token, username, and password are required.'
                : 'Username and password are required.';
              errEl.classList.remove('hidden');
            }
            return;
          }
          if (password !== confirm) {
            if (errEl) {
              errEl.textContent = 'Passwords do not match.';
              errEl.classList.remove('hidden');
            }
            return;
          }
          try {
            const resp = await fetch('/api/v1/auth/setup', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ setupToken, displayName, username, password }),
            });
            const body = await resp.json().catch(() => ({}));
            if (!resp.ok) {
              throw new Error(body.error || 'First-run setup failed.');
            }
            if (body.mode === 'catalog') {
              window.location.assign('/systems');
            } else {
              window.location.reload();
            }
          } catch (err) {
            if (errEl) {
              errEl.textContent = err.message;
              errEl.classList.remove('hidden');
            }
          }
        });
      }
      return;
    } else if (setupForm) {
      setupForm.classList.add('hidden');
      els.authForm?.classList.remove('hidden');
      modeTabs?.classList.remove('hidden');
    }
    const systems = Array.isArray(data.systems) ? data.systems : [];
    applyEmptyCatalogState(Array.isArray(systems) && systems.length > 0);
    const defaultSystemId = data.defaultSystemId ? Number(data.defaultSystemId) : null;
    const params = new URLSearchParams(window.location.search);
    const prevValue = els.authSystem.value || '';
    if (systems.length > 0) {
      const prodList = systems.filter((s) => !s.isTutorial && (s.environment || 'prod') === 'prod');
      const testList = systems.filter((s) => !s.isTutorial && s.environment === 'test');
      const devList = systems.filter((s) => !s.isTutorial && s.environment === 'dev');
      const tutList = systems.filter((s) => s.isTutorial);

      const renderOpt = (s) => {
        const envKey = s.isTutorial ? 'tutorial' : s.environment || 'prod';
        const prefix =
          envKey === 'tutorial'
            ? '[Tutorial] '
            : envKey === 'dev'
              ? '[DEV] '
              : envKey === 'test'
                ? '[TEST] '
                : '';
        const star = s.isDefault || (defaultSystemId && Number(s.id) === defaultSystemId) ? ' ★' : '';
        return `<option value="${escapeHtml(s.slug || s.id)}" data-id="${escapeHtml(s.id)}" data-env="${escapeHtml(envKey)}" data-is-tutorial="${s.isTutorial ? '1' : '0'}" class="opt-${escapeHtml(envKey)}">${prefix}${escapeHtml(s.name)} (${escapeHtml(s.currency || 'AUD')})${star}</option>`;
      };

      const groups = [
        { label: 'Production Systems', items: prodList },
        { label: 'Testing Systems (UAT)', items: testList },
        { label: 'Development Systems', items: devList },
        { label: 'Tutorial Systems', items: tutList },
      ].filter((g) => g.items.length > 0);

      if (groups.length > 1) {
        els.authSystem.innerHTML = groups
          .map((g) => `<optgroup label="${escapeHtml(g.label)}">${g.items.map(renderOpt).join('')}</optgroup>`)
          .join('');
      } else {
        els.authSystem.innerHTML = systems.map(renderOpt).join('');
      }

      const defaultSys = defaultSystemId
        ? systems.find((s) => Number(s.id) === defaultSystemId)
        : systems.find((s) => s.isDefault) || prodList[0] || systems[0];

      if (prevValue && systems.some((s) => String(s.slug || s.id) === String(prevValue))) {
        els.authSystem.value = prevValue;
      } else if (defaultSys) {
        els.authSystem.value = String(defaultSys.slug || defaultSys.id);
      } else {
        els.authSystem.value = String(systems[0].slug || systems[0].id);
      }

      if (!els.authSystem.dataset.tutStyleBound) {
        els.authSystem.dataset.tutStyleBound = '1';
        els.authSystem.addEventListener('change', syncAuthSystemSelectStyle);
      }
      syncAuthSystemSelectStyle();
    } else {
      els.authSystem.innerHTML = '<option value="">No bookkeeping systems yet</option>';
      els.authSystem.classList.remove(
        'is-prod-selected',
        'is-test-selected',
        'is-dev-selected',
        'is-tutorial-selected'
      );
    }

    if (params.get('mode') === 'systems' || systems.length === 0) {
      setAuthLoginMode('catalog');
    } else {
      setAuthLoginMode(authLoginMode);
    }
  } catch {
    // keep default option if offline/unavailable
  }
}

function showAuthView(customHint = '') {
  renderEnvironmentBanner(null);
  if (els.openingDialog?.open) els.openingDialog.close();
  if (els.accountLedgerDialog?.open) els.accountLedgerDialog.close();
  if (els.editAccountDialog?.open) els.editAccountDialog.close();
  if (els.attachmentViewerDialog?.open) els.attachmentViewerDialog.close();
  if (els.voidDialog?.open) els.voidDialog.close();
  if (els.periodDialog?.open) els.periodDialog.close();
  els.appView.classList.add('hidden');
  els.authView.classList.remove('hidden');
  els.authHint.textContent = customHint || 'Sign in to access your bookkeeping systems.';
  els.authError.classList.add('hidden');
  els.authPassword.value = '';
  loadLoginSystems();
  els.authUsername.focus();
}

function showAppView() {
  els.authView.classList.add('hidden');
  els.appView.classList.remove('hidden');
  renderUserControls();
}

function hasPerm(permission) {
  return Array.isArray(state.user?.permissions) && state.user.permissions.includes(permission);
}

function renderUserControls() {
  const tz = userTimezone();
  els.userName.textContent = state.user?.formattedName || state.user?.displayName || state.user?.username || '';
  if (els.userDutyPill) {
    const isAdminDuty = state.user?.activeDuty === 'admin';
    els.userDutyPill.textContent = isAdminDuty ? 'Admin Duty' : 'Operator';
    els.userDutyPill.className = `badge ${isAdminDuty ? 'badge-equity' : 'badge-asset'}`;
    els.userDutyPill.title = isAdminDuty
      ? `Signed in under Admin Duty (${state.user?.roleName || state.user?.role})`
      : `Signed in under Operational Duty (${state.user?.roleName || state.user?.role})`;
  }
  if (els.userTz) {
    els.userTz.textContent = tz;
  }
  const canSystem = hasPerm('settings.system');
  const canUsers = hasPerm('users.manage');
  const canRoles = hasPerm('roles.manage');
  const canAudit = hasPerm('audit.view');
  const hasSettingsArea = canSystem || canUsers || canRoles || canAudit;

  if (els.settingsBtn) {
    els.settingsBtn.classList.toggle('hidden', !hasSettingsArea);
    if (canSystem) els.settingsBtn.href = '/settings#system';
    else if (canUsers) els.settingsBtn.href = '/settings#users';
    else if (canRoles) els.settingsBtn.href = '/settings#roles';
    else if (canAudit) els.settingsBtn.href = '/settings#audit';
  }
  if (els.newSystemBtn) {
    els.newSystemBtn.classList.toggle('hidden', !hasPerm('systems.create'));
  }
  if (els.recordTxCard) {
    els.recordTxCard.classList.toggle('hidden', !hasPerm('journal.create'));
  }
  const toggleAddAccBtn = document.getElementById('toggle-add-account-btn');
  if (toggleAddAccBtn) {
    toggleAddAccBtn.classList.toggle('hidden', !hasPerm('accounts.manage'));
  }
  if (els.addAccountCard && !hasPerm('accounts.manage')) {
    els.addAccountCard.classList.add('hidden');
  }
  if (els.openOpeningBtn) {
    els.openOpeningBtn.classList.toggle('hidden', !hasPerm('opening_balances.manage'));
  }
  if (els.openPeriodBtn) {
    els.openPeriodBtn.classList.toggle(
      'hidden',
      !(hasPerm('period.lock') || hasPerm('period.close_year'))
    );
  }
  if (els.defaultPasswordBanner) {
    const mustChange = Boolean(state.user?.mustChangePassword);
    const showWarning = mustChange || (canUsers && Boolean(state.user?.hasDefaultPassword));
    els.defaultPasswordBanner.classList.toggle('hidden', !showWarning);
    const bannerSpan = els.defaultPasswordBanner.querySelector('.security-banner-text span');
    if (bannerSpan) {
      bannerSpan.textContent = mustChange
        ? 'Action required: Your migrated account requires you to set a new password now.'
        : 'Security warning: The default admin password has not been changed yet.';
    }
  }
}

function formatAccountOptionLabel(acc) {
  const depth = Number(acc.depth || 0);
  const indent = depth > 0 ? `${'\u00A0\u00A0'.repeat(depth)}↳ ` : '';
  const archivedNote = acc.isActive === false ? ' (Archived)' : '';
  const contraNote = acc.isContra ? ' [Contra]' : '';
  return `${indent}${acc.code} ${acc.name}${contraNote}${archivedNote}`;
}

function populateSubtypeSelect(selectEl, accountType, selectedValue = '') {
  if (!selectEl) return;
  const subtypes = state.accountMeta?.subtypesByType?.[accountType] || [];
  const labels = state.accountMeta?.subtypeLabels || {};
  const opts = subtypes.map((st) => {
    const label = labels[st] || st;
    const isSel = selectedValue && st === selectedValue ? 'selected' : '';
    return `<option value="${escapeHtml(st)}" ${isSel}>${escapeHtml(label)}</option>`;
  });
  selectEl.innerHTML = opts.join('');
  if (selectedValue && subtypes.includes(selectedValue)) {
    selectEl.value = selectedValue;
  } else if (subtypes.length > 0) {
    // Pick natural default per type
    const defaults = {
      asset: 'current_asset',
      liability: 'current_liability',
      equity: 'paid_in_capital',
      income: 'operating_revenue',
      expense: 'operating_expense',
    };
    selectEl.value = subtypes.includes(defaults[accountType]) ? defaults[accountType] : subtypes[0];
  }
}

function populateParentAccountSelect(selectEl, accountType, excludeIds = new Set(), selectedId = '') {
  if (!selectEl) return;
  const candidates = state.accounts.filter(
    (a) => !a.isSystem && a.isActive !== false && a.type === accountType && !excludeIds.has(a.id)
  );
  const opts = ['<option value="">None (Top-level account)</option>'];
  for (const acc of candidates) {
    opts.push(
      `<option value="${acc.id}" ${String(acc.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(formatAccountOptionLabel(acc))}</option>`
    );
  }
  selectEl.innerHTML = opts.join('');
}

function buildGroupedAccountOptions(
  preferredTypes = null,
  selectedId = '',
  { includeArchived = false, allowControlAccounts = false } = {}
) {
  const nonSystem = state.accounts.filter(
    (a) => !a.isSystem && (includeArchived || a.isActive !== false || String(a.id) === String(selectedId))
  );
  const orderedGroups = preferredTypes
    ? [
        ...preferredTypes,
        ...GROUP_ORDER.filter((t) => !preferredTypes.includes(t)),
      ]
    : GROUP_ORDER;

  const html = [];
  if (!preferredTypes) {
    html.push('<option value="">Select account...</option>');
  }

  for (const type of orderedGroups) {
    const accounts = nonSystem.filter((a) => a.type === type);
    if (!accounts.length) continue;
    const isOther = preferredTypes && !preferredTypes.includes(type);
    const label = isOther ? `${GROUP_LABELS[type]} (other)` : GROUP_LABELS[type];
    const opts = accounts
      .map((acc) => {
        const isLockedControl = Boolean(acc.isControlAccount) && !allowControlAccounts;
        const ownerSuffix = acc.isControlAccount
          ? ` — Managed by ${acc.ownerModuleLabel || acc.ownerModuleKey || 'Subledger'}`
          : '';
        return `<option value="${acc.id}" ${String(acc.id) === String(selectedId) ? 'selected' : ''} ${isLockedControl ? 'disabled' : ''}>${escapeHtml(formatAccountOptionLabel(acc) + ownerSuffix)}</option>`;
      })
      .join('');
    html.push(`<optgroup label="${label}">${opts}</optgroup>`);
  }

  return html.join('');
}

function syncDraftsFromServer() {
  const tz = userTimezone();
  draftOpeningAmounts.clear();
  for (const item of state.openingBalances.balances || []) {
    draftOpeningAmounts.set(item.accountId, centsToInputString(item.balanceCents));
  }
  if (state.openingBalances.entry) {
    els.openingDate.value = utcIsoToLocalDateInput(state.openingBalances.entry.entryDate, tz);
    els.openingDescription.value = state.openingBalances.entry.description;
    const hasPLOpening = state.openingBalances.balances.some((b) => {
      const acc = state.accounts.find((a) => a.id === b.accountId);
      return acc && !BALANCE_SHEET_TYPES.has(acc.type);
    });
    if (hasPLOpening) {
      els.toggleAllTypes.checked = true;
    }
  } else if (!els.openingDate.value) {
    els.openingDate.value = todayISO();
  }

  if (!els.txDate.value) els.txDate.value = todayISO();
  if (!els.customDate.value) els.customDate.value = todayISO();
}

function renderSummary() {
  const t = state.totals;
  if (!t) return;

  els.statAssets.textContent = formatCents(t.assetsCents);
  els.statLiabilities.textContent = formatCents(t.liabilitiesCents);
  els.statEquity.textContent = formatCents(t.equityCents);
  els.statNetIncome.textContent = formatCents(t.netIncomeCents);
  if (els.statTrial) {
    els.statTrial.textContent = formatCents(t.totalDebitCents);
  }

  const ok = t.isTrialBalanceBalanced && t.isAccountingEquationBalanced;
  if (els.balancePill) {
    els.balancePill.textContent = ok ? 'Books Balanced' : 'Out of Balance';
    els.balancePill.className = `pill ${ok ? 'pill-ok' : 'pill-err'}`;
  } else if (!ok) {
    showToast('Warning: Books are out of balance.', 'err');
  }

  if (els.periodLockPill) {
    const lockIso = state.activeLedger?.lockThroughDate;
    if (lockIso) {
      els.periodLockPill.textContent = `Locked ≤ ${formatDateInZone(lockIso, state.user)}`;
      els.periodLockPill.classList.remove('hidden');
    } else {
      els.periodLockPill.classList.add('hidden');
    }
  }
}

/* ---------------- Transactions Tab ---------------- */

const MAX_CLIENT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_CLIENT_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderQueuedReceiptFiles() {
  if (!els.txQueuedFiles) return;
  if (!queuedReceiptFiles.length) {
    els.txQueuedFiles.innerHTML = '';
    return;
  }
  els.txQueuedFiles.innerHTML = queuedReceiptFiles
    .map((f, idx) => {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      return `
        <span class="attachment-chip" style="cursor: default;">
          <span class="attachment-chip-type ${isPdf ? 'is-pdf' : ''}">${isPdf ? 'PDF' : 'IMG'}</span>
          <span class="attachment-chip-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
          <span class="muted">${escapeHtml(formatBytes(f.size))}</span>
          <button
            type="button"
            class="attachment-chip-remove"
            data-remove-queued-file="${idx}"
            aria-label="Remove ${escapeHtml(f.name)}"
          >&times;</button>
        </span>
      `;
    })
    .join('');
}

async function uploadEntryAttachment(entryId, file) {
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty.`);
  }
  if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
    throw new Error(`"${file.name}" exceeds the 10 MB size limit.`);
  }
  const url = ledgerUrl(`/api/v1/journal-entries/${entryId}/attachments`);
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name),
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showAuthView('Your session has ended. Please sign in again.');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Upload failed (${res.status})`);
  }
  return data;
}

function renderAttachmentChipHtml(att) {
  const isPdf = att.mimeType === 'application/pdf';
  return `
    <button
      type="button"
      class="attachment-chip"
      data-view-attachment="${att.id}"
      title="View ${escapeHtml(att.filename)} (${escapeHtml(formatBytes(att.sizeBytes))})"
    >
      <span class="attachment-chip-type ${isPdf ? 'is-pdf' : ''}">${isPdf ? 'PDF' : 'IMG'}</span>
      <span class="attachment-chip-name">${escapeHtml(att.filename)}</span>
      <span class="muted">${escapeHtml(formatBytes(att.sizeBytes))}</span>
    </button>
  `;
}

function findAttachmentById(attachmentId) {
  const id = Number(attachmentId);
  for (const entry of state.journalEntries || []) {
    const found = (entry.attachments || []).find((a) => a.id === id);
    if (found) return found;
  }
  for (const row of activeAccountLedgerData?.entries || []) {
    const found = (row.attachments || []).find((a) => a.id === id);
    if (found) return found;
  }
  return null;
}

function clearOcrReviewBanner() {
  if (els.ocrReviewBanner) els.ocrReviewBanner.classList.add('hidden');
  if (els.ocrReviewSummary) els.ocrReviewSummary.innerHTML = '';
  if (els.ocrReviewRaw) els.ocrReviewRaw.textContent = '';
}

function buildOcrSummaryPillsHtml(ocrResult) {
  const p = ocrResult.parsed || {};
  const bits = [
    `<span class="ocr-pill">${escapeHtml(ocrResult.engineLabel || 'Local OCR')}</span>`,
  ];

  if (p.merchant) {
    bits.push(
      `<span><strong>Store:</strong> ${escapeHtml(p.merchant)}${
        p.merchantSuggestedAccountName
          ? ` <span class="muted">(${escapeHtml(p.merchantSuggestedAccountName)})</span>`
          : ''
      }</span>`
    );
  }
  if (p.receiptDate) {
    bits.push(`<span><strong>Date:</strong> ${escapeHtml(p.receiptDate)}</span>`);
  }
  if (p.receiptNumber) {
    bits.push(`<span><strong>Receipt #:</strong> ${escapeHtml(p.receiptNumber)}</span>`);
  }

  const itemCount = Array.isArray(p.items) ? p.items.length : 0;
  if (itemCount > 0) {
    bits.push(
      `<span><strong>Items:</strong> ${itemCount} (${formatCents(p.itemsSumCents || 0)})</span>`
    );
    if (p.detectedTotalCents !== null && p.detectedTotalCents !== undefined) {
      if (p.totalMatches) {
        bits.push(
          `<span class="ocr-pill ocr-pill-ok">Matches receipt total ${formatCents(p.detectedTotalCents)}</span>`
        );
      } else {
        const diff = Math.abs(p.discrepancyCents || 0);
        bits.push(
          `<span class="ocr-pill ocr-pill-warn">Receipt total ${formatCents(p.detectedTotalCents)} · diff ${formatCents(diff)} — please review</span>`
        );
      }
    }
  } else if (p.detectedTotalCents > 0) {
    bits.push(
      `<span class="ocr-pill ocr-pill-ok">Detected total ${formatCents(p.detectedTotalCents)} (no line items)</span>`
    );
  } else {
    bits.push(
      `<span class="ocr-pill ocr-pill-warn">No line items detected — inspect raw OCR text</span>`
    );
  }

  return bits.join('');
}

function applyOcrResultToExpenseForm(ocrResult, scannedFile = null) {
  const parsed = ocrResult?.parsed || {};

  // Ensure we are on Transactions tab in Expense mode
  activateTab('transactions');
  if (currentTxMode !== 'expense') {
    setTxMode('expense');
  }

  if (parsed.receiptDate && els.txDate) {
    els.txDate.value = parsed.receiptDate;
  }
  if (parsed.merchant && els.txMerchant) {
    els.txMerchant.value = parsed.merchant;
  }
  if (parsed.receiptNumber && els.txReceiptNumber) {
    els.txReceiptNumber.value = parsed.receiptNumber;
  }
  if (parsed.suggestedDescription && els.txDescription) {
    els.txDescription.value = parsed.suggestedDescription;
  }

  const items = Array.isArray(parsed.items) ? parsed.items : [];
  if (items.length > 0) {
    if (els.txItemizeToggle) els.txItemizeToggle.checked = true;
    receiptItemsDraft = items.map((it) => ({
      itemName: it.itemName || '',
      accountId: it.suggestedAccountId ? String(it.suggestedAccountId) : defaultExpenseAccountId(),
      quantity: String(it.quantity ?? 1),
      unitPrice: (Number(it.unitPriceCents || 0) / 100).toFixed(2),
      matchReason: it.matchReason || '',
    }));
    renderQuickTxForm();
  } else {
    if (els.txItemizeToggle) els.txItemizeToggle.checked = false;
    if (parsed.detectedTotalCents > 0 && els.txAmount) {
      els.txAmount.value = (parsed.detectedTotalCents / 100).toFixed(2);
    }
    renderQuickTxForm();
    if (parsed.merchantSuggestedAccountId && els.txDebitAccount) {
      els.txDebitAccount.value = String(parsed.merchantSuggestedAccountId);
      updateQuickTxPreview();
    }
  }

  // Queue the scanned file as an attachment so it saves with the entry
  if (scannedFile) {
    const alreadyQueued = queuedReceiptFiles.some(
      (f) =>
        f.name === scannedFile.name &&
        f.size === scannedFile.size &&
        f.lastModified === scannedFile.lastModified
    );
    if (!alreadyQueued) {
      queuedReceiptFiles.push(scannedFile);
      renderQueuedReceiptFiles();
    }
  }

  if (els.ocrReviewBanner && els.ocrReviewSummary && els.ocrReviewRaw) {
    els.ocrReviewSummary.innerHTML = buildOcrSummaryPillsHtml(ocrResult);
    els.ocrReviewRaw.textContent = ocrResult.rawText || '(No text extracted)';
    els.ocrReviewBanner.classList.remove('hidden');
  }
}

async function scanReceiptFileWithOcr(file) {
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty.`);
  }
  if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
    throw new Error(`"${file.name}" exceeds the 10 MB size limit.`);
  }
  const url = ledgerUrl('/api/v1/ocr/receipt');
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name),
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showAuthView('Your session has ended. Please sign in again.');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `OCR scan failed (${res.status})`);
  }
  return data;
}

function openAttachmentViewer(attachmentId) {
  const att = findAttachmentById(attachmentId);
  if (!att) return;
  viewingAttachment = att;

  const url = `/api/v1/attachments/${att.id}`;
  els.attachmentViewerTitle.textContent = att.filename;
  const uploadedAt = formatDateTimeInZone(att.createdAt, state.user);
  els.attachmentViewerMeta.textContent = `${att.mimeType} · ${formatBytes(att.sizeBytes)} · Uploaded ${uploadedAt} by ${att.uploadedByUsername} · SHA-256 ${att.sha256.slice(0, 12)}…`;
  els.attachmentOpenTabLink.href = url;
  els.attachmentDownloadLink.href = `${url}?download=1`;
  els.attachmentDeleteBtn.classList.toggle('hidden', !hasPerm('journal.void'));
  if (els.attachmentOcrPanel) {
    els.attachmentOcrPanel.classList.add('hidden');
    els.attachmentOcrPanel.innerHTML = '';
  }
  if (els.attachmentOcrBtn) {
    els.attachmentOcrBtn.disabled = false;
    els.attachmentOcrBtn.textContent = 'Scan with OCR';
  }

  if (att.mimeType === 'application/pdf') {
    els.attachmentViewerBody.innerHTML = `
      <iframe
        src="${url}"
        class="attachment-pdf-frame"
        title="${escapeHtml(att.filename)}"
      ></iframe>
    `;
  } else {
    els.attachmentViewerBody.innerHTML = `
      <img
        src="${url}"
        alt="${escapeHtml(att.filename)}"
        class="attachment-viewer-img"
      />
    `;
  }

  els.attachmentViewerDialog.showModal();
}

function isItemizedExpenseMode() {
  return currentTxMode === 'expense' && Boolean(els.txItemizeToggle?.checked);
}

function defaultExpenseAccountId() {
  const acc = state.accounts.find((a) => !a.isSystem && a.isActive !== false && a.type === 'expense');
  return acc ? String(acc.id) : '';
}

function renderReceiptItemsRows() {
  if (!els.receiptItemsTbody) return;
  const fallbackAccId = defaultExpenseAccountId();
  els.receiptItemsTbody.innerHTML = receiptItemsDraft
    .map((item, idx) => {
      const selectedAccId = item.accountId || fallbackAccId;
      if (!item.accountId && fallbackAccId) {
        receiptItemsDraft[idx].accountId = fallbackAccId;
      }
      return `
        <tr data-receipt-idx="${idx}">
          <td>
            <input
              type="text"
              class="memo-input"
              data-receipt-field="itemName"
              maxlength="150"
              value="${escapeHtml(item.itemName)}"
              placeholder="e.g. Milk, Lightbulbs"
              aria-label="Item ${idx + 1} name"
            />
          </td>
          <td>
            <select
              class="line-account-select"
              data-receipt-field="accountId"
              aria-label="Account for item ${idx + 1}"
              title="${escapeHtml(item.matchReason || 'Expense category account')}"
            >
              ${buildGroupedAccountOptions(['expense', 'asset'], selectedAccId)}
            </select>
          </td>
          <td>
            <input
              type="number"
              min="0.0001"
              step="any"
              class="qty-input"
              data-receipt-field="quantity"
              value="${escapeHtml(item.quantity)}"
              aria-label="Quantity for item ${idx + 1}"
            />
          </td>
          <td class="num">
            <input
              type="text"
              inputmode="decimal"
              class="amount-input"
              data-receipt-field="unitPrice"
              value="${escapeHtml(item.unitPrice)}"
              placeholder="0.00"
              aria-label="Unit price for item ${idx + 1}"
            />
          </td>
          <td class="num money" data-receipt-line-total="${idx}">—</td>
          <td class="num">
            <button
              type="button"
              class="btn-danger-sm"
              data-remove-receipt-item="${idx}"
              ${receiptItemsDraft.length <= 1 ? 'disabled' : ''}
              title="Remove item"
            >&times;</button>
          </td>
        </tr>
      `;
    })
    .join('');
  updateReceiptItemsTotals();
}

function updateReceiptItemsTotals() {
  let totalCents = 0;
  let hasError = false;
  const buckets = new Map(); // accountId -> cents

  receiptItemsDraft.forEach((item, idx) => {
    const qty = Number(item.quantity);
    const parsedPrice = parseInputToCents(item.unitPrice);
    const cell = els.receiptItemsTbody?.querySelector(`td[data-receipt-line-total="${idx}"]`);
    const priceInput = els.receiptItemsTbody?.querySelector(
      `tr[data-receipt-idx="${idx}"] input[data-receipt-field="unitPrice"]`
    );

    const hasInput = item.itemName.trim() || item.unitPrice.trim();
    const validQty = Number.isFinite(qty) && qty > 0;
    const validPrice = parsedPrice.valid;

    if (priceInput) priceInput.classList.toggle('invalid', !validPrice);

    if (!hasInput) {
      if (cell) cell.textContent = '—';
      return;
    }
    if (!validQty || !validPrice || parsedPrice.cents === 0) {
      hasError = true;
      if (cell) cell.textContent = !validPrice || !validQty ? 'Invalid' : '—';
      return;
    }

    const lineCents = Math.round(parsedPrice.cents * qty);
    totalCents += lineCents;
    if (cell) cell.textContent = formatCents(lineCents);

    const accId = Number(item.accountId);
    if (accId) {
      buckets.set(accId, (buckets.get(accId) || 0) + lineCents);
    }
  });

  if (els.receiptItemsTotal) {
    els.receiptItemsTotal.textContent = formatCents(totalCents);
  }

  if (!isItemizedExpenseMode()) return;

  if (hasError) {
    els.quickTxPreviewText.textContent = 'Fix highlighted item quantities or prices to preview';
    return;
  }
  if (totalCents <= 0 || buckets.size === 0) {
    els.quickTxPreviewText.textContent =
      'Add receipt items above to preview auto-grouped debits and single payment credit';
    return;
  }

  const crAcc = state.accounts.find((a) => String(a.id) === els.txCreditAccount.value);
  const crLabel = crAcc ? `${crAcc.code} ${crAcc.name}` : 'Paid From';

  const drBits = [];
  for (const [accId, cents] of buckets.entries()) {
    if (cents === 0) continue;
    const acc = state.accounts.find((a) => a.id === accId);
    const label = acc ? `${acc.code} ${acc.name}` : `Account #${accId}`;
    drBits.push(cents > 0 ? `DR ${label} ${formatCents(cents)}` : `CR ${label} ${formatCents(-cents)}`);
  }

  els.quickTxPreviewText.textContent = `${drBits.join(' + ')}  /  CR ${crLabel} ${formatCents(totalCents)}`;
}

function renderQuickTxForm() {
  if (currentTxMode === 'custom') return;
  const cfg = QUICK_MODE_CONFIG[currentTxMode];
  const isExpense = currentTxMode === 'expense';
  const itemized = isItemizedExpenseMode();

  els.txMerchantWrap?.classList.toggle('hidden', !isExpense);
  els.txReceiptNoWrap?.classList.toggle('hidden', !isExpense);
  els.txItemizeWrap?.classList.toggle('hidden', !isExpense);
  els.txOcrWrap?.classList.toggle('hidden', !isExpense);
  els.txAmountWrap?.classList.toggle('hidden', itemized);
  els.txDebitWrap?.classList.toggle('hidden', itemized);
  els.receiptItemsSection?.classList.toggle('hidden', !itemized);

  els.txDebitLabel.textContent = cfg.debitLabel;
  els.txCreditLabel.textContent = cfg.creditLabel;
  els.txDescription.placeholder = itemized
    ? 'e.g. Weekly grocery shop (optional if Merchant entered)'
    : cfg.placeholder;
  els.quickTxSubmit.textContent = itemized ? 'Record Itemized Expense' : cfg.submitText;

  const prevDebit = els.txDebitAccount.value;
  const prevCredit = els.txCreditAccount.value;

  els.txDebitAccount.innerHTML = buildGroupedAccountOptions(cfg.debitPreferred, prevDebit);
  els.txCreditAccount.innerHTML = buildGroupedAccountOptions(cfg.creditPreferred, prevCredit);

  // Show Cost Center / Tag selector only when the ledger has active departments/tags
  const activeDepts = (state.departments || []).filter((d) => d.isActive);
  if (els.txDepartmentWrap && els.txDepartment) {
    const prevDept = els.txDepartment.value;
    els.txDepartmentWrap.classList.toggle('hidden', activeDepts.length === 0);
    els.txDepartment.innerHTML = [
      '<option value="">None</option>',
      ...activeDepts.map(
        (d) =>
          `<option value="${d.id}">${escapeHtml(d.code ? `${d.code} · ${d.name}` : d.name)}</option>`
      ),
    ].join('');
    if (prevDept && activeDepts.some((d) => String(d.id) === String(prevDept))) {
      els.txDepartment.value = prevDept;
    }
  }

  // Pick sensible defaults if current selection doesn't match preferred types
  const debitAcc = state.accounts.find(
    (a) => String(a.id) === els.txDebitAccount.value && a.isActive !== false
  );
  if (!debitAcc || !cfg.debitPreferred.includes(debitAcc.type)) {
    const defDebit = state.accounts.find(
      (a) => !a.isSystem && a.isActive !== false && cfg.debitPreferred.includes(a.type)
    );
    if (defDebit) els.txDebitAccount.value = String(defDebit.id);
  }

  const creditAcc = state.accounts.find(
    (a) => String(a.id) === els.txCreditAccount.value && a.isActive !== false
  );
  if (
    !creditAcc ||
    !cfg.creditPreferred.includes(creditAcc.type) ||
    (!itemized && els.txCreditAccount.value === els.txDebitAccount.value)
  ) {
    const defCredit =
      state.accounts.find(
        (a) =>
          !a.isSystem &&
          a.isActive !== false &&
          cfg.creditPreferred.includes(a.type) &&
          (itemized || String(a.id) !== els.txDebitAccount.value)
      ) ||
      state.accounts.find(
        (a) => !a.isSystem && a.isActive !== false && String(a.id) !== els.txDebitAccount.value
      );
    if (defCredit) els.txCreditAccount.value = String(defCredit.id);
  }

  if (itemized) {
    els.txTaxRow?.classList.add('hidden');
    renderReceiptItemsRows();
  } else {
    renderQuickTxTaxControls();
    updateQuickTxPreview();
  }
}

function getSelectedQuickTaxCode() {
  if (!state.taxConfig?.settings?.isTaxRegistered) return null;
  if (currentTxMode !== 'expense' && currentTxMode !== 'income') return null;
  const id = Number(els.txTaxCode?.value || 0);
  if (!id) return null;
  return (state.taxConfig.codes || []).find((c) => Number(c.id) === id && c.isActive) || null;
}

function renderQuickTxTaxControls() {
  const taxCfg = state.taxConfig;
  const showTax =
    Boolean(taxCfg?.settings?.isTaxRegistered) &&
    (currentTxMode === 'expense' || currentTxMode === 'income') &&
    !isItemizedExpenseMode();
  els.txTaxRow?.classList.toggle('hidden', !showTax);
  if (!showTax || !els.txTaxCode) return;

  const side = currentTxMode === 'income' ? 'sales' : 'purchases';
  const eligible = (taxCfg.codes || []).filter(
    (c) => c.isActive && (c.appliesTo === 'both' || c.appliesTo === side)
  );
  if (els.txTaxCodeLabel) {
    els.txTaxCodeLabel.textContent = `${taxCfg.settings.taxLabel || 'Tax'} Code`;
  }
  const prevVal = els.txTaxCode.value;
  const defaultCode = eligible.find((c) =>
    side === 'sales' ? c.isDefaultSales : c.isDefaultPurchases
  );
  els.txTaxCode.innerHTML = [
    '<option value="">No Tax / Out of Scope</option>',
    ...eligible.map(
      (c) =>
        `<option value="${c.id}">${escapeHtml(c.code)} — ${escapeHtml(c.name)} (${Number(c.ratePercent).toFixed(2)}%)</option>`
    ),
  ].join('');
  if (prevVal && eligible.some((c) => String(c.id) === String(prevVal))) {
    els.txTaxCode.value = prevVal;
  } else if (defaultCode) {
    els.txTaxCode.value = String(defaultCode.id);
  }
  if (els.txPriceMode && !els.txPriceMode.dataset.userTouched) {
    els.txPriceMode.value = taxCfg.settings.defaultPriceMode || 'inclusive';
  }
}

function updateQuickTxPreview() {
  if (isItemizedExpenseMode()) {
    updateReceiptItemsTotals();
    return;
  }
  const parsed = parseInputToCents(els.txAmount.value);
  els.txAmount.classList.toggle('invalid', !parsed.valid || parsed.cents < 0);

  if (!parsed.valid || parsed.cents <= 0) {
    els.quickTxPreviewText.textContent = 'Enter a positive amount to preview debits and credits';
    return;
  }

  const drAcc = state.accounts.find((a) => String(a.id) === els.txDebitAccount.value);
  const crAcc = state.accounts.find((a) => String(a.id) === els.txCreditAccount.value);
  const drLabel = drAcc ? `${drAcc.code} ${drAcc.name}` : 'Debit Account';
  const crLabel = crAcc ? `${crAcc.code} ${crAcc.name}` : 'Credit Account';

  const taxCode = getSelectedQuickTaxCode();
  if (taxCode) {
    const priceMode = els.txPriceMode?.value || state.taxConfig?.settings?.defaultPriceMode || 'inclusive';
    const b = calculateClientTaxBreakdown(parsed.cents, taxCode.rateBps, priceMode);
    const taxLabel = state.taxConfig?.settings?.taxLabel || 'Tax';
    if (b.taxCents > 0 && (currentTxMode === 'income' || taxCode.isRecoverable)) {
      if (currentTxMode === 'expense') {
        els.quickTxPreviewText.textContent = `DR ${drLabel} ${formatCents(b.netCents)} + DR ${taxLabel} Paid ${formatCents(b.taxCents)}  /  CR ${crLabel} ${formatCents(b.grossCents)} (${taxCode.code})`;
      } else {
        els.quickTxPreviewText.textContent = `DR ${drLabel} ${formatCents(b.grossCents)}  /  CR ${crLabel} ${formatCents(b.netCents)} + CR ${taxLabel} Collected ${formatCents(b.taxCents)} (${taxCode.code})`;
      }
      return;
    }
    const amt = formatCents(b.grossCents);
    els.quickTxPreviewText.textContent = `DR ${drLabel} ${amt}  /  CR ${crLabel} ${amt} (${taxCode.code}, ${formatCents(b.taxCents)} ${taxLabel})`;
    return;
  }

  const amt = formatCents(parsed.cents);
  els.quickTxPreviewText.textContent = `DR ${drLabel} ${amt}  /  CR ${crLabel} ${amt}`;
}

function renderCustomLines() {
  const canOverride =
    hasPerm('books:control_account_override') ||
    ['admin', 'owner', 'approver'].includes(String(state.user?.role || '').toLowerCase());
  const hasAnyControl = (state.accounts || []).some((a) => a.isControlAccount && a.isActive !== false);
  if (els.customControlOverridePanel) {
    els.customControlOverridePanel.classList.toggle('hidden', !(canOverride && hasAnyControl));
  }
  const overrideEnabled = Boolean(canOverride && els.customControlOverrideToggle?.checked);
  if (els.customControlOverrideFields) {
    els.customControlOverrideFields.classList.toggle('hidden', !overrideEnabled);
  }

  els.customLinesTbody.innerHTML = customLines
    .map(
      (line, idx) => `
      <tr data-line-index="${idx}">
        <td>
          <select class="line-account-select" data-field="accountId" aria-label="Account for line ${idx + 1}">
            ${buildGroupedAccountOptions(null, line.accountId, { allowControlAccounts: overrideEnabled })}
          </select>
        </td>
        <td>
          <input
            type="text"
            class="line-memo-input"
            data-field="memo"
            value="${escapeHtml(line.memo)}"
            placeholder="Optional note"
          />
        </td>
        <td class="num">
          <input
            type="text"
            inputmode="decimal"
            class="line-amount-input"
            data-field="debit"
            value="${escapeHtml(line.debit)}"
            placeholder="0.00"
            aria-label="Debit for line ${idx + 1}"
          />
        </td>
        <td class="num">
          <input
            type="text"
            inputmode="decimal"
            class="line-amount-input"
            data-field="credit"
            value="${escapeHtml(line.credit)}"
            placeholder="0.00"
            aria-label="Credit for line ${idx + 1}"
          />
        </td>
        <td class="num">
          <button
            type="button"
            class="btn-danger-sm"
            data-remove-line="${idx}"
            ${customLines.length <= 2 ? 'disabled' : ''}
          >&times;</button>
        </td>
      </tr>
    `
    )
    .join('');

  updateCustomTotals();
}

function updateCustomTotals() {
  let totalDebit = 0;
  let totalCredit = 0;
  let allValid = true;

  customLines.forEach((line, idx) => {
    const dr = parseInputToCents(line.debit);
    const cr = parseInputToCents(line.credit);
    const row = els.customLinesTbody.querySelector(`tr[data-line-index="${idx}"]`);
    const drInput = row?.querySelector('input[data-field="debit"]');
    const crInput = row?.querySelector('input[data-field="credit"]');

    const drInvalid = !dr.valid || dr.cents < 0 || (dr.cents > 0 && cr.cents > 0);
    const crInvalid = !cr.valid || cr.cents < 0 || (dr.cents > 0 && cr.cents > 0);

    if (drInput) drInput.classList.toggle('invalid', drInvalid);
    if (crInput) crInput.classList.toggle('invalid', crInvalid);

    if (drInvalid || crInvalid) {
      allValid = false;
    } else {
      totalDebit += dr.cents;
      totalCredit += cr.cents;
    }
  });

  els.customTotalDebit.textContent = formatCents(totalDebit);
  els.customTotalCredit.textContent = formatCents(totalCredit);

  if (!allValid) {
    els.customBalanceBadge.innerHTML = '<span class="status-err">Invalid line</span>';
  } else if (totalDebit === 0 && totalCredit === 0) {
    els.customBalanceBadge.innerHTML = '<span class="muted">Enter amounts</span>';
  } else if (totalDebit === totalCredit) {
    els.customBalanceBadge.innerHTML = '<span class="status-ok">Balanced</span>';
  } else {
    const diff = Math.abs(totalDebit - totalCredit);
    const side = totalDebit > totalCredit ? 'CR' : 'DR';
    els.customBalanceBadge.innerHTML = `<span class="status-err">Off by ${formatCents(diff)} ${side}</span>`;
  }
}

function setTxMode(mode) {
  if (mode === 'adjusting' || mode === 'recurring') return;
  currentTxMode = mode;
  document.getElementById('adjusting-dialog')?.classList.add('hidden');
  document.getElementById('recurring-dialog')?.classList.add('hidden');
  for (const btn of els.txModeBtns) {
    btn.classList.toggle('active', btn.dataset.txMode === mode);
  }
  const isCustom = mode === 'custom';
  els.quickTxForm.classList.toggle('hidden', isCustom);
  els.customTxForm.classList.toggle('hidden', !isCustom);
  if (isCustom) {
    renderCustomLines();
  } else {
    renderQuickTxForm();
  }
}

function renderEntryCard(entry) {
  const lineRows = entry.lines
    .map(
      (line) => `
      <tr>
        <td class="code">${escapeHtml(line.accountCode)}</td>
        <td>
          ${escapeHtml(line.accountName)}
          ${line.departmentName ? `<span class="badge-dept">${escapeHtml(line.departmentCode ? `${line.departmentCode} · ${line.departmentName}` : line.departmentName)}</span>` : ''}
          ${line.memo ? `<span class="muted"> — ${escapeHtml(line.memo)}</span>` : ''}
        </td>
        <td class="num money">${line.debitCents ? formatCents(line.debitCents) : ''}</td>
        <td class="num money">${line.creditCents ? formatCents(line.creditCents) : ''}</td>
      </tr>
    `
    )
    .join('');

  const voidControl =
    (entry.entryType === 'standard' || entry.entryType === 'adjusting') &&
    !entry.isVoided &&
    hasPerm('journal.void')
      ? `<button type="button" class="btn-danger-sm" data-void-entry="${entry.id}">Void</button>`
      : '';

  const entryBadgeClass =
    entry.entryType === 'opening' || entry.entryType === 'closing' || entry.entryType === 'adjusting'
      ? 'equity'
      : entry.entryType === 'reversal'
        ? 'liability'
        : 'asset';
  const autoRevBadge = entry.autoReverse
    ? entry.autoReversedByEntryId
      ? `<span class="badge badge-system">Auto-reversed #${entry.autoReversedByEntryId}</span>`
      : `<span class="badge badge-contra">Auto-reverses ${escapeHtml(formatDateInZone(entry.reverseDate, state.user))}</span>`
    : '';
  const voidedBadge = entry.isVoided
    ? '<span class="badge badge-expense">Voided</span>'
    : autoRevBadge;

  let voidNoteHtml = '';
  if (entry.isVoided) {
    const reasonText = entry.voidReason ? ` — Reason: ${escapeHtml(entry.voidReason)}` : '';
    voidNoteHtml = `
      <div class="journal-entry-void-note">
        Voided by reversing entry <strong>#${entry.voidedByEntryId}</strong>${reasonText}
      </div>
    `;
  } else if (entry.entryType === 'reversal' && entry.reversesEntryId) {
    const reasonText = entry.voidReason ? ` — Reason: ${escapeHtml(entry.voidReason)}` : '';
    voidNoteHtml = `
      <div class="journal-entry-void-note">
        Reversing entry for <strong>#${entry.reversesEntryId}</strong>${reasonText}
      </div>
    `;
  }

  const cardClasses = ['journal-entry'];
  if (entry.isVoided) cardClasses.push('journal-entry-voided');
  if (entry.entryType === 'reversal') cardClasses.push('journal-entry-reversal');
  if (entry.entryType === 'closing') cardClasses.push('journal-entry-closing');

  const tz = userTimezone();
  const formattedEntryDate = formatDateInZone(entry.entryDate, state.user);
  const formattedPostedAt = formatDateTimeInZone(entry.createdAt, state.user);
  const author = entry.createdBy;
  const authorLabel = author
    ? author.displayName && author.displayName !== author.username
      ? `${author.displayName} (${author.username})`
      : author.username
    : 'system';
  const recordedTz = entry.createdByTimezone || 'UTC';
  const recordedTzName = entry.createdByTzName ? ` · ${entry.createdByTzName}` : '';
  const recordedLocal = entry.createdAtLocal || entry.createdAt;
  const immutablePostedAt = recordedLocal.replace('T', ' ');
  const stampTooltip = `Recorded author local: ${immutablePostedAt} (${recordedTz}${recordedTzName})\nUTC: ${entry.createdAt}\nYour current TZ: ${formattedPostedAt} (${tz})`;
  const originSuffix = ` (${recordedTz}${recordedTzName})`;

  const merchantBits = [];
  if (entry.merchant) merchantBits.push(entry.merchant);
  if (entry.receiptNumber) merchantBits.push(`Receipt #${entry.receiptNumber}`);
  const merchantBadgeHtml = merchantBits.length
    ? `<span class="badge badge-system">${escapeHtml(merchantBits.join(' · '))}</span>`
    : '';

  let receiptDetailsHtml = '';
  if (Array.isArray(entry.receiptItems) && entry.receiptItems.length > 0) {
    const receiptTotalCents = entry.receiptItems.reduce((s, it) => s + it.lineTotalCents, 0);
    const itemRows = entry.receiptItems
      .map(
        (it) => `
        <tr>
          <td>
            <strong>${escapeHtml(it.itemName)}</strong>
            ${it.notes ? `<span class="muted"> — ${escapeHtml(it.notes)}</span>` : ''}
          </td>
          <td>
            <span class="code">${escapeHtml(it.accountCode)}</span> ${escapeHtml(it.accountName)}
          </td>
          <td class="num code">${escapeHtml(String(it.quantity))}</td>
          <td class="num money">${formatCents(it.unitPriceCents)}</td>
          <td class="num money"><strong>${formatCents(it.lineTotalCents)}</strong></td>
        </tr>
      `
      )
      .join('');
    receiptDetailsHtml = `
      <details class="receipt-details">
        <summary>
          Receipt Breakdown (${entry.receiptItems.length} item${entry.receiptItems.length === 1 ? '' : 's'} · ${formatCents(receiptTotalCents)})
        </summary>
        <div class="receipt-details-body">
          <div class="table-wrap" style="border: none; border-radius: 0;">
            <table class="ledger-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Account</th>
                  <th class="num">Qty</th>
                  <th class="num">Unit Price</th>
                  <th class="num">Total</th>
                </tr>
              </thead>
              <tbody>${itemRows}</tbody>
            </table>
          </div>
        </div>
      </details>
    `;
  }

  const attachControl = hasPerm('journal.create')
    ? `<button type="button" class="btn btn-ghost btn-sm" data-attach-entry="${entry.id}">+ Attach</button>`
    : '';
  const attachmentsBarHtml =
    Array.isArray(entry.attachments) && entry.attachments.length > 0
      ? `
        <div class="entry-attachments-bar">
          <span class="entry-attachments-label">Attachments (${entry.attachments.length}):</span>
          <div class="attachment-chips">
            ${entry.attachments.map(renderAttachmentChipHtml).join('')}
          </div>
        </div>
      `
      : '';

  return `
    <article class="${cardClasses.join(' ')}">
      <div class="journal-entry-head">
        <div>
          <span class="code">#${entry.id}</span>
          &nbsp;&middot;&nbsp;
          <span class="code" title="UTC: ${escapeHtml(entry.entryDate)}">${escapeHtml(formattedEntryDate)}</span>
          &nbsp;&middot;&nbsp;
          <span class="journal-entry-title">${escapeHtml(entry.description)}</span>
          ${merchantBadgeHtml}
          <span class="entry-posted-at" title="${escapeHtml(stampTooltip)}">
            &nbsp;&middot;&nbsp;Posted ${escapeHtml(immutablePostedAt)} by <strong>${escapeHtml(authorLabel)}</strong>${escapeHtml(originSuffix)}
          </span>
        </div>
        <div class="journal-entry-meta">
          ${voidedBadge}
          <span class="badge badge-${entryBadgeClass}">
            ${escapeHtml(entry.entryType)}
          </span>
          ${attachControl}
          ${voidControl}
        </div>
      </div>
      ${voidNoteHtml}
      <div class="table-wrap" style="border: none; border-radius: 0;">
        <table class="ledger-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Account</th>
              <th class="num">Debit</th>
              <th class="num">Credit</th>
            </tr>
          </thead>
          <tbody>${lineRows}</tbody>
          <tfoot>
            <tr class="total-row">
              <td colspan="2">Entry Totals</td>
              <td class="num money">${formatCents(entry.totalDebitCents)}</td>
              <td class="num money">${formatCents(entry.totalCreditCents)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      ${receiptDetailsHtml}
      ${attachmentsBarHtml}
    </article>
  `;
}

function renderRecentTransactions() {
  const recent = state.journalEntries
    .filter((e) => e.entryType === 'standard' || e.entryType === 'reversal')
    .slice(0, 5);
  if (!recent.length) {
    els.recentTxList.innerHTML = `
      <div class="empty-state">
        No transactions recorded yet. Use the form above to log your first expense, income, or transfer.
      </div>
    `;
    return;
  }
  els.recentTxList.innerHTML = recent.map(renderEntryCard).join('');
}

/* ---------------- Opening Balances Tab ---------------- */

function computeLineSide(account, cents) {
  if (!cents) return { debitCents: 0, creditCents: 0 };
  const debitNormal = account.normalSide === 'debit';
  return {
    debitCents: debitNormal ? (cents > 0 ? cents : 0) : cents < 0 ? -cents : 0,
    creditCents: debitNormal ? (cents < 0 ? -cents : 0) : cents > 0 ? cents : 0,
  };
}

function updateOpeningPreview() {
  let totalDebit = 0;
  let totalCredit = 0;

  for (const account of state.accounts) {
    if (account.isSystem) continue;
    const raw = draftOpeningAmounts.get(account.id) ?? '';
    const parsed = parseInputToCents(raw);

    const inputEl = els.openingTbody.querySelector(`input[data-account-id="${account.id}"]`);
    const previewCell = els.openingTbody.querySelector(
      `td[data-preview-id="${account.id}"]`
    );

    if (inputEl) {
      inputEl.classList.toggle('invalid', !parsed.valid);
    }

    if (!parsed.valid) {
      if (previewCell) previewCell.textContent = 'Invalid';
      continue;
    }

    const { debitCents, creditCents } = computeLineSide(account, parsed.cents);
    totalDebit += debitCents;
    totalCredit += creditCents;

    if (previewCell) {
      if (debitCents > 0) {
        previewCell.textContent = `DR ${formatCents(debitCents)}`;
      } else if (creditCents > 0) {
        previewCell.textContent = `CR ${formatCents(creditCents)}`;
      } else {
        previewCell.textContent = '—';
      }
    }
  }

  els.previewEntered.textContent = `${formatCents(totalDebit)} DR  |  ${formatCents(totalCredit)} CR`;

  const diff = totalDebit - totalCredit;
  if (diff > 0) {
    els.previewOffset.textContent = `CR ${formatCents(diff)}`;
  } else if (diff < 0) {
    els.previewOffset.textContent = `DR ${formatCents(-diff)}`;
  } else {
    els.previewOffset.textContent = 'No offset needed ($0.00)';
  }

  const balancedTotal = Math.max(totalDebit, totalCredit);
  els.previewTotal.textContent = `${formatCents(balancedTotal)} DR = ${formatCents(balancedTotal)} CR`;
}

function renderOpeningForm() {
  const showAll = els.toggleAllTypes.checked;
  const visibleGroups = GROUP_ORDER.filter((type) => showAll || BALANCE_SHEET_TYPES.has(type));
  const rows = [];

  for (const type of visibleGroups) {
    const accounts = state.accounts.filter(
      (a) =>
        a.type === type &&
        !a.isSystem &&
        (a.isActive !== false || draftOpeningAmounts.has(a.id))
    );
    if (accounts.length === 0) continue;

    rows.push(`<tr class="group-row"><td colspan="6">${GROUP_LABELS[type]}</td></tr>`);

    for (const acc of accounts) {
      const val = draftOpeningAmounts.get(acc.id) ?? '';
      rows.push(`
        <tr>
          <td class="code">${escapeHtml(acc.code)}</td>
          <td>${escapeHtml(acc.name)}</td>
          <td><span class="badge badge-${acc.type}">${acc.type}</span></td>
          <td class="muted">${acc.normalSide === 'debit' ? 'Debit (DR)' : 'Credit (CR)'}</td>
          <td class="num">
            <input
              type="text"
              inputmode="decimal"
              class="amount-input"
              data-account-id="${acc.id}"
              value="${escapeHtml(val)}"
              placeholder="0.00"
              aria-label="Opening balance for ${escapeHtml(acc.name)}"
            />
          </td>
          <td class="num money muted" data-preview-id="${acc.id}">—</td>
        </tr>
      `);
    }
  }

  els.openingTbody.innerHTML = rows.join('');
  updateOpeningPreview();
}

/* ---------------- Chart of Accounts & Journal Ledger ---------------- */

function closeOpeningBalancesInline() {
  els.openingDialog?.classList.add('hidden');
  document.getElementById('accounts-view-coa-btn')?.classList.add('active');
  document.getElementById('open-opening-btn')?.classList.remove('active');
  const accountsPanel = document.getElementById('panel-accounts');
  for (const card of accountsPanel?.querySelectorAll(':scope > .card') || []) {
    if (card.id !== 'opening-dialog' && card.id !== 'reconcile-dialog') {
      card.classList.remove('hidden');
    }
  }
}

document.getElementById('accounts-view-coa-btn')?.addEventListener('click', closeOpeningBalancesInline);

function openOpeningBalancesDialog() {
  if (!hasPerm('opening_balances.manage')) {
    showToast('Permission "opening_balances.manage" is required to set opening balances.', 'err');
    return;
  }
  syncDraftsFromServer();
  renderOpeningForm();
  document.getElementById('accounts-view-coa-btn')?.classList.remove('active');
  document.getElementById('open-opening-btn')?.classList.add('active');
  const accountsPanel = document.getElementById('panel-accounts');
  for (const card of accountsPanel?.querySelectorAll(':scope > .card') || []) {
    card.classList.toggle('hidden', card.id !== 'opening-dialog');
  }
}

function renderDepartments() {
  if (!els.departmentsCard || !els.departmentsList) return;
  const canManage = hasPerm('accounts.manage');
  if (els.departmentForm) {
    els.departmentForm.classList.toggle('hidden', !canManage);
  }
  const list = state.departments || [];
  if (!list.length) {
    els.departmentsList.innerHTML = `
      <div class="muted" style="font-size: 13px;">
        No cost centers or tags created yet. Add one above if you want to tag transactions across accounts (e.g., Household, Work, Store #1).
      </div>
    `;
    return;
  }

  els.departmentsList.innerHTML = list
    .map((d) => {
      const codeBit = d.code ? `<span class="code">${escapeHtml(d.code)}</span> ` : '';
      const statusTag = d.isActive
        ? ''
        : '<span class="badge badge-archived">Archived</span>';
      const usageNote = `<span class="muted" style="font-size: 12px;">${d.usageCount} line${d.usageCount === 1 ? '' : 's'}</span>`;
      const descNote = d.description
        ? `<span class="muted" style="font-size: 12px;"> · ${escapeHtml(d.description)}</span>`
        : '';
      const toggleBtn = canManage
        ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-dept-active="${d.id}" data-next-active="${d.isActive ? '0' : '1'}">${d.isActive ? 'Archive' : 'Restore'}</button>`
        : '';
      const delBtn =
        canManage && d.usageCount === 0
          ? `<button type="button" class="btn-danger-sm" data-delete-dept="${d.id}">Delete</button>`
          : '';
      return `
        <div class="department-row ${d.isActive ? '' : 'is-archived'}">
          <div>
            ${codeBit}<strong>${escapeHtml(d.name)}</strong> ${statusTag}
            ${descNote}
          </div>
          <div class="row-actions">
            ${usageNote}
            ${toggleBtn}
            ${delBtn}
          </div>
        </div>
      `;
    })
    .join('');
}

const COA_TYPE_ORDER = [
  { key: 'asset', label: 'Assets' },
  { key: 'liability', label: 'Liabilities' },
  { key: 'equity', label: 'Equity' },
  { key: 'income', label: 'Income' },
  { key: 'expense', label: 'Expenses' },
];

const coaUiState = {
  activeType: 'all',
  search: '',
  hideZero: false,
  collapsedTypes: new Set(),
  collapsedParents: new Set(),
};

function renderAccountsTable() {
  if (els.openOpeningBtn) {
    els.openOpeningBtn.textContent = state.openingBalances.entry
      ? 'Edit Opening Balances'
      : 'Set Opening Balances';
  }
  if (els.accParent && els.accType) {
    populateParentAccountSelect(els.accParent, els.accType.value, new Set(), els.accParent.value);
  }
  if (els.accSubtype && els.accType) {
    const prevSubtype = els.accSubtype.value;
    populateSubtypeSelect(els.accSubtype, els.accType.value, prevSubtype);
  }
  if (els.accNoncashWrap && els.accType) {
    els.accNoncashWrap.classList.toggle('hidden', els.accType.value !== 'expense');
  }

  const canManageAccounts = hasPerm('accounts.manage');
  const showArchived = Boolean(els.accountsShowArchived?.checked);
  const baseAccounts = state.accounts.filter(
    (acc) => showArchived || acc.isActive !== false
  );

  const accountById = new Map(baseAccounts.map((a) => [Number(a.id), a]));
  const query = coaUiState.search.trim().toLowerCase();
  const matchesSearch = (acc) => {
    if (!query) return true;
    const hay = `${acc.code || ''} ${acc.name || ''} ${acc.fullPath || ''} ${acc.subtypeLabel || ''} ${acc.type || ''}`.toLowerCase();
    return hay.includes(query);
  };
  const matchesZeroFilter = (acc) => {
    if (!coaUiState.hideZero) return true;
    const bal = acc.hasChildren ? Number(acc.rollupBalanceCents || 0) : Number(acc.balanceCents || 0);
    return bal !== 0;
  };

  // Apply search & hide-zero before computing per-classification counts
  const filteredAcrossTypes = baseAccounts.filter((acc) => matchesSearch(acc) && matchesZeroFilter(acc));

  // Update classification pill labels with live counts
  const pillContainer = document.getElementById('coa-type-filters');
  if (pillContainer) {
    const counts = { all: filteredAcrossTypes.length, asset: 0, liability: 0, equity: 0, income: 0, expense: 0 };
    for (const acc of filteredAcrossTypes) {
      if (counts[acc.type] !== undefined) counts[acc.type] += 1;
    }
    const labelMap = { all: 'All', asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', expense: 'Expenses' };
    for (const btn of pillContainer.querySelectorAll('button[data-coa-type]')) {
      const t = btn.dataset.coaType;
      btn.classList.toggle('active', t === coaUiState.activeType);
      btn.innerHTML = `${labelMap[t] || t} <span class="coa-pill-count">(${counts[t] ?? 0})</span>`;
    }
  }

  const visibleAccounts =
    coaUiState.activeType === 'all'
      ? filteredAcrossTypes
      : filteredAcrossTypes.filter((acc) => acc.type === coaUiState.activeType);

  const isAncestorCollapsed = (acc) => {
    if (query) return false;
    let pid = acc.parentAccountId ? Number(acc.parentAccountId) : null;
    while (pid) {
      if (coaUiState.collapsedParents.has(pid)) return true;
      const p = accountById.get(pid);
      pid = p?.parentAccountId ? Number(p.parentAccountId) : null;
    }
    return false;
  };

  const renderAccountRow = (acc) => {
    const hasActivity = acc.debitCents > 0 || acc.creditCents > 0;
    const hasChildren = Boolean(acc.hasChildren);
    const isParentCollapsed = hasChildren && !query && coaUiState.collapsedParents.has(Number(acc.id));
    const depth = Number(acc.depth || 0);
    const isArchived = acc.isActive === false;
    const systemTag = acc.isSystem ? '<span class="badge badge-system">System</span>' : '';
    const subCountTag = hasChildren
      ? `<span class="badge badge-system">${acc.childCount} sub</span>`
      : '';
    const contraTag = acc.isContra
      ? `<span class="badge badge-contra" title="Contra account (${acc.normalSide.toUpperCase()} normal balance)">Contra (${acc.normalSide === 'debit' ? 'DR' : 'CR'})</span>`
      : '';
    const nonCashTag = acc.isNonCash
      ? '<span class="badge badge-system" title="Non-cash expense added back on Cash Flow Statement">Non-cash</span>'
      : '';
    const archivedTag = isArchived
      ? '<span class="badge badge-archived">Archived</span>'
      : '';
    const branchHtml =
      depth > 0
        ? `<span class="acc-tree-branch" style="margin-left: ${(depth - 1) * 18}px;">└─</span>`
        : '';
    const parentToggleHtml = hasChildren
      ? `<button type="button" class="coa-parent-toggle" data-coa-toggle-parent="${acc.id}" aria-expanded="${!isParentCollapsed}" title="${isParentCollapsed ? 'Expand sub-accounts' : 'Collapse sub-accounts'}">${isParentCollapsed ? '&#9656;' : '&#9662;'}</button>`
      : '';

    const displayDebit = hasChildren ? acc.rollupDebitCents : acc.debitCents;
    const displayCredit = hasChildren ? acc.rollupCreditCents : acc.creditCents;
    const displayBalance = hasChildren ? acc.rollupBalanceCents : acc.balanceCents;
    const subtotalNote = hasChildren
      ? `<span class="acc-subtotal-tag">rolled-up${acc.balanceCents !== 0 ? ` · direct ${formatCents(acc.balanceCents)}` : ''}</span>`
      : '';

    const canReconcile =
      !acc.isSystem &&
      !isArchived &&
      (acc.subtype === 'cash_bank' || acc.type === 'liability') &&
      hasPerm('journal.create');
    const reconcileBtn = canReconcile
      ? `<button type="button" class="btn btn-ghost btn-sm" data-reconcile-account="${acc.id}">Reconcile</button>`
      : '';

    const editBtn =
      acc.isSystem || !canManageAccounts
        ? ''
        : `<button type="button" class="btn btn-ghost btn-sm" data-edit-account="${acc.id}">Edit</button>`;

    const archiveBtn =
      acc.isSystem || !canManageAccounts
        ? ''
        : `<button type="button" class="btn btn-ghost btn-sm" data-toggle-account-active="${acc.id}" data-next-active="${isArchived ? '1' : '0'}">${isArchived ? 'Restore' : 'Archive'}</button>`;

    const deleteDisabledReason = hasChildren
      ? 'Move or delete sub-accounts before deleting this parent account'
      : hasActivity
        ? 'Used in journal entries — use Archive instead'
        : '';
    const deleteBtn =
      acc.isSystem || !canManageAccounts
        ? ''
        : `<button
             type="button"
             class="btn-danger-sm"
             data-delete-account="${acc.id}"
             ${deleteDisabledReason ? `disabled title="${escapeHtml(deleteDisabledReason)}"` : ''}
           >Delete</button>`;

    const rowClasses = [];
    if (hasChildren) rowClasses.push('acc-parent-row');
    if (isArchived) rowClasses.push('acc-archived-row');
    if (
      tutorialUI?.getHighlightedAccountIds().has(acc.id) ||
      embeddedHighlightedAccountIds.has(acc.id)
    ) {
      rowClasses.push('tutorial-highlight');
    }

    return `
      <tr class="${rowClasses.join(' ')}">
        <td class="code">${escapeHtml(acc.code)}</td>
        <td>
          <div class="acc-tree-cell">
            ${branchHtml}${parentToggleHtml}
            <button
              type="button"
              class="account-link-btn"
              data-view-account-ledger="${acc.id}"
              title="View full ledger register for ${escapeHtml(acc.code)} ${escapeHtml(acc.fullPath || acc.name)}"
            >${escapeHtml(acc.name)}</button>
            ${systemTag}${acc.isControlAccount ? `<span class="badge" style="background: rgba(139,92,246,0.16); color: #a78bfa; border: 1px solid rgba(139,92,246,0.35); font-size: 0.72rem;" title="Control Account managed by ${escapeHtml(acc.ownerModuleLabel || acc.ownerModuleKey || 'Subledger')}">Control · ${escapeHtml(acc.ownerModuleLabel || acc.ownerModuleKey || 'Subledger')}</span>` : ''}${subCountTag}${contraTag}${nonCashTag}${archivedTag}
          </div>
        </td>
        <td>
          <span class="badge badge-${acc.type}">${acc.type}</span>
          ${acc.subtypeLabel ? `<span class="acc-subtype-sub">${escapeHtml(acc.subtypeLabel)}</span>` : ''}
        </td>
        <td class="num money">${displayDebit ? formatCents(displayDebit) : '—'}</td>
        <td class="num money">${displayCredit ? formatCents(displayCredit) : '—'}</td>
        <td class="num money">
          <strong>${formatCents(displayBalance)}</strong>
          ${subtotalNote}
        </td>
        <td class="num">
          <div class="row-actions" style="justify-content: flex-end;">
            <button type="button" class="btn btn-ghost btn-sm" data-view-account-ledger="${acc.id}">
              Ledger
            </button>
            ${reconcileBtn}
            ${editBtn}
            ${archiveBtn}
            ${deleteBtn}
          </div>
        </td>
      </tr>
    `;
  };

  const htmlRows = [];
  if (visibleAccounts.length === 0) {
    htmlRows.push(
      '<tr><td colspan="7" class="empty-state">No accounts match the current filter. Try clearing the search or unchecking "Hide $0.00".</td></tr>'
    );
  } else if (coaUiState.activeType === 'all' && !query) {
    for (const grp of COA_TYPE_ORDER) {
      const grpAccounts = visibleAccounts.filter((a) => a.type === grp.key);
      if (!grpAccounts.length) continue;
      const isCollapsed = coaUiState.collapsedTypes.has(grp.key);
      // Sum top-level accounts in this classification for the group total
      const topLevelSum = grpAccounts
        .filter((a) => !a.parentAccountId || !grpAccounts.some((p) => Number(p.id) === Number(a.parentAccountId)))
        .reduce((sum, a) => sum + Number(a.hasChildren ? a.rollupBalanceCents : a.balanceCents || 0), 0);
      htmlRows.push(`
        <tr class="coa-group-row" data-coa-toggle-type="${grp.key}">
          <td colspan="5">
            <button type="button" class="coa-group-btn" data-coa-toggle-type="${grp.key}" aria-expanded="${!isCollapsed}">
              <span>${isCollapsed ? '&#9656;' : '&#9662;'}</span>
              <span class="badge badge-${grp.key}">${grp.label}</span>
              <span class="muted" style="font-size: 12.5px;">${grpAccounts.length} account${grpAccounts.length === 1 ? '' : 's'}</span>
            </button>
          </td>
          <td class="num money"><strong>${formatCents(topLevelSum)}</strong></td>
          <td class="num muted" style="font-size: 12px;">${isCollapsed ? 'Click to expand' : ''}</td>
        </tr>
      `);
      if (!isCollapsed) {
        for (const acc of grpAccounts) {
          if (isAncestorCollapsed(acc)) continue;
          htmlRows.push(renderAccountRow(acc));
        }
      }
    }
  } else {
    for (const acc of visibleAccounts) {
      if (isAncestorCollapsed(acc)) continue;
      htmlRows.push(renderAccountRow(acc));
    }
  }

  els.accountsTbody.innerHTML = htmlRows.join('');

  const subtitleEl = document.getElementById('coa-summary-subtitle');
  if (subtitleEl) {
    const isFiltered = coaUiState.activeType !== 'all' || Boolean(query) || coaUiState.hideZero;
    subtitleEl.textContent = isFiltered
      ? `Showing ${visibleAccounts.length} of ${baseAccounts.length} accounts.`
      : `Live balances computed directly from posted journal lines (${baseAccounts.length} accounts).`;
  }

  const toggleAllBtn = document.getElementById('coa-toggle-groups-btn');
  if (toggleAllBtn) {
    const anyCollapsed = coaUiState.collapsedTypes.size > 0 || coaUiState.collapsedParents.size > 0;
    toggleAllBtn.textContent = anyCollapsed ? 'Expand All' : 'Collapse All';
  }

  if (state.totals) {
    els.tbTotalDebit.textContent = formatCents(state.totals.totalDebitCents);
    els.tbTotalCredit.textContent = formatCents(state.totals.totalCreditCents);
    els.tbStatus.textContent = state.totals.isTrialBalanceBalanced ? 'Balanced' : 'Unbalanced';
  }

  renderDepartments();
}

function populateJournalAccountFilter() {
  if (!els.journalFilterAccount) return;
  const prev = els.journalFilterAccount.value;
  const opts = ['<option value="">All Accounts</option>'];
  for (const type of GROUP_ORDER) {
    const groupAccs = state.accounts.filter((a) => a.type === type);
    if (!groupAccs.length) continue;
    const inner = groupAccs
      .map(
        (acc) =>
          `<option value="${acc.id}">${escapeHtml(formatAccountOptionLabel(acc))}</option>`
      )
      .join('');
    opts.push(`<optgroup label="${GROUP_LABELS[type]}">${inner}</optgroup>`);
  }
  els.journalFilterAccount.innerHTML = opts.join('');
  if (prev && state.accounts.some((a) => String(a.id) === String(prev))) {
    els.journalFilterAccount.value = prev;
  } else {
    els.journalFilterAccount.value = '';
  }
}

function populateJournalDepartmentFilter() {
  if (!els.journalFilterDepartment || !els.journalFilterDepartmentWrap) return;
  const depts = state.departments || [];
  els.journalFilterDepartmentWrap.classList.toggle('hidden', depts.length === 0);
  const prev = els.journalFilterDepartment.value;
  els.journalFilterDepartment.innerHTML = [
    '<option value="">All Tags</option>',
    ...depts.map(
      (d) =>
        `<option value="${d.id}">${escapeHtml(d.code ? `${d.code} · ${d.name}` : d.name)}${d.isActive ? '' : ' (Archived)'}</option>`
    ),
  ].join('');
  if (prev && depts.some((d) => String(d.id) === String(prev))) {
    els.journalFilterDepartment.value = prev;
  } else {
    els.journalFilterDepartment.value = '';
  }
}

function renderJournalLedger() {
  populateJournalAccountFilter();
  populateJournalDepartmentFilter();

  const totalCount = state.journalEntries.length;
  if (!totalCount) {
    if (els.journalFilterCount) els.journalFilterCount.textContent = '0 entries';
    els.journalList.innerHTML = `
      <div class="empty-state">
        No journal entries posted yet. Record a transaction or save your Opening Balances to get started.
      </div>
    `;
    return;
  }

  const accFilter = els.journalFilterAccount?.value || '';
  const deptFilter = els.journalFilterDepartment?.value || '';
  const typeFilter = els.journalFilterType?.value || '';
  const fromDate = els.journalFilterFrom?.value || '';
  const toDate = els.journalFilterTo?.value || '';
  const search = (els.journalFilterSearch?.value || '').trim().toLowerCase();
  const hideVoided = Boolean(els.journalFilterHideVoided?.checked);
  const tz = userTimezone();

  let matchAccountIds = null;
  if (accFilter) {
    const targetId = Number(accFilter);
    const targetAcc = state.accounts.find((a) => a.id === targetId);
    matchAccountIds = new Set([targetId, ...(targetAcc?.descendantIds || [])]);
  }

  const filtered = state.journalEntries.filter((entry) => {
    if (matchAccountIds) {
      if (!entry.lines.some((l) => matchAccountIds.has(l.accountId))) return false;
    }
    if (deptFilter) {
      if (!entry.lines.some((l) => String(l.departmentId) === String(deptFilter))) return false;
    }
    if (typeFilter && entry.entryType !== typeFilter) return false;
    if (hideVoided && entry.isVoided) return false;

    const entryLocalDate = utcIsoToLocalDateInput(entry.entryDate, tz);
    if (fromDate && entryLocalDate < fromDate) return false;
    if (toDate && entryLocalDate > toDate) return false;

    if (search) {
      const haystack = [
        `#${entry.id}`,
        entry.description,
        entry.merchant || '',
        entry.receiptNumber || '',
        entry.voidReason || '',
        entry.createdBy?.username || '',
        entry.createdBy?.displayName || '',
        ...entry.lines.flatMap((l) => [
          l.accountCode,
          l.accountName,
          l.memo || '',
          l.departmentCode || '',
          l.departmentName || '',
        ]),
        ...(entry.receiptItems || []).flatMap((it) => [it.itemName, it.notes || '']),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }

    return true;
  });

  if (els.journalFilterCount) {
    els.journalFilterCount.textContent =
      filtered.length === totalCount
        ? `${totalCount} entr${totalCount === 1 ? 'y' : 'ies'}`
        : `Showing ${filtered.length} of ${totalCount} entries`;
  }

  if (!filtered.length) {
    els.journalList.innerHTML = `
      <div class="empty-state">
        No journal entries match the current filters. Try clearing or adjusting your filter criteria.
      </div>
    `;
    return;
  }

  els.journalList.innerHTML = filtered.map(renderEntryCard).join('');
}

/* ---------------- Account Ledger (General Ledger Register) ---------------- */

function renderAccountLedgerTable() {
  const data = activeAccountLedgerData;
  if (!data) return;

  const acc = data.account;
  els.accountLedgerTitle.textContent = `${acc.code} ${acc.fullPath || acc.name}`;
  els.accountLedgerTypeBadge.textContent = acc.type;
  els.accountLedgerTypeBadge.className = `badge badge-${acc.type}`;
  els.accountLedgerNormal.textContent =
    acc.normalSide === 'debit' ? 'Debit-normal' : 'Credit-normal';

  if (els.alIncludeSubaccountsWrap) {
    els.alIncludeSubaccountsWrap.classList.toggle('hidden', !acc.hasChildren);
  }

  // Render Sub-Account Breakdown bar chart when viewing a parent account with sub-accounts
  if (els.alSubaccountBreakdown) {
    const breakdown = data.subaccountBreakdown || [];
    if (data.includeSubaccounts && breakdown.length > 0) {
      const itemsHtml = breakdown
        .map(
          (b) => `
          <div class="subaccount-breakdown-item">
            <span>
              <span class="code">${escapeHtml(b.code)}</span>
              ${escapeHtml(b.name)}${b.isParentDirect ? ' <span class="muted">(direct)</span>' : ''}
            </span>
            <div class="subaccount-bar-track">
              <div class="subaccount-bar-fill" style="width: ${Math.min(100, Math.max(0, b.percent))}%;"></div>
            </div>
            <span class="money">
              <strong>${formatCents(b.balanceCents)}</strong>
              <span class="muted">(${b.percent.toFixed(1)}%)</span>
            </span>
          </div>
        `
        )
        .join('');
      els.alSubaccountBreakdown.innerHTML = `
        <div class="subaccount-breakdown-title">Sub-Account Breakdown</div>
        <div class="subaccount-breakdown-list">${itemsHtml}</div>
      `;
      els.alSubaccountBreakdown.classList.remove('hidden');
    } else {
      els.alSubaccountBreakdown.classList.add('hidden');
      els.alSubaccountBreakdown.innerHTML = '';
    }
  }

  els.alTotalDebit.textContent = formatCents(data.totalDebitCents);
  els.alTotalCredit.textContent = formatCents(data.totalCreditCents);
  els.alClosingBalance.textContent = formatCents(data.closingBalanceCents);

  const search = (els.alFilterSearch?.value || '').trim().toLowerCase();
  const hideVoided = Boolean(els.alHideVoided?.checked);

  const visible = (data.entries || []).filter((row) => {
    if (hideVoided && row.isVoided) return false;
    if (search) {
      const hay = [
        `#${row.entryId}`,
        row.description,
        row.merchant || '',
        row.receiptNumber || '',
        row.memo,
        row.counterpartySummary,
        row.voidReason,
        row.createdBy?.username || '',
        ...(row.receiptItems || []).flatMap((it) => [it.itemName, it.notes || '']),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  els.alEntryCount.textContent = String(visible.length);

  if (!visible.length) {
    els.accountLedgerTbody.innerHTML = `
      <tr>
        <td colspan="8" class="empty-state">
          ${data.entries.length ? 'No transactions match the current search/filter.' : 'No transactions recorded in this account yet.'}
        </td>
      </tr>
    `;
    return;
  }

  const canVoid = hasPerm('journal.void');
  const rowsHtml = [];

  if (els.alFilterFrom?.value && data.openingCarryForwardCents !== 0) {
    rowsHtml.push(`
      <tr class="group-row">
        <td colspan="6">Carried Forward Balance prior to ${escapeHtml(els.alFilterFrom.value)}</td>
        <td class="num money">${formatCents(data.openingCarryForwardCents)}</td>
        <td></td>
      </tr>
    `);
  }

  for (const row of visible) {
    const rowClasses = [];
    if (row.isVoided) rowClasses.push('row-voided');
    if (row.entryType === 'reversal') rowClasses.push('row-reversal');

    const typeBadgeClass =
      row.entryType === 'opening' || row.entryType === 'closing'
        ? 'equity'
        : row.entryType === 'reversal'
          ? 'liability'
          : 'asset';
    const voidedTag = row.isVoided ? ' <span class="badge badge-expense">Voided</span>' : '';

    const subBits = [];
    if (data.includeSubaccounts && row.lineAccountId && row.lineAccountId !== acc.id) {
      subBits.push(`Sub-account: ${row.lineAccountCode} ${row.lineAccountName}`);
    }
    if (row.merchant) subBits.push(row.merchant);
    if (row.receiptNumber) subBits.push(`Receipt #${row.receiptNumber}`);
    if (row.counterpartySummary && row.counterpartySummary !== '—') {
      subBits.push(`Offset: ${row.counterpartySummary}`);
    }
    if (row.memo) subBits.push(row.memo);
    if (row.isVoided) {
      subBits.push(
        `Voided by #${row.voidedByEntryId}${row.voidReason ? ` (${row.voidReason})` : ''}`
      );
    } else if (row.entryType === 'reversal' && row.reversesEntryId) {
      subBits.push(
        `Reverses #${row.reversesEntryId}${row.voidReason ? ` (${row.voidReason})` : ''}`
      );
    }

  const includedSet = new Set(data.includedAccountIds || [acc.id]);
  let alReceiptHtml = '';
    if (Array.isArray(row.receiptItems) && row.receiptItems.length > 0) {
      const itemsLi = row.receiptItems
        .map((it) => {
          const isMatch = includedSet.has(it.accountId);
          const qtyBit = it.quantity !== 1 ? `${it.quantity} × ` : '';
          return `
            <li class="${isMatch ? 'al-receipt-match' : ''}">
              <span>
                ${escapeHtml(qtyBit)}${escapeHtml(it.itemName)}
                <span class="muted">(${escapeHtml(it.accountCode)} ${escapeHtml(it.accountName)})</span>
              </span>
              <span class="money">${formatCents(it.lineTotalCents)}</span>
            </li>
          `;
        })
        .join('');
      alReceiptHtml = `
        <details class="al-receipt-details">
          <summary>Receipt (${row.receiptItems.length} item${row.receiptItems.length === 1 ? '' : 's'})</summary>
          <ul class="al-receipt-list">${itemsLi}</ul>
        </details>
      `;
    }

    const alAttachmentsHtml =
      Array.isArray(row.attachments) && row.attachments.length > 0
        ? `<div class="attachment-chips" style="margin-top: 6px;">${row.attachments.map(renderAttachmentChipHtml).join('')}</div>`
        : '';

    const actionCell =
      row.entryType === 'standard' && !row.isVoided && canVoid
        ? `<button type="button" class="btn-danger-sm" data-void-entry="${row.entryId}">Void</button>`
        : '<span class="muted">—</span>';

    rowsHtml.push(`
      <tr class="${rowClasses.join(' ')}">
        <td class="code">#${row.entryId}</td>
        <td class="code" title="UTC: ${escapeHtml(row.entryDate)}">
          ${escapeHtml(formatDateInZone(row.entryDate, state.user))}
        </td>
        <td>
          <div class="al-entry-desc">
            <strong>${escapeHtml(row.description)}</strong>
            ${row.isReconciled ? '<span class="badge-reconciled" title="Reconciled against bank/card statement">R</span>' : ''}
            ${row.departmentName ? `<span class="badge-dept">${escapeHtml(row.departmentCode ? `${row.departmentCode} · ${row.departmentName}` : row.departmentName)}</span>` : ''}
          </div>
          ${subBits.length ? `<div class="al-entry-sub">${escapeHtml(subBits.join(' · '))}</div>` : ''}
          ${alReceiptHtml}
          ${alAttachmentsHtml}
        </td>
        <td>
          <span class="badge badge-${typeBadgeClass}">${escapeHtml(row.entryType)}</span>${voidedTag}
        </td>
        <td class="num money">${row.debitCents ? formatCents(row.debitCents) : '—'}</td>
        <td class="num money">${row.creditCents ? formatCents(row.creditCents) : '—'}</td>
        <td class="num money"><strong>${formatCents(row.runningBalanceCents)}</strong></td>
        <td class="num">${actionCell}</td>
      </tr>
    `);
  }

  els.accountLedgerTbody.innerHTML = rowsHtml.join('');
}

async function loadAccountLedger(accountId) {
  if (!accountId) return;
  els.accountLedgerTbody.innerHTML = `
    <tr><td colspan="8" class="empty-state">Loading account ledger...</td></tr>
  `;
  const params = new URLSearchParams();
  if (els.alFilterFrom?.value) {
    params.set('startDate', localDateToUtcIso(els.alFilterFrom.value, userTimezone()));
  }
  if (els.alFilterTo?.value) {
    params.set('endDate', localDateToUtcIso(els.alFilterTo.value, userTimezone()));
  }
  if (els.alIncludeSubaccounts && !els.alIncludeSubaccounts.checked) {
    params.set('includeSubaccounts', 'false');
  }
  const qs = params.toString();
  const url = ledgerUrl(`/api/v1/accounts/${accountId}/ledger${qs ? `?${qs}` : ''}`);
  try {
    activeAccountLedgerData = await api(url);
    renderAccountLedgerTable();
  } catch (err) {
    showToast(err.message, 'err');
    els.accountLedgerTbody.innerHTML = `
      <tr><td colspan="8" class="empty-state">${escapeHtml(err.message)}</td></tr>
    `;
  }
}

async function openAccountLedger(accountId) {
  activeAccountLedgerId = Number(accountId);
  activeAccountLedgerData = null;
  if (els.alFilterFrom) els.alFilterFrom.value = '';
  if (els.alFilterTo) els.alFilterTo.value = '';
  if (els.alFilterSearch) els.alFilterSearch.value = '';
  if (els.alIncludeSubaccounts) els.alIncludeSubaccounts.checked = true;
  if (els.alHideVoided) els.alHideVoided.checked = false;
  els.accountLedgerDialog.showModal();
  await loadAccountLedger(activeAccountLedgerId);
}

function activeLedgerId() {
  return state.activeLedger?.id;
}

function ledgerUrl(pathname) {
  const id = activeLedgerId();
  if (!id) return pathname;
  const sep = pathname.includes('?') ? '&' : '?';
  return `${pathname}${sep}ledgerId=${encodeURIComponent(id)}`;
}

function persistActiveLedger(id) {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_LEDGER_KEY, String(id));
    } else {
      localStorage.removeItem(ACTIVE_LEDGER_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

function readPersistedLedgerId() {
  try {
    return localStorage.getItem(ACTIVE_LEDGER_KEY) || '';
  } catch {
    return '';
  }
}

function activateTab(tabName) {
  for (const t of els.tabs) {
    const active = t.dataset.tab === tabName;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', String(active));
  }
  for (const [name, panel] of Object.entries(els.panels)) {
    panel.classList.toggle('hidden', name !== tabName);
  }
  if (tabName === 'payables' && payablesUI) {
    payablesUI.loadPayables();
  }
  if (tabName === 'receivables' && receivablesUI) {
    receivablesUI.loadReceivables();
  }
  if (tabName === 'operations') {
    activateOperationsSubtab(activeOpsSubtab);
  }
}

function resetLocalFormsForSystemSwitch() {
  els.txAmount.value = '';
  if (els.txMerchant) els.txMerchant.value = '';
  if (els.txReceiptNumber) els.txReceiptNumber.value = '';
  els.txDescription.value = '';
  if (els.txItemizeToggle) els.txItemizeToggle.checked = false;
  receiptItemsDraft = [
    { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
    { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
  ];
  queuedReceiptFiles = [];
  if (els.txReceiptFiles) els.txReceiptFiles.value = '';
  renderQueuedReceiptFiles();
  clearOcrReviewBanner();
  els.txDebitAccount.value = '';
  els.txCreditAccount.value = '';
  els.customDescription.value = '';
  customLines = [
    { accountId: '', memo: '', debit: '', credit: '' },
    { accountId: '', memo: '', debit: '', credit: '' },
  ];
  els.openingDate.value = '';
  els.openingDescription.value = 'Opening Balances';
  els.toggleAllTypes.checked = false;
  if (els.journalFilterAccount) els.journalFilterAccount.value = '';
  if (els.journalFilterDepartment) els.journalFilterDepartment.value = '';
  if (els.journalFilterType) els.journalFilterType.value = '';
  if (els.journalFilterFrom) els.journalFilterFrom.value = '';
  if (els.journalFilterTo) els.journalFilterTo.value = '';
  if (els.journalFilterSearch) els.journalFilterSearch.value = '';
  if (els.journalFilterHideVoided) els.journalFilterHideVoided.checked = false;
  if (els.accountLedgerDialog?.open) els.accountLedgerDialog.close();
  activeAccountLedgerId = null;
  activeAccountLedgerData = null;
}

function renderSystemControls() {
  const active = state.activeLedger;
  if (els.activeSystemBadge) {
    els.activeSystemBadge.textContent = active
      ? `${active.name} (${active.currency || 'AUD'})`
      : '';
  }
  if (els.resumeTutorialBtn) {
    const isTut =
      Boolean(active) &&
      !isEmbeddedInTutorial &&
      /mazo\s*resells|^tutorial:/i.test(String(active.name || ''));
    els.resumeTutorialBtn.classList.toggle('hidden', !isTut);
  }
}

function applyTutorialReportHighlights(highlightedSet) {
  const set =
    highlightedSet ||
    (isEmbeddedInTutorial
      ? embeddedHighlightedAccountIds
      : tutorialUI?.getHighlightedAccountIds()) ||
    new Set();
  for (const el of document.querySelectorAll('#panel-reports [data-view-account-ledger]')) {
    const tr = el.closest('tr');
    if (!tr) continue;
    const id = Number(el.dataset.viewAccountLedger);
    tr.classList.toggle('tutorial-highlight', set.has(id));
  }
}

function renderAll() {
  if (state.user) {
    renderUserControls();
  }
  renderSystemControls();
  renderSummary();
  renderQuickTxForm();
  if (currentTxMode === 'custom') renderCustomLines();
  renderRecentTransactions();
  renderOpeningForm();
  renderAccountsTable();
  renderJournalLedger();
  recurringUI?.updateDueBadge();
  applyTutorialReportHighlights();
}

async function loadState(requestedLedgerId) {
  const targetId = requestedLedgerId ?? readPersistedLedgerId();
  let data;
  try {
    const url = targetId
      ? `/api/v1/state?ledgerId=${encodeURIComponent(targetId)}`
      : '/api/v1/state';
    data = await api(url);
  } catch (err) {
    if (targetId) {
      persistActiveLedger('');
      data = await api('/api/v1/state');
    } else {
      throw err;
    }
  }
  applyStateFromResponse(data);
  persistActiveLedger(state.activeLedger?.id);
  resetLocalFormsForSystemSwitch();
  syncDraftsFromServer();
  renderAll();
  // Legacy top tutorial dock stays hidden — interactive tutorial runs exclusively in split-screen /tutorial
  document.getElementById('tutorial-dock')?.classList.add('hidden');
}

/* ---------------- Event Listeners ---------------- */

let reportsUI = null;

const budgetsUI = initBudgetsUI({
  getState: () => state,
  setState: (next) => applyStateFromResponse(next),
  renderAll,
  onBudgetChanged: (budgetId) => reportsUI?.onBudgetsUpdated(budgetId),
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  showToast,
});

reportsUI = initReportsUI({
  getState: () => state,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  userTimezone,
  hasPerm,
  showToast,
  openAccountLedger,
  openBudgetsDialog: (budgetId) => budgetsUI.openBudgetsDialog(budgetId),
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});

const reconciliationUI = initReconciliationUI({
  getState: () => state,
  setState: (next) => applyStateFromResponse(next),
  renderAll,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  userTimezone,
  hasPerm,
  showToast,
  buildGroupedAccountOptions,
});

const recurringUI = initRecurringAndAdjustingUI({
  getState: () => state,
  setState: (next) => applyStateFromResponse(next),
  renderAll,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  showToast,
  buildGroupedAccountOptions,
});

// Tab switching
for (const tab of els.tabs) {
  tab.addEventListener('click', () => {
    activateTab(tab.dataset.tab);
    if (tab.dataset.tab === 'reports') {
      reportsUI.openReportsTab();
    }
  });
}

// Transaction mode switcher
for (const btn of els.txModeBtns) {
  btn.addEventListener('click', () => setTxMode(btn.dataset.txMode));
}

els.txAmount.addEventListener('input', updateQuickTxPreview);
els.txDebitAccount.addEventListener('change', updateQuickTxPreview);
els.txCreditAccount.addEventListener('change', updateQuickTxPreview);

els.quickTxReset.addEventListener('click', () => {
  els.txAmount.value = '';
  if (els.txMerchant) els.txMerchant.value = '';
  if (els.txReceiptNumber) els.txReceiptNumber.value = '';
  els.txDescription.value = '';
  receiptItemsDraft = [
    { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
    { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
  ];
  queuedReceiptFiles = [];
  if (els.txReceiptFiles) els.txReceiptFiles.value = '';
  renderQueuedReceiptFiles();
  clearOcrReviewBanner();
  if (isItemizedExpenseMode()) {
    renderReceiptItemsRows();
  } else {
    updateQuickTxPreview();
  }
});

els.ocrReviewDismiss?.addEventListener('click', () => {
  clearOcrReviewBanner();
});

els.txOcrBtn?.addEventListener('click', () => {
  if (!els.txOcrFile) return;
  els.txOcrFile.value = '';
  els.txOcrFile.click();
});

els.txOcrFile?.addEventListener('change', async () => {
  const file = els.txOcrFile.files?.[0];
  els.txOcrFile.value = '';
  if (!file) return;

  if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
    showToast(`"${file.name}" exceeds the 10 MB size limit.`, 'err');
    return;
  }
  if (file.type && !ALLOWED_CLIENT_MIMES.has(file.type)) {
    showToast(`"${file.name}" is not a supported image or PDF file.`, 'err');
    return;
  }

  const origLabel = els.txOcrBtn.textContent;
  els.txOcrBtn.disabled = true;
  els.txOcrBtn.textContent = 'Scanning receipt...';
  try {
    const result = await scanReceiptFileWithOcr(file);
    applyOcrResultToExpenseForm(result, file);
    const p = result.parsed || {};
    const itemCount = Array.isArray(p.items) ? p.items.length : 0;
    const storeBit = p.merchant ? ` from ${p.merchant}` : '';
    const dateBit = p.receiptDate ? ` (${p.receiptDate})` : '';
    showToast(
      itemCount > 0
        ? `OCR extracted ${itemCount} item${itemCount === 1 ? '' : 's'}${storeBit}${dateBit}. Review and click Record Itemized Expense.`
        : `OCR scanned receipt${storeBit}${dateBit}. Review extracted details before saving.`,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.txOcrBtn.disabled = false;
    els.txOcrBtn.textContent = origLabel;
  }
});

els.txItemizeToggle?.addEventListener('change', () => {
  renderQuickTxForm();
});

els.receiptItemsTbody?.addEventListener('input', (e) => {
  const row = e.target.closest('tr[data-receipt-idx]');
  if (!row) return;
  const idx = Number(row.dataset.receiptIdx);
  const field = e.target.dataset.receiptField;
  if (!field) return;
  receiptItemsDraft[idx][field] = e.target.value;
  updateReceiptItemsTotals();
});

els.receiptItemsTbody?.addEventListener('change', (e) => {
  const row = e.target.closest('tr[data-receipt-idx]');
  if (!row) return;
  const idx = Number(row.dataset.receiptIdx);
  const field = e.target.dataset.receiptField;
  if (!field) return;
  receiptItemsDraft[idx][field] = e.target.value;
  updateReceiptItemsTotals();
});

els.receiptItemsTbody?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-remove-receipt-item]');
  if (!btn || receiptItemsDraft.length <= 1) return;
  const idx = Number(btn.dataset.removeReceiptItem);
  receiptItemsDraft.splice(idx, 1);
  renderReceiptItemsRows();
});

els.addReceiptItemBtn?.addEventListener('click', () => {
  const lastAcc =
    receiptItemsDraft[receiptItemsDraft.length - 1]?.accountId || defaultExpenseAccountId();
  receiptItemsDraft.push({ itemName: '', accountId: lastAcc, quantity: '1', unitPrice: '' });
  renderReceiptItemsRows();
  const lastInput = els.receiptItemsTbody.querySelector(
    'tr:last-child input[data-receipt-field="itemName"]'
  );
  if (lastInput) lastInput.focus();
});

// Queue receipt files on quick/itemized expense form
els.txReceiptFiles?.addEventListener('change', () => {
  const picked = [...(els.txReceiptFiles.files || [])];
  for (const file of picked) {
    if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
      showToast(`"${file.name}" exceeds the 10 MB size limit.`, 'err');
      continue;
    }
    if (file.type && !ALLOWED_CLIENT_MIMES.has(file.type)) {
      showToast(`"${file.name}" is not a supported image or PDF file.`, 'err');
      continue;
    }
    queuedReceiptFiles.push(file);
  }
  els.txReceiptFiles.value = '';
  renderQueuedReceiptFiles();
});

els.txQueuedFiles?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-remove-queued-file]');
  if (!btn) return;
  const idx = Number(btn.dataset.removeQueuedFile);
  queuedReceiptFiles.splice(idx, 1);
  renderQueuedReceiptFiles();
});

async function uploadQueuedFilesToEntry(entryId) {
  if (!queuedReceiptFiles.length) return 0;
  const toUpload = [...queuedReceiptFiles];
  let uploadedCount = 0;
  for (const file of toUpload) {
    const uploadData = await uploadEntryAttachment(entryId, file);
    applyStateFromResponse(uploadData);
    uploadedCount += 1;
  }
  queuedReceiptFiles = [];
  renderQueuedReceiptFiles();
  return uploadedCount;
}

els.quickTxForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const merchant = currentTxMode === 'expense' ? (els.txMerchant?.value || '').trim() : '';
  const receiptNumber =
    currentTxMode === 'expense' ? (els.txReceiptNumber?.value || '').trim() : '';
  const rawDeptId = els.txDepartment?.value || '';
  const departmentId = rawDeptId ? Number(rawDeptId) : null;

  if (isItemizedExpenseMode()) {
    const paidFromAccountId = Number(els.txCreditAccount.value);
    if (!paidFromAccountId) {
      showToast('Select a "Paid From" account.', 'err');
      return;
    }

    const items = [];
    for (let i = 0; i < receiptItemsDraft.length; i++) {
      const raw = receiptItemsDraft[i];
      const hasAny = raw.itemName.trim() || raw.unitPrice.trim();
      if (!hasAny) continue;

      if (!raw.itemName.trim()) {
        showToast(`Item #${i + 1}: enter an item name.`, 'err');
        return;
      }
      const qty = Number(raw.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        showToast(`Item #${i + 1} ("${raw.itemName.trim()}"): quantity must be greater than 0.`, 'err');
        return;
      }
      const parsedPrice = parseInputToCents(raw.unitPrice);
      if (!parsedPrice.valid || parsedPrice.cents === 0) {
        showToast(
          `Item #${i + 1} ("${raw.itemName.trim()}"): enter a valid non-zero unit price.`,
          'err'
        );
        return;
      }
      const accountId = Number(raw.accountId);
      if (!accountId) {
        showToast(`Item #${i + 1} ("${raw.itemName.trim()}"): select a category account.`, 'err');
        return;
      }
      items.push({
        itemName: raw.itemName.trim(),
        accountId,
        quantity: qty,
        unitPriceCents: parsedPrice.cents,
        lineTotalCents: Math.round(parsedPrice.cents * qty),
      });
    }

    if (!items.length) {
      showToast('Add at least one item to the receipt.', 'err');
      return;
    }

    const description = els.txDescription.value.trim() || merchant || 'Itemized Receipt';
    try {
      const data = await api(ledgerUrl('/api/v1/expenses/itemized'), {
        method: 'POST',
        body: JSON.stringify({
          entryDate: localDateToUtcIso(els.txDate.value || todayISO(), userTimezone()),
          merchant,
          receiptNumber,
          description,
          paidFromAccountId,
          departmentId,
          items,
        }),
      });
      applyStateFromResponse(data);
      const uploadedCount = await uploadQueuedFilesToEntry(data.entry.id);
      if (els.txMerchant) els.txMerchant.value = '';
      if (els.txReceiptNumber) els.txReceiptNumber.value = '';
      els.txDescription.value = '';
      receiptItemsDraft = [
        { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
        { itemName: '', accountId: '', quantity: '1', unitPrice: '' },
      ];
      clearOcrReviewBanner();
      renderAll();
      const attNote = uploadedCount
        ? ` + ${uploadedCount} attachment${uploadedCount === 1 ? '' : 's'}`
        : '';
      showToast(
        `Recorded itemized receipt "${description}" (${items.length} item${items.length === 1 ? '' : 's'}, ${formatCents(data.entry.totalDebitCents)}${attNote}).`,
        'ok'
      );
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  const parsed = parseInputToCents(els.txAmount.value);
  if (!parsed.valid || parsed.cents <= 0) {
    showToast('Enter a valid amount greater than $0.00.', 'err');
    return;
  }

  const description = els.txDescription.value.trim() || merchant;
  if (!description) {
    showToast('Enter a description for the transaction.', 'err');
    return;
  }

  const debitAccountId = Number(els.txDebitAccount.value);
  const creditAccountId = Number(els.txCreditAccount.value);
  if (!debitAccountId || !creditAccountId) {
    showToast('Select both debit and credit accounts.', 'err');
    return;
  }
  if (debitAccountId === creditAccountId) {
    showToast('Debit and credit accounts must be different.', 'err');
    return;
  }

  const selectedTaxCode = getSelectedQuickTaxCode();

  try {
    let data;
    if (selectedTaxCode && (currentTxMode === 'expense' || currentTxMode === 'income')) {
      const priceMode =
        els.txPriceMode?.value || state.taxConfig?.settings?.defaultPriceMode || 'inclusive';
      data = await api(ledgerUrl('/api/v1/tax/transactions'), {
        method: 'POST',
        body: JSON.stringify({
          mode: currentTxMode,
          entryDate: localDateToUtcIso(els.txDate.value || todayISO(), userTimezone()),
          description,
          merchant,
          receiptNumber,
          amountCents: parsed.cents,
          categoryAccountId: currentTxMode === 'expense' ? debitAccountId : creditAccountId,
          settlementAccountId: currentTxMode === 'expense' ? creditAccountId : debitAccountId,
          taxCodeId: selectedTaxCode.id,
          priceMode,
          departmentId,
        }),
      });
    } else {
      data = await api(ledgerUrl('/api/v1/journal-entries'), {
        method: 'POST',
        body: JSON.stringify({
          entryDate: localDateToUtcIso(els.txDate.value || todayISO(), userTimezone()),
          description,
          merchant,
          receiptNumber,
          lines: [
            {
              accountId: debitAccountId,
              debitCents: parsed.cents,
              creditCents: 0,
              departmentId: currentTxMode === 'expense' || currentTxMode === 'transfer' ? departmentId : null,
            },
            {
              accountId: creditAccountId,
              debitCents: 0,
              creditCents: parsed.cents,
              departmentId: currentTxMode === 'income' ? departmentId : null,
            },
          ],
        }),
      });
    }
    applyStateFromResponse(data);
    const uploadedCount = await uploadQueuedFilesToEntry(data.entry.id);
    els.txAmount.value = '';
    if (els.txMerchant) els.txMerchant.value = '';
    if (els.txReceiptNumber) els.txReceiptNumber.value = '';
    els.txDescription.value = '';
    clearOcrReviewBanner();
    renderAll();
    const attNote = uploadedCount
      ? ` + ${uploadedCount} attachment${uploadedCount === 1 ? '' : 's'}`
      : '';
    const taxNote = data.breakdown
      ? ` (Net ${formatCents(data.breakdown.netCents)} + ${state.taxConfig?.settings?.taxLabel || 'Tax'} ${formatCents(data.breakdown.taxCents)})`
      : '';
    showToast(`Recorded "${description}" (${formatCents(data.breakdown ? data.breakdown.grossCents : parsed.cents)}${taxNote}${attNote}).`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Custom multi-line journal entry listeners
els.customLinesTbody.addEventListener('input', (e) => {
  const row = e.target.closest('tr[data-line-index]');
  if (!row) return;
  const idx = Number(row.dataset.lineIndex);
  const field = e.target.dataset.field;
  if (!field) return;

  customLines[idx][field] = e.target.value;
  updateCustomTotals();
});

els.customLinesTbody.addEventListener('change', (e) => {
  const row = e.target.closest('tr[data-line-index]');
  if (!row) return;
  const idx = Number(row.dataset.lineIndex);
  const field = e.target.dataset.field;
  if (!field) return;

  customLines[idx][field] = e.target.value;
  updateCustomTotals();
});

els.customLinesTbody.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-remove-line]');
  if (!btn || customLines.length <= 2) return;
  const idx = Number(btn.dataset.removeLine);
  customLines.splice(idx, 1);
  renderCustomLines();
});

els.addCustomLineBtn.addEventListener('click', () => {
  customLines.push({ accountId: '', memo: '', debit: '', credit: '' });
  renderCustomLines();
});

els.customTxReset.addEventListener('click', () => {
  els.customDescription.value = '';
  customLines = [
    { accountId: '', memo: '', debit: '', credit: '' },
    { accountId: '', memo: '', debit: '', credit: '' },
  ];
  renderCustomLines();
});

let lastCustomTxErrorDetails = '';
els.customControlOverrideToggle?.addEventListener('change', () => {
  renderCustomLines();
});
els.customTxCopyError?.addEventListener('click', async () => {
  if (!lastCustomTxErrorDetails) return;
  try {
    await navigator.clipboard.writeText(lastCustomTxErrorDetails);
    showToast('Error details copied to clipboard.', 'ok');
  } catch {
    showToast('Unable to copy error details.', 'err');
  }
});

els.customTxForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (els.customTxErrorBanner) els.customTxErrorBanner.classList.add('hidden');
  lastCustomTxErrorDetails = '';

  const description = els.customDescription.value.trim();
  if (!description) {
    showToast('Enter a description for the journal entry.', 'err');
    return;
  }

  const lines = [];
  for (let i = 0; i < customLines.length; i++) {
    const raw = customLines[i];
    const hasAnyValue = raw.accountId || raw.debit.trim() || raw.credit.trim() || raw.memo.trim();
    if (!hasAnyValue) continue;

    const dr = parseInputToCents(raw.debit);
    const cr = parseInputToCents(raw.credit);
    if (!dr.valid || !cr.valid || dr.cents < 0 || cr.cents < 0) {
      showToast(`Line ${i + 1}: enter valid non-negative amounts.`, 'err');
      return;
    }

    lines.push({
      accountId: Number(raw.accountId),
      debitCents: dr.cents,
      creditCents: cr.cents,
      memo: raw.memo.trim(),
    });
  }

  if (isEmbeddedInTutorial && embeddedManualTutorialMode) {
    window.parent.postMessage(
      { type: 'ENTRY_MANUAL_JOURNAL_SUBMIT', lines },
      window.location.origin
    );
    return;
  }

  if (!isEmbeddedInTutorial && tutorialUI?.isTryItYourselfActive()) {
    await tutorialUI.handleManualJournalSubmit(lines);
    return;
  }

  const payload = {
    entryDate: localDateToUtcIso(els.customDate.value || todayISO(), userTimezone()),
    description,
    lines,
  };
  if (els.customControlOverrideToggle?.checked) {
    payload.controlOverride = {
      enabled: true,
      category: els.customOverrideCategory?.value || '',
      reason: (els.customOverrideReason?.value || '').trim(),
    };
  }

  try {
    const data = await api(ledgerUrl('/api/v1/journal-entries'), {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    applyStateFromResponse(data);
    els.customDescription.value = '';
    if (els.customControlOverrideToggle) els.customControlOverrideToggle.checked = false;
    if (els.customOverrideCategory) els.customOverrideCategory.value = '';
    if (els.customOverrideReason) els.customOverrideReason.value = '';
    customLines = [
      { accountId: '', memo: '', debit: '', credit: '' },
      { accountId: '', memo: '', debit: '', credit: '' },
    ];
    renderAll();
    showToast(`Posted journal entry "${description}".`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
    if (els.customTxErrorBanner && els.customTxErrorMsg && els.customTxErrorMeta) {
      const code = err.code || err.payload?.code || '';
      const reqId = err.requestId || err.payload?.requestId || '';
      els.customTxErrorMsg.textContent = err.message || 'Journal entry rejected.';
      els.customTxErrorMeta.textContent = [code ? `Code: ${code}` : '', reqId ? `Request ID: ${reqId}` : '']
        .filter(Boolean)
        .join(' · ');
      lastCustomTxErrorDetails = JSON.stringify(
        { code, requestId: reqId, message: err.message, details: err.payload?.details || null },
        null,
        2
      );
      els.customTxErrorBanner.classList.remove('hidden');
    }
  }
});

// Void / reverse standard journal entry (works in both Recent Transactions and Journal Ledger)
function handleVoidEntryClick(e) {
  const btn = e.target.closest('button[data-void-entry]');
  if (!btn) return;
  const entryId = Number(btn.dataset.voidEntry);
  const entry = state.journalEntries.find((item) => item.id === entryId);
  if (!entry || entry.isVoided || entry.entryType !== 'standard') return;

  pendingVoidEntryId = entry.id;
  els.voidEntrySummary.textContent = `#${entry.id} · ${entry.description}`;
  els.voidEntryAmount.textContent = formatCents(entry.totalDebitCents);
  els.voidReversalDate.value = utcIsoToLocalDateInput(entry.entryDate, userTimezone()) || todayISO();
  els.voidReason.value = '';
  els.voidDialog.showModal();
  els.voidReason.focus();
}

// Handle clicking "+ Attach" or viewing an attachment chip across Recent Transactions, Journal Ledger, and Account Ledger
function handleEntryAttachmentClick(e) {
  const viewChip = e.target.closest('[data-view-attachment]');
  if (viewChip) {
    openAttachmentViewer(Number(viewChip.dataset.viewAttachment));
    return;
  }

  const attachBtn = e.target.closest('button[data-attach-entry]');
  if (attachBtn) {
    pendingAttachEntryId = Number(attachBtn.dataset.attachEntry);
    els.entryAttachInput.value = '';
    els.entryAttachInput.click();
  }
}

els.recentTxList.addEventListener('click', handleEntryAttachmentClick);
els.journalList.addEventListener('click', handleEntryAttachmentClick);
els.accountLedgerTbody?.addEventListener('click', handleEntryAttachmentClick);

els.entryAttachInput?.addEventListener('change', async () => {
  const entryId = pendingAttachEntryId;
  pendingAttachEntryId = null;
  const files = [...(els.entryAttachInput.files || [])];
  els.entryAttachInput.value = '';
  if (!entryId || !files.length) return;

  try {
    let uploaded = 0;
    for (const file of files) {
      const data = await uploadEntryAttachment(entryId, file);
      applyStateFromResponse(data);
      uploaded += 1;
    }
    renderAll();
    if (activeAccountLedgerId && els.accountLedgerDialog?.open) {
      await loadAccountLedger(activeAccountLedgerId);
    }
    showToast(
      `Attached ${uploaded} receipt file${uploaded === 1 ? '' : 's'} to entry #${entryId}.`,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  }
});

els.closeAttachmentViewer?.addEventListener('click', () => {
  viewingAttachment = null;
  els.attachmentViewerBody.innerHTML = '';
  els.attachmentViewerDialog.close();
});

els.attachmentViewerDialog?.addEventListener('click', (e) => {
  if (e.target === els.attachmentViewerDialog) {
    viewingAttachment = null;
    els.attachmentViewerBody.innerHTML = '';
    els.attachmentViewerDialog.close();
  }
});

let lastAttachmentOcrResult = null;

els.attachmentOcrBtn?.addEventListener('click', async () => {
  if (!viewingAttachment) return;
  const target = viewingAttachment;
  els.attachmentOcrBtn.disabled = true;
  els.attachmentOcrBtn.textContent = 'Scanning...';
  try {
    const result = await api(`/api/v1/attachments/${target.id}/ocr`, { method: 'POST' });
    lastAttachmentOcrResult = result;
    const p = result.parsed || {};
    const items = Array.isArray(p.items) ? p.items : [];
    const itemsTableHtml = items.length
      ? `
        <div class="table-wrap" style="margin-top: 8px; max-height: 220px; overflow: auto;">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Suggested Account</th>
                <th class="num">Qty</th>
                <th class="num">Total</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (it) => `
                  <tr>
                    <td>${escapeHtml(it.itemName)}</td>
                    <td class="muted" title="${escapeHtml(it.matchReason || '')}">
                      ${escapeHtml(it.suggestedAccountCode ? `${it.suggestedAccountCode} ${it.suggestedAccountName}` : '—')}
                    </td>
                    <td class="num">${escapeHtml(String(it.quantity))}</td>
                    <td class="num money">${formatCents(it.lineTotalCents)}</td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `
      : '';

    const prefillBtnHtml = hasPerm('journal.create')
      ? `<button type="button" class="btn btn-primary btn-sm" id="attachment-ocr-prefill-btn">Pre-fill New Expense</button>`
      : '';

    els.attachmentOcrPanel.innerHTML = `
      <div class="ocr-banner-head">
        <div class="ocr-banner-summary">${buildOcrSummaryPillsHtml(result)}</div>
        ${prefillBtnHtml}
      </div>
      ${itemsTableHtml}
      <details class="ocr-raw-details">
        <summary>View raw OCR text</summary>
        <pre class="ocr-raw-pre">${escapeHtml(result.rawText || '(No text extracted)')}</pre>
      </details>
    `;
    els.attachmentOcrPanel.classList.remove('hidden');

    const prefillBtn = document.getElementById('attachment-ocr-prefill-btn');
    prefillBtn?.addEventListener('click', () => {
      if (!lastAttachmentOcrResult) return;
      viewingAttachment = null;
      els.attachmentViewerBody.innerHTML = '';
      els.attachmentViewerDialog.close();
      applyOcrResultToExpenseForm(lastAttachmentOcrResult, null);
      showToast('Pre-filled expense form from receipt OCR. Review and save when ready.', 'ok');
    });
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.attachmentOcrBtn.disabled = false;
    els.attachmentOcrBtn.textContent = 'Scan with OCR';
  }
});

els.attachmentDeleteBtn?.addEventListener('click', async () => {
  if (!viewingAttachment) return;
  const target = viewingAttachment;
  if (!window.confirm(`Remove attachment "${target.filename}" from entry #${target.entryId}?`)) {
    return;
  }
  els.attachmentDeleteBtn.disabled = true;
  try {
    const data = await api(`/api/v1/attachments/${target.id}`, { method: 'DELETE' });
    applyStateFromResponse(data);
    viewingAttachment = null;
    els.attachmentViewerBody.innerHTML = '';
    els.attachmentViewerDialog.close();
    renderAll();
    if (activeAccountLedgerId && els.accountLedgerDialog?.open) {
      await loadAccountLedger(activeAccountLedgerId);
    }
    showToast(`Removed attachment "${target.filename}".`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.attachmentDeleteBtn.disabled = false;
  }
});

els.recentTxList.addEventListener('click', handleVoidEntryClick);
els.journalList.addEventListener('click', handleVoidEntryClick);
els.accountLedgerTbody?.addEventListener('click', handleVoidEntryClick);

// Journal Ledger filter bar listeners
for (const el of [
  els.journalFilterAccount,
  els.journalFilterType,
  els.journalFilterFrom,
  els.journalFilterTo,
  els.journalFilterHideVoided,
]) {
  el?.addEventListener('change', renderJournalLedger);
}
els.journalFilterSearch?.addEventListener('input', renderJournalLedger);
els.journalFilterClear?.addEventListener('click', () => {
  if (els.journalFilterAccount) els.journalFilterAccount.value = '';
  if (els.journalFilterDepartment) els.journalFilterDepartment.value = '';
  if (els.journalFilterType) els.journalFilterType.value = '';
  if (els.journalFilterFrom) els.journalFilterFrom.value = '';
  if (els.journalFilterTo) els.journalFilterTo.value = '';
  if (els.journalFilterSearch) els.journalFilterSearch.value = '';
  if (els.journalFilterHideVoided) els.journalFilterHideVoided.checked = false;
  renderJournalLedger();
});

// Account Ledger modal listeners
els.closeAccountLedgerDialog?.addEventListener('click', () => {
  activeAccountLedgerId = null;
  activeAccountLedgerData = null;
  els.accountLedgerDialog.close();
});
els.accountLedgerDialog?.addEventListener('click', (e) => {
  if (e.target === els.accountLedgerDialog) {
    activeAccountLedgerId = null;
    activeAccountLedgerData = null;
    els.accountLedgerDialog.close();
  }
});
els.accountLedgerOpenJournalBtn?.addEventListener('click', () => {
  const id = activeAccountLedgerId;
  els.accountLedgerDialog.close();
  activeAccountLedgerId = null;
  activeAccountLedgerData = null;
  activateTab('journal');
  if (els.journalFilterAccount && id) {
    els.journalFilterAccount.value = String(id);
  }
  renderJournalLedger();
});
els.alFilterFrom?.addEventListener('change', () => loadAccountLedger(activeAccountLedgerId));
els.alFilterTo?.addEventListener('change', () => loadAccountLedger(activeAccountLedgerId));
els.alIncludeSubaccounts?.addEventListener('change', () => loadAccountLedger(activeAccountLedgerId));
els.alFilterSearch?.addEventListener('input', renderAccountLedgerTable);
els.alHideVoided?.addEventListener('change', renderAccountLedgerTable);
els.alFilterClear?.addEventListener('click', () => {
  if (els.alFilterFrom) els.alFilterFrom.value = '';
  if (els.alFilterTo) els.alFilterTo.value = '';
  if (els.alFilterSearch) els.alFilterSearch.value = '';
  if (els.alHideVoided) els.alHideVoided.checked = false;
  loadAccountLedger(activeAccountLedgerId);
});

els.closeVoidDialog?.addEventListener('click', () => {
  pendingVoidEntryId = null;
  els.voidDialog.close();
});

els.cancelVoidBtn?.addEventListener('click', () => {
  pendingVoidEntryId = null;
  els.voidDialog.close();
});

els.voidDialog?.addEventListener('click', (e) => {
  if (e.target === els.voidDialog) {
    pendingVoidEntryId = null;
    els.voidDialog.close();
  }
});

els.voidForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pendingVoidEntryId) return;

  els.confirmVoidBtn.disabled = true;
  els.confirmVoidBtn.textContent = 'Posting Reversal...';
  try {
    const reversalDateVal = els.voidReversalDate.value;
    const data = await api(ledgerUrl(`/api/v1/journal-entries/${pendingVoidEntryId}/void`), {
      method: 'POST',
      body: JSON.stringify({
        reversalDate: reversalDateVal ? localDateToUtcIso(reversalDateVal, userTimezone()) : null,
        reason: els.voidReason.value.trim(),
      }),
    });
    applyStateFromResponse(data);
    pendingVoidEntryId = null;
    els.voidDialog.close();
    renderAll();
    if (activeAccountLedgerId && els.accountLedgerDialog?.open) {
      await loadAccountLedger(activeAccountLedgerId);
    }
    showToast(
      `Entry #${data.originalEntry.id} voided via reversing entry #${data.reversalEntry.id}.`,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.confirmVoidBtn.disabled = false;
    els.confirmVoidBtn.textContent = 'Post Reversing Entry';
  }
});

// Opening balances modal listeners
els.openOpeningBtn.addEventListener('click', openOpeningBalancesDialog);

// Period locking & year-end close modal
function renderPeriodDialogState() {
  const ledger = state.activeLedger;
  if (!ledger) return;

  const lockIso = ledger.lockThroughDate;
  const closes = state.fiscalCloses || [];
  const latestClose = closes.length ? closes[0] : null;

  if (lockIso) {
    els.periodLockStatusText.innerHTML = `Entries dated on or before <strong>${escapeHtml(formatDateInZone(lockIso, state.user))}</strong> are locked against posting, voiding, or opening balance edits.`;
    els.periodLockDate.value = utcIsoToLocalDateInput(lockIso, userTimezone());
  } else {
    els.periodLockStatusText.textContent =
      'Currently unlocked. Set a lock date to prevent backdated edits in prior periods.';
    els.periodLockDate.value = todayISO();
  }

  if (latestClose) {
    const floorLabel = formatDateInZone(latestClose.periodEnd, state.user);
    els.periodLockFloorHint.textContent = `Minimum lock date: ${floorLabel} (latest closed fiscal year).`;
    els.periodLockFloorHint.classList.remove('hidden');
    els.unlockPeriodBtn.disabled = true;
    els.unlockPeriodBtn.title = 'Cannot fully unlock because a fiscal year has been closed';
  } else {
    els.periodLockFloorHint.classList.add('hidden');
    els.unlockPeriodBtn.disabled = !lockIso;
    els.unlockPeriodBtn.title = '';
  }

  const fyStartLabel = formatDateInZone(ledger.fiscalYearStart, state.user);
  const fyEndLabel = formatDateInZone(ledger.fiscalYearEnd, state.user);
  els.periodFyLabel.innerHTML = `Active fiscal year: <strong>${escapeHtml(fyStartLabel)} &ndash; ${escapeHtml(fyEndLabel)}</strong>`;

  if (!closes.length) {
    els.periodClosesTbody.innerHTML = `
      <tr>
        <td colspan="4" class="empty-state">No fiscal years closed yet.</td>
      </tr>
    `;
  } else {
    els.periodClosesTbody.innerHTML = closes
      .map((c) => {
        const range = `${formatDateInZone(c.periodStart, state.user)} – ${formatDateInZone(c.periodEnd, state.user)}`;
        const entryCell = c.closingEntryId ? `<span class="code">#${c.closingEntryId}</span>` : '<span class="muted">None ($0)</span>';
        const closedAtLabel = formatDateTimeInZone(c.closedAt, state.user);
        return `
          <tr>
            <td class="code">${escapeHtml(range)}</td>
            <td class="num money">${formatCents(c.netIncomeCents)}</td>
            <td>${entryCell}</td>
            <td><strong>${escapeHtml(c.closedByUsername)}</strong> <span class="muted">· ${escapeHtml(closedAtLabel)}</span></td>
          </tr>
        `;
      })
      .join('');
  }
}

async function loadClosePreview() {
  els.periodClosePreviewBox.innerHTML = '<p class="muted">Loading closing entry preview...</p>';
  els.runYearEndCloseBtn.disabled = true;
  try {
    const preview = await api(ledgerUrl('/api/v1/period/close-preview'));
    latestClosePreview = preview;

    if (preview.alreadyClosed) {
      els.periodClosePreviewBox.innerHTML =
        '<p class="muted">This fiscal year has already been closed.</p>';
      return;
    }

    const nextRange = `${formatDateInZone(preview.nextFiscalYearStart, state.user)} – ${formatDateInZone(preview.nextFiscalYearEnd, state.user)}`;
    if (!preview.lines.length) {
      els.periodClosePreviewBox.innerHTML = `
        <div class="offset-box" style="margin-top: 0;">
          <div class="offset-row">
            <span class="muted">Income &amp; Expense Balances to Close</span>
            <strong>None ($0.00 net income)</strong>
          </div>
          <div class="offset-row">
            <span class="muted">Next Active Fiscal Year</span>
            <strong class="code">${escapeHtml(nextRange)}</strong>
          </div>
        </div>
      `;
    } else {
      const rows = preview.lines
        .map(
          (l) => `
          <tr>
            <td class="code">${escapeHtml(l.accountCode)}</td>
            <td>${escapeHtml(l.accountName)}${l.isRetainedEarnings && preview.retainedEarningsAccount?.willCreate ? ' <span class="badge badge-equity">New</span>' : ''}</td>
            <td class="num money">${l.debitCents ? formatCents(l.debitCents) : ''}</td>
            <td class="num money">${l.creditCents ? formatCents(l.creditCents) : ''}</td>
          </tr>
        `
        )
        .join('');
      els.periodClosePreviewBox.innerHTML = `
        <div class="table-wrap" style="margin-bottom: 10px;">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Account</th>
                <th class="num">Debit</th>
                <th class="num">Credit</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
              <tr class="total-row">
                <td colspan="2">Closing Entry Totals (Net Income: ${formatCents(preview.netIncomeCents)})</td>
                <td class="num money">${formatCents(preview.totalDebitCents)}</td>
                <td class="num money">${formatCents(preview.totalCreditCents)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p class="field-hint">
          Closing will post this balanced entry on ${escapeHtml(formatDateInZone(preview.periodEnd, state.user))},
          lock the period through that date, and advance the active fiscal year to <strong>${escapeHtml(nextRange)}</strong>.
        </p>
      `;
    }
    els.runYearEndCloseBtn.disabled = false;
  } catch (err) {
    els.periodClosePreviewBox.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

const periodsManager = initPeriodsManager({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
    renderPeriodDialogState();
  },
  onJumpAction(action) {
    if (action === 'year_end_close') {
      els.periodCloseForm?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (action === 'reconcile') {
      activateTab('accounts');
    } else if (action === 'recurring') {
      activateTab('transactions');
      document.getElementById('open-recurring-btn')?.click();
    } else if (action === 'adjusting') {
      activateTab('transactions');
      document.getElementById('open-adjusting-btn')?.click();
    } else if (action === 'trial_balance') {
      activateTab('reports');
      document.querySelector('[data-report-type="trial-balance"]')?.click();
    }
  },
});

const assetsUI = initAssetsUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});

const payablesUI = initPayablesUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
  todayISO,
  getAccounts: () => state.accounts || [],
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});

const receivablesUI = initReceivablesUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
  todayISO,
  getAccounts: () => state.accounts || [],
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});

const enterpriseUI = initEnterpriseUI({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  formatCents,
  todayISO,
  getAccounts: () => state.accounts || [],
  getCurrentUser: () => state.user,
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});

const taxUI = initTaxUI({
  getState: () => state,
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  onStateUpdated(nextState) {
    applyStateFromResponse(nextState);
    renderAll();
  },
});


const novatedLeaseUI = initNovatedLeaseUI({
  getState: () => state,
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
});

els.txTaxCode?.addEventListener('change', updateQuickTxPreview);
els.txPriceMode?.addEventListener('change', () => {
  els.txPriceMode.dataset.userTouched = '1';
  updateQuickTxPreview();
});

let activeOpsSubtab = 'periods';
const opsSubtabBtns = document.querySelectorAll('[data-ops-subtab]');
const opsContextBtns = document.querySelectorAll('[data-ops-context]');
const opsNavGroups = document.querySelectorAll('[data-ops-group-context]');

const ENTERPRISE_SUBTABS = new Set(['enterprise', 'approvals']);
const ENTERPRISE_TITLES = {
  enterprise: '4-Eyes Approvals & Internal Controls',
  approvals: '4-Eyes Approvals & Internal Controls',
};

function applyOperationsContextFilter(context) {
  const clean = context === 'business' || context === 'personal' ? context : 'all';
  try {
    localStorage.setItem('entry.opsContext', clean);
  } catch {
    // ignore storage errors
  }
  for (const btn of opsContextBtns) {
    btn.classList.toggle('active', btn.dataset.opsContext === clean);
  }
  for (const grp of opsNavGroups) {
    const grpCtx = grp.dataset.opsGroupContext || 'all';
    const visible = clean === 'all' || grpCtx === 'all' || grpCtx === clean;
    grp.classList.toggle('hidden', !visible);
  }
}

for (const btn of opsContextBtns) {
  btn.addEventListener('click', () => applyOperationsContextFilter(btn.dataset.opsContext));
}
try {
  applyOperationsContextFilter(localStorage.getItem('entry.opsContext') || 'all');
} catch {
  applyOperationsContextFilter('all');
}

async function activateOperationsSubtab(name) {
  const normalized = name === 'enterprise' ? 'approvals' : name;
  activeOpsSubtab = normalized;
  const isEnterpriseView = ENTERPRISE_SUBTABS.has(normalized);
  for (const btn of opsSubtabBtns) {
    const isActive = btn.dataset.opsSubtab === normalized;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  }
  document.getElementById('period-dialog')?.classList.toggle('hidden', normalized !== 'periods');
  document.getElementById('assets-dialog')?.classList.toggle('hidden', normalized !== 'assets');
  document.getElementById('enterprise-dialog')?.classList.toggle('hidden', !isEnterpriseView);
  document.getElementById('tax-dialog')?.classList.toggle('hidden', normalized !== 'tax');
  document.getElementById('novated-leases-dialog')?.classList.toggle('hidden', normalized !== 'novated-leases');

  if (normalized === 'periods') {
    await openPeriodControlsDialog();
  } else if (normalized === 'assets') {
    await assetsUI.openDialog();
  } else if (isEnterpriseView) {
    await enterpriseUI.openDialog();
    const titleEl = document.getElementById('enterprise-dialog-title');
    if (titleEl && ENTERPRISE_TITLES[normalized]) {
      titleEl.textContent = ENTERPRISE_TITLES[normalized];
    }
    const tabMap = {
      approvals: 'tab-ent-approvals',
    };
    const innerTabBtn = document.getElementById(tabMap[normalized] || 'tab-ent-approvals');
    if (innerTabBtn) innerTabBtn.click();
  } else if (normalized === 'tax') {
    taxUI.openDialog();
  } else if (normalized === 'novated-leases') {
    await novatedLeaseUI.openDialog();
  }
}

for (const btn of opsSubtabBtns) {
  btn.addEventListener('click', () => activateOperationsSubtab(btn.dataset.opsSubtab));
}

async function openPeriodControlsDialog() {
  const canLock = hasPerm('period.lock');
  const canClose = hasPerm('period.close_year');
  els.periodCloseDesc.value = '';
  const postRevCheckbox = document.getElementById('period-close-post-reversals');
  if (postRevCheckbox) postRevCheckbox.checked = true;
  renderPeriodDialogState();
  els.periodLockDate.disabled = !canLock;
  els.savePeriodLockBtn.disabled = !canLock;
  if (!canLock) els.unlockPeriodBtn.disabled = true;
  els.periodCloseForm.classList.toggle('hidden', !canClose);
  const tasks = [periodsManager.loadFiscalPeriods()];
  if (canClose) {
    tasks.push(loadClosePreview());
  } else {
    els.periodClosePreviewBox.innerHTML =
      '<p class="muted">Year-End Close requires the <code>period.close_year</code> permission (Controller or Administrator).</p>';
  }
  await Promise.all(tasks);
}

els.periodLockForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!els.periodLockDate.value) {
    showToast('Select a date to lock through.', 'err');
    return;
  }
  els.savePeriodLockBtn.disabled = true;
  try {
    const data = await api(ledgerUrl('/api/v1/period/lock'), {
      method: 'PUT',
      body: JSON.stringify({
        lockThroughDate: localDateToUtcIso(els.periodLockDate.value, userTimezone()),
      }),
    });
    applyStateFromResponse(data);
    renderAll();
    renderPeriodDialogState();
    showToast(
      `Period locked through ${formatDateInZone(state.activeLedger.lockThroughDate, state.user)}.`,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.savePeriodLockBtn.disabled = false;
  }
});

els.unlockPeriodBtn?.addEventListener('click', async () => {
  els.unlockPeriodBtn.disabled = true;
  try {
    const data = await api(ledgerUrl('/api/v1/period/lock'), {
      method: 'PUT',
      body: JSON.stringify({ lockThroughDate: '' }),
    });
    applyStateFromResponse(data);
    renderAll();
    renderPeriodDialogState();
    showToast('Accounting period unlocked.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
    renderPeriodDialogState();
  }
});

els.periodCloseForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ledger = state.activeLedger;
  if (!ledger || !latestClosePreview || latestClosePreview.alreadyClosed) return;
  const endLabel = formatDateInZone(latestClosePreview.periodEnd, state.user);
  if (
    !window.confirm(
      `Close fiscal year ending ${endLabel}? This will post the closing entry to Retained Earnings, lock the period through ${endLabel}, and advance to the next fiscal year.`
    )
  ) {
    return;
  }

  els.runYearEndCloseBtn.disabled = true;
  els.runYearEndCloseBtn.textContent = 'Closing Fiscal Year...';
  try {
    const postRevCheckbox = document.getElementById('period-close-post-reversals');
    const data = await api(ledgerUrl('/api/v1/period/close-year'), {
      method: 'POST',
      body: JSON.stringify({
        periodEnd: latestClosePreview.periodEnd,
        description: els.periodCloseDesc.value.trim(),
        postAutoReversals: postRevCheckbox ? postRevCheckbox.checked : true,
      }),
    });
    applyStateFromResponse(data);
    renderAll();
    renderPeriodDialogState();
    await Promise.all([loadClosePreview(), periodsManager.loadFiscalPeriods()]);
    els.periodCloseDesc.value = '';
    const revSuffix =
      data.autoReversals?.postedCount > 0
        ? ` Posted ${data.autoReversals.postedCount} Day-1 auto-reversing accrual(s).`
        : '';
    showToast(
      (data.closingEntry
        ? `Fiscal year closed (Closing Entry #${data.closingEntry.id}) and all 12 periods locked.`
        : 'Fiscal year closed ($0 net income) and all 12 periods locked.') + revSuffix,
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.runYearEndCloseBtn.disabled = false;
    els.runYearEndCloseBtn.textContent = 'Close Fiscal Year & Lock Period';
  }
});

els.closeOpeningDialog?.addEventListener('click', closeOpeningBalancesInline);

els.openingTbody.addEventListener('input', (e) => {
  const input = e.target.closest('input[data-account-id]');
  if (!input) return;
  const accountId = Number(input.dataset.accountId);
  draftOpeningAmounts.set(accountId, input.value);
  updateOpeningPreview();
});

els.toggleAllTypes.addEventListener('change', () => {
  renderOpeningForm();
});

els.clearOpeningBtn.addEventListener('click', () => {
  draftOpeningAmounts.clear();
  renderOpeningForm();
});

els.openingForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const balances = [];
  for (const acc of state.accounts) {
    if (acc.isSystem) continue;
    const raw = draftOpeningAmounts.get(acc.id) ?? '';
    const parsed = parseInputToCents(raw);
    if (!parsed.valid) {
      showToast(`Invalid amount entered for "${acc.name}". Use up to 2 decimal places.`, 'err');
      return;
    }
    if (parsed.cents !== 0) {
      balances.push({ accountId: acc.id, balanceCents: parsed.cents });
    }
  }

  try {
    const data = await api(ledgerUrl('/api/v1/opening-balances'), {
      method: 'PUT',
      body: JSON.stringify({
        entryDate: localDateToUtcIso(els.openingDate.value || todayISO(), userTimezone()),
        description: els.openingDescription.value.trim() || 'Opening Balances',
        balances,
      }),
    });
    applyStateFromResponse(data);
    syncDraftsFromServer();
    renderAll();
    closeOpeningBalancesInline();
    showToast(
      balances.length
        ? 'Opening balances saved and balanced against Opening Balance Equity.'
        : 'Opening balances cleared.',
      'ok'
    );
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Add / Edit / Archive / Delete Account & Cost Center listeners
els.journalFilterDepartment?.addEventListener('change', renderJournalLedger);

els.accountsShowArchived?.addEventListener('change', renderAccountsTable);

document.getElementById('toggle-add-account-btn')?.addEventListener('click', () => {
  if (!els.addAccountCard) return;
  const isNowHidden = els.addAccountCard.classList.toggle('hidden');
  if (!isNowHidden) {
    els.addAccountCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    document.getElementById('acc-code')?.focus();
  }
});

document.getElementById('close-add-account-btn')?.addEventListener('click', () => {
  els.addAccountCard?.classList.add('hidden');
});

document.getElementById('coa-type-filters')?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-coa-type]');
  if (!btn) return;
  coaUiState.activeType = btn.dataset.coaType || 'all';
  renderAccountsTable();
});

document.getElementById('coa-search')?.addEventListener('input', (e) => {
  coaUiState.search = e.target.value || '';
  renderAccountsTable();
});

document.getElementById('coa-hide-zero')?.addEventListener('change', (e) => {
  coaUiState.hideZero = Boolean(e.target.checked);
  renderAccountsTable();
});

document.getElementById('coa-toggle-groups-btn')?.addEventListener('click', () => {
  const anyCollapsed = coaUiState.collapsedTypes.size > 0 || coaUiState.collapsedParents.size > 0;
  if (anyCollapsed) {
    coaUiState.collapsedTypes.clear();
    coaUiState.collapsedParents.clear();
  } else {
    if (coaUiState.activeType === 'all') {
      for (const grp of COA_TYPE_ORDER) coaUiState.collapsedTypes.add(grp.key);
    }
    for (const acc of state.accounts) {
      if (acc.hasChildren) coaUiState.collapsedParents.add(Number(acc.id));
    }
  }
  renderAccountsTable();
});

els.accountsTbody?.addEventListener('click', (e) => {
  const typeToggle = e.target.closest('[data-coa-toggle-type]');
  if (typeToggle) {
    const key = typeToggle.dataset.coaToggleType;
    if (coaUiState.collapsedTypes.has(key)) {
      coaUiState.collapsedTypes.delete(key);
    } else {
      coaUiState.collapsedTypes.add(key);
    }
    renderAccountsTable();
    return;
  }
  const parentToggle = e.target.closest('button[data-coa-toggle-parent]');
  if (parentToggle) {
    const id = Number(parentToggle.dataset.coaToggleParent);
    if (coaUiState.collapsedParents.has(id)) {
      coaUiState.collapsedParents.delete(id);
    } else {
      coaUiState.collapsedParents.add(id);
    }
    renderAccountsTable();
  }
});

els.accType?.addEventListener('change', () => {
  const nextType = els.accType.value;
  populateParentAccountSelect(els.accParent, nextType, new Set(), '');
  populateSubtypeSelect(els.accSubtype, nextType, '');
  if (els.accNoncashWrap) {
    els.accNoncashWrap.classList.toggle('hidden', nextType !== 'expense');
  }
  if (els.accNoncash && nextType !== 'expense') {
    els.accNoncash.checked = false;
  }
  if (els.accContra) {
    els.accContra.checked =
      els.accSubtype?.value === 'treasury_stock' || els.accSubtype?.value === 'dividends_draws';
  }
});

els.accSubtype?.addEventListener('change', () => {
  if (els.accContra) {
    if (els.accSubtype.value === 'treasury_stock' || els.accSubtype.value === 'dividends_draws') {
      els.accContra.checked = true;
    }
  }
});

els.accountForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const formData = new FormData(els.accountForm);
  const rawParent = formData.get('parentAccountId');
  const rawCashFlow = formData.get('cashFlowBucket');
  const payload = {
    code: formData.get('code'),
    name: formData.get('name'),
    type: formData.get('type'),
    subtype: formData.get('subtype') || '',
    cashFlowBucket: rawCashFlow || '',
    isContra: Boolean(els.accContra?.checked),
    isNonCash: Boolean(els.accNoncash?.checked),
    parentAccountId: rawParent ? Number(rawParent) : null,
  };

  try {
    const data = await api(ledgerUrl('/api/v1/accounts'), {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const prevType = payload.type;
    const prevParent = rawParent || '';
    els.accountForm.reset();
    if (els.accType) els.accType.value = prevType;
    applyStateFromResponse(data);
    renderAll();
    if (els.accParent) els.accParent.value = prevParent;
    showToast(`Added account ${payload.code} ${payload.name}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

function openEditAccountDialog(accountId) {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc || acc.isSystem) return;
  els.editAccId.value = String(acc.id);
  els.editAccCode.value = acc.code;
  els.editAccName.value = acc.name;
  populateSubtypeSelect(els.editAccSubtype, acc.type, acc.subtype);
  if (els.editAccCashflow) els.editAccCashflow.value = acc.cashFlowBucket || 'none';
  if (els.editAccContra) els.editAccContra.checked = Boolean(acc.isContra);
  if (els.editAccNoncashWrap) {
    els.editAccNoncashWrap.classList.toggle('hidden', acc.type !== 'expense');
  }
  if (els.editAccNoncash) els.editAccNoncash.checked = Boolean(acc.isNonCash);
  if (els.editAccActive) els.editAccActive.checked = acc.isActive !== false;
  const isAdminDuty =
    String(state.user?.activeDuty || '').toLowerCase() === 'admin' ||
    String(state.user?.role || '').toLowerCase() === 'admin';
  if (els.editAccIsControl) {
    els.editAccIsControl.checked = Boolean(acc.isControlAccount);
    els.editAccIsControl.disabled = !isAdminDuty;
  }
  if (els.editAccOwnerModule) {
    els.editAccOwnerModule.value = acc.ownerModuleKey || '';
    els.editAccOwnerModule.disabled = !isAdminDuty || !acc.isControlAccount;
  }
  if (els.editAccAllowOverride) {
    els.editAccAllowOverride.checked = acc.allowManualOverride !== false;
    els.editAccAllowOverride.disabled = !isAdminDuty || !acc.isControlAccount;
  }
  if (els.editAccControlNote) {
    els.editAccControlNote.textContent = isAdminDuty
      ? 'Control accounts restrict direct manual journals and tie out to their owning Tier 3 subledger module.'
      : 'Switch to Admin Duty (ERP Admin or Entry.Books Module Admin) to modify Control Account settings.';
  }
  const excludeIds = new Set([acc.id, ...(acc.descendantIds || [])]);
  populateParentAccountSelect(
    els.editAccParent,
    acc.type,
    excludeIds,
    acc.parentAccountId ? String(acc.parentAccountId) : ''
  );
  els.editAccountDialog.showModal();
  els.editAccName.focus();
}

els.closeEditAccountDialog?.addEventListener('click', () => els.editAccountDialog.close());
els.cancelEditAccountBtn?.addEventListener('click', () => els.editAccountDialog.close());
els.editAccountDialog?.addEventListener('click', (e) => {
  if (e.target === els.editAccountDialog) els.editAccountDialog.close();
});

els.editAccIsControl?.addEventListener('change', () => {
  const enabled = Boolean(els.editAccIsControl.checked);
  if (els.editAccOwnerModule) els.editAccOwnerModule.disabled = !enabled;
  if (els.editAccAllowOverride) els.editAccAllowOverride.disabled = !enabled;
});

els.editAccountForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(els.editAccId.value);
  if (!id) return;
  const rawParent = els.editAccParent.value;
  const isAdminDuty =
    String(state.user?.activeDuty || '').toLowerCase() === 'admin' ||
    String(state.user?.role || '').toLowerCase() === 'admin';
  const payload = {
    code: els.editAccCode.value.trim(),
    name: els.editAccName.value.trim(),
    subtype: els.editAccSubtype?.value || '',
    cashFlowBucket: els.editAccCashflow?.value || '',
    isContra: Boolean(els.editAccContra?.checked),
    isNonCash: Boolean(els.editAccNoncash?.checked),
    isActive: Boolean(els.editAccActive?.checked),
    parentAccountId: rawParent ? Number(rawParent) : null,
  };
  if (isAdminDuty && els.editAccIsControl) {
    payload.isControlAccount = Boolean(els.editAccIsControl.checked);
    payload.ownerModuleKey = payload.isControlAccount ? els.editAccOwnerModule?.value || '' : null;
    payload.allowManualOverride = Boolean(els.editAccAllowOverride?.checked);
  }
  els.saveEditAccountBtn.disabled = true;
  try {
    let data;
    try {
      data = await api(ledgerUrl(`/api/v1/accounts/${id}`), {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (err?.code === 'CONTROL_ACCOUNT_CONFIRMATION_REQUIRED' || err?.payload?.code === 'CONTROL_ACCOUNT_CONFIRMATION_REQUIRED') {
        const confirmed = window.confirm(
          `${err.message}\n\nHave you verified that this account's balance ties out to the owning subledger?`
        );
        if (!confirmed) return;
        data = await api(ledgerUrl(`/api/v1/accounts/${id}`), {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, confirmNonZeroBalance: true }),
        });
      } else {
        throw err;
      }
    }
    applyStateFromResponse(data);
    els.editAccountDialog.close();
    renderAll();
    showToast(`Updated account ${payload.code} ${payload.name}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    els.saveEditAccountBtn.disabled = false;
  }
});

els.accountsTbody.addEventListener('click', async (e) => {
  const viewBtn = e.target.closest('[data-view-account-ledger]');
  if (viewBtn) {
    openAccountLedger(Number(viewBtn.dataset.viewAccountLedger));
    return;
  }

  const reconcileBtn = e.target.closest('button[data-reconcile-account]');
  if (reconcileBtn) {
    reconciliationUI.openReconcileDialog(Number(reconcileBtn.dataset.reconcileAccount));
    return;
  }

  const editBtn = e.target.closest('button[data-edit-account]');
  if (editBtn) {
    openEditAccountDialog(Number(editBtn.dataset.editAccount));
    return;
  }

  const archiveBtn = e.target.closest('button[data-toggle-account-active]');
  if (archiveBtn) {
    const accountId = Number(archiveBtn.dataset.toggleAccountActive);
    const nextActive = archiveBtn.dataset.nextActive === '1';
    try {
      const data = await api(ledgerUrl(`/api/v1/accounts/${accountId}`), {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      applyStateFromResponse(data);
      renderAll();
      showToast(nextActive ? 'Account restored.' : 'Account archived.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  const btn = e.target.closest('button[data-delete-account]');
  if (!btn) return;

  const accountId = Number(btn.dataset.deleteAccount);
  try {
    const data = await api(ledgerUrl(`/api/v1/accounts/${accountId}`), { method: 'DELETE' });
    draftOpeningAmounts.delete(accountId);
    applyStateFromResponse(data);
    renderAll();
    showToast('Account deleted.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Cost Centers & Tags listeners
els.departmentForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(els.departmentForm);
  const payload = {
    code: fd.get('code'),
    name: fd.get('name'),
    description: fd.get('description'),
  };
  try {
    const data = await api(ledgerUrl('/api/v1/departments'), {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.departmentForm.reset();
    applyStateFromResponse(data);
    renderAll();
    showToast(`Added tag "${payload.name}".`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

els.departmentsList?.addEventListener('click', async (e) => {
  const toggleBtn = e.target.closest('button[data-toggle-dept-active]');
  if (toggleBtn) {
    const id = Number(toggleBtn.dataset.toggleDeptActive);
    const nextActive = toggleBtn.dataset.nextActive === '1';
    try {
      const data = await api(ledgerUrl(`/api/v1/departments/${id}`), {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      applyStateFromResponse(data);
      renderAll();
      showToast(nextActive ? 'Tag restored.' : 'Tag archived.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  const delBtn = e.target.closest('button[data-delete-dept]');
  if (!delBtn) return;
  const id = Number(delBtn.dataset.deleteDept);
  try {
    const data = await api(ledgerUrl(`/api/v1/departments/${id}`), { method: 'DELETE' });
    applyStateFromResponse(data);
    renderAll();
    showToast('Tag deleted.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/v1/auth/me');
    if (!me.authenticated) {
      showAuthView();
      return;
    }
    if (me.mode === 'catalog') {
      window.location.assign('/systems');
      return;
    }
    state.user = me.user;
    state.activeSystem = me.system || null;
    renderEnvironmentBanner(state.activeSystem);
    applyTheme(state.user?.theme || 'light', { timezone: state.user?.timezone });
    if (
      Array.isArray(state.user?.permissions) &&
      !state.user.permissions.includes('ledger.view')
    ) {
      window.location.replace('/settings');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const paramLedgerId = params.get('ledgerId');
    await loadState(paramLedgerId ? Number(paramLedgerId) : undefined);
    showAppView();
    const paramTab = params.get('tab');
    if (paramTab && els.panels[paramTab]) {
      activateTab(paramTab);
      if (paramTab === 'reports') {
        reportsUI?.openReportsTab();
      }
    }
  } catch (err) {
    showAuthView();
    els.authError.textContent = err.message;
    els.authError.classList.remove('hidden');
  }
}

// Auth mode tab switcher (ERP System vs Catalog Admin)
for (const btn of els.authModeBtns || []) {
  btn.addEventListener('click', () => setAuthLoginMode(btn.dataset.authMode, { focus: true }));
}
for (const btn of els.authDutyBtns || []) {
  btn.addEventListener('click', () => setAuthDuty(btn.dataset.authDuty));
}

// Auth listeners
els.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.authError.classList.add('hidden');

  const username = els.authUsername.value.trim();
  const password = els.authPassword.value;
  const rawSystemVal = els.authSystem?.value || '';
  const isCatalogLogin = authLoginMode === 'catalog';

  if (!isCatalogLogin && !rawSystemVal) {
    els.authError.textContent =
      'No bookkeeping system is selected. Switch to the Catalog Admin tab to create one first.';
    els.authError.classList.remove('hidden');
    return;
  }

  try {
    const payload = isCatalogLogin
      ? { mode: 'catalog', username, password }
      : { systemSlug: rawSystemVal, ledgerId: rawSystemVal, username, password, duty: authDuty };
    const res = await api('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (isCatalogLogin || res.mode === 'catalog') {
      if (isEmbeddedInTutorial) {
        window.parent.postMessage(
          { type: 'ENTRY_AUTH_CHANGED', authenticated: true, mode: 'catalog' },
          window.location.origin
        );
      }
      window.location.assign('/systems');
      return;
    }

    state.user = res.user;
    state.activeSystem = res.system || null;
    renderEnvironmentBanner(state.activeSystem);
    applyTheme(state.user?.theme || 'light', { timezone: state.user?.timezone });
    if (
      Array.isArray(state.user?.permissions) &&
      !state.user.permissions.includes('ledger.view')
    ) {
      if (isEmbeddedInTutorial) {
        window.parent.postMessage({ type: 'ENTRY_AUTH_CHANGED', authenticated: true }, window.location.origin);
      }
      window.location.assign('/settings');
      return;
    }
    if (res.activeLedgerId) {
      persistActiveLedger(res.activeLedgerId);
    } else {
      persistActiveLedger('');
    }
    els.authForm.reset();
    if (!isEmbeddedInTutorial && !state.user?.mustChangePassword) {
      window.location.assign('/erp');
      return;
    }
    await loadState(res.activeLedgerId || undefined);
    showAppView();
    showToast(`Signed in as ${state.user.displayName}.`, 'ok');
    if (isEmbeddedInTutorial) {
      window.parent.postMessage({ type: 'ENTRY_AUTH_CHANGED', authenticated: true }, window.location.origin);
    }
  } catch (err) {
    els.authError.textContent = err.message;
    els.authError.classList.remove('hidden');
  }
});

els.logoutBtn.addEventListener('click', async () => {
  try {
    await api('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // proceed to clear client state regardless
  }
  state.user = null;
  showAuthView('You have been signed out.');
  if (isEmbeddedInTutorial) {
    window.parent.postMessage({ type: 'ENTRY_AUTH_CHANGED', authenticated: false }, window.location.origin);
  }
});

if (isEmbeddedInTutorial) {
  window.addEventListener('message', async (event) => {
    if (event.origin !== window.location.origin) return;
    const msg = event.data || {};
    if (msg.type === 'TUTORIAL_RELOAD_STATE') {
      embeddedHighlightedAccountIds = new Set(
        (msg.highlightedAccountIds || []).map((id) => Number(id))
      );
      await loadState(msg.ledgerId ? Number(msg.ledgerId) : undefined);
      renderAccountsTable();
      applyTutorialReportHighlights(embeddedHighlightedAccountIds);
    } else if (msg.type === 'TUTORIAL_PREPARE_JOURNAL') {
      embeddedManualTutorialMode = !msg.empty;
      if (msg.ledgerId && activeLedgerId() !== Number(msg.ledgerId)) {
        await loadState(Number(msg.ledgerId));
      }
      activateTab('transactions');
      setTxMode('custom');
      const count = Math.max(2, Number(msg.lineCount || 2));
      customLines = Array.from({ length: count }, () => ({
        accountId: '',
        memo: '',
        debit: '',
        credit: '',
      }));
      renderCustomLines();
      els.customTxForm?.scrollIntoView({ behavior: 'smooth', block: 'start' });

      if (msg.empty) {
        els.customDate.value = '';
        els.customDescription.value = '';
        window.parent.postMessage(
          { type: 'TUTORIAL_JOURNAL_READY', requestId: msg.requestId || null },
          window.location.origin
        );
      } else {
        const demoSteps = [
          {
            selector: '#custom-date',
            action: 'date',
            label: 'Entry Date',
            value: msg.entryDate || todayISO(),
          },
          {
            selector: '#custom-description',
            action: 'type',
            label: 'Description',
            value: msg.description || '',
          },
        ];
        await runTutorialDemoPlayback(demoSteps, {
          endSelector: '#custom-lines-tbody tr[data-line-index="0"] select[data-field="accountId"]',
        });
      }
    } else if (msg.type === 'TUTORIAL_SET_MANUAL_MODE') {
      embeddedManualTutorialMode = Boolean(msg.active);
    } else if (msg.type === 'TUTORIAL_REQUEST_CUSTOM_LINES') {
      const lines = [];
      for (const raw of customLines) {
        const hasAnyValue =
          raw.accountId || raw.debit.trim() || raw.credit.trim() || raw.memo.trim();
        if (!hasAnyValue) continue;
        const dr = parseInputToCents(raw.debit);
        const cr = parseInputToCents(raw.credit);
        lines.push({
          accountId: Number(raw.accountId),
          debitCents: dr.valid ? dr.cents : 0,
          creditCents: cr.valid ? cr.cents : 0,
          memo: raw.memo.trim(),
        });
      }
      window.parent.postMessage(
        { type: 'ENTRY_CUSTOM_LINES_REPLY', lines },
        window.location.origin
      );
    } else if (msg.type === 'TUTORIAL_OPEN_ACCOUNT') {
      if (msg.accountId) {
        openAccountLedger(Number(msg.accountId));
      }
    } else if (msg.type === 'TUTORIAL_ACTIVATE_TAB') {
      if (msg.tab && els.panels[msg.tab]) {
        activateTab(msg.tab);
        if (msg.tab === 'reports') {
          await reportsUI?.openReportsTab();
          applyTutorialReportHighlights(embeddedHighlightedAccountIds);
        }
      }
    }
  });
}

initA11y();
initTheme({
  onToggle: async (nextTheme) => {
    if (!state.user) return;
    try {
      const data = await api('/api/v1/auth/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ theme: nextTheme }),
      });
      if (data.user) state.user = data.user;
    } catch {
      // Theme already persisted in localStorage
    }
  },
});

document.getElementById('books-try-v2-toggle')?.addEventListener('click', async (event) => {
  event.preventDefault();
  try {
    await fetch('/api/v1/erp/ui-preferences', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      credentials: 'same-origin',
      body: JSON.stringify({ uiVersion: '2.0' }),
    });
  } catch {
    // Navigate to /v2/ even if preference call fails
  }
  window.location.href = '/v2/';
});

bootstrap();
