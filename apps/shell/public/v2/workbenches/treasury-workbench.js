/**
 * Entry.Treasury /v2/ Canonical 4-Slot Workbench (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/treasury-workbench.js`)
 *
 * Implements:
 * - Slot 1: Header, v2.0 Daintree badge, primary CTA, Classic fallback link
 * - Slot 2: 4-cell KPI strip (Physical Bank Cash, Allocated Reserves, Available Cash, Statement Imports)
 * - Slot 3: Physical vs. Virtual Offset Allocations, Bank-Feed Matching Queue, Reconciliations
 * - Slot 4: Slide-Over Detail & Review-Before-Commit Drawer
 */

import { openDrawer } from '/erp-shared/drawer.js';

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

async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (res.status === 401) {
    window.location.assign('/?reason=session_expired');
    return null;
  }
  if (!res.ok) return null;
  return res.json();
}

export async function renderTreasuryWorkbench(root, capPayload) {
  const currency = capPayload.system?.currency || 'AUD';
  const isPersonal = capPayload.uiProfile === 'SIMPLIFIED_PERSONAL';
  const title = isPersonal ? 'Bank & Cash' : 'Entry.Treasury';

  root.innerHTML = `<section class="v2-card"><p class="v2-muted">Loading ${esc(title)}&hellip;</p></section>`;

  const [accountsRes, importsRes, reconsRes] = await Promise.all([
    fetchJson('/treasury/api/v1/accounts'),
    fetchJson('/treasury/api/v1/statements/imports'),
    fetchJson('/treasury/api/v1/reconciliations'),
  ]);

  const accounts = Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : [];
  const buckets = Array.isArray(accountsRes?.buckets) ? accountsRes.buckets : [];
  const imports = Array.isArray(importsRes?.imports) ? importsRes.imports : [];
  const recons = Array.isArray(reconsRes?.reconciliations) ? reconsRes.reconciliations : [];

  const physicalTotal = accounts.reduce(
    (sum, a) => sum + Number(a.currentBalanceCents ?? a.balanceCents ?? 0),
    0
  );
  const allocatedTotal = buckets.reduce((sum, b) => sum + Number(b.balanceCents ?? b.allocatedCents ?? 0), 0);
  const unallocatedCash = physicalTotal - allocatedTotal;

  let activeTab = 'allocations';

  const render = () => {
    const tabs = [
      { id: 'allocations', label: 'Physical Accounts & Virtual Allocations' },
      { id: 'feeds', label: 'Bank-Feed Matching Queue' },
      { id: 'reconciliations', label: 'Reconciliations' },
    ];

    let tabBody = '';
    if (activeTab === 'allocations') {
      const accountCards = accounts.length
        ? accounts
            .map((acc) => {
              const accBuckets = buckets.filter(
                (b) => String(b.bankAccountId ?? b.accountId) === String(acc.id)
              );
              const phys = Number(acc.currentBalanceCents ?? acc.balanceCents ?? 0);
              const alloc = accBuckets.reduce((s, b) => s + Number(b.balanceCents ?? b.allocatedCents ?? 0), 0);
              return `<div class="v2-treasury-account-block">
                <div class="v2-card-header">
                  <div>
                    <strong>${esc(acc.name || acc.accountName)}</strong>
                    <span class="v2-muted"> · ${esc(acc.institution || acc.accountType || 'Bank Account')}</span>
                  </div>
                  <div class="v2-num"><strong>${esc(fmtMoney(phys, acc.currency || currency))}</strong></div>
                </div>
                ${
                  accBuckets.length
                    ? `<ul class="v2-nested-buckets">
                        ${accBuckets
                          .map(
                            (b) => `<li class="v2-nested-bucket-row">
                              <span>↳ Virtual Allocation: <strong>${esc(b.name)}</strong></span>
                              <span class="v2-num">${esc(fmtMoney(b.balanceCents ?? b.allocatedCents ?? 0, acc.currency || currency))}</span>
                            </li>`
                          )
                          .join('')}
                        <li class="v2-nested-bucket-row v2-muted">
                          <span>↳ Unallocated Available Cash</span>
                          <span class="v2-num">${esc(fmtMoney(phys - alloc, acc.currency || currency))}</span>
                        </li>
                      </ul>`
                    : `<p class="v2-muted" style="margin:6px 0 0;">No virtual offset/reserve allocations nested under this physical account.</p>`
                }
              </div>`;
            })
            .join('')
        : `<p class="v2-muted">No treasury bank accounts configured yet.</p>`;

      tabBody = `<div class="v2-stack">${accountCards}</div>`;
    } else if (activeTab === 'feeds') {
      const rows = imports.length
        ? imports
            .slice(0, 30)
            .map(
              (imp) => `<tr class="v2-clickable-row" data-treasury-import-id="${esc(imp.id)}" tabindex="0">
                <td class="v2-mono">${esc(imp.importedAt || imp.createdAt || '—')}</td>
                <td><strong>${esc(imp.filename || imp.source || `Import #${imp.id}`)}</strong></td>
                <td class="v2-num">${esc(imp.lineCount ?? imp.totalLines ?? 0)}</td>
                <td><span class="entry-status-pill entry-status-pill--awaiting">${esc(imp.unmatchedCount ?? 0)} unmatched</span></td>
              </tr>`
            )
            .join('')
        : `<tr><td colspan="4" class="v2-muted">No bank statement imports yet.</td></tr>`;

      tabBody = `<div class="v2-table-wrap">
        <table class="v2-table">
          <thead><tr><th scope="col">Imported</th><th scope="col">Statement Batch</th><th scope="col" class="v2-num">Lines</th><th scope="col">Queue Status</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
    } else if (activeTab === 'reconciliations') {
      const rows = recons.length
        ? recons
            .slice(0, 30)
            .map(
              (r) => `<tr>
                <td class="v2-mono">${esc(r.statementDate || r.asOfDate || '—')}</td>
                <td><strong>${esc(r.accountName || `Account #${r.bankAccountId || r.id}`)}</strong></td>
                <td class="v2-num">${esc(fmtMoney(r.statementBalanceCents ?? 0, currency))}</td>
                <td><span class="entry-status-pill ${r.status === 'completed' ? 'entry-status-pill--posted' : 'entry-status-pill--draft'}">${esc(r.status || 'in_progress')}</span></td>
              </tr>`
            )
            .join('')
        : `<tr><td colspan="4" class="v2-muted">No bank reconciliations recorded yet.</td></tr>`;

      tabBody = `<div class="v2-table-wrap">
        <table class="v2-table">
          <thead><tr><th scope="col">Statement Date</th><th scope="col">Bank Account</th><th scope="col" class="v2-num">Statement Balance</th><th scope="col">Status</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
    }

    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>${esc(title)}</h1>
            <span class="entry-status-pill entry-status-pill--posted">v2.0 Daintree</span>
          </div>
          <p class="v2-muted">Physical cash accounts, nested virtual offset allocations, bank-feed matching &amp; reconciliations.</p>
        </div>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--primary" id="v2-treasury-transfer-btn">+ Preview Transfer</button>
        </div>
      </section>
      <section class="v2-metrics-strip" aria-label="Treasury Headline Metrics">
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Physical Bank Cash</div>
            <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10h18M4 10V8l8-4 8 4v2M6 10v8M10 10v8M14 10v8M18 10v8M3 18h18"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(physicalTotal, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">Cleared statement balances</span>
            <button type="button" class="v2-metric-link" data-treasury-tab="feeds">Bank Feeds &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Virtual Allocations</div>
            <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(allocatedTotal, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">Earmarked reserves &amp; buckets</span>
            <button type="button" class="v2-metric-link" data-treasury-tab="allocations">Manage Buckets &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Unallocated Cash</div>
            <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(unallocatedCash, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">Available to reconcile or transfer</span>
            <button type="button" class="v2-metric-link" data-treasury-tab="reconciliations">Reconciliations &rarr;</button>
          </div>
        </div>
      </section>
      <section class="v2-card">
        <div class="v2-segmented-tabs" role="tablist" aria-label="${esc(title)} views">
          ${tabs
            .map(
              (t) => `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === t.id ? 'true' : 'false'}" data-treasury-tab="${esc(t.id)}">${esc(t.label)}</button>`
            )
            .join('')}
        </div>
        <div class="v2-tab-panel">${tabBody}</div>
      </section>`;

    root.querySelectorAll('[data-treasury-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-treasury-tab');
        render();
      });
    });

    root.querySelectorAll('[data-treasury-import-id]').forEach((row) => {
      const openImport = async () => {
        const id = row.getAttribute('data-treasury-import-id');
        const linesData = await fetchJson(`/treasury/api/v1/statements/imports/${encodeURIComponent(id)}/lines`);
        const lines = Array.isArray(linesData?.lines) ? linesData.lines : [];
        openDrawer({
          title: `Bank Statement Batch #${id}`,
          subtitle: `${lines.length} statement lines loaded`,
          controlEvidence: [
            {
              severity: 'info',
              text: `${lines.filter((l) => l.status === 'matched').length} matched · ${lines.filter((l) => l.status !== 'matched').length} remaining`,
            },
          ],
          currency,
          reversibility: 'Statement matches can be unmatched before reconciliation close.',
          confirmLabel: 'Open Matching Console',
          onConfirm: () => window.location.assign('/treasury/'),
        });
      };
      row.addEventListener('click', openImport);
    });

    document.getElementById('v2-treasury-transfer-btn')?.addEventListener('click', () => {
      openDrawer({
        title: 'Review Before Commit — Inter-Account Transfer',
        subtitle: 'Entry.Treasury → Entry.Books Control Preview',
        controlEvidence: [
          { severity: 'info', text: 'Physical bank transfers post balanced debits and credits automatically to Entry.Books.' },
        ],
        journalLines: [
          { accountName: accounts[0]?.name || 'Destination Bank Account', debitCents: 50000, creditCents: 0 },
          { accountName: accounts[1]?.name || 'Source Bank Account', debitCents: 0, creditCents: 50000 },
        ],
        currency,
        reversibility: 'Dispatches an idempotent ledger event to Entry.Books.',
        confirmLabel: 'Open Treasury Transfers',
        onConfirm: () => window.location.assign('/treasury/'),
      });
    });
  };

  render();
}
