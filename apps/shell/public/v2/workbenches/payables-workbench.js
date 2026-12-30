/**
 * Dedicated v2 Entry.Payables Workbench (`apps/shell/public/v2/workbenches/payables-workbench.js`)
 *
 * Complete 3-Way Match & Accounts Payable lifecycle natively inside `/v2/#payables`:
 * 1. Supplier Bills & 3-Way Match (with Match Status, Approval Status, Posting Status)
 * 2. Purchase Orders & Receipts (with inline + Record Receipt action per PO)
 * 3. Suppliers Directory
 * 4. Payment Batches (with inline SoD-enforced Approve Batch action)
 */

import {
  renderNewSupplierView,
  renderEnterBillView,
  renderNewPaymentBatchView,
  renderNewPurchaseOrderView,
  renderRecordReceiptView,
} from './payables-views.js';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(cents, currency = 'AUD') {
  const num = Number(cents || 0) / 100;
  try {
    return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(num);
  } catch {
    return `$${num.toFixed(2)}`;
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) return null;
  return res.json();
}

function matchPill(status) {
  const s = String(status || 'UNMATCHED').toUpperCase();
  if (s === 'MATCHED' || s === 'WAIVED') {
    return `<span class="entry-status-pill entry-status-pill--posted">${esc(s === 'WAIVED' ? 'Waived' : '3-Way Matched')}</span>`;
  }
  if (s === 'EXCEPTION_HOLD') {
    return '<span class="entry-status-pill entry-status-pill--failed">Exception Hold</span>';
  }
  return '<span class="entry-status-pill entry-status-pill--draft">Non-PO / Unmatched</span>';
}

