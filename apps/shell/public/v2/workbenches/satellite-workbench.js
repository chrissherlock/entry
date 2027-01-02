/**
 * Canonical 4-Slot Workbench Renderer for All 10 Operational Satellites (v2.0 "Daintree")
 * (`apps/shell/public/v2/workbenches/satellite-workbench.js`)
 *
 * Covers:
 * - Commercial & Tax Cluster: Entry.Payables, Entry.Receivables, Entry.Tax
 * - Capital, Debt & Leasing Cluster: Entry.Assets, Entry.Lease (Commercial + Novated), Entry.Loan
 * - Operations, People & Portfolio Cluster: Entry.Stock, Entry.Pay, Entry.Projects, Entry.Investments
 *
 * Pure ES module, zero inline event handlers, strict CSP compliance,
 * backed by live satellite REST APIs and /erp-shared/drawer.js.
 */

import { openDrawer } from '/erp-shared/drawer.js';
import { renderNewCustomerView, renderRaiseInvoiceView } from './receivables-drawers.js';
import { renderNewSupplierView, renderEnterBillView, renderNewPaymentBatchView } from './payables-views.js';
import {
  MODULE_UI_MANIFESTS,
  getExtensionDrawerCards,
  getModuleDescription,
  getModuleDisplayLabel,
} from '/erp-shared/module-manifest.js';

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

function extractList(data, keys) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  for (const k of keys) {
    if (Array.isArray(data[k])) return data[k];
  }
  return [];
}

