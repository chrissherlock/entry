/**
 * Live Quick Expense / Income / Transfer Slide-Over Drawer for /v2/ (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/record-transaction-drawer.js`)
 *
 * Posts balanced integer-cent double-entry journals directly to POST /api/v1/journal-entries.
 * Zero inline event handlers, strict CSP compliance, >= 44px touch targets.
 */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(cents, currency = 'AUD') {
  const amount = Number(cents || 0) / 100;
  try {
    return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

function todayLocalIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const MODE_META = Object.freeze({
  expense: {
    label: 'Expense',
    submitLabel: 'Record Expense',
    primaryLabel: 'Expense Category',
    secondaryLabel: 'Paid From (Bank / Card)',
    primaryTypes: ['expense'],
    secondaryTypes: ['asset', 'liability'],
    descPlaceholder: 'e.g. Groceries, fuel, software subscription',
  },
  income: {
    label: 'Income',
    submitLabel: 'Record Income',
    primaryLabel: 'Income Category',
    secondaryLabel: 'Deposited Into (Bank / Cash)',
    primaryTypes: ['income'],
    secondaryTypes: ['asset'],
    descPlaceholder: 'e.g. Salary, client invoice payment, interest',
  },
  transfer: {
    label: 'Transfer',
    submitLabel: 'Record Transfer',
    primaryLabel: 'Transfer To',
    secondaryLabel: 'Transfer From',
    primaryTypes: ['asset', 'liability'],
    secondaryTypes: ['asset', 'liability'],
    descPlaceholder: 'e.g. Move savings to offset account',
  },
});

export async function openRecordTransactionDrawer({
  accounts: providedAccounts = null,
  currency = 'AUD',
  initialMode = 'expense',
  onSaved = null,
} = {}) {
  let accounts = Array.isArray(providedAccounts) ? providedAccounts : null;
  if (!accounts) {
    try {
      const res = await fetch('/api/v1/accounts', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        accounts = Array.isArray(data?.accounts) ? data.accounts : Array.isArray(data) ? data : [];
      }
    } catch {
      accounts = [];
    }
  }
  const activeAccounts = (accounts || []).filter((a) => a.isActive !== false && a.is_active !== 0);

  let mode = MODE_META[initialMode] ? initialMode : 'expense';
  const prevFocused = document.activeElement;

  const existing = document.getElementById('v2-tx-drawer-backdrop');
  if (existing) existing.remove();

  const backdrop = document.createElement('div');
  backdrop.id = 'v2-tx-drawer-backdrop';
  backdrop.className = 'v2-drawer-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'v2-tx-drawer-title');

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKeyDown);
    if (prevFocused && typeof prevFocused.focus === 'function') prevFocused.focus();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const optionsFor = (allowedTypes, fallbackAll = true) => {
    const matched = activeAccounts.filter((a) => allowedTypes.includes(String(a.type || '').toLowerCase()));
    const list = matched.length || !fallbackAll ? matched : activeAccounts;
    return list
      .map(
        (a) =>
          `<option value="${esc(a.id)}">${a.code ? `${esc(a.code)} · ` : ''}${esc(a.name)}</option>`
      )
      .join('');
  };

  let dateVal = todayLocalIso();
  let amountVal = '';
  let descVal = '';
  let merchantVal = '';

  const renderDrawer = () => {
    const meta = MODE_META[mode];
    const primaryOpts = optionsFor(meta.primaryTypes);
    const secondaryOpts = optionsFor(meta.secondaryTypes);

    backdrop.innerHTML = `<div class="v2-drawer">
      <div class="v2-drawer-header">
        <div>
          <h2 id="v2-tx-drawer-title" style="margin:0;font-size:var(--text-lg);">Record ${esc(meta.label)}</h2>
          <p class="v2-muted" style="margin:2px 0 0;">Posts a balanced double-entry transaction to Entry.Books.</p>
        </div>
        <button type="button" class="v2-btn v2-btn--ghost" id="v2-tx-close-btn" aria-label="Close drawer">Close</button>
      </div>
      <form id="v2-tx-form" class="v2-drawer-body" novalidate>
        <div class="v2-segmented-tabs" role="tablist" aria-label="Transaction type" style="margin-bottom:0;padding-bottom:8px;">
          ${Object.entries(MODE_META)
            .map(
              ([k, m]) =>
                `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${mode === k ? 'true' : 'false'}" data-tx-mode="${esc(k)}">${esc(m.label)}</button>`
            )
            .join('')}
        </div>

        <div id="v2-tx-error" class="entry-control-evidence entry-control-evidence--danger" role="alert" hidden></div>

        <div class="v2-form-grid">
          <div class="v2-field">
            <label for="v2-tx-date">Date</label>
            <input id="v2-tx-date" class="v2-input" type="date" value="${esc(dateVal)}" required />
          </div>
          <div class="v2-field">
            <label for="v2-tx-amount">Amount (${esc(currency)})</label>
            <input id="v2-tx-amount" class="v2-input v2-num" type="number" step="0.01" min="0.01" placeholder="0.00" value="${esc(amountVal)}" required />
          </div>
        </div>

        <div class="v2-field">
          <label for="v2-tx-desc">Description</label>
          <input id="v2-tx-desc" class="v2-input" type="text" maxlength="200" placeholder="${esc(meta.descPlaceholder)}" value="${esc(descVal)}" required />
        </div>

        <div class="v2-field">
          <label for="v2-tx-merchant">Merchant / Payee (optional)</label>
          <input id="v2-tx-merchant" class="v2-input" type="text" maxlength="120" placeholder="e.g. Woolworths, Telstra, Bunnings" value="${esc(merchantVal)}" />
        </div>

        <div class="v2-field">
          <label for="v2-tx-primary-acc">${esc(meta.primaryLabel)}</label>
          <select id="v2-tx-primary-acc" class="v2-input" required>${primaryOpts}</select>
        </div>

        <div class="v2-field">
          <label for="v2-tx-secondary-acc">${esc(meta.secondaryLabel)}</label>
          <select id="v2-tx-secondary-acc" class="v2-input" required>${secondaryOpts}</select>
        </div>

        <div id="v2-tx-preview" class="entry-control-evidence" style="font-size:var(--text-xs);"></div>

        <div class="v2-drawer-footer" style="padding:16px 0 0;margin-top:auto;">
          <button type="button" class="v2-btn v2-btn--ghost" id="v2-tx-cancel-btn">Cancel</button>
          <button type="submit" class="v2-btn v2-btn--primary" id="v2-tx-submit-btn">${esc(meta.submitLabel)}</button>
        </div>
      </form>
    </div>`;

    const primarySel = backdrop.querySelector('#v2-tx-primary-acc');
    const secondarySel = backdrop.querySelector('#v2-tx-secondary-acc');
    if (mode === 'transfer' && primarySel && secondarySel && secondarySel.options.length > 1) {
      secondarySel.selectedIndex = 1;
    }

    const updatePreview = () => {
      const amtInput = backdrop.querySelector('#v2-tx-amount');
      const previewEl = backdrop.querySelector('#v2-tx-preview');
      if (!previewEl) return;
      const cents = Math.round(Number(amtInput?.value || 0) * 100);
      const pName = primarySel?.selectedOptions?.[0]?.textContent || meta.primaryLabel;
      const sName = secondarySel?.selectedOptions?.[0]?.textContent || meta.secondaryLabel;
      const drName = mode === 'income' ? sName : pName;
      const crName = mode === 'income' ? pName : sName;
      const amtText = cents > 0 ? fmtMoney(cents, currency) : fmtMoney(0, currency);
      previewEl.innerHTML = `<strong>Journal Preview:</strong> Dr ${esc(drName)} (${esc(amtText)}) / Cr ${esc(crName)} (${esc(amtText)})`;
    };
    updatePreview();

    backdrop.querySelector('#v2-tx-amount')?.addEventListener('input', (e) => {
      amountVal = e.target.value;
      updatePreview();
    });
    backdrop.querySelector('#v2-tx-date')?.addEventListener('input', (e) => {
      dateVal = e.target.value;
    });
    backdrop.querySelector('#v2-tx-desc')?.addEventListener('input', (e) => {
      descVal = e.target.value;
    });
    backdrop.querySelector('#v2-tx-merchant')?.addEventListener('input', (e) => {
      merchantVal = e.target.value;
    });
    primarySel?.addEventListener('change', updatePreview);
    secondarySel?.addEventListener('change', updatePreview);

    backdrop.querySelectorAll('[data-tx-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.getAttribute('data-tx-mode');
        renderDrawer();
      });
    });

    backdrop.querySelector('#v2-tx-close-btn')?.addEventListener('click', close);
    backdrop.querySelector('#v2-tx-cancel-btn')?.addEventListener('click', close);

    backdrop.querySelector('#v2-tx-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = backdrop.querySelector('#v2-tx-error');
      const submitBtn = backdrop.querySelector('#v2-tx-submit-btn');
      const showErr = (msg) => {
        if (errEl) {
          errEl.textContent = msg;
          errEl.hidden = false;
        }
      };
      if (errEl) errEl.hidden = true;

      const cents = Math.round(Number(backdrop.querySelector('#v2-tx-amount')?.value || 0) * 100);
      const description = String(backdrop.querySelector('#v2-tx-desc')?.value || '').trim();
      const merchant = String(backdrop.querySelector('#v2-tx-merchant')?.value || '').trim();
      const entryDate = String(backdrop.querySelector('#v2-tx-date')?.value || todayLocalIso()).trim();
      const primaryId = Number(primarySel?.value || 0);
      const secondaryId = Number(secondarySel?.value || 0);

      if (!Number.isInteger(cents) || cents <= 0) {
        return showErr('Please enter an amount greater than $0.00.');
      }
      if (!description) {
        return showErr('Please enter a description for this transaction.');
      }
      if (!primaryId || !secondaryId) {
        return showErr('Please select both accounts.');
      }
      if (primaryId === secondaryId) {
        return showErr('Debit and credit accounts must be different.');
      }

      const debitAccountId = mode === 'income' ? secondaryId : primaryId;
      const creditAccountId = mode === 'income' ? primaryId : secondaryId;

      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await fetch('/api/v1/journal-entries', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            entryDate,
            description,
            merchant,
            lines: [
              { accountId: debitAccountId, debitCents: cents, creditCents: 0 },
              { accountId: creditAccountId, debitCents: 0, creditCents: cents },
            ],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showErr(data.error || `Unable to save transaction (HTTP ${res.status}).`);
          if (submitBtn) submitBtn.disabled = false;
          return;
        }
        const live = document.getElementById('v2-status-live');
        if (live) live.textContent = `${meta.label} recorded: ${description} (${fmtMoney(cents, currency)}).`;
        close();
        if (typeof onSaved === 'function') onSaved(data.entry || data);
      } catch (err) {
        showErr(err.message || 'Network error while saving transaction.');
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  renderDrawer();
  document.body.appendChild(backdrop);
  backdrop.querySelector('#v2-tx-amount')?.focus();
}