function statusPill(status) {
  const s = String(status || '').toUpperCase();
  if (['APPROVED', 'POSTED', 'ACTIVE', 'PASSED', 'SETTLED', 'ISSUED'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--posted">${esc(status)}</span>`;
  }
  if (['PENDING_APPROVAL', 'HANDED_TO_TREASURY', 'ON_HOLD', 'HOLD'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--awaiting">${esc(status.replace(/_/g, ' '))}</span>`;
  }
  if (['REJECTED', 'VOIDED', 'BLOCKED', 'PARTIAL_REJECT'].includes(s)) {
    return `<span class="entry-status-pill entry-status-pill--failed">${esc(status.replace(/_/g, ' '))}</span>`;
  }
  return `<span class="entry-status-pill entry-status-pill--draft">${esc(status || 'Draft')}</span>`;
}

export async function renderPayablesWorkbench(root, capPayload) {
  const currency = capPayload.system?.currency || 'AUD';
  let activeTab = 'bills'; // 'bills' | 'orders' | 'suppliers' | 'batches'
  let searchQuery = '';
  let bannerMsg = '';
  let bannerIsErr = false;

  root.innerHTML = `<section class="v2-card"><p class="v2-muted">Loading Entry.Payables&hellip;</p></section>`;

  const [invRes, supRes, poRes, grnRes, batchRes] = await Promise.all([
    fetchJson('/payables/api/v1/invoices'),
    fetchJson('/payables/api/v1/suppliers'),
    fetchJson('/payables/api/v1/purchase-orders'),
    fetchJson('/payables/api/v1/receipts'),
    fetchJson('/payables/api/v1/payment-batches'),
  ]);

  const invoices = invRes?.invoices || [];
  const suppliers = supRes?.suppliers || [];
  const purchaseOrders = poRes?.purchaseOrders || [];
  const receipts = grnRes?.receipts || [];
  const batches = batchRes?.batches || [];

  const totalPayablesCents = invoices.reduce((sum, i) => sum + Number(i.totalCents || 0), 0);
  const matchedCount = invoices.filter((i) => i.matchStatus === 'MATCHED').length;
  const exceptionCount = invoices.filter((i) => i.matchStatus === 'EXCEPTION_HOLD').length;
  const pendingBatchesCount = batches.filter((b) => b.status === 'PENDING_APPROVAL').length;

  const reload = () => renderPayablesWorkbench(root, capPayload);

  const openNewSupplier = () =>
    renderNewSupplierView(root, { currency, onBack: reload, onCreated: reload });
  const openNewPo = () =>
    renderNewPurchaseOrderView(root, {
      suppliers,
      currency,
      onBack: reload,
      onCreated: reload,
      onRequestNewSupplier: openNewSupplier,
    });
  const openRecordReceipt = (defaultPoId = null) =>
    renderRecordReceiptView(root, {
      purchaseOrders,
      defaultPoId,
      currency,
      onBack: reload,
      onCreated: reload,
      onRequestNewPo: openNewPo,
    });
  const openEnterBill = () =>
    renderEnterBillView(root, {
      suppliers,
      purchaseOrders,
      currency,
      onBack: reload,
      onCreated: reload,
      onRequestNewSupplier: openNewSupplier,
    });
  const openNewBatch = () =>
    renderNewPaymentBatchView(root, { currency, onBack: reload, onCreated: reload });

  const render = () => {
    const q = searchQuery.trim().toLowerCase();
    const matchesQ = (obj) => !q || JSON.stringify(obj).toLowerCase().includes(q);

    let tableHtml = '';
    if (activeTab === 'bills') {
      const rows = invoices.filter(matchesQ);
      tableHtml = `<div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col">Bill &amp; Supplier</th>
              <th scope="col">Dates</th>
              <th scope="col">3-Way Match</th>
              <th scope="col">Status</th>
              <th scope="col" class="v2-num">Total</th>
            </tr>
          </thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (inv) => `<tr>
                        <td><strong>${esc(inv.invoiceNumber)}</strong><br/><span class="v2-muted">${esc(inv.supplierName || `Supplier #${inv.supplierId}`)}</span></td>
                        <td class="v2-muted">${esc(inv.invoiceDate)}<br/>Due ${esc(inv.dueDate)}</td>
                        <td>${matchPill(inv.matchStatus)}</td>
                        <td>${statusPill(inv.status)}</td>
                        <td class="v2-num">${esc(fmtMoney(inv.totalCents, inv.currency || currency))}</td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="5" class="v2-muted">No supplier bills yet. Click <strong>+ Enter Supplier Bill</strong> to record one.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    } else if (activeTab === 'orders') {
      const pos = purchaseOrders.filter(matchesQ);
      const grns = receipts.filter(matchesQ);
      tableHtml = `<div class="v2-stack">
        <div>
          <h3 style="margin:0 0 8px;">Purchase Orders (${esc(pos.length)})</h3>
          <div class="v2-table-wrap">
            <table class="v2-table">
              <thead>
                <tr>
                  <th scope="col">PO Number &amp; Supplier</th>
                  <th scope="col">Type / Date</th>
                  <th scope="col">Status</th>
                  <th scope="col" class="v2-num">PO Total</th>
                  <th scope="col">Receipt</th>
                </tr>
              </thead>
              <tbody>
                ${
                  pos.length
                    ? pos
                        .map((po) => {
                          const poReceipts = receipts.filter((r) => Number(r.purchaseOrderId) === Number(po.id));
                          return `<tr>
                            <td><strong>${esc(po.poNumber)}</strong><br/><span class="v2-muted">${esc(po.supplierName || `Supplier #${po.supplierId}`)}</span></td>
                            <td class="v2-muted">${esc(po.orderType)} · ${esc(po.orderDate)}</td>
                            <td>${statusPill(po.status)}</td>
                            <td class="v2-num">${esc(fmtMoney(po.totalCents, po.currency || currency))}</td>
                            <td>
                              ${poReceipts.length ? `<span class="entry-status-pill entry-status-pill--posted" style="margin-right:6px;">${esc(poReceipts.length)} Receipt${poReceipts.length === 1 ? '' : 's'}</span>` : ''}
                              <button type="button" class="v2-btn v2-btn--ghost" data-record-grn="${esc(po.id)}" style="min-height:36px;padding:4px 10px;">+ Receipt</button>
                            </td>
                          </tr>`;
                        })
                        .join('')
                    : '<tr><td colspan="5" class="v2-muted">No Purchase Orders yet. Click <strong>+ New PO</strong> to issue one.</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <h3 style="margin:0 0 8px;">Goods &amp; Service Receipts (${esc(grns.length)})</h3>
          <div class="v2-table-wrap">
            <table class="v2-table">
              <thead>
                <tr>
                  <th scope="col">Receipt # &amp; PO</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Inspection</th>
                  <th scope="col" class="v2-num">Received Value</th>
                </tr>
              </thead>
              <tbody>
                ${
                  grns.length
                    ? grns
                        .map(
                          (r) => `<tr>
                            <td><strong>${esc(r.receiptNumber)}</strong><br/><span class="v2-muted">PO: ${esc(r.poNumber || `#${r.purchaseOrderId}`)} · ${esc(r.receiptType)}</span></td>
                            <td>${esc(r.supplierName || `Supplier #${r.supplierId}`)}</td>
                            <td>${statusPill(r.inspectionStatus)}</td>
                            <td class="v2-num">${esc(fmtMoney(r.receivedCents, currency))}</td>
                          </tr>`
                        )
                        .join('')
                    : '<tr><td colspan="4" class="v2-muted">No receipts recorded yet.</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
    } else if (activeTab === 'suppliers') {
      const rows = suppliers.filter(matchesQ);
      tableHtml = `<div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col">Supplier</th>
              <th scope="col">Code / ABN</th>
              <th scope="col">Terms</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (s) => `<tr>
                        <td><strong>${esc(s.legalName)}</strong></td>
                        <td class="v2-mono">${esc(s.supplierCode)}${s.taxIdRef ? `<br/><span class="v2-muted">${esc(s.taxIdRef)}</span>` : ''}</td>
                        <td>Net ${esc(s.netDays ?? 30)} days</td>
                        <td>${statusPill(s.status || 'ACTIVE')}</td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="4" class="v2-muted">No suppliers yet. Click <strong>+ New Supplier</strong> to add one.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    } else if (activeTab === 'batches') {
      const rows = batches.filter(matchesQ);
      tableHtml = `<div class="v2-table-wrap">
        <table class="v2-table">
          <thead>
            <tr>
              <th scope="col">Batch &amp; Rail</th>
              <th scope="col">Payment Date</th>
              <th scope="col">Prepared By</th>
              <th scope="col">Status</th>
              <th scope="col" class="v2-num">Total</th>
              <th scope="col">Approval</th>
            </tr>
          </thead>
          <tbody>
            ${
              rows.length
                ? rows
                    .map(
                      (b) => `<tr>
                        <td><strong>${esc(b.batchNumber)}</strong><br/><span class="v2-muted">${esc(b.paymentRail || 'ACH_EFT')}</span></td>
                        <td>${esc(b.paymentDate)}</td>
                        <td class="v2-muted">${esc(b.preparedBy || '—')}</td>
                        <td>${statusPill(b.status)}</td>
                        <td class="v2-num">${esc(fmtMoney(b.totalCents, currency))}</td>
                        <td>${
                          b.status === 'PENDING_APPROVAL'
                            ? `<button type="button" class="v2-btn v2-btn--secondary" data-approve-batch="${esc(b.id)}" style="min-height:36px;padding:4px 12px;">Approve</button>`
                            : esc(b.approvedBy ? `Approved by ${b.approvedBy}` : '—')
                        }</td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="6" class="v2-muted">No payment batches yet. Click <strong>+ New Payment Batch</strong> to prepare one.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    }

    root.innerHTML = `<section class="v2-wb-header">
        <div>
          <div class="v2-wb-title-row">
            <h1>Entry.Payables</h1>
            <span class="entry-status-pill entry-status-pill--posted">v2.0 Daintree</span>
          </div>
          <p class="v2-muted">Supplier bills, Purchase Orders, Goods/Service Receipts, 3-Way Match &amp; Payment Batches.</p>
        </div>
        <div class="v2-wb-actions" style="flex-wrap:wrap;">
          <button type="button" class="v2-btn v2-btn--primary" id="v2-ap-btn-bill">+ Enter Supplier Bill</button>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-btn-po">+ New PO</button>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-btn-grn">+ Record Receipt</button>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-btn-sup">+ New Supplier</button>
          <button type="button" class="v2-btn v2-btn--secondary" id="v2-ap-btn-batch">+ Payment Batch</button>
        </div>
      </section>
      ${
        bannerMsg
          ? `<div class="entry-control-evidence ${bannerIsErr ? 'entry-control-evidence--danger' : ''}" role="status">${esc(bannerMsg)}</div>`
          : ''
      }
      <section class="v2-metrics-strip" aria-label="Payables Headline Metrics">
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Total Billed</div>
            <span class="v2-metric-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(fmtMoney(totalPayablesCents, currency))}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(invoices.length)} bills &middot; ${esc(suppliers.length)} suppliers</span>
            <button type="button" class="v2-metric-link" data-ap-tab="bills">View Bills &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">3-Way Matched / Hold</div>
            <span class="v2-metric-icon ${exceptionCount > 0 ? 'v2-metric-icon--warn' : 'v2-metric-icon--info'}" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(matchedCount)} / ${esc(exceptionCount)}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${exceptionCount > 0 ? `${esc(exceptionCount)} variance hold${exceptionCount === 1 ? '' : 's'}` : 'No match exceptions'}</span>
            <button type="button" class="v2-metric-link" data-ap-tab="orders">POs &amp; Receipts &rarr;</button>
          </div>
        </div>
        <div class="v2-metric-cell">
          <div class="v2-metric-head">
            <div class="v2-metric-label">Pending Batches</div>
            <span class="v2-metric-icon v2-metric-icon--info" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg></span>
          </div>
          <div class="v2-metric-value">${esc(pendingBatchesCount)}</div>
          <div class="v2-metric-foot">
            <span class="v2-metric-sub">${esc(batches.length)} total payment batches</span>
            <button type="button" class="v2-metric-link" data-ap-tab="batches">Payment Batches &rarr;</button>
          </div>
        </div>
      </section>
      <section class="v2-card">
        <div class="v2-segmented-tabs" role="tablist" aria-label="Entry.Payables sections">
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === 'bills' ? 'true' : 'false'}" data-ap-tab="bills">Supplier Bills &amp; 3-Way Match</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === 'orders' ? 'true' : 'false'}" data-ap-tab="orders">Purchase Orders &amp; Receipts</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === 'suppliers' ? 'true' : 'false'}" data-ap-tab="suppliers">Suppliers (${esc(suppliers.length)})</button>
          <button type="button" role="tab" class="v2-seg-tab" aria-selected="${activeTab === 'batches' ? 'true' : 'false'}" data-ap-tab="batches">Payment Batches (${esc(batches.length)})</button>
        </div>
        <div class="v2-toolbar">
          <label class="v2-sr-only" for="v2-ap-search">Filter Payables</label>
          <input id="v2-ap-search" class="v2-input" type="search" placeholder="Filter records…" value="${esc(searchQuery)}" />
        </div>
        ${tableHtml}
      </section>`;

    document.getElementById('v2-ap-btn-bill')?.addEventListener('click', openEnterBill);
    document.getElementById('v2-ap-btn-po')?.addEventListener('click', openNewPo);
    document.getElementById('v2-ap-btn-grn')?.addEventListener('click', () => openRecordReceipt(null));
    document.getElementById('v2-ap-btn-sup')?.addEventListener('click', openNewSupplier);
    document.getElementById('v2-ap-btn-batch')?.addEventListener('click', openNewBatch);

    root.querySelectorAll('[data-ap-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-ap-tab');
        render();
      });
    });

    root.querySelectorAll('[data-record-grn]').forEach((btn) => {
      btn.addEventListener('click', () => openRecordReceipt(btn.getAttribute('data-record-grn')));
    });

    root.querySelectorAll('[data-approve-batch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const batchId = btn.getAttribute('data-approve-batch');
        btn.disabled = true;
        bannerMsg = '';
        bannerIsErr = false;
        try {
          const res = await fetch(`/payables/api/v1/payment-batches/${encodeURIComponent(batchId)}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
            credentials: 'same-origin',
            body: JSON.stringify({}),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            bannerIsErr = true;
            bannerMsg = body.error || `Could not approve payment batch (HTTP ${res.status}).`;
            render();
            return;
          }
          await reload();
        } catch (err) {
          bannerIsErr = true;
          bannerMsg = err.message || 'Unable to approve payment batch.';
          render();
        }
      });
    });

    const searchEl = document.getElementById('v2-ap-search');
    searchEl?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render();
      const next = document.getElementById('v2-ap-search');
      if (next) {
        next.focus();
        next.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    });
  };

  render();
}