function pillForStatus(statusRaw) {
  const s = String(statusRaw || 'active').toLowerCase();
  if (['posted', 'paid', 'approved', 'active', 'completed', 'settled'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--posted">${esc(statusRaw || 'Active')}</span>`;
  }
  if (['pending', 'awaiting_approval', 'submitted', 'open', 'in_progress'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--awaiting">${esc(statusRaw)}</span>`;
  }
  if (['failed', 'void', 'rejected', 'overdue', 'disposed', 'terminated'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--failed">${esc(statusRaw)}</span>`;
  }
  return `<span class="entry-status-pill entry-status-pill--draft">${esc(statusRaw || 'Draft')}</span>`;
}

export const SATELLITE_WORKBENCH_SPECS = Object.freeze({
  payables: {
    ctaLabel: '+ Enter Supplier Bill',
    secondaryCtaLabel: '+ New Supplier',
    tertiaryCtaLabel: '+ New Payment Batch',
    primaryEndpoints: ['/payables/api/v1/invoices', '/payables/api/v1/suppliers', '/payables/api/v1/payment-batches'],
    listKeys: ['invoices', 'bills', 'items'],
    secondaryKeys: ['suppliers'],
    tabs: [
      { id: 'primary', label: 'Supplier Bills & 3-Way Match' },
      { id: 'secondary', label: 'Suppliers' },
      { id: 'tertiary', label: 'Payment Batches' },
    ],
    controlNote: 'Maker / Checker / Releaser SoD enforced; bank-detail changes require independent verification.',
    previewJournal: [
      { accountName: 'Operating Expense', debitCents: 100000, creditCents: 0 },
      { accountName: 'GST Paid (Input Credit)', debitCents: 10000, creditCents: 0 },
      { accountName: 'Accounts Payable (Control)', debitCents: 0, creditCents: 110000 },
    ],
  },
  receivables: {
    ctaLabel: '+ Raise Invoice',
    secondaryCtaLabel: '+ New Customer',
    primaryEndpoints: ['/receivables/api/v1/invoices', '/receivables/api/v1/customers', '/receivables/api/v1/communications'],
    listKeys: ['invoices', 'items'],
    secondaryKeys: ['customers'],
    tertiaryKeys: ['communications', 'statements', 'items'],
    tabs: [
      { id: 'primary', label: 'Customer Invoices & Credit Notes' },
      { id: 'secondary', label: 'Customers & Credit Exposure' },
      { id: 'tertiary', label: 'Collections & Communications' },
    ],
    controlNote: 'Credit-limit & cash-application SoD enforced; GL postings flow exclusively through Entry.Books.',
    previewJournal: [
      { accountName: 'Accounts Receivable (Control)', debitCents: 165000, creditCents: 0 },
      { accountName: 'Sales Revenue', debitCents: 0, creditCents: 150000 },
      { accountName: 'GST Collected', debitCents: 0, creditCents: 15000 },
    ],
  },
  tax: {
    ctaLabel: '+ Preview BAS / GST Snapshot',
    primaryEndpoints: ['/tax/api/v1/periods'],
    listKeys: ['periods', 'items'],
    tabs: [{ id: 'primary', label: 'BAS / GST Periods & Workpapers' }],
    controlNote: 'Tax workpapers reconcile directly against authoritative Entry.Books GST control accounts.',
    previewJournal: [
      { accountName: 'GST Collected', debitCents: 15000, creditCents: 0 },
      { accountName: 'GST Paid', debitCents: 0, creditCents: 10000 },
      { accountName: 'ATO Integrated Client Account', debitCents: 0, creditCents: 5000 },
    ],
  },
  assets: {
    ctaLabel: '+ Preview Disposal / Depreciation',
    primaryEndpoints: ['/assets/api/v1/assets'],
    listKeys: ['assets', 'items'],
    tabs: [{ id: 'primary', label: 'Fixed Asset Register & Depreciation' }],
    controlNote: 'Asset disposals require explicit user-entered proceeds (never defaulted to $0) before posting gain/loss.',
    previewJournal: [
      { accountName: 'Depreciation Expense', debitCents: 45000, creditCents: 0 },
      { accountName: 'Accumulated Depreciation', debitCents: 0, creditCents: 45000 },
    ],
  },
  leases: {
    ctaLabel: '+ Preview Lease Recognition',
    primaryEndpoints: ['/leasing/api/v1/contracts', '/leasing/api/v1/compliance/expiring'],
    personalEndpoints: ['/leases/api/v1/accounts'],
    listKeys: ['contracts', 'accounts', 'items'],
    secondaryKeys: ['expiring', 'alerts'],
    tabs: [
      { id: 'primary', label: 'Lease Portfolio' },
      { id: 'secondary', label: 'Critical Dates & Compliance' },
    ],
    controlNote: 'Commercial AASB 16 lease schedules reconcile directly to Entry.Books.',
    personalControlNote: 'Novated lease packaging deductions and residual progress reconcile directly to your Everyday Ledger.',
    previewJournal: [
      { accountName: 'Right-of-Use Asset (AASB 16)', debitCents: 2400000, creditCents: 0 },
      { accountName: 'Lease Liability', debitCents: 0, creditCents: 2400000 },
    ],
  },
  loans: {
    ctaLabel: '+ Preview Loan Repayment',
    primaryEndpoints: ['/loans/api/v1/facilities', '/loans/api/v1/analytics/rate-exposure'],
    listKeys: ['facilities', 'loans', 'items'],
    tabs: [
      { id: 'primary', label: 'Loan Facilities & Offset Audit' },
      { id: 'secondary', label: 'Rate Exposure & Disclosures' },
    ],
    controlNote: 'Daily offset interest accrual is calculated in integer cents and reconciled to Entry.Books.',
    previewJournal: [
      { accountName: 'Loan Principal Liability', debitCents: 120000, creditCents: 0 },
      { accountName: 'Interest Expense', debitCents: 85000, creditCents: 0 },
      { accountName: 'Cash at Bank', debitCents: 0, creditCents: 205000 },
    ],
  },
  stock: {
    ctaLabel: '+ Preview Stock Movement',
    primaryEndpoints: ['/stock/api/v1/items', '/stock/api/v1/reorder-alerts'],
    listKeys: ['items', 'products'],
    secondaryKeys: ['alerts'],
    tabs: [
      { id: 'primary', label: 'Inventory Items & Valuation' },
      { id: 'secondary', label: 'Reorder Alerts' },
    ],
    controlNote: 'Perpetual FIFO / Weighted-Average COGS posts automatically to Entry.Books on goods issue.',
    previewJournal: [
      { accountName: 'Cost of Goods Sold', debitCents: 64000, creditCents: 0 },
      { accountName: 'Inventory Asset (Control)', debitCents: 0, creditCents: 64000 },
    ],
  },
  payroll: {
    ctaLabel: '+ Preview Pay Run Clearing',
    primaryEndpoints: ['/payroll/api/v1/runs'],
    listKeys: ['runs', 'payRuns', 'items'],
    tabs: [{ id: 'primary', label: 'Pay Runs & Payroll Clearing' }],
    controlNote: 'Individual payslips stay confidential in Entry.Pay; Entry.Books receives aggregated Payroll Clearing journals.',
    previewJournal: [
      { accountName: 'Wages & Salaries Expense', debitCents: 850000, creditCents: 0 },
      { accountName: 'PAYG Withholding Payable', debitCents: 0, creditCents: 210000 },
      { accountName: 'Payroll Clearing Account', debitCents: 0, creditCents: 640000 },
    ],
  },
  projects: {
    ctaLabel: '+ Preview Project WIP Billing',
    primaryEndpoints: ['/projects/api/v1/projects'],
    listKeys: ['projects', 'items'],
    tabs: [{ id: 'primary', label: 'Active Projects & WIP' }],
    controlNote: 'Project budgets, time & materials, and milestone billings reconcile to Entry.Books WIP control.',
    previewJournal: [
      { accountName: 'Work in Progress (Project Control)', debitCents: 320000, creditCents: 0 },
      { accountName: 'Project Cost Absorption', debitCents: 0, creditCents: 320000 },
    ],
  },
  investments: {
    ctaLabel: '+ Preview Trade Settlement',
    primaryEndpoints: ['/investments/api/v1/securities'],
    listKeys: ['securities', 'holdings', 'items'],
    tabs: [{ id: 'primary', label: 'Securities & 8dp Tax Lots' }],
    controlNote: '8-decimal quantity precision and realised CGT lot matching reconcile to Entry.Books.',
    previewJournal: [
      { accountName: 'Investment Portfolio Asset', debitCents: 500000, creditCents: 0 },
      { accountName: 'Brokerage Cash Account', debitCents: 0, creditCents: 500000 },
    ],
  },
});

const SATELLITE_METRIC_LABELS = Object.freeze({
  payables: { active: 'Open Bills', value: 'Total Billed', secondary: 'Suppliers' },
  receivables: { active: 'Open Invoices', value: 'Total Invoiced', secondary: 'Customers' },
  tax: { active: 'Open BAS / GST Periods', value: 'Net Tax Tracked', secondary: null },
  assets: { active: 'Active Assets', value: 'Asset Value', secondary: null },
  leases: { active: 'Active Leases', value: 'Lease Value', secondary: 'Expiring Soon' },
  loans: { active: 'Active Loans', value: 'Total Principal', secondary: null },
  stock: { active: 'Active SKUs', value: 'Inventory Value', secondary: 'Reorder Alerts' },
  payroll: { active: 'Pay Runs', value: 'Gross Payroll', secondary: null },
  projects: { active: 'Active Projects', value: 'Tracked Budget', secondary: null },
  investments: { active: 'Active Positions', value: 'Portfolio Value', secondary: null },
});

export async function renderSatelliteWorkbench(root, capPayload, moduleKey) {
  const spec = SATELLITE_WORKBENCH_SPECS[moduleKey];
  const manifest = MODULE_UI_MANIFESTS[moduleKey];
  if (!spec || !manifest) {
    root.innerHTML = `<section class="v2-card" role="alert"><h1>Unknown Workspace</h1></section>`;
    return;
  }

  const currency = capPayload.system?.currency || 'AUD';
  const isPersonal = capPayload.bookType === 'PERSONAL';
  const bookProfile = isPersonal ? 'SIMPLIFIED_PERSONAL' : 'FULL_ACCOUNTING';
  const title = getModuleDisplayLabel(moduleKey, bookProfile);
  const classicHref = isPersonal && manifest.personalLegacyPath ? manifest.personalLegacyPath : manifest.legacyPath;

  root.innerHTML = `<section class="v2-card"><p class="v2-muted">Loading ${esc(title)}&hellip;</p></section>`;

  const endpoints = isPersonal && spec.personalEndpoints ? spec.personalEndpoints : spec.primaryEndpoints;
  const responses = await Promise.all(endpoints.map((ep) => fetchJson(ep)));

  const primaryList = extractList(responses[0], spec.listKeys);
  const secondaryList = responses[1] ? extractList(responses[1], spec.secondaryKeys || ['items', 'alerts']) : [];
  const tertiaryList = responses[2] ? extractList(responses[2], spec.tertiaryKeys || ['batches', 'paymentBatches', 'items']) : [];

  const totalAmountCents = primaryList.reduce(
    (sum, item) =>
      sum +
      Number(
        item.totalCents ??
          item.amountCents ??
          item.balanceCents ??
          item.principalCents ??
          item.costCents ??
          item.grossCents ??
          item.budgetCents ??
          0
      ),
    0
  );
  const activeCount = primaryList.filter((item) => {
    const s = String(item.status || 'active').toLowerCase();
    return !['void', 'cancelled', 'closed', 'disposed', 'terminated'].includes(s);
  }).length;

  let activeTab = 'primary';
  let searchQuery = '';

  const renderTable = (items) => {
    const filtered = items.filter((item) => {
      if (!searchQuery) return true;
      return JSON.stringify(item).toLowerCase().includes(searchQuery.toLowerCase());
    });
    if (!filtered.length) {
      return `<tr><td colspan="4" class="v2-muted">No records in this view yet.</td></tr>`;
    }
    return filtered
      .slice(0, 40)
      .map((item, idx) => {
        const name =
          item.legalName ||
          item.name ||
          item.title ||
          item.invoiceNumber ||
          item.contractNumber ||
          item.ticker ||
          item.symbol ||
          item.sku ||
          item.label ||
          `Record #${item.id ?? idx + 1}`;
        const subtitle =
          item.customerName ||
          item.supplierName ||
          item.counterparty ||
          item.lender ||
          item.category ||
          item.period ||
          item.issueDate ||
          item.date ||
          item.startDate ||
          '';
        const refValue = item.invoiceNumber || item.customerCode || item.reference || item.code || item.id || '—';
        const amt =
          item.totalCents ??
          item.amountCents ??
          item.balanceCents ??
          item.principalCents ??
          item.costCents ??
          item.grossCents ??
          item.budgetCents ??
          null;
        return `<tr class="v2-clickable-row" data-sat-idx="${idx}" tabindex="0">
          <td><strong>${esc(name)}</strong>${subtitle ? `<br/><span class="v2-muted">${esc(subtitle)}</span>` : ''}</td>
          <td class="v2-mono">${esc(refValue)}</td>
          <td>${pillForStatus(item.status || 'active')}</td>
          <td class="v2-num">${amt !== null ? esc(fmtMoney(amt, item.currency || currency)) : '—'}</td>
        </tr>`;
      })
      .join('');
  };

  const render = () => {
    const currentList =
      activeTab === 'secondary' ? secondaryList : activeTab === 'tertiary' ? tertiaryList : primaryList;

    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>${esc(title)}</h1>
            <span class="entry-status-pill entry-status-pill--posted">v2.0 Daintree</span>
          </div>
          <p class="v2-muted">${esc(getModuleDescription(moduleKey, bookProfile))}</p>
        </div>
        <div class="v2-wb-actions">
          <button type="button" class="v2-btn v2-btn--primary" id="v2-sat-primary-cta">${esc(spec.ctaLabel)}</button>
          ${
            spec.secondaryCtaLabel
              ? `<button type="button" class="v2-btn v2-btn--secondary" id="v2-sat-secondary-cta">${esc(spec.secondaryCtaLabel)}</button>`
              : ''
          }
          ${
            spec.tertiaryCtaLabel
              ? `<button type="button" class="v2-btn v2-btn--secondary" id="v2-sat-tertiary-cta">${esc(spec.tertiaryCtaLabel)}</button>`
              : ''
          }
        </div>
      </section>
      <section class="v2-metrics-strip" aria-label="${esc(title)} Headline Metrics">
        ${(() => {
          const ml = SATELLITE_METRIC_LABELS[moduleKey] || { active: 'Active', value: 'Total Value', secondary: null };
          const activeLabel = moduleKey === 'leases' && isPersonal ? 'Novated Vehicles' : ml.active;
          const secondaryLabel = moduleKey === 'leases' && isPersonal ? null : ml.secondary;
          return `
            <div class="v2-metric-cell">
              <div class="v2-metric-head">
                <div class="v2-metric-label">${esc(activeLabel)}</div>
                <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="9" x2="17" y2="9"/><line x1="7" y1="13" x2="13" y2="13"/></svg></span>
              </div>
              <div class="v2-metric-value">${esc(activeCount)}</div>
              <div class="v2-metric-foot">
                <span class="v2-metric-sub">${esc(primaryList.length)} total in register</span>
                <button type="button" class="v2-metric-link" data-sat-tab="primary">Open Register &rarr;</button>
              </div>
            </div>
            <div class="v2-metric-cell">
              <div class="v2-metric-head">
                <div class="v2-metric-label">${esc(ml.value)}</div>
                <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></span>
              </div>
              <div class="v2-metric-value">${esc(fmtMoney(totalAmountCents, currency))}</div>
              <div class="v2-metric-foot">
                <span class="v2-metric-sub">Ties out to Entry.Books</span>
                <a href="/v2/#books" class="v2-metric-link">View Ledger &rarr;</a>
              </div>
            </div>
            ${
              secondaryLabel
                ? `<div class="v2-metric-cell">
                    <div class="v2-metric-head">
                      <div class="v2-metric-label">${esc(secondaryLabel)}</div>
                      <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>
                    </div>
                    <div class="v2-metric-value">${esc(secondaryList.length)}</div>
                    <div class="v2-metric-foot">
                      <span class="v2-metric-sub">Directory &amp; linked items</span>
                      <button type="button" class="v2-metric-link" data-sat-tab="secondary">Open ${esc(secondaryLabel)} &rarr;</button>
                    </div>
                  </div>`
                : ''
            }
          `;
        })()}
      </section>
      <div class="entry-control-evidence" role="note">
        <strong>Control Boundary:</strong> ${esc(isPersonal && spec.personalControlNote ? spec.personalControlNote : spec.controlNote)}
      </div>
      <section class="v2-card">
        <div class="v2-segmented-tabs" role="tablist" aria-label="${esc(title)} views">
          ${spec.tabs
            .map(
              (t) => `<button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === t.id ? 'true' : 'false'}" data-sat-tab="${esc(t.id)}">${esc(t.label)}</button>`
            )
            .join('')}
        </div>
        <div class="v2-toolbar">
          <label class="v2-sr-only" for="v2-sat-search">Filter records</label>
          <input id="v2-sat-search" class="v2-input" type="search" placeholder="Filter ${esc(title)}…" value="${esc(searchQuery)}" />
        </div>
        <div class="v2-table-wrap">
          <table class="v2-table">
            <thead><tr><th scope="col">Record</th><th scope="col">Ref / ID</th><th scope="col">Status</th><th scope="col" class="v2-num">Amount</th></tr></thead>
            <tbody>${renderTable(currentList)}</tbody>
          </table>
        </div>
      </section>`;

    root.querySelectorAll('[data-sat-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-sat-tab');
        render();
      });
    });

    const searchEl = document.getElementById('v2-sat-search');
    if (searchEl) {
      searchEl.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        render();
        const next = document.getElementById('v2-sat-search');
        if (next) {
          next.focus();
          next.setSelectionRange(searchQuery.length, searchQuery.length);
        }
      });
    }

    root.querySelectorAll('[data-sat-idx]').forEach((row) => {
      const openItem = () => {
        const idx = Number(row.getAttribute('data-sat-idx'));
        const item = currentList[idx];
        if (!item) return;
        const extCards = getExtensionDrawerCards(moduleKey);
        openDrawer({
          title: item.name || item.title || item.invoiceNumber || item.contractNumber || `Record #${item.id ?? idx + 1}`,
          subtitle: `${title} · Status: ${item.status || 'active'}`,
          controlEvidence: [
            { severity: 'info', text: spec.controlNote },
            ...extCards.map((c) => ({ severity: 'info', text: `${c.namespace}: ${c.title}` })),
          ],
          currency,
          reversibility: 'Approved changes post automatically to Entry.Books.',
          confirmLabel: 'Open in Classic Module',
          onConfirm: () => window.location.assign(classicHref),
        });
      };
      row.addEventListener('click', openItem);
    });

    document.getElementById('v2-sat-tertiary-cta')?.addEventListener('click', () => {
      if (moduleKey === 'payables') {
        renderNewPaymentBatchView(root, {
          currency,
          onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
        });
      }
    });

    document.getElementById('v2-sat-secondary-cta')?.addEventListener('click', () => {
      if (moduleKey === 'receivables') {
        renderNewCustomerView(root, {
          existingCustomers: secondaryList,
          onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
        });
      } else if (moduleKey === 'payables') {
        renderNewSupplierView(root, {
          currency,
          onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
        });
      }
    });

    document.getElementById('v2-sat-primary-cta')?.addEventListener('click', () => {
      if (moduleKey === 'receivables') {
        renderRaiseInvoiceView(root, {
          customers: secondaryList,
          existingInvoicesCount: primaryList.length,
          currency,
          onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onRequestNewCustomer: () =>
            renderNewCustomerView(root, {
              existingCustomers: secondaryList,
              onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
              onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
            }),
        });
        return;
      }
      if (moduleKey === 'payables') {
        renderEnterBillView(root, {
          suppliers: secondaryList,
          currency,
          onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
          onRequestNewSupplier: () =>
            renderNewSupplierView(root, {
              currency,
              onBack: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
              onCreated: () => renderSatelliteWorkbench(root, capPayload, moduleKey),
            }),
        });
        return;
      }
      openDrawer({
        title: `Review Before Commit — ${title}`,
        subtitle: `${title} → Entry.Books Outbox Posting Preview`,
        controlEvidence: [{ severity: 'info', text: spec.controlNote }],
        journalLines: spec.previewJournal,
        currency,
        reversibility: 'Dispatches an idempotent accounting event to Entry.Books.',
        confirmLabel: `Open ${title} Form`,
        onConfirm: () => window.location.assign(classicHref),
      });
    });
  };

  render();
}
