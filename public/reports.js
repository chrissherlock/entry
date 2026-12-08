import {
  formatDateInZone,
  localDateToUtcIso,
  utcIsoToLocalDateInput,
} from '/time.js';
import { bindTaxReturnActions, renderTaxReturnReport } from '/tax.js';

/**
 * Financial Statements & Reports UI Controller (Phase 2)
 */
export function initReportsUI({
  getState,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  userTimezone,
  hasPerm,
  showToast,
  openAccountLedger,
  openBudgetsDialog,
  onStateUpdated,
}) {
  const els = {
    typeBtns: document.querySelectorAll('[data-report-type]'),
    preset: document.getElementById('report-preset'),
    start: document.getElementById('report-start'),
    startWrap: document.getElementById('report-start-wrap'),
    end: document.getElementById('report-end'),
    endLabel: document.getElementById('report-end-label'),
    format: document.getElementById('report-format'),
    formatWrap: document.getElementById('report-format-wrap'),
    mode: document.getElementById('report-mode'),
    modeWrap: document.getElementById('report-mode-wrap'),
    dept: document.getElementById('report-dept'),
    deptWrap: document.getElementById('report-dept-wrap'),
    budget: document.getElementById('report-budget'),
    budgetWrap: document.getElementById('report-budget-wrap'),
    manageBudgetsWrap: document.getElementById('report-manage-budgets-wrap'),
    manageBudgetsBtn: document.getElementById('open-budgets-btn'),
    compare: document.getElementById('report-compare'),
    compareWrap: document.getElementById('report-compare-wrap'),
    run: document.getElementById('report-run'),
    output: document.getElementById('report-output'),
    exportCsv: document.getElementById('report-export-csv'),
    print: document.getElementById('report-print'),
  };

  let currentReportType = 'balance-sheet';
  let lastReportTitle = 'report';

  function addDaysToDateInput(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
  }

  function reportStartIso(dateStr) {
    return localDateToUtcIso(dateStr, userTimezone());
  }

  function reportEndIso(dateStr) {
    const nextStart = Date.parse(localDateToUtcIso(addDaysToDateInput(dateStr, 1), userTimezone()));
    return new Date(nextStart - 1).toISOString();
  }

  function computePresetRange(preset) {
    const today = todayISO();
    const [y, m] = today.split('-').map(Number);
    const pad = (n) => String(n).padStart(2, '0');
    const lastDayOfMonth = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();

    switch (preset) {
      case 'this-month':
        return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}` };
      case 'last-month': {
        const pm = m === 1 ? 12 : m - 1;
        const py = m === 1 ? y - 1 : y;
        return { start: `${py}-${pad(pm)}-01`, end: `${py}-${pad(pm)}-${pad(lastDayOfMonth(py, pm))}` };
      }
      case 'this-quarter': {
        const qStart = Math.floor((m - 1) / 3) * 3 + 1;
        const qEnd = qStart + 2;
        return {
          start: `${y}-${pad(qStart)}-01`,
          end: `${y}-${pad(qEnd)}-${pad(lastDayOfMonth(y, qEnd))}`,
        };
      }
      case 'ytd':
        return { start: `${y}-01-01`, end: today };
      case 'last-year':
        return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31` };
      case 'fiscal-year': {
        const ledger = getState().activeLedger;
        if (ledger?.fiscalYearStart && ledger?.fiscalYearEnd) {
          return {
            start: utcIsoToLocalDateInput(ledger.fiscalYearStart, 'UTC'),
            end: utcIsoToLocalDateInput(ledger.fiscalYearEnd, 'UTC'),
          };
        }
        return { start: `${y}-01-01`, end: `${y}-12-31` };
      }
      default:
        return null;
    }
  }

  function applyReportPreset() {
    const range = computePresetRange(els.preset?.value);
    if (!range) return;
    if (els.start) els.start.value = range.start;
    if (els.end) els.end.value = range.end;
  }

  function priorPeriodRange(start, end) {
    const startMs = Date.parse(`${start}T00:00:00Z`);
    const endMs = Date.parse(`${end}T00:00:00Z`);
    const lengthDays = Math.round((endMs - startMs) / 86400000);
    const compareEnd = addDaysToDateInput(start, -1);
    const compareStart = addDaysToDateInput(compareEnd, -lengthDays);
    return { compareStart, compareEnd };
  }

  function syncReportControls() {
    const t = currentReportType;
    const isPointInTime = t === 'balance-sheet' || t === 'trial-balance' || t === 'control-account-tie-out';
    els.startWrap?.classList.toggle('hidden', isPointInTime);
    if (els.endLabel) els.endLabel.textContent = isPointInTime ? 'As Of Date' : 'To';
    els.formatWrap?.classList.toggle('hidden', t !== 'income-statement');
    els.modeWrap?.classList.toggle('hidden', t !== 'trial-balance');
    els.compareWrap?.classList.toggle('hidden', !(t === 'balance-sheet' || t === 'income-statement'));

    const depts = getState().departments || [];
    const showDept = (t === 'income-statement' || t === 'budget-variance') && depts.length > 0;
    els.deptWrap?.classList.toggle('hidden', !showDept);
    if (els.dept) {
      const prev = els.dept.value;
      els.dept.innerHTML = [
        '<option value="">All Tags</option>',
        ...depts.map(
          (d) =>
            `<option value="${d.id}">${escapeHtml(d.code ? `${d.code} · ${d.name}` : d.name)}</option>`
        ),
      ].join('');
      if (prev && depts.some((d) => String(d.id) === prev)) els.dept.value = prev;
    }

    const isBudgetReport = t === 'budget-variance';
    const budgetList = getState().budgets || [];
    els.budgetWrap?.classList.toggle('hidden', !isBudgetReport);
    els.manageBudgetsWrap?.classList.toggle(
      'hidden',
      !(isBudgetReport && hasPerm?.('accounts.manage'))
    );
    if (els.budget) {
      const prev = els.budget.value;
      els.budget.innerHTML = budgetList.length
        ? budgetList
            .map((b) => `<option value="${b.id}">${escapeHtml(b.name)} (${b.fiscalYear})</option>`)
            .join('')
        : '<option value="">No budgets yet</option>';
      if (prev && budgetList.some((b) => String(b.id) === prev)) {
        els.budget.value = prev;
      }
    }

    for (const btn of els.typeBtns) {
      btn.classList.toggle('active', btn.dataset.reportType === t);
    }
  }

  function fmtReportCents(cents) {
    if (cents === null || cents === undefined) return '—';
    if (cents < 0) return `(${formatCents(-cents)})`;
    return formatCents(cents);
  }

  function fmtPct(pct) {
    if (pct === null || pct === undefined) return '—';
    return `${pct > 0 ? '+' : ''}${pct}%`;
  }

  function moneyCell(cents, extraClass = '') {
    const neg = cents !== null && cents !== undefined && cents < 0 ? 'neg' : '';
    return `<td class="num money ${neg} ${extraClass}">${fmtReportCents(cents)}</td>`;
  }

  function fmtDate(iso) {
    return formatDateInZone(iso, getState().user);
  }

  function reportHeaderHtml(title, subtitle) {
    const ledgerName = getState().activeLedger?.name || '';
    lastReportTitle = `${ledgerName} ${title} ${subtitle}`.trim();
    return `
      <div class="report-doc-head">
        <h3>${escapeHtml(ledgerName)}</h3>
        <p><strong>${escapeHtml(title)}</strong></p>
        <p>${escapeHtml(subtitle)}</p>
      </div>
    `;
  }

  function accountNameHtml(item) {
    const codeBit = item.code && item.code !== '—' ? `<span class="code">${escapeHtml(item.code)}</span> ` : '';
    const contraTag = item.isContra ? ' <span class="badge badge-contra">Contra</span>' : '';
    if (item.accountId) {
      return `${codeBit}<button type="button" class="account-link-btn" data-report-account="${item.accountId}">${escapeHtml(item.name)}</button>${contraTag}`;
    }
    return `${codeBit}<em>${escapeHtml(item.name)}</em>${contraTag}`;
  }

  function renderSectionRows(section, hasCompare, { showSubtotal = true, subtotalLabel = null } = {}) {
    if (!section || section.items.length === 0) return '';
    const colCount = hasCompare ? 5 : 2;
    const rows = [
      `<tr class="report-section-row"><td colspan="${colCount}">${escapeHtml(section.label)}</td></tr>`,
    ];
    for (const item of section.items) {
      const indent = Math.min(3, 1 + Number(item.depth || 0));
      rows.push(`
        <tr>
          <td class="indent-${indent}">${accountNameHtml(item)}</td>
          ${moneyCell(item.amountCents)}
          ${hasCompare ? `${moneyCell(item.compareAmountCents)}${moneyCell(item.changeCents)}<td class="num muted">${fmtPct(item.changePercent)}</td>` : ''}
        </tr>
      `);
    }
    if (showSubtotal) {
      rows.push(`
        <tr class="report-subtotal">
          <td>Total ${escapeHtml(subtotalLabel || section.label)}</td>
          ${moneyCell(section.totalCents)}
          ${hasCompare ? `${moneyCell(section.compareTotalCents)}${moneyCell(section.changeCents)}<td class="num muted">${fmtPct(section.changePercent)}</td>` : ''}
        </tr>
      `);
    }
    return rows.join('');
  }

  function totalRowHtml(label, cents, compareCents, hasCompare, cls = 'report-subtotal') {
    const change = hasCompare && compareCents !== null && compareCents !== undefined ? cents - compareCents : null;
    const pct =
      hasCompare && compareCents
        ? Math.round(((cents - compareCents) / Math.abs(compareCents)) * 1000) / 10
        : null;
    return `
      <tr class="${cls}">
        <td>${escapeHtml(label)}</td>
        ${moneyCell(cents)}
        ${hasCompare ? `${moneyCell(compareCents)}${moneyCell(change)}<td class="num muted">${fmtPct(pct)}</td>` : ''}
      </tr>
    `;
  }

  function compareHeadHtml(primaryLabel, compareLabel, hasCompare) {
    return `
      <thead>
        <tr>
          <th>Account</th>
          <th class="num">${escapeHtml(primaryLabel)}</th>
          ${hasCompare ? `<th class="num">${escapeHtml(compareLabel)}</th><th class="num">Change</th><th class="num">%</th>` : ''}
        </tr>
      </thead>
    `;
  }

  function renderBalanceSheet(data) {
    const hasCompare = Boolean(data.compareAsOf);
    const s = data.sections;
    const t = data.totals;
    const ct = data.compareTotals || {};
    const primaryLabel = fmtDate(data.asOf);
    const compareLabel = hasCompare ? fmtDate(data.compareAsOf) : '';
    const colSpan = hasCompare ? 5 : 2;

    const metrics = `
      <div class="report-metrics">
        <div class="report-metric"><span>Total Assets</span><strong class="money">${fmtReportCents(t.totalAssetsCents)}</strong></div>
        <div class="report-metric"><span>Total Liabilities</span><strong class="money">${fmtReportCents(t.totalLiabilitiesCents)}</strong></div>
        <div class="report-metric"><span>Total Equity</span><strong class="money">${fmtReportCents(t.totalEquityCents)}</strong></div>
        <div class="report-metric"><span>Working Capital</span><strong class="money">${fmtReportCents(t.workingCapitalCents)}</strong></div>
        <div class="report-metric"><span>Current Ratio</span><strong>${t.currentRatio === null ? '—' : `${t.currentRatio} : 1`}</strong></div>
      </div>
    `;

    const body = [
      `<tr class="report-major-row"><td colspan="${colSpan}">Assets</td></tr>`,
      renderSectionRows(s.currentAssets, hasCompare),
      renderSectionRows(s.longTermInvestments, hasCompare),
      renderSectionRows(s.ppe, hasCompare),
      renderSectionRows(s.intangibles, hasCompare),
      renderSectionRows(s.otherAssets, hasCompare),
      totalRowHtml('TOTAL ASSETS', t.totalAssetsCents, ct.totalAssetsCents, hasCompare, 'report-grand-total'),
      `<tr class="report-major-row"><td colspan="${colSpan}">Liabilities &amp; Equity</td></tr>`,
      renderSectionRows(s.currentLiabilities, hasCompare),
      renderSectionRows(s.noncurrentLiabilities, hasCompare),
      totalRowHtml('Total Liabilities', t.totalLiabilitiesCents, ct.totalLiabilitiesCents, hasCompare),
      renderSectionRows(s.equity, hasCompare),
      totalRowHtml(
        'TOTAL LIABILITIES & EQUITY',
        t.totalLiabilitiesAndEquityCents,
        ct.totalLiabilitiesAndEquityCents,
        hasCompare,
        'report-grand-total'
      ),
    ].join('');

    const check = t.isBalanced
      ? '<p class="report-check status-ok">Balanced: Assets = Liabilities + Equity</p>'
      : `<p class="report-check status-err">Out of balance by ${fmtReportCents(t.totalAssetsCents - t.totalLiabilitiesAndEquityCents)}</p>`;

    return `
      ${reportHeaderHtml('Classified Balance Sheet', `As of ${primaryLabel}`)}
      ${metrics}
      <div class="table-wrap">
        <table class="ledger-table report-table">
          ${compareHeadHtml(primaryLabel, compareLabel, hasCompare)}
          <tbody>${body}</tbody>
        </table>
      </div>
      ${check}
    `;
  }

  function renderIncomeStatement(data) {
    const hasCompare = Boolean(data.compareStartDate);
    const s = data.sections;
    const t = data.totals;
    const ct = data.compareTotals || {};
    const period = `${fmtDate(data.startDate)} – ${fmtDate(data.endDate)}`;
    const comparePeriod = hasCompare ? `${fmtDate(data.compareStartDate)} – ${fmtDate(data.compareEndDate)}` : '';
    const deptNote = data.department ? ` · Tag: ${data.department.name}` : '';
    const isMulti = data.format === 'multi';

    let body;
    if (isMulti) {
      body = [
        renderSectionRows(s.operatingRevenues, hasCompare, { subtotalLabel: 'Net Operating Revenue' }),
        renderSectionRows(s.cogs, hasCompare),
        totalRowHtml('GROSS PROFIT', t.grossProfitCents, ct.grossProfitCents, hasCompare),
        renderSectionRows(s.operatingExpenses, hasCompare),
        totalRowHtml('OPERATING INCOME', t.operatingIncomeCents, ct.operatingIncomeCents, hasCompare),
        renderSectionRows(s.nonOperatingRevenues, hasCompare),
        renderSectionRows(s.nonOperatingExpenses, hasCompare),
        totalRowHtml('NET INCOME', t.netIncomeCents, ct.netIncomeCents, hasCompare, 'report-grand-total'),
      ].join('');
    } else {
      const revenues = {
        label: 'Revenues & Gains',
        items: [...s.operatingRevenues.items, ...s.nonOperatingRevenues.items],
        totalCents: t.totalRevenueCents,
        compareTotalCents: hasCompare ? ct.totalRevenueCents : null,
        changeCents: hasCompare ? t.totalRevenueCents - ct.totalRevenueCents : null,
        changePercent:
          hasCompare && ct.totalRevenueCents
            ? Math.round(((t.totalRevenueCents - ct.totalRevenueCents) / Math.abs(ct.totalRevenueCents)) * 1000) / 10
            : null,
      };
      const expenses = {
        label: 'Expenses & Losses',
        items: [...s.cogs.items, ...s.operatingExpenses.items, ...s.nonOperatingExpenses.items],
        totalCents: t.totalExpenseCents,
        compareTotalCents: hasCompare ? ct.totalExpenseCents : null,
        changeCents: hasCompare ? t.totalExpenseCents - ct.totalExpenseCents : null,
        changePercent:
          hasCompare && ct.totalExpenseCents
            ? Math.round(((t.totalExpenseCents - ct.totalExpenseCents) / Math.abs(ct.totalExpenseCents)) * 1000) / 10
            : null,
      };
      body = [
        renderSectionRows(revenues, hasCompare),
        renderSectionRows(expenses, hasCompare),
        totalRowHtml('NET INCOME', t.netIncomeCents, ct.netIncomeCents, hasCompare, 'report-grand-total'),
      ].join('');
    }

    const metrics = `
      <div class="report-metrics">
        <div class="report-metric"><span>Total Revenue</span><strong class="money">${fmtReportCents(t.totalRevenueCents)}</strong></div>
        ${isMulti ? `<div class="report-metric"><span>Gross Profit</span><strong class="money">${fmtReportCents(t.grossProfitCents)}</strong></div>` : ''}
        ${isMulti ? `<div class="report-metric"><span>Gross Margin</span><strong>${t.grossMarginPercent === null ? '—' : `${t.grossMarginPercent}%`}</strong></div>` : ''}
        <div class="report-metric"><span>Total Expenses</span><strong class="money">${fmtReportCents(t.totalExpenseCents)}</strong></div>
        <div class="report-metric"><span>Net Income</span><strong class="money">${fmtReportCents(t.netIncomeCents)}</strong></div>
      </div>
    `;

    const hasAny = Object.values(s).some((sec) => sec.items.length > 0);
    return `
      ${reportHeaderHtml(isMulti ? 'Income Statement (Multiple-Step)' : 'Income Statement (Single-Step)', `${period}${deptNote}`)}
      ${metrics}
      ${
        hasAny
          ? `<div class="table-wrap"><table class="ledger-table report-table">${compareHeadHtml('Current Period', comparePeriod, hasCompare)}<tbody>${body}</tbody></table></div>`
          : '<div class="empty-state">No income or expense activity recorded in this period.</div>'
      }
    `;
  }

  function renderCashFlow(data) {
    const period = `${fmtDate(data.startDate)} – ${fmtDate(data.endDate)}`;
    const op = data.operating;
    const rec = data.reconciliation;
    const sup = data.supplemental;

    const lineRows = (items, indent = 2) =>
      items
        .map(
          (it) => `
          <tr>
            <td class="indent-${indent}">${accountNameHtml(it)}</td>
            ${moneyCell(it.amountCents)}
          </tr>
        `
        )
        .join('');

    const metrics = `
      <div class="report-metrics">
        <div class="report-metric"><span>Operating (CFO)</span><strong class="money">${fmtReportCents(op.totalCents)}</strong></div>
        <div class="report-metric"><span>Investing (CFI)</span><strong class="money">${fmtReportCents(data.investing.totalCents)}</strong></div>
        <div class="report-metric"><span>Financing (CFF)</span><strong class="money">${fmtReportCents(data.financing.totalCents)}</strong></div>
        <div class="report-metric"><span>Net Change in Cash</span><strong class="money">${fmtReportCents(rec.netChangeInCashCents)}</strong></div>
      </div>
    `;

    const body = `
      <tr class="report-section-row"><td colspan="2">Cash Flows from Operating Activities</td></tr>
      <tr><td class="indent-1">Net Income (Loss)</td>${moneyCell(op.netIncomeCents)}</tr>
      ${op.nonCashAdjustments.length ? `<tr><td class="indent-1 muted">Non-cash expense adjustments:</td><td></td></tr>${lineRows(op.nonCashAdjustments)}` : ''}
      ${op.workingCapitalChanges.length ? `<tr><td class="indent-1 muted">Changes in operating assets &amp; liabilities:</td><td></td></tr>${lineRows(op.workingCapitalChanges)}` : ''}
      <tr class="report-subtotal"><td>Net Cash from Operating Activities</td>${moneyCell(op.totalCents)}</tr>

      <tr class="report-section-row"><td colspan="2">Cash Flows from Investing Activities</td></tr>
      ${data.investing.items.length ? lineRows(data.investing.items, 1) : '<tr><td class="indent-1 muted">No investing activity</td><td></td></tr>'}
      <tr class="report-subtotal"><td>Net Cash from Investing Activities</td>${moneyCell(data.investing.totalCents)}</tr>

      <tr class="report-section-row"><td colspan="2">Cash Flows from Financing Activities</td></tr>
      ${data.financing.items.length ? lineRows(data.financing.items, 1) : '<tr><td class="indent-1 muted">No financing activity</td><td></td></tr>'}
      <tr class="report-subtotal"><td>Net Cash from Financing Activities</td>${moneyCell(data.financing.totalCents)}</tr>

      <tr class="report-subtotal"><td>Net Increase (Decrease) in Cash</td>${moneyCell(rec.netChangeInCashCents)}</tr>
      <tr><td>Cash at Beginning of Period</td>${moneyCell(rec.beginningCashCents)}</tr>
      <tr class="report-grand-total"><td>Cash at End of Period</td>${moneyCell(rec.beginningCashCents + rec.netChangeInCashCents)}</tr>
    `;

    const nonCashList = sup.nonCashInvestingFinancing.length
      ? `<ul style="margin: 4px 0 0 18px;">${sup.nonCashInvestingFinancing
          .map((n) => `<li>#${n.entryId} ${escapeHtml(n.description)} — ${fmtReportCents(n.amountCents)}</li>`)
          .join('')}</ul>`
      : ' <span class="muted">None</span>';

    const check = rec.isReconciled
      ? `<p class="report-check status-ok">Reconciled: CFO + CFI + CFF matches change in cash accounts (${fmtReportCents(rec.expectedCashChangeCents)})</p>`
      : `<p class="report-check status-err">Out of reconciliation: statement ${fmtReportCents(rec.netChangeInCashCents)} vs. actual cash change ${fmtReportCents(rec.expectedCashChangeCents)}</p>`;

    return `
      ${reportHeaderHtml('Statement of Cash Flows (Indirect Method)', period)}
      ${metrics}
      <div class="table-wrap">
        <table class="ledger-table report-table">
          <thead><tr><th>Activity</th><th class="num">Amount</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      ${check}
      <div class="report-supplemental">
        <h4>Supplemental Disclosures</h4>
        <div>Cash paid for interest: <strong class="money">${fmtReportCents(sup.cashPaidForInterestCents)}</strong></div>
        <div>Cash paid for income taxes: <strong class="money">${fmtReportCents(sup.cashPaidForIncomeTaxesCents)}</strong></div>
        <div>Non-cash investing &amp; financing exchanges:${nonCashList}</div>
      </div>
    `;
  }

  function renderEquity(data) {
    const period = `${fmtDate(data.startDate)} – ${fmtDate(data.endDate)}`;
    const head = `
      <thead>
        <tr>
          <th>Activity</th>
          ${data.columns.map((c) => `<th class="num">${escapeHtml(c.label)}</th>`).join('')}
          <th class="num">Total Equity</th>
        </tr>
      </thead>
    `;
    const body = data.rows
      .map((row) => {
        const cls =
          row.key === 'ending' ? 'report-grand-total' : row.key === 'beginning' ? 'report-subtotal' : '';
        return `
          <tr class="${cls}">
            <td>${escapeHtml(row.label)}</td>
            ${data.columns.map((c) => moneyCell(row[c.key])).join('')}
            ${moneyCell(row.total)}
          </tr>
        `;
      })
      .join('');

    return `
      ${reportHeaderHtml("Statement of Owner's / Stockholders' Equity", period)}
      <div class="table-wrap">
        <table class="ledger-table report-table">${head}<tbody>${body}</tbody></table>
      </div>
    `;
  }

  function renderTrialBalance(data) {
    const modeLabels = {
      unadjusted: 'Unadjusted',
      adjusted: 'Adjusted',
      post_closing: 'Post-Closing',
    };
    const body = data.rows
      .map(
        (r) => `
        <tr>
          <td class="code">${escapeHtml(r.code)}</td>
          <td class="indent-${Math.min(3, 1 + Number(r.depth || 0))}">
            <button type="button" class="account-link-btn" data-report-account="${r.accountId}">${escapeHtml(r.name)}</button>${r.isContra ? ' <span class="badge badge-contra">Contra</span>' : ''}
          </td>
          <td><span class="badge badge-${r.type}">${escapeHtml(r.type)}</span></td>
          <td class="num money">${r.netDebitCents ? formatCents(r.netDebitCents) : ''}</td>
          <td class="num money">${r.netCreditCents ? formatCents(r.netCreditCents) : ''}</td>
        </tr>
      `
      )
      .join('');

    const check = data.totals.isBalanced
      ? '<p class="report-check status-ok">Balanced: Total Debits = Total Credits</p>'
      : '<p class="report-check status-err">Trial Balance is out of balance</p>';

    return `
      ${reportHeaderHtml(`${modeLabels[data.mode] || ''} Trial Balance`, `As of ${fmtDate(data.asOf)}`)}
      ${
        data.rows.length
          ? `<div class="table-wrap">
              <table class="ledger-table report-table">
                <thead>
                  <tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th></tr>
                </thead>
                <tbody>${body}</tbody>
                <tfoot>
                  <tr class="report-grand-total">
                    <td colspan="3">Totals</td>
                    <td class="num money">${formatCents(data.totals.totalNetDebitCents)}</td>
                    <td class="num money">${formatCents(data.totals.totalNetCreditCents)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>`
          : '<div class="empty-state">No posted balances as of this date.</div>'
      }
      ${check}
    `;
  }

  function renderBudgetVariance(data) {
    if (!data.budget) {
      const canCreate = hasPerm?.('accounts.manage');
      return `
        ${reportHeaderHtml('Budget vs. Actual Variance', 'No budget configured yet')}
        <div class="empty-state">
          No budgets have been created for this ledger yet.
          ${canCreate ? '<div style="margin-top: 10px;"><button type="button" class="btn btn-primary btn-sm" id="report-create-first-budget">+ Create Your First Budget</button></div>' : ''}
        </div>
      `;
    }

    const t = data.totals;
    const period = `${fmtDate(data.startDate)} – ${fmtDate(data.endDate)}`;
    const metrics = `
      <div class="report-metrics">
        <div class="report-metric"><span>Budgeted Revenue</span><strong class="money">${fmtReportCents(t.budgetRevenueCents)}</strong></div>
        <div class="report-metric"><span>Actual Revenue</span><strong class="money">${fmtReportCents(t.actualRevenueCents)}</strong></div>
        <div class="report-metric"><span>Budgeted Expenses</span><strong class="money">${fmtReportCents(t.budgetExpenseCents)}</strong></div>
        <div class="report-metric"><span>Actual Expenses</span><strong class="money">${fmtReportCents(t.actualExpenseCents)}</strong></div>
        <div class="report-metric"><span>Net Income Variance</span><strong class="money ${t.netIncomeVarianceCents >= 0 ? 'var-fav' : 'var-unfav'}">${fmtReportCents(t.netIncomeVarianceCents)}</strong></div>
      </div>
    `;

    const renderGroup = (title, rows, totActual, totBudget, totVar) => {
      if (!rows.length) return '';
      const rowsHtml = rows
        .map((r) => {
          const indent = Math.min(3, 1 + Number(r.depth || 0));
          const varCls = r.isFavorable ? 'var-fav' : 'var-unfav';
          const pct = r.utilizationPercent;
          const barWidth = pct === null ? 0 : Math.min(100, Math.max(0, pct));
          const barCls =
            r.type === 'expense'
              ? pct > 100
                ? 'is-over'
                : pct > 85
                  ? 'is-warn'
                  : ''
              : pct !== null && pct < 85
                ? 'is-warn'
                : '';
          const barHtml =
            pct === null
              ? '<span class="muted">—</span>'
              : `<div class="budget-bar-wrap">
                   <div class="budget-bar-track"><div class="budget-bar-fill ${barCls}" style="width:${barWidth}%;"></div></div>
                   <span class="muted" style="font-size:11.5px;min-width:38px;text-align:right;">${pct}%</span>
                 </div>`;
          return `
            <tr class="${r.hasChildren ? 'acc-parent-row' : ''}">
              <td class="indent-${indent}">${accountNameHtml(r)}</td>
              ${moneyCell(r.actualCents)}
              ${moneyCell(r.budgetCents)}
              <td class="num money ${varCls}">${fmtReportCents(r.varianceCents)}</td>
              <td class="num ${varCls}">${fmtPct(r.variancePercent)}</td>
              <td>${barHtml}</td>
            </tr>
          `;
        })
        .join('');

      const totCls = totVar >= 0 ? 'var-fav' : 'var-unfav';
      return `
        <tr class="report-section-row"><td colspan="6">${escapeHtml(title)}</td></tr>
        ${rowsHtml}
        <tr class="report-subtotal">
          <td>Total ${escapeHtml(title)}</td>
          ${moneyCell(totActual)}
          ${moneyCell(totBudget)}
          <td class="num money ${totCls}">${fmtReportCents(totVar)}</td>
          <td></td>
          <td></td>
        </tr>
      `;
    };

    const body = `
      ${renderGroup('Income', data.incomeRows, t.actualRevenueCents, t.budgetRevenueCents, t.revenueVarianceCents)}
      ${renderGroup('Expenses', data.expenseRows, t.actualExpenseCents, t.budgetExpenseCents, t.expenseVarianceCents)}
      <tr class="report-grand-total">
        <td>NET INCOME</td>
        ${moneyCell(t.actualNetIncomeCents)}
        ${moneyCell(t.budgetNetIncomeCents)}
        <td class="num money ${t.netIncomeVarianceCents >= 0 ? 'var-fav' : 'var-unfav'}">${fmtReportCents(t.netIncomeVarianceCents)}</td>
        <td></td>
        <td></td>
      </tr>
    `;

    const hasRows = data.incomeRows.length > 0 || data.expenseRows.length > 0;
    return `
      ${reportHeaderHtml(`Budget vs. Actual — ${data.budget.name} (${data.budget.fiscalYear})`, period)}
      ${metrics}
      ${
        hasRows
          ? `<div class="table-wrap">
               <table class="ledger-table report-table">
                 <thead>
                   <tr>
                     <th>Account</th>
                     <th class="num">Actual</th>
                     <th class="num">Budget</th>
                     <th class="num">Variance ($)</th>
                     <th class="num">Var (%)</th>
                     <th>Utilization</th>
                   </tr>
                 </thead>
                 <tbody>${body}</tbody>
               </table>
             </div>`
          : '<div class="empty-state">No budgeted or actual activity in this date range. Click Manage Budgets to enter monthly targets.</div>'
      }
    `;
  }

  function renderControlAccountTieOut(data) {
    lastReportTitle = `control-account-tie-out-${data.asOfDate || todayISO()}`;
    const items = data.items || [];
    const summary = data.summary || {};
    const statusBadge = (status) => {
      if (status === 'IN_BALANCE') {
        return '<span class="badge" style="background: rgba(16,185,129,0.16); color: #34d399; border: 1px solid rgba(16,185,129,0.35);">In Balance</span>';
      }
      if (status === 'TIMING_DIFFERENCE') {
        return '<span class="badge" style="background: rgba(245,158,11,0.16); color: #fbbf24; border: 1px solid rgba(245,158,11,0.35);">Timing Difference</span>';
      }
      if (status === 'OUT_OF_BALANCE') {
        return '<span class="badge" style="background: rgba(239,68,68,0.16); color: #f87171; border: 1px solid rgba(239,68,68,0.35);">Out of Balance</span>';
      }
      return `<span class="badge">${escapeHtml(status || 'Unlinked')}</span>`;
    };

    const rowsHtml = items.length
      ? items
          .map((item) => {
            const overrideDrill = item.overrides?.length
              ? `<div style="margin-top: 6px; font-size: 0.78rem; color: var(--muted);">
                  <strong>Manual Overrides (${item.overrides.length}):</strong>
                  ${item.overrides
                    .map(
                      (ov) =>
                        `<div>#${ov.journalEntryId} (${escapeHtml(String(ov.entryDate || '').slice(0, 10))}) · ${escapeHtml(ov.overrideCategory)} — ${escapeHtml(ov.overrideReason)}</div>`
                    )
                    .join('')}
                </div>`
              : '';
            return `
              <tr>
                <td>
                  <button type="button" class="account-link-btn" data-report-account="${item.accountId}">
                    <strong>${escapeHtml(item.accountCode)}</strong> ${escapeHtml(item.accountName)}
                  </button>
                  ${overrideDrill}
                </td>
                <td>${escapeHtml(item.ownerModuleLabel || item.ownerModuleKey || '—')}</td>
                <td class="num money">${formatCents(item.glBalanceCents || 0)}</td>
                <td class="num money">${item.subledgerBalanceCents !== null ? formatCents(item.subledgerBalanceCents) : '—'}</td>
                <td class="num money">${item.pendingOutboxCount > 0 ? `${formatCents(item.pendingOutboxNetCents)} (${item.pendingOutboxCount})` : '$0.00'}</td>
                <td class="num money"><strong>${item.varianceCents !== null ? formatCents(item.varianceCents) : '—'}</strong></td>
                <td>${statusBadge(item.status)}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="7" class="empty-state">No active Control Accounts configured in this ledger.</td></tr>`;

    return `
      <div class="report-sheet">
        <div class="report-header">
          <h3>Control Account Tie-Out Report</h3>
          <p class="muted">As of ${escapeHtml(data.asOfDate || '')} · ${summary.totalControlAccounts || 0} control account(s) · ${summary.inBalanceCount || 0} in balance · ${summary.outOfBalanceCount || 0} out of balance</p>
        </div>
        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Owning Module</th>
                <th class="num">GL Balance</th>
                <th class="num">Subledger Balance</th>
                <th class="num">Pending Outbox</th>
                <th class="num">Variance</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  async function runCurrentReport() {
    if (!els.output) return;
    if (!els.end.value) applyReportPreset();
    const start = els.start.value;
    const end = els.end.value;
    if (!end) {
      showToast('Choose an end / as-of date.', 'err');
      return;
    }
    const t = currentReportType;
    const isPointInTime = t === 'balance-sheet' || t === 'trial-balance' || t === 'control-account-tie-out';
    if (!isPointInTime && (!start || start > end)) {
      showToast('Choose a valid date range (From must be on or before To).', 'err');
      return;
    }

    const params = new URLSearchParams();
    const wantsCompare = Boolean(els.compare?.checked);

    if (t === 'control-account-tie-out') {
      params.set('asOf', end);
    } else if (t === 'balance-sheet') {
      params.set('asOf', reportEndIso(end));
      if (wantsCompare) {
        const compareAsOf =
          start && start <= end ? addDaysToDateInput(start, -1) : addDaysToDateInput(end, -365);
        params.set('compareAsOf', reportEndIso(compareAsOf));
      }
    } else if (t === 'trial-balance') {
      params.set('asOf', reportEndIso(end));
      params.set('mode', els.mode?.value || 'post_closing');
    } else if (t === 'tax-return') {
      params.set('startDate', start);
      params.set('endDate', end);
    } else {
      params.set('startDate', reportStartIso(start));
      params.set('endDate', reportEndIso(end));
      if (t === 'income-statement') {
        params.set('format', els.format?.value || 'multi');
        if (els.dept?.value) params.set('departmentId', els.dept.value);
        if (wantsCompare) {
          const { compareStart, compareEnd } = priorPeriodRange(start, end);
          params.set('compareStartDate', reportStartIso(compareStart));
          params.set('compareEndDate', reportEndIso(compareEnd));
        }
      } else if (t === 'budget-variance') {
        if (els.budget?.value) params.set('budgetId', els.budget.value);
        if (els.dept?.value) params.set('departmentId', els.dept.value);
      }
    }

    els.output.innerHTML = '<div class="empty-state">Generating report...</div>';
    if (els.run) els.run.disabled = true;
    try {
      const data = await api(ledgerUrl(`/api/v1/reports/${t}?${params.toString()}`));
      if (t === 'balance-sheet') els.output.innerHTML = renderBalanceSheet(data);
      else if (t === 'control-account-tie-out') els.output.innerHTML = renderControlAccountTieOut(data);
      else if (t === 'income-statement') els.output.innerHTML = renderIncomeStatement(data);
      else if (t === 'cash-flow') els.output.innerHTML = renderCashFlow(data);
      else if (t === 'equity') els.output.innerHTML = renderEquity(data);
      else if (t === 'budget-variance') els.output.innerHTML = renderBudgetVariance(data);
      else if (t === 'tax-return') {
        lastReportTitle = data?.report?.reportTitle || 'tax-return';
        els.output.innerHTML = renderTaxReturnReport(data, {
          escapeHtml,
          formatCents,
          hasPerm,
          accounts: getState().accounts || [],
          todayISO,
        });
        bindTaxReturnActions(els.output, {
          api,
          ledgerUrl,
          showToast,
          onSettled(settledData) {
            if (onStateUpdated && settledData?.accounts) onStateUpdated(settledData);
            runCurrentReport();
          },
        });
      } else els.output.innerHTML = renderTrialBalance(data);
    } catch (err) {
      els.output.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
      showToast(err.message, 'err');
    } finally {
      if (els.run) els.run.disabled = false;
    }
  }

  function exportCsv() {
    const table = els.output?.querySelector('table');
    if (!table) {
      showToast('Run a report with data before exporting.', 'err');
      return;
    }
    const csvEscape = (val) => {
      let s = String(val ?? '').replace(/\s+/g, ' ').trim();
      if (s && !/^-?\d+(?:\.\d+)?$/.test(s) && /^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [csvEscape(lastReportTitle)];
    for (const tr of table.querySelectorAll('tr')) {
      const cells = [...tr.querySelectorAll('th, td')].map((c) => csvEscape(c.textContent));
      if (cells.some((c) => c)) lines.push(cells.join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${lastReportTitle.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'report'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Event listeners
  for (const btn of els.typeBtns) {
    btn.addEventListener('click', () => {
      currentReportType = btn.dataset.reportType;
      syncReportControls();
      runCurrentReport();
    });
  }
  els.preset?.addEventListener('change', () => {
    if (els.preset.value !== 'custom') {
      applyReportPreset();
      runCurrentReport();
    }
  });
  els.start?.addEventListener('change', () => {
    if (els.preset) els.preset.value = 'custom';
  });
  els.end?.addEventListener('change', () => {
    if (els.preset) els.preset.value = 'custom';
  });
  els.format?.addEventListener('change', runCurrentReport);
  els.mode?.addEventListener('change', runCurrentReport);
  els.dept?.addEventListener('change', runCurrentReport);
  els.budget?.addEventListener('change', runCurrentReport);
  els.compare?.addEventListener('change', runCurrentReport);
  els.manageBudgetsBtn?.addEventListener('click', () => {
    openBudgetsDialog?.(els.budget?.value || '');
  });
  els.run?.addEventListener('click', runCurrentReport);
  els.exportCsv?.addEventListener('click', exportCsv);
  els.print?.addEventListener('click', () => window.print());

  // Drill-down: clicking any account in a report opens its full Account Ledger modal
  els.output?.addEventListener('click', (e) => {
    const createBudgetBtn = e.target.closest('#report-create-first-budget');
    if (createBudgetBtn) {
      openBudgetsDialog?.('');
      return;
    }
    const btn = e.target.closest('button[data-report-account]');
    if (!btn) return;
    openAccountLedger(Number(btn.dataset.reportAccount));
  });

  return {
    openReportsTab() {
      if (!els.end?.value) applyReportPreset();
      syncReportControls();
      runCurrentReport();
    },
    onLedgerSwitch() {
      if (els.preset) els.preset.value = 'fiscal-year';
      applyReportPreset();
      syncReportControls();
    },
    onBudgetsUpdated(selectedBudgetId = '') {
      syncReportControls();
      if (selectedBudgetId && els.budget) {
        els.budget.value = String(selectedBudgetId);
      }
      if (currentReportType === 'budget-variance') {
        runCurrentReport();
      }
    },
  };
}
