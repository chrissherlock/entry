import {
  formatDateInZone,
  formatDateTimeInZone,
  localDateToUtcIso,
  todayInZone,
  utcIsoToLocalDateInput,
} from '/time.js';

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
  totals: null,
  openingBalances: { entry: null, balances: [] },
  journalEntries: [],
};

let currentTxMode = 'expense';
const draftOpeningAmounts = new Map();
let customLines = [
  { accountId: '', memo: '', debit: '', credit: '' },
  { accountId: '', memo: '', debit: '', credit: '' },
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
  userName: document.getElementById('user-name'),
  userTz: document.getElementById('user-tz'),
  manageUsersBtn: document.getElementById('manage-users-btn'),
  logoutBtn: document.getElementById('logout-btn'),
  // Systems & topbar
  ledgerSelect: document.getElementById('ledger-select'),
  newSystemBtn: document.getElementById('new-system-btn'),
  systemDialog: document.getElementById('system-dialog'),
  closeSystemDialog: document.getElementById('close-system-dialog'),
  newSystemForm: document.getElementById('new-system-form'),
  newSystemName: document.getElementById('new-system-name'),
  systemsList: document.getElementById('systems-list'),
  balancePill: document.getElementById('balance-pill'),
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
  },
  // Transactions tab
  txModeBtns: document.querySelectorAll('[data-tx-mode]'),
  quickTxForm: document.getElementById('quick-tx-form'),
  txDate: document.getElementById('tx-date'),
  txAmount: document.getElementById('tx-amount'),
  txDescription: document.getElementById('tx-description'),
  txDebitLabel: document.getElementById('tx-debit-label'),
  txCreditLabel: document.getElementById('tx-credit-label'),
  txDebitAccount: document.getElementById('tx-debit-account'),
  txCreditAccount: document.getElementById('tx-credit-account'),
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
  accountForm: document.getElementById('account-form'),
  accountsTbody: document.getElementById('accounts-tbody'),
  tbTotalDebit: document.getElementById('tb-total-debit'),
  tbTotalCredit: document.getElementById('tb-total-credit'),
  tbStatus: document.getElementById('tb-status'),
  // Journal ledger tab
  journalList: document.getElementById('journal-list'),
};

function userTimezone() {
  return state.user?.timezone || 'UTC';
}

function todayISO() {
  return todayInZone(userTimezone());
}

