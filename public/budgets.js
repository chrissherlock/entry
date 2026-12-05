/**
 * Budget Manager & 12-Month Grid Modal Controller (Phase 4)
 */
export function initBudgetsUI({
  getState,
  setState,
  renderAll,
  onBudgetChanged,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  showToast,
}) {
  const els = {
    dialog: document.getElementById('budget-dialog'),
    closeBtn: document.getElementById('close-budget-dialog'),
    createForm: document.getElementById('budget-create-form'),
    newName: document.getElementById('budget-new-name'),
    newYear: document.getElementById('budget-new-year'),
    copyYear: document.getElementById('budget-copy-year'),
    createBtn: document.getElementById('budget-create-btn'),
    editorWrap: document.getElementById('budget-editor-wrap'),
    editSelect: document.getElementById('budget-edit-select'),
    editSummary: document.getElementById('budget-edit-summary'),
    saveBtn: document.getElementById('budget-save-btn'),
    deleteBtn: document.getElementById('budget-delete-btn'),
    gridTbody: document.getElementById('budget-grid-tbody'),
    emptyMsg: document.getElementById('budget-empty-msg'),
  };

  let activeBudgetData = null; // { budget, rows }

  function centsToPlain(cents) {
    if (!cents) return '';
    return (cents / 100).toFixed(2);
  }

  function parsePlainToCents(val) {
    const str = String(val || '').replace(/[$,\s]/g, '').trim();
    if (!str) return 0;
    const num = Number(str);
    if (!Number.isFinite(num)) return null;
    return Math.round(num * 100);
  }

  function populateBudgetSelect(selectedId = '') {
    const list = getState().budgets || [];
    els.editSelect.innerHTML = list
      .map(
        (b) =>
          `<option value="${b.id}" ${String(b.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(b.name)} (${b.fiscalYear})</option>`
      )
      .join('');
    if (selectedId && list.some((b) => String(b.id) === String(selectedId))) {
      els.editSelect.value = String(selectedId);
    }
  }

  function renderGrid() {
    if (!activeBudgetData) {
      els.editorWrap.classList.add('hidden');
      els.emptyMsg.classList.remove('hidden');
      return;
    }

    els.editorWrap.classList.remove('hidden');
    els.emptyMsg.classList.add('hidden');

    const { rows } = activeBudgetData;
    const groups = [
      { type: 'income', label: 'Income Accounts' },
      { type: 'expense', label: 'Expense Accounts' },
    ];

    const html = [];
    for (const g of groups) {
      const gRows = rows.filter((r) => r.type === g.type);
      if (!gRows.length) continue;
      html.push(`<tr class="group-row"><td colspan="15">${g.label}</td></tr>`);
      for (const r of gRows) {
        const indent = r.depth > 0 ? `${'\u00A0\u00A0'.repeat(r.depth)}↳ ` : '';
        const monthCells = [];
        for (let m = 1; m <= 12; m += 1) {
          monthCells.push(`
            <td class="num">
              <input
                type="text"
                inputmode="decimal"
                class="budget-month-input"
                data-b-acc="${r.accountId}"
                data-b-month="${m}"
                value="${escapeHtml(centsToPlain(r.months[m]))}"
                placeholder="0"
                aria-label="${escapeHtml(r.name)} month ${m}"
              />
            </td>
          `);
        }
        html.push(`
          <tr data-b-row="${r.accountId}">
            <td>
              <span class="code">${escapeHtml(r.code)}</span> ${escapeHtml(indent + r.name)}
            </td>
            <td>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-fill-row="${r.accountId}"
                title="Copy Jan amount across all 12 months"
                style="padding: 2px 6px; font-size: 11px;"
              >Fill&rarr;</button>
            </td>
            ${monthCells.join('')}
            <td class="num money" data-b-annual="${r.accountId}">
              <strong>${formatCents(r.annualTotalCents)}</strong>
            </td>
          </tr>
        `);
      }
    }

    els.gridTbody.innerHTML = html.join('');
    updateGridSummary();
  }

  function updateGridSummary() {
    if (!activeBudgetData) return;
    let incTotal = 0;
    let expTotal = 0;
    for (const r of activeBudgetData.rows) {
      let rowSum = 0;
      for (let m = 1; m <= 12; m += 1) {
        rowSum += Number(r.months[m] || 0);
      }
      r.annualTotalCents = rowSum;
      const cell = els.gridTbody.querySelector(`td[data-b-annual="${r.accountId}"] strong`);
      if (cell) cell.textContent = formatCents(rowSum);
      if (r.type === 'income') incTotal += rowSum;
      else expTotal += rowSum;
    }
    els.editSummary.textContent = `Annual Revenue: ${formatCents(incTotal)} · Annual Expenses: ${formatCents(expTotal)} · Net: ${formatCents(incTotal - expTotal)}`;
  }

  async function loadBudgetById(budgetId) {
    if (!budgetId) {
      activeBudgetData = null;
      renderGrid();
      return;
    }
    try {
      activeBudgetData = await api(ledgerUrl(`/api/v1/budgets/${budgetId}`));
      populateBudgetSelect(budgetId);
      renderGrid();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  function closeBudgetsInline() {
    els.dialog?.classList.add('hidden');
    const reportsPanel = document.getElementById('panel-reports');
    reportsPanel?.querySelector(':scope > .card:first-child')?.classList.remove('hidden');
  }

  async function openBudgetsDialog(preferredBudgetId = '') {
    const yearNow = Number((todayISO() || '2026-01-01').slice(0, 4));
    if (els.newYear && !els.newYear.value) els.newYear.value = String(yearNow);
    const reportsPanel = document.getElementById('panel-reports');
    reportsPanel?.querySelector(':scope > .card:first-child')?.classList.add('hidden');
    els.dialog?.classList.remove('hidden');

    const list = getState().budgets || [];
    populateBudgetSelect(preferredBudgetId || list[0]?.id || '');
    const targetId = preferredBudgetId || list[0]?.id || '';
    if (targetId) {
      await loadBudgetById(targetId);
    } else {
      activeBudgetData = null;
      renderGrid();
    }
  }

  els.closeBtn?.addEventListener('click', closeBudgetsInline);

  els.editSelect?.addEventListener('change', () => {
    loadBudgetById(els.editSelect.value);
  });

  els.createForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = els.newName.value.trim();
    const fiscalYear = Number(els.newYear.value);
    const copyFromYear = els.copyYear.value.trim() ? Number(els.copyYear.value) : null;
    if (!name) {
      showToast('Enter a budget name.', 'err');
      return;
    }
    els.createBtn.disabled = true;
    try {
      const data = await api(ledgerUrl('/api/v1/budgets'), {
        method: 'POST',
        body: JSON.stringify({ name, fiscalYear, copyFromYear }),
      });
      setState(data);
      renderAll();
      els.newName.value = '';
      els.copyYear.value = '';
      activeBudgetData = { budget: data.budget, rows: data.rows };
      populateBudgetSelect(data.budget.id);
      renderGrid();
      onBudgetChanged?.(data.budget.id);
      showToast(`Created budget "${data.budget.name}" (${data.budget.fiscalYear}).`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.createBtn.disabled = false;
    }
  });

  els.gridTbody?.addEventListener('input', (e) => {
    const input = e.target.closest('input[data-b-acc]');
    if (!input || !activeBudgetData) return;
    const accId = Number(input.dataset.bAcc);
    const month = Number(input.dataset.bMonth);
    const cents = parsePlainToCents(input.value);
    input.classList.toggle('invalid', cents === null);
    if (cents === null) return;
    const row = activeBudgetData.rows.find((r) => r.accountId === accId);
    if (row) {
      row.months[month] = cents;
      updateGridSummary();
    }
  });

  els.gridTbody?.addEventListener('click', (e) => {
    const fillBtn = e.target.closest('button[data-fill-row]');
    if (!fillBtn || !activeBudgetData) return;
    const accId = Number(fillBtn.dataset.fillRow);
    const row = activeBudgetData.rows.find((r) => r.accountId === accId);
    if (!row) return;
    const janVal = row.months[1] || 0;
    for (let m = 1; m <= 12; m += 1) {
      row.months[m] = janVal;
      const inp = els.gridTbody.querySelector(`input[data-b-acc="${accId}"][data-b-month="${m}"]`);
      if (inp) inp.value = centsToPlain(janVal);
    }
    updateGridSummary();
  });

  els.saveBtn?.addEventListener('click', async () => {
    if (!activeBudgetData) return;
    const lines = [];
    for (const r of activeBudgetData.rows) {
      for (let m = 1; m <= 12; m += 1) {
        lines.push({
          accountId: r.accountId,
          periodMonth: m,
          amountCents: Number(r.months[m] || 0),
        });
      }
    }
    els.saveBtn.disabled = true;
    try {
      const data = await api(ledgerUrl(`/api/v1/budgets/${activeBudgetData.budget.id}`), {
        method: 'PUT',
        body: JSON.stringify({ lines }),
      });
      setState(data);
      renderAll();
      activeBudgetData = { budget: data.budget, rows: data.rows };
      onBudgetChanged?.(data.budget.id);
      showToast(`Saved monthly targets for "${data.budget.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.saveBtn.disabled = false;
    }
  });

  els.deleteBtn?.addEventListener('click', async () => {
    if (!activeBudgetData) return;
    const target = activeBudgetData.budget;
    if (!window.confirm(`Delete budget "${target.name}" (${target.fiscalYear})?`)) return;
    try {
      const data = await api(ledgerUrl(`/api/v1/budgets/${target.id}`), { method: 'DELETE' });
      setState(data);
      renderAll();
      const next = (data.state?.budgets || data.budgets || [])[0];
      if (next) {
        await loadBudgetById(next.id);
        onBudgetChanged?.(next.id);
      } else {
        activeBudgetData = null;
        populateBudgetSelect('');
        renderGrid();
        onBudgetChanged?.('');
      }
      showToast(`Deleted budget "${target.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  return {
    openBudgetsDialog,
  };
}
