/**
 * Entry.Books /v2/ Canonical 4-Slot Workbench (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/books-workbench.js`)
 *
 * Implements:
 * - Slot 1: Header, v2.0 Daintree badge, primary CTA, Classic fallback link
 * - Slot 2: 4-cell KPI strip (Assets, Liabilities, Equity, Journal Entries)
 * - Slot 3: Everyday Transactions vs. Split-Pane Chart of Accounts vs. Accounting Operations
 * - Slot 4: Slide-Over Detail & Review-Before-Commit Drawer (via /erp-shared/drawer.js)
 */

import { openDrawer } from '/erp-shared/drawer.js';
import { getExtensionDrawerCards } from '/erp-shared/module-manifest.js';
import { openRecordTransactionDrawer } from './record-transaction-drawer.js';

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

async function fetchJsonWithStatus(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (res.status === 401) {
    window.location.assign('/?reason=session_expired');
    return { status: 401, data: null };
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return { status: res.status, data: null, error: errBody.error || `HTTP ${res.status}` };
  }
  return { status: res.status, data: await res.json() };
}

async function fetchJson(url) {
  const { data } = await fetchJsonWithStatus(url);
  return data;
}

export async function renderBooksWorkbench(root, capPayload) {
  const currency = capPayload.system?.currency || 'AUD';
  const isPersonalBook = capPayload.bookType === 'PERSONAL';
  const isSimplifiedView = capPayload.uiProfile === 'SIMPLIFIED_PERSONAL';
  const canManageAccounts =
    Array.isArray(capPayload.capabilities) &&
    (capPayload.capabilities.includes('books:account:manage') || capPayload.capabilities.includes('settings:iam:manage'));
  let tierStatusMsg = '';
  let tierStatusIsErr = false;
  const title = isPersonalBook ? 'Everyday Ledger' : 'Entry.Books';

  root.innerHTML = `<section class="v2-card"><p class="v2-muted">Loading ${esc(title)}&hellip;</p></section>`;

  const [accountsRes, entriesRes, tbData, periodsData] = await Promise.all([
    fetchJsonWithStatus('/api/v1/accounts'),
    fetchJsonWithStatus('/api/v1/journal-entries?limit=50'),
    isSimplifiedView ? Promise.resolve(null) : fetchJson('/api/v1/reports/trial-balance'),
    isSimplifiedView ? Promise.resolve(null) : fetchJson('/api/v1/periods'),
  ]);

  const accountsForbidden = accountsRes.status === 403 || entriesRes.status === 403;
  const accountsData = accountsRes.data;
  const entriesData = entriesRes.data;

  const accounts = Array.isArray(accountsData?.accounts)
    ? accountsData.accounts
    : Array.isArray(accountsData)
      ? accountsData
      : [];
  const entries = Array.isArray(entriesData?.entries)
    ? entriesData.entries
    : Array.isArray(entriesData?.journalEntries)
      ? entriesData.journalEntries
      : Array.isArray(entriesData)
        ? entriesData
        : [];
  const periods = Array.isArray(periodsData?.periods) ? periodsData.periods : [];

  const sumByType = (type) =>
    accounts
      .filter((a) => String(a.type || '').toLowerCase() === type)
      .reduce((acc, a) => acc + Number(a.balanceCents ?? a.balance_cents ?? 0), 0);

  const totalAssets = sumByType('asset');
  const totalLiabilities = sumByType('liability');
  const netWorth = totalAssets - totalLiabilities;

  let activeTab = 'transactions';
  let selectedAccountId = accounts[0]?.id || null;
  let searchQuery = '';

  const render = () => {
    const filteredEntries = entries.filter((e) => {
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      return (
        String(e.description || e.memo || '').toLowerCase().includes(q) ||
        String(e.reference || e.id || '').toLowerCase().includes(q)
      );
    });

    const tabs = [
      { id: 'transactions', label: 'Everyday Transactions' },
      { id: 'coa', label: isSimplifiedView ? 'Categories & Accounts' : 'Chart of Accounts' },
      ...(!isSimplifiedView ? [{ id: 'operations', label: 'Accounting Operations' }] : []),
    ];

    const adminDutyBannerHtml = accountsForbidden
      ? `<div class="entry-control-evidence entry-control-evidence--warning" role="status" style="margin-bottom:16px;">
          <strong>Signed in under Admin Duty — Operational Ledger Hidden.</strong>
          Admin Duty is restricted to users, settings, and diagnostics. Open the <strong>${esc(capPayload.user?.displayName || 'Account')} ▾</strong> menu in the top bar and choose <strong>Switch to Operational Duty…</strong> to view your Chart of Accounts and record transactions.
        </div>`
      : '';

    let tabBody = '';
    if (activeTab === 'transactions') {
      const rows = filteredEntries.length
        ? filteredEntries
            .slice(0, 40)
            .map((e) => {
              const amountCents = Number(e.totalDebitCents ?? e.amountCents ?? 0);
              const status = String(e.status || 'posted').toLowerCase();
              const pillClass =
                status === 'draft'
                  ? 'entry-status-pill--draft'
                  : status === 'void' || status === 'reversed'
                    ? 'entry-status-pill--failed'
                    : 'entry-status-pill--posted';
              const pillLabel =
                status === 'draft'
                  ? 'Saved (Draft)'
                  : status === 'void' || status === 'reversed'
                    ? 'Reversed'
                    : 'Approved · Posted to Books';
              return `<tr class="v2-clickable-row" data-books-entry-id="${esc(e.id)}" tabindex="0">
                <td class="v2-mono">${esc(e.date || e.entryDate || '—')}</td>
                <td><strong>${esc(e.description || e.memo || 'Journal Entry')}</strong>${e.reference ? `<br/><span class="v2-muted v2-mono">${esc(e.reference)}</span>` : ''}</td>
                <td><span class="entry-status-pill ${pillClass}">${esc(pillLabel)}</span></td>
                <td class="v2-num">${esc(fmtMoney(amountCents, currency))}</td>
              </tr>`;
            })
            .join('')
        : `<tr><td colspan="4" class="v2-muted">${accountsForbidden ? 'Switch to Operational Duty to view transactions.' : 'No journal entries recorded yet.'}</td></tr>`;

      tabBody = `${adminDutyBannerHtml}<div class="v2-toolbar">
        <label class="v2-sr-only" for="v2-books-search">Search transactions</label>
        <input id="v2-books-search" class="v2-input" type="search" placeholder="Filter by description or reference…" value="${esc(searchQuery)}" />
      </div>
      <div class="v2-table-wrap">
        <table class="v2-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Status</th><th scope="col" class="v2-num">Amount</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
    } else if (activeTab === 'coa') {
      const types = ['asset', 'liability', 'equity', 'income', 'expense'];
      const selectedAcc = accounts.find((a) => String(a.id) === String(selectedAccountId)) || accounts[0] || null;
      const treeHtml = types
        .map((type) => {
          const group = accounts.filter((a) => String(a.type || '').toLowerCase() === type);
          if (!group.length) return '';
          return `<div class="v2-coa-group">
            <h3 class="v2-coa-group-title">${esc(type.toUpperCase())} (${group.length})</h3>
            ${group
              .map((a) => {
                const isSel = selectedAcc && String(a.id) === String(selectedAcc.id);
                return `<button type="button" class="v2-coa-item ${isSel ? 'is-selected' : ''}" data-coa-account-id="${esc(a.id)}">
                  <span><span class="v2-mono">${esc(a.code || '')}</span> ${esc(a.name)}</span>
                  <span class="v2-num">${esc(fmtMoney(a.balanceCents ?? a.balance_cents ?? 0, currency))}</span>
                </button>`;
              })
              .join('')}
          </div>`;
        })
        .join('');

      const currentTier = String(selectedAcc?.accessTier || selectedAcc?.access_tier || 'general').toLowerCase();
      const tierLabels = {
        general: 'General Operational',
        payroll: 'Payroll Accounts',
        banking: 'Banking & Cash Accounts',
        executive: 'Executive & Equity Accounts',
      };
      const tierControlHtml = canManageAccounts
        ? `<label style="display:inline-flex;align-items:center;gap:6px;margin-left:8px;">
            <span>Access Tier:</span>
            <select id="v2-coa-access-tier-select" class="v2-input" aria-label="Account confidentiality access tier" style="width:auto;height:28px;min-height:28px;padding:2px 8px;font-size:var(--text-xs);">
              ${Object.entries(tierLabels)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${currentTier === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </label>${tierStatusMsg ? `<span role="status" style="margin-left:8px;font-size:var(--text-xs);color:${tierStatusIsErr ? 'var(--ux-danger,#b91c1c)' : 'var(--ux-text-secondary)'};">${esc(tierStatusMsg)}</span>` : ''}`
        : ` · Access Tier: <strong>${esc(tierLabels[currentTier] || currentTier)}</strong>`;

      const detailHtml = selectedAcc
        ? `<div class="v2-card v2-coa-detail">
            <div class="v2-card-header">
              <div>
                <h3>${esc(selectedAcc.code ? `${selectedAcc.code} · ` : '')}${esc(selectedAcc.name)}</h3>
                <p class="v2-muted">Type: ${esc(selectedAcc.type)}${tierControlHtml}</p>
              </div>
              <div class="v2-metric-value">${esc(fmtMoney(selectedAcc.balanceCents ?? selectedAcc.balance_cents ?? 0, currency))}</div>
            </div>
            <div id="v2-coa-ledger-lines" class="v2-muted">Loading recent account movements&hellip;</div>
          </div>`
        : `<div class="v2-card"><p class="v2-muted">${accountsForbidden ? 'Switch to Operational Duty to inspect your Chart of Accounts.' : 'Select an account to inspect its balance and movements.'}</p></div>`;

      tabBody = `${adminDutyBannerHtml}<div class="v2-split-pane">
        <div class="v2-coa-tree" role="navigation" aria-label="Chart of Accounts">${treeHtml || `<p class="v2-muted">${accountsForbidden ? 'Hidden while in Admin Duty.' : 'No accounts configured.'}</p>`}</div>
        <div>${detailHtml}</div>
      </div>`;
    } else if (activeTab === 'operations') {
      const tbRows = Array.isArray(tbData?.rows || tbData?.accounts) ? tbData.rows || tbData.accounts : [];
      const tbTotalDr = tbRows.reduce((s, r) => s + Number(r.debitCents ?? 0), 0);
      const tbTotalCr = tbRows.reduce((s, r) => s + Number(r.creditCents ?? 0), 0);
      const balanced = tbTotalDr === tbTotalCr;

      const periodRows = periods.length
        ? periods
            .slice(0, 8)
            .map(
              (p) => `<tr>
                <td><strong>${esc(p.name || p.label || `${p.startDate} → ${p.endDate}`)}</strong></td>
                <td class="v2-mono">${esc(p.startDate || '')} → ${esc(p.endDate || '')}</td>
                <td><span class="entry-status-pill ${p.status === 'closed' || p.isClosed ? 'entry-status-pill--posted' : 'entry-status-pill--draft'}">${p.status === 'closed' || p.isClosed ? 'Closed' : 'Open'}</span></td>
              </tr>`
            )
            .join('')
        : `<tr><td colspan="3" class="v2-muted">No accounting periods locked yet.</td></tr>`;

      tabBody = `<div class="v2-stack">
        <div class="entry-control-evidence ${balanced ? '' : 'entry-control-evidence--danger'}">
          <strong>Trial Balance Tie-Out:</strong> Debits ${esc(fmtMoney(tbTotalDr, currency))} · Credits ${esc(fmtMoney(tbTotalCr, currency))} — <strong>${balanced ? 'Balanced' : 'Out of Balance'}</strong>
        </div>
        <div class="v2-table-wrap">
          <table class="v2-table">
            <thead><tr><th scope="col">Accounting Period</th><th scope="col">Date Range</th><th scope="col">Status</th></tr></thead>
            <tbody>${periodRows}</tbody>
          </table>
        </div>
      </div>`;
    }

    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>${esc(title)}</h1>
            <span class="entry-status-pill entry-status-pill--posted">v2.0 Daintree</span>
          </div>
          <p class="v2-muted">Authoritative double-entry ledger, split-pane Chart of Accounts &amp; period close.</p>
        </div>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--primary" data-books-quick-tx="expense">+ Expense</button>
          <button type="button" class="v2-btn v2-btn--secondary" data-books-quick-tx="income">+ Income</button>
          <button type="button" class="v2-btn v2-btn--secondary" data-books-quick-tx="transfer">+ Transfer</button>
        </div>
      </section>
      <section class="v2-metrics-strip" aria-label="Ledger Headline Metrics">
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Total Assets</div>
            <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10h18M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(totalAssets, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(accounts.filter((a) => a.type === 'asset').length)} asset accounts</span>
            <button type="button" class="v2-metric-link" data-books-tab="coa">Chart of Accounts &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Total Liabilities</div>
            <span class="v2-metric-icon v2-metric-icon--warn" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(totalLiabilities, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(accounts.filter((a) => a.type === 'liability').length)} liability accounts</span>
            <button type="button" class="v2-metric-link" data-books-tab="coa">Inspect Balances &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Net Position</div>
            <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 14l4-4 4 3 5-6"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(netWorth, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(entries.length)} journal entries</span>
            <button type="button" class="v2-metric-link" data-books-tab="transactions">View Ledger &rarr;</button>
          </div>
        </div>
      </section>
      <section class="v2-card">
        <div class="v2-segmented-tabs" role="tablist" aria-label="${esc(title)} views">
          ${tabs
            .map(
              (t) => `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === t.id ? 'true' : 'false'}" data-books-tab="${esc(t.id)}">${esc(t.label)}</button>`
            )
            .join('')}
        </div>
        <div class="v2-tab-panel">${tabBody}</div>
      </section>`;

    // Bind tab switches
    root.querySelectorAll('[data-books-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-books-tab');
        render();
      });
    });

    // Bind search input
    const searchInput = document.getElementById('v2-books-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        render();
        const next = document.getElementById('v2-books-search');
        if (next) {
          next.focus();
          next.setSelectionRange(searchQuery.length, searchQuery.length);
        }
      });
    }

    // Bind CoA account selection + lazy load ledger lines
    root.querySelectorAll('[data-coa-account-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedAccountId = btn.getAttribute('data-coa-account-id');
        tierStatusMsg = '';
        tierStatusIsErr = false;
        render();
      });
    });

    const tierSelect = document.getElementById('v2-coa-access-tier-select');
    if (tierSelect && selectedAccountId) {
      tierSelect.addEventListener('change', async (e) => {
        const nextTier = e.target.value;
        tierStatusMsg = 'Saving…';
        tierStatusIsErr = false;
        try {
          const res = await fetch(`/api/v1/accounts/${encodeURIComponent(selectedAccountId)}/access-tier`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'fetch',
            },
            credentials: 'same-origin',
            body: JSON.stringify({ accessTier: nextTier }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            tierStatusMsg = data.error || `Failed (HTTP ${res.status})`;
            tierStatusIsErr = true;
          } else {
            const targetAcc = accounts.find((a) => String(a.id) === String(selectedAccountId));
            if (targetAcc) {
              targetAcc.accessTier = data.account?.accessTier || nextTier;
              targetAcc.access_tier = targetAcc.accessTier;
            }
            tierStatusMsg = 'Saved';
            tierStatusIsErr = false;
          }
        } catch (err) {
          tierStatusMsg = err.message || 'Network error';
          tierStatusIsErr = true;
        }
        render();
      });
    }

    if (activeTab === 'coa' && selectedAccountId) {
      const ledgerBox = document.getElementById('v2-coa-ledger-lines');
      if (ledgerBox) {
        fetchJson(`/api/v1/accounts/${encodeURIComponent(selectedAccountId)}/ledger`).then((ledger) => {
          const lines = Array.isArray(ledger?.lines) ? ledger.lines : Array.isArray(ledger?.entries) ? ledger.entries : [];
          if (!lines.length) {
            ledgerBox.innerHTML = '<p class="v2-muted">No posted movements for this account yet.</p>';
            return;
          }
          ledgerBox.innerHTML = `<div class="v2-table-wrap"><table class="v2-table">
            <thead><tr><th>Date</th><th>Description</th><th class="v2-num">Debit</th><th class="v2-num">Credit</th></tr></thead>
            <tbody>${lines
              .slice(0, 15)
              .map(
                (l) => `<tr>
                  <td class="v2-mono">${esc(l.date || l.entryDate || '')}</td>
                  <td>${esc(l.description || l.memo || '')}</td>
                  <td class="v2-num">${l.debitCents ? esc(fmtMoney(l.debitCents, currency)) : '—'}</td>
                  <td class="v2-num">${l.creditCents ? esc(fmtMoney(l.creditCents, currency)) : '—'}</td>
                </tr>`
              )
              .join('')}</tbody>
          </table></div>`;
        });
      }
    }

    // Bind row detail drawer
    root.querySelectorAll('[data-books-entry-id]').forEach((row) => {
      const openEntry = () => {
        const id = row.getAttribute('data-books-entry-id');
        const entry = entries.find((e) => String(e.id) === String(id));
        if (!entry) return;
        const lines = Array.isArray(entry.lines) ? entry.lines : [];
        const extCards = getExtensionDrawerCards('books');
        openDrawer({
          title: entry.description || entry.memo || `Journal #${entry.id}`,
          subtitle: `${entry.date || entry.entryDate || ''} · Ref: ${entry.reference || entry.id}`,
          controlEvidence: [
            { severity: 'info', text: `Ledger Entry Status: ${entry.status || 'posted'}` },
            ...extCards.map((c) => ({ severity: 'info', text: `${c.namespace}: ${c.title}` })),
          ],
          journalLines: lines.map((l) => ({
            accountName: l.accountName || l.account_name || `Account #${l.accountId || l.account_id}`,
            debitCents: Number(l.debitCents ?? l.debit_cents ?? 0),
            creditCents: Number(l.creditCents ?? l.credit_cents ?? 0),
          })),
          currency,
          reversibility: 'Posted Entry.Books entries are immutable; corrections require a reversing journal.',
          confirmLabel: 'Done',
        });
      };
      row.addEventListener('click', openEntry);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openEntry();
        }
      });
    });

    // Bind direct Expense / Income / Transfer drawer buttons
    root.querySelectorAll('[data-books-quick-tx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openRecordTransactionDrawer({
          accounts,
          currency,
          initialMode: btn.getAttribute('data-books-quick-tx') || 'expense',
          onSaved: () => renderBooksWorkbench(root, capPayload),
        });
      });
    });
  };

  render();
}
