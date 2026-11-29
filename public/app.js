const GROUP_ORDER = ['asset', 'liability', 'equity', 'income', 'expense'];
const BALANCE_SHEET_TYPES = new Set(['asset', 'liability', 'equity']);
const GROUP_LABELS = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expenses',
};

let state = {
  accounts: [],
  totals: null,
  openingBalances: { entry: null, balances: [] },
  journalEntries: [],
};

// Track unsaved opening input strings by accountId so toggling filter preserves edits
const draftOpeningAmounts = new Map();

const els = {
  balancePill: document.getElementById('balance-pill'),
  statAssets: document.getElementById('stat-assets'),
  statLiabilities: document.getElementById('stat-liabilities'),
  statEquity: document.getElementById('stat-equity'),
  statTrial: document.getElementById('stat-trial'),
  toast: document.getElementById('toast'),
  tabs: document.querySelectorAll('.tab'),
  panels: {
    opening: document.getElementById('panel-opening'),
    accounts: document.getElementById('panel-accounts'),
    journal: document.getElementById('panel-journal'),
  },
  toggleAllTypes: document.getElementById('toggle-all-types'),
  openingForm: document.getElementById('opening-form'),
  openingDate: document.getElementById('opening-date'),
  openingDescription: document.getElementById('opening-description'),
  openingTbody: document.getElementById('opening-tbody'),
  previewEntered: document.getElementById('preview-entered'),
  previewOffset: document.getElementById('preview-offset'),
  previewTotal: document.getElementById('preview-total'),
  clearOpeningBtn: document.getElementById('clear-opening-btn'),
  accountForm: document.getElementById('account-form'),
  accountsTbody: document.getElementById('accounts-tbody'),
  tbTotalDebit: document.getElementById('tb-total-debit'),
  tbTotalCredit: document.getElementById('tb-total-credit'),
  tbStatus: document.getElementById('tb-status'),
  journalList: document.getElementById('journal-list'),
};

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function syncDraftsFromServer() {
  draftOpeningAmounts.clear();
  for (const item of state.openingBalances.balances || []) {
    draftOpeningAmounts.set(item.accountId, centsToInputString(item.balanceCents));
  }
  if (state.openingBalances.entry) {
    els.openingDate.value = state.openingBalances.entry.entryDate;
    els.openingDescription.value = state.openingBalances.entry.description;
    // Automatically expand toggle if any income/expense account has an opening balance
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
}

function renderSummary() {
  const t = state.totals;
  if (!t) return;

  els.statAssets.textContent = formatCents(t.assetsCents);
  els.statLiabilities.textContent = formatCents(t.liabilitiesCents);
  els.statEquity.textContent = formatCents(t.equityCents);
  els.statTrial.textContent = `${formatCents(t.totalDebitCents)} / ${formatCents(t.totalCreditCents)}`;

  const ok = t.isTrialBalanceBalanced && t.isAccountingEquationBalanced;
  els.balancePill.textContent = ok ? 'Books Balanced' : 'Out of Balance';
  els.balancePill.className = `pill ${ok ? 'pill-ok' : 'pill-err'}`;
}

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

function renderAccountsTable() {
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
        No journal entries posted yet. Enter and save your Opening Balances to create your first
        double-entry journal record.
      </div>
    `;
    return;
  }

  els.journalList.innerHTML = state.journalEntries
    .map((entry) => {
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

      return `
        <article class="journal-entry">
          <div class="journal-entry-head">
            <div>
              <span class="code">${escapeHtml(entry.entryDate)}</span>
              &nbsp;&middot;&nbsp;
              <span class="journal-entry-title">${escapeHtml(entry.description)}</span>
            </div>
            <span class="badge badge-${entry.entryType === 'opening' ? 'equity' : 'asset'}">
              ${escapeHtml(entry.entryType)}
            </span>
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
    })
    .join('');
}

function renderAll() {
  renderSummary();
  renderOpeningForm();
  renderAccountsTable();
  renderJournalLedger();
}

async function loadState() {
  const data = await api('/api/state');
  state = data;
  syncDraftsFromServer();
  renderAll();
}

// Tab switching
for (const tab of els.tabs) {
  tab.addEventListener('click', () => {
    const target = tab.dataset.tab;
    for (const t of els.tabs) {
      const active = t === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    }
    for (const [name, panel] of Object.entries(els.panels)) {
      panel.classList.toggle('hidden', name !== target);
    }
  });
}

// Live preview on opening balance input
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

// Save opening balances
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
    const data = await api('/api/opening-balances', {
      method: 'PUT',
      body: JSON.stringify({
        entryDate: els.openingDate.value || todayISO(),
        description: els.openingDescription.value.trim() || 'Opening Balances',
        balances,
      }),
    });
    state = data;
    syncDraftsFromServer();
    renderAll();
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

// Add new account
els.accountForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const formData = new FormData(els.accountForm);
  const payload = {
    code: formData.get('code'),
    name: formData.get('name'),
    type: formData.get('type'),
  };

  try {
    await api('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.accountForm.reset();
    const data = await api('/api/state');
    state = data;
    renderAll();
    showToast(`Added account ${payload.code} ${payload.name}.`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Delete unused account
els.accountsTbody.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-delete-account]');
  if (!btn) return;

  const accountId = Number(btn.dataset.deleteAccount);
  try {
    await api(`/api/accounts/${accountId}`, { method: 'DELETE' });
    draftOpeningAmounts.delete(accountId);
    const data = await api('/api/state');
    state = data;
    renderAll();
    showToast('Account deleted.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

loadState().catch((err) => showToast(err.message, 'err'));