function formatCents(cents) {
  const value = (cents || 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(value);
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
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    showAuthView('Your session has ended. Please sign in again.');
    throw new Error(data.error || 'Authentication required.');
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showAuthView(customHint = '') {
  if (els.systemDialog?.open) els.systemDialog.close();
  if (els.openingDialog?.open) els.openingDialog.close();
  els.appView.classList.add('hidden');
  els.authView.classList.remove('hidden');
  els.authHint.textContent = customHint || 'Sign in to access your bookkeeping systems.';
  els.authError.classList.add('hidden');
  els.authPassword.value = '';
  els.authUsername.focus();
}

function showAppView() {
  els.authView.classList.add('hidden');
  els.appView.classList.remove('hidden');
  renderUserControls();
}

function renderUserControls() {
  const tz = userTimezone();
  els.userName.textContent = state.user?.displayName || state.user?.username || '';
  if (els.userTz) {
    els.userTz.textContent = tz;
  }
  const isAdmin = state.user?.role === 'admin';
  els.manageUsersBtn.classList.toggle('hidden', !isAdmin);
}

function buildGroupedAccountOptions(preferredTypes = null, selectedId = '') {
  const nonSystem = state.accounts.filter((a) => !a.isSystem);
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
      .map(
        (acc) =>
          `<option value="${acc.id}" ${String(acc.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(acc.code)} ${escapeHtml(acc.name)}</option>`
      )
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
  els.statTrial.textContent = formatCents(t.totalDebitCents);

  const ok = t.isTrialBalanceBalanced && t.isAccountingEquationBalanced;
  els.balancePill.textContent = ok ? 'Books Balanced' : 'Out of Balance';
  els.balancePill.className = `pill ${ok ? 'pill-ok' : 'pill-err'}`;
}

/* ---------------- Transactions Tab ---------------- */

function renderQuickTxForm() {
  if (currentTxMode === 'custom') return;
  const cfg = QUICK_MODE_CONFIG[currentTxMode];

  els.txDebitLabel.textContent = cfg.debitLabel;
  els.txCreditLabel.textContent = cfg.creditLabel;
  els.txDescription.placeholder = cfg.placeholder;
  els.quickTxSubmit.textContent = cfg.submitText;

  const prevDebit = els.txDebitAccount.value;
  const prevCredit = els.txCreditAccount.value;

  els.txDebitAccount.innerHTML = buildGroupedAccountOptions(cfg.debitPreferred, prevDebit);
  els.txCreditAccount.innerHTML = buildGroupedAccountOptions(cfg.creditPreferred, prevCredit);

  // Pick sensible defaults if current selection doesn't match preferred types
  const debitAcc = state.accounts.find((a) => String(a.id) === els.txDebitAccount.value);
  if (!debitAcc || !cfg.debitPreferred.includes(debitAcc.type)) {
    const defDebit = state.accounts.find(
      (a) => !a.isSystem && cfg.debitPreferred.includes(a.type)
    );
    if (defDebit) els.txDebitAccount.value = String(defDebit.id);
  }

  const creditAcc = state.accounts.find((a) => String(a.id) === els.txCreditAccount.value);
  if (
    !creditAcc ||
    !cfg.creditPreferred.includes(creditAcc.type) ||
    els.txCreditAccount.value === els.txDebitAccount.value
  ) {
    const defCredit =
      state.accounts.find(
        (a) =>
          !a.isSystem &&
          cfg.creditPreferred.includes(a.type) &&
          String(a.id) !== els.txDebitAccount.value
      ) || state.accounts.find((a) => !a.isSystem && String(a.id) !== els.txDebitAccount.value);
    if (defCredit) els.txCreditAccount.value = String(defCredit.id);
  }

  updateQuickTxPreview();
}

function updateQuickTxPreview() {
  const parsed = parseInputToCents(els.txAmount.value);
  els.txAmount.classList.toggle('invalid', !parsed.valid || parsed.cents < 0);

  if (!parsed.valid || parsed.cents <= 0) {
    els.quickTxPreviewText.textContent = 'Enter a positive amount to preview debits and credits';
    return;
  }

  const drAcc = state.accounts.find((a) => String(a.id) === els.txDebitAccount.value);
  const crAcc = state.accounts.find((a) => String(a.id) === els.txCreditAccount.value);
  const amt = formatCents(parsed.cents);
  const drLabel = drAcc ? `${drAcc.code} ${drAcc.name}` : 'Debit Account';
  const crLabel = crAcc ? `${crAcc.code} ${crAcc.name}` : 'Credit Account';

  els.quickTxPreviewText.textContent = `DR ${drLabel} ${amt}  /  CR ${crLabel} ${amt}`;
}

function renderCustomLines() {
  els.customLinesTbody.innerHTML = customLines
    .map(
      (line, idx) => `
      <tr data-line-index="${idx}">
        <td>
          <select class="line-account-select" data-field="accountId" aria-label="Account for line ${idx + 1}">
            ${buildGroupedAccountOptions(null, line.accountId)}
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
  currentTxMode = mode;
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
          ${line.memo ? `<span class="muted"> — ${escapeHtml(line.memo)}</span>` : ''}
        </td>
        <td class="num money">${line.debitCents ? formatCents(line.debitCents) : ''}</td>
        <td class="num money">${line.creditCents ? formatCents(line.creditCents) : ''}</td>
      </tr>
    `
    )
    .join('');

  const deleteControl =
    entry.entryType === 'standard'
      ? `<button type="button" class="btn-danger-sm" data-delete-entry="${entry.id}">Delete</button>`
      : '';

  const tz = userTimezone();
  const formattedEntryDate = formatDateInZone(entry.entryDate, tz);
  const formattedPostedAt = formatDateTimeInZone(entry.createdAt, tz);
  const author = entry.createdBy;
  const authorLabel = author
    ? author.displayName && author.displayName !== author.username
      ? `${author.displayName} (${author.username})`
      : author.username
    : 'system';

  return `
    <article class="journal-entry">
      <div class="journal-entry-head">
        <div>
          <span class="code" title="UTC: ${escapeHtml(entry.entryDate)}">${escapeHtml(formattedEntryDate)}</span>
          &nbsp;&middot;&nbsp;
          <span class="journal-entry-title">${escapeHtml(entry.description)}</span>
          <span class="entry-posted-at" title="UTC: ${escapeHtml(entry.createdAt)}">
            &nbsp;&middot;&nbsp;Posted ${escapeHtml(formattedPostedAt)} by <strong>${escapeHtml(authorLabel)}</strong>
          </span>
        </div>
        <div class="journal-entry-meta">
          <span class="badge badge-${entry.entryType === 'opening' ? 'equity' : 'asset'}">
            ${escapeHtml(entry.entryType)}
          </span>
          ${deleteControl}
        </div>
      </div>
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
    </article>
  `;
}

function renderRecentTransactions() {
  const recent = state.journalEntries.filter((e) => e.entryType === 'standard').slice(0, 5);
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
    const accounts = state.accounts.filter((a) => a.type === type && !a.isSystem);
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

function openOpeningBalancesDialog() {
  syncDraftsFromServer();
  renderOpeningForm();
  els.openingDialog.showModal();
}

function renderAccountsTable() {
  if (els.openOpeningBtn) {
    els.openOpeningBtn.textContent = state.openingBalances.entry
      ? 'Edit Opening Balances'
      : 'Set Opening Balances';
  }

  const rows = state.accounts.map((acc) => {
    const hasActivity = acc.debitCents > 0 || acc.creditCents > 0;
    const systemTag = acc.isSystem ? '<span class="badge badge-system">System</span>' : '';
    const deleteBtn = acc.isSystem
      ? '<span class="muted">—</span>'
      : `<button
           type="button"
           class="btn-danger-sm"
           data-delete-account="${acc.id}"
           ${hasActivity ? 'disabled title="Clear entries using this account before deleting"' : ''}
         >Delete</button>`;

    return `
      <tr>
        <td class="code">${escapeHtml(acc.code)}</td>
        <td>${escapeHtml(acc.name)}${systemTag}</td>
        <td><span class="badge badge-${acc.type}">${acc.type}</span></td>
        <td class="num money">${acc.debitCents ? formatCents(acc.debitCents) : '—'}</td>
        <td class="num money">${acc.creditCents ? formatCents(acc.creditCents) : '—'}</td>
        <td class="num money"><strong>${formatCents(acc.balanceCents)}</strong></td>
        <td class="num">${deleteBtn}</td>
      </tr>
    `;
  });

  els.accountsTbody.innerHTML = rows.join('');

  if (state.totals) {
    els.tbTotalDebit.textContent = formatCents(state.totals.totalDebitCents);
    els.tbTotalCredit.textContent = formatCents(state.totals.totalCreditCents);
    els.tbStatus.textContent = state.totals.isTrialBalanceBalanced ? 'Balanced' : 'Unbalanced';
  }
}

function renderJournalLedger() {
  if (!state.journalEntries.length) {
    els.journalList.innerHTML = `
      <div class="empty-state">
        No journal entries posted yet. Record a transaction or save your Opening Balances to get started.
      </div>
    `;
    return;
  }

  els.journalList.innerHTML = state.journalEntries.map(renderEntryCard).join('');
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
}

function resetLocalFormsForSystemSwitch() {
  els.txAmount.value = '';
  els.txDescription.value = '';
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
}

function renderSystemControls() {
  const activeId = activeLedgerId();
  els.ledgerSelect.innerHTML = (state.ledgers || [])
    .map(
      (l) =>
        `<option value="${l.id}" ${l.id === activeId ? 'selected' : ''}>${escapeHtml(l.name)}</option>`
    )
    .join('');

  const canDelete = (state.ledgers || []).length > 1;
  els.systemsList.innerHTML = (state.ledgers || [])
    .map((l) => {
      const isActive = l.id === activeId;
      const entryLabel = l.entryCount === 1 ? '1 entry' : `${l.entryCount} entries`;
      return `
        <li class="system-item">
          <div class="system-item-info">
            <span class="system-item-name">${escapeHtml(l.name)}</span>
            <span class="muted">${entryLabel}</span>
          </div>
          <div class="system-item-actions">
            ${
              isActive
                ? '<span class="badge badge-income">Active</span>'
                : `<button type="button" class="btn btn-ghost btn-sm" data-switch-ledger="${l.id}">Switch</button>`
            }
            <button
              type="button"
              class="btn-danger-sm"
              data-delete-ledger="${l.id}"
              ${canDelete ? '' : 'disabled title="At least one bookkeeping system is required"'}
            >Delete</button>
          </div>
        </li>
      `;
    })
    .join('');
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
}

async function loadState(requestedLedgerId) {
  const targetId = requestedLedgerId ?? readPersistedLedgerId();
  let data;
  try {
    const url = targetId
      ? `/api/state?ledgerId=${encodeURIComponent(targetId)}`
      : '/api/state';
    data = await api(url);
  } catch (err) {
    if (targetId) {
      persistActiveLedger('');
      data = await api('/api/state');
    } else {
      throw err;
    }
  }
  state = data;
  persistActiveLedger(state.activeLedger?.id);
  resetLocalFormsForSystemSwitch();
  syncDraftsFromServer();
  renderAll();
}

/* ---------------- Event Listeners ---------------- */

// Tab switching
for (const tab of els.tabs) {
  tab.addEventListener('click', () => activateTab(tab.dataset.tab));
}

// System switcher & New System dialog
els.ledgerSelect.addEventListener('change', async () => {
  const id = Number(els.ledgerSelect.value);
  if (!id || id === activeLedgerId()) return;
  try {
    await loadState(id);
    showToast(`Switched to "${state.activeLedger.name}".`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

els.newSystemBtn.addEventListener('click', () => {
  renderSystemControls();
  els.newSystemForm.reset();
  els.systemDialog.showModal();
  els.newSystemName.focus();
});

els.closeSystemDialog.addEventListener('click', () => {
  els.systemDialog.close();
});

els.systemDialog.addEventListener('click', (e) => {
  if (e.target === els.systemDialog) {
    els.systemDialog.close();
  }
});

els.newSystemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = els.newSystemName.value.trim();
  if (!name) {
    showToast('Enter a name for the new system.', 'err');
    return;
  }

  try {
    const data = await api('/api/ledgers', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    state = data;
    persistActiveLedger(state.activeLedger?.id);
    resetLocalFormsForSystemSwitch();
    syncDraftsFromServer();
    renderAll();
    els.newSystemForm.reset();
    els.systemDialog.close();
    openOpeningBalancesDialog();
    showToast(`Created system "${state.activeLedger.name}". Set your opening balances or close to start logging transactions.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

els.systemsList.addEventListener('click', async (e) => {
  const switchBtn = e.target.closest('button[data-switch-ledger]');
  if (switchBtn) {
    const id = Number(switchBtn.dataset.switchLedger);
    try {
      await loadState(id);
      els.systemDialog.close();
      showToast(`Switched to "${state.activeLedger.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
    return;
  }

  const delBtn = e.target.closest('button[data-delete-ledger]');
  if (delBtn) {
    const id = Number(delBtn.dataset.deleteLedger);
    const target = state.ledgers.find((l) => l.id === id);
    const label = target ? target.name : `System #${id}`;
    if (!window.confirm(`Delete "${label}" and all of its accounts and journal entries?`)) {
      return;
    }
    try {
      const data = await api(`/api/ledgers/${id}`, { method: 'DELETE' });
      state = data;
      persistActiveLedger(state.activeLedger?.id);
      resetLocalFormsForSystemSwitch();
      syncDraftsFromServer();
      renderAll();
      showToast(`Deleted "${label}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  }
});

// Transaction mode switcher
for (const btn of els.txModeBtns) {
  btn.addEventListener('click', () => setTxMode(btn.dataset.txMode));
}

els.txAmount.addEventListener('input', updateQuickTxPreview);
els.txDebitAccount.addEventListener('change', updateQuickTxPreview);
els.txCreditAccount.addEventListener('change', updateQuickTxPreview);

els.quickTxReset.addEventListener('click', () => {
  els.txAmount.value = '';
  els.txDescription.value = '';
  updateQuickTxPreview();
});

els.quickTxForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const parsed = parseInputToCents(els.txAmount.value);
  if (!parsed.valid || parsed.cents <= 0) {
    showToast('Enter a valid amount greater than $0.00.', 'err');
    return;
  }

  const description = els.txDescription.value.trim();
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

  try {
    const data = await api(ledgerUrl('/api/journal-entries'), {
      method: 'POST',
      body: JSON.stringify({
        entryDate: localDateToUtcIso(els.txDate.value || todayISO(), userTimezone()),
        description,
        lines: [
          { accountId: debitAccountId, debitCents: parsed.cents, creditCents: 0 },
          { accountId: creditAccountId, debitCents: 0, creditCents: parsed.cents },
        ],
      }),
    });
    state = data;
    els.txAmount.value = '';
    els.txDescription.value = '';
    renderAll();
    showToast(`Recorded "${description}" (${formatCents(parsed.cents)}).`, 'ok');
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

els.customTxForm.addEventListener('submit', async (e) => {
  e.preventDefault();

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

  try {
    const data = await api(ledgerUrl('/api/journal-entries'), {
      method: 'POST',
      body: JSON.stringify({
        entryDate: localDateToUtcIso(els.customDate.value || todayISO(), userTimezone()),
        description,
        lines,
      }),
    });
    state = data;
    els.customDescription.value = '';
    customLines = [
      { accountId: '', memo: '', debit: '', credit: '' },
      { accountId: '', memo: '', debit: '', credit: '' },
    ];
    renderAll();
    showToast(`Posted journal entry "${description}".`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Delete standard journal entry (works in both Recent Transactions and Journal Ledger)
async function handleDeleteEntryClick(e) {
  const btn = e.target.closest('button[data-delete-entry]');
  if (!btn) return;
  const entryId = Number(btn.dataset.deleteEntry);

  try {
    const data = await api(ledgerUrl(`/api/journal-entries/${entryId}`), { method: 'DELETE' });
    state = data;
    renderAll();
    showToast('Transaction deleted.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
}

els.recentTxList.addEventListener('click', handleDeleteEntryClick);
els.journalList.addEventListener('click', handleDeleteEntryClick);

// Opening balances modal listeners
els.openOpeningBtn.addEventListener('click', openOpeningBalancesDialog);

els.closeOpeningDialog.addEventListener('click', () => {
  els.openingDialog.close();
});

els.openingDialog.addEventListener('click', (e) => {
  if (e.target === els.openingDialog) {
    els.openingDialog.close();
  }
});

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
    const data = await api(ledgerUrl('/api/opening-balances'), {
      method: 'PUT',
      body: JSON.stringify({
        entryDate: localDateToUtcIso(els.openingDate.value || todayISO(), userTimezone()),
        description: els.openingDescription.value.trim() || 'Opening Balances',
        balances,
      }),
    });
    state = data;
    syncDraftsFromServer();
    renderAll();
    els.openingDialog.close();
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

// Add / Delete Account listeners
els.accountForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const formData = new FormData(els.accountForm);
  const payload = {
    code: formData.get('code'),
    name: formData.get('name'),
    type: formData.get('type'),
  };

  try {
    const data = await api(ledgerUrl('/api/accounts'), {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.accountForm.reset();
    state = data;
    renderAll();
    showToast(`Added account ${payload.code} ${payload.name}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

els.accountsTbody.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-delete-account]');
  if (!btn) return;

  const accountId = Number(btn.dataset.deleteAccount);
  try {
    const data = await api(ledgerUrl(`/api/accounts/${accountId}`), { method: 'DELETE' });
    draftOpeningAmounts.delete(accountId);
    state = data;
    renderAll();
    showToast('Account deleted.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated) {
      showAuthView();
      return;
    }
    state.user = me.user;
    await loadState();
    showAppView();
  } catch (err) {
    showAuthView();
    els.authError.textContent = err.message;
    els.authError.classList.remove('hidden');
  }
}

// Auth listeners
els.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.authError.classList.add('hidden');

  const username = els.authUsername.value.trim();
  const password = els.authPassword.value;

  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    state.user = res.user;
    els.authForm.reset();
    await loadState();
    showAppView();
    showToast(`Signed in as ${state.user.displayName}.`, 'ok');
  } catch (err) {
    els.authError.textContent = err.message;
    els.authError.classList.remove('hidden');
  }
});

els.logoutBtn.addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // proceed to clear client state regardless
  }
  state.user = null;
  showAuthView('You have been signed out.');
});

bootstrap();
