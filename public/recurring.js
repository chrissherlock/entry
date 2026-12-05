import { formatDateInZone } from '/time.js';

const ADJ_HINTS = {
  accrued_expense:
    'Incurred by period-end, bill not yet received (e.g. Dr Utilities Expense / Cr Accrued Liabilities). Auto-reverse recommended.',
  accrued_revenue:
    'Earned by period-end, not yet invoiced (e.g. Dr Accrued Receivables / Cr Service Revenue). Auto-reverse recommended.',
  deferred_expense:
    'Amortize expired portion of prepaid asset (e.g. Dr Insurance Expense / Cr Prepaid Insurance).',
  deferred_revenue:
    'Recognize earned portion of customer prepayment (e.g. Dr Unearned Revenue / Cr Service Revenue).',
  depreciation:
    'Allocate fixed asset cost over useful life (e.g. Dr Depreciation Expense / Cr Accumulated Depreciation).',
  other:
    'Any non-cash period-end adjustment touching one Balance Sheet account and one Income Statement account.',
};

function firstDayOfNextMonthStr(dateStr) {
  const [y, m] = String(dateStr || '2026-01-01').split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 10);
}

/**
 * Adjusting Entries & Recurring Templates / Auto-Reversals Controller (Phase 5)
 */
export function initRecurringAndAdjustingUI({
  getState,
  setState,
  renderAll,
  api,
  ledgerUrl,
  formatCents,
  escapeHtml,
  todayISO,
  showToast,
  buildGroupedAccountOptions,
}) {
  const adj = {
    openBtn: document.getElementById('open-adjusting-btn'),
    dialog: document.getElementById('adjusting-dialog'),
    closeBtn: document.getElementById('close-adjusting-dialog'),
    cancelBtn: document.getElementById('cancel-adjusting-btn'),
    form: document.getElementById('adjusting-form'),
    category: document.getElementById('adj-category'),
    hint: document.getElementById('adj-category-hint'),
    date: document.getElementById('adj-date'),
    amount: document.getElementById('adj-amount'),
    debit: document.getElementById('adj-debit-account'),
    credit: document.getElementById('adj-credit-account'),
    desc: document.getElementById('adj-description'),
    autoReverse: document.getElementById('adj-auto-reverse'),
    reverseDateWrap: document.getElementById('adj-reverse-date-wrap'),
    reverseDate: document.getElementById('adj-reverse-date'),
    submitBtn: document.getElementById('adj-submit-btn'),
  };

  const rec = {
    openBtn: document.getElementById('open-recurring-btn'),
    dialog: document.getElementById('recurring-dialog'),
    closeBtn: document.getElementById('close-recurring-dialog'),
    postDueReversalsBtn: document.getElementById('post-due-reversals-btn'),
    pendingReversalsList: document.getElementById('pending-reversals-list'),
    postDueTemplatesBtn: document.getElementById('post-due-templates-btn'),
    templatesTbody: document.getElementById('recurring-templates-tbody'),
    createForm: document.getElementById('recurring-create-form'),
    code: document.getElementById('rt-code'),
    name: document.getElementById('rt-name'),
    kind: document.getElementById('rt-kind'),
    entryType: document.getElementById('rt-entry-type'),
    frequency: document.getElementById('rt-frequency'),
    startDate: document.getElementById('rt-start-date'),
    debit: document.getElementById('rt-debit-account'),
    credit: document.getElementById('rt-credit-account'),
    fixedAmountWrap: document.getElementById('rt-fixed-amount-wrap'),
    amount: document.getElementById('rt-amount'),
    formulaSourceWrap: document.getElementById('rt-formula-source-wrap'),
    formulaSource: document.getElementById('rt-formula-source'),
    formulaRateWrap: document.getElementById('rt-formula-rate-wrap'),
    formulaRate: document.getElementById('rt-formula-rate'),
    autoReverse: document.getElementById('rt-auto-reverse'),
    createBtn: document.getElementById('rt-create-btn'),
  };

  function buildNonCashOptions(preferredTypes) {
    // Filter out cash_bank accounts for adjusting entries
    const accounts = (getState().accounts || []).filter(
      (a) => !a.isSystem && a.isActive !== false && a.cashFlowBucket !== 'cash' && a.subtype !== 'cash_bank'
    );
    const groups = [
      ...preferredTypes,
      ...['asset', 'liability', 'equity', 'income', 'expense'].filter((t) => !preferredTypes.includes(t)),
    ];
    const labels = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', expense: 'Expenses' };
    const html = ['<option value="">Select account...</option>'];
    for (const type of groups) {
      const list = accounts.filter((a) => a.type === type);
      if (!list.length) continue;
      html.push(
        `<optgroup label="${labels[type]}">${list
          .map((a) => `<option value="${a.id}">${escapeHtml(`${a.code} ${a.name}`)}</option>`)
          .join('')}</optgroup>`
      );
    }
    return html.join('');
  }

  function syncAdjustingCategory() {
    const cat = adj.category?.value || 'accrued_expense';
    if (adj.hint) adj.hint.textContent = ADJ_HINTS[cat] || '';
    const isAccrual = cat === 'accrued_expense' || cat === 'accrued_revenue';
    if (adj.autoReverse) {
      adj.autoReverse.checked = isAccrual;
      adj.reverseDateWrap?.classList.toggle('hidden', !adj.autoReverse.checked);
      if (isAccrual && adj.date?.value && adj.reverseDate) {
        adj.reverseDate.value = firstDayOfNextMonthStr(adj.date.value);
      }
    }
    if (cat === 'accrued_expense' || cat === 'deferred_expense' || cat === 'depreciation') {
      adj.debit.innerHTML = buildNonCashOptions(['expense']);
      adj.credit.innerHTML = buildNonCashOptions(cat === 'accrued_expense' ? ['liability'] : ['asset']);
    } else if (cat === 'accrued_revenue' || cat === 'deferred_revenue') {
      adj.debit.innerHTML = buildNonCashOptions(cat === 'accrued_revenue' ? ['asset'] : ['liability']);
      adj.credit.innerHTML = buildNonCashOptions(['income']);
    } else {
      adj.debit.innerHTML = buildNonCashOptions(['expense', 'asset', 'liability']);
      adj.credit.innerHTML = buildNonCashOptions(['liability', 'asset', 'income']);
    }
  }

  function showInlinePanel(panelEl) {
    document.getElementById('quick-tx-form')?.classList.add('hidden');
    document.getElementById('custom-tx-form')?.classList.add('hidden');
    adj.dialog?.classList.toggle('hidden', panelEl !== adj.dialog);
    rec.dialog?.classList.toggle('hidden', panelEl !== rec.dialog);
    for (const btn of document.querySelectorAll('[data-tx-mode]')) {
      const m = btn.dataset.txMode;
      const active =
        (panelEl === adj.dialog && m === 'adjusting') ||
        (panelEl === rec.dialog && m === 'recurring');
      btn.classList.toggle('active', active);
    }
  }

  function returnToExpenseForm() {
    adj.dialog?.classList.add('hidden');
    rec.dialog?.classList.add('hidden');
    document.querySelector('[data-tx-mode="expense"]')?.click();
  }

  function openAdjustingDialog() {
    if (adj.date) adj.date.value = todayISO();
    if (adj.amount) adj.amount.value = '';
    if (adj.desc) adj.desc.value = '';
    syncAdjustingCategory();
    showInlinePanel(adj.dialog);
  }

  adj.openBtn?.addEventListener('click', openAdjustingDialog);
  adj.closeBtn?.addEventListener('click', returnToExpenseForm);
  adj.cancelBtn?.addEventListener('click', returnToExpenseForm);
  adj.category?.addEventListener('change', syncAdjustingCategory);
  adj.date?.addEventListener('change', () => {
    if (adj.autoReverse?.checked && adj.date.value && adj.reverseDate) {
      adj.reverseDate.value = firstDayOfNextMonthStr(adj.date.value);
    }
  });
  adj.autoReverse?.addEventListener('change', () => {
    const on = Boolean(adj.autoReverse.checked);
    adj.reverseDateWrap?.classList.toggle('hidden', !on);
    if (on && adj.date?.value && adj.reverseDate && !adj.reverseDate.value) {
      adj.reverseDate.value = firstDayOfNextMonthStr(adj.date.value);
    }
  });

  adj.form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    adj.submitBtn.disabled = true;
    try {
      const data = await api(ledgerUrl('/api/v1/adjusting-entries'), {
        method: 'POST',
        body: JSON.stringify({
          entryDate: adj.date.value,
          adjustingCategory: adj.category.value,
          description: adj.desc.value.trim(),
          autoReverse: Boolean(adj.autoReverse.checked),
          reverseDate: adj.autoReverse.checked ? adj.reverseDate.value : null,
          lines: [
            { accountId: Number(adj.debit.value), debit: adj.amount.value, credit: '0' },
            { accountId: Number(adj.credit.value), debit: '0', credit: adj.amount.value },
          ],
        }),
      });
      setState(data);
      renderAll();
      if (adj.amount) adj.amount.value = '';
      if (adj.desc) adj.desc.value = '';
      showToast(`Posted adjusting entry #${data.entry.id}.`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      adj.submitBtn.disabled = false;
    }
  });

  /* ---------------- Recurring & Pending Auto-Reversals Modal ---------------- */

  function syncRecurringKind() {
    const isFormula = rec.kind?.value === 'formula';
    rec.fixedAmountWrap?.classList.toggle('hidden', isFormula);
    rec.formulaSourceWrap?.classList.toggle('hidden', !isFormula);
    rec.formulaRateWrap?.classList.toggle('hidden', !isFormula);
  }

  function renderRecurringModalData({ templates = [], pendingReversals = [] }) {
    // 1. Pending Auto-Reversals
    const dueRevCount = pendingReversals.filter((r) => r.isDue).length;
    if (rec.postDueReversalsBtn) {
      rec.postDueReversalsBtn.disabled = dueRevCount === 0;
      rec.postDueReversalsBtn.textContent = dueRevCount
        ? `Post ${dueRevCount} Due Reversal${dueRevCount === 1 ? '' : 's'}`
        : 'No Reversals Due';
    }
    if (!pendingReversals.length) {
      rec.pendingReversalsList.innerHTML =
        '<div class="muted" style="font-size: 13px;">No pending auto-reversing accruals.</div>';
    } else {
      rec.pendingReversalsList.innerHTML = pendingReversals
        .map(
          (r) => `
          <div class="department-row" style="margin-bottom: 6px;">
            <div>
              <strong>#${r.entryId} ${escapeHtml(r.description)}</strong>
              <span class="badge ${r.isDue ? 'badge-contra' : 'badge-system'}">${r.isDue ? 'Due' : 'Scheduled'} ${escapeHtml(formatDateInZone(r.reverseDate, getState().user))}</span>
            </div>
            <div class="row-actions">
              <strong class="money">${formatCents(r.amountCents)}</strong>
              <button type="button" class="btn btn-ghost btn-sm" data-post-single-rev="${r.entryId}">Post Now</button>
            </div>
          </div>
        `
        )
        .join('');
    }

    // 2. Recurring Templates
    const dueTplCount = templates.filter((t) => t.isDue).length;
    if (rec.postDueTemplatesBtn) {
      rec.postDueTemplatesBtn.disabled = dueTplCount === 0;
      rec.postDueTemplatesBtn.textContent = dueTplCount
        ? `Post ${dueTplCount} Due Template${dueTplCount === 1 ? '' : 's'}`
        : 'No Templates Due';
    }
    if (!templates.length) {
      rec.templatesTbody.innerHTML =
        '<tr><td colspan="5" class="empty-state" style="padding: 16px;">No recurring templates configured yet. Add one below.</td></tr>';
    } else {
      rec.templatesTbody.innerHTML = templates
        .map((t) => {
          const codeBit = t.code ? `<span class="code">${escapeHtml(t.code)}</span> ` : '';
          const statusTag = !t.isActive
            ? ' <span class="badge badge-archived">Paused</span>'
            : t.isDue
              ? ' <span class="badge badge-contra">Due</span>'
              : '';
          const kindDesc =
            t.templateKind === 'formula' && t.formula
              ? `Formula (${(t.formula.rate * 100).toFixed(2)}% of ${t.formula.sourceAccountLabel})`
              : `Fixed · ${formatCents(t.lines.reduce((s, l) => s + l.debitCents, 0))}`;
          return `
            <tr class="${t.isActive ? '' : 'acc-archived-row'}">
              <td>
                ${codeBit}<strong>${escapeHtml(t.name)}</strong>${statusTag}
                <span class="acc-subtype-sub">${escapeHtml(kindDesc)}</span>
              </td>
              <td class="muted">${escapeHtml(t.frequency)} · ${escapeHtml(t.entryType)}</td>
              <td class="code">${escapeHtml(formatDateInZone(t.nextRunDate, getState().user))}</td>
              <td class="num">${t.runCount}</td>
              <td class="num">
                <div class="row-actions" style="justify-content: flex-end;">
                  <button type="button" class="btn btn-ghost btn-sm" data-toggle-rt="${t.id}" data-next-active="${t.isActive ? '0' : '1'}">${t.isActive ? 'Pause' : 'Resume'}</button>
                  <button type="button" class="btn-danger-sm" data-delete-rt="${t.id}">Delete</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }
  }

  async function refreshRecurringModal() {
    const data = await api(ledgerUrl('/api/v1/recurring-templates'));
    renderRecurringModalData(data);
  }

  async function openRecurringDialog() {
    if (rec.startDate) rec.startDate.value = todayISO();
    rec.debit.innerHTML = buildGroupedAccountOptions(['expense', 'asset', 'liability'], '');
    rec.credit.innerHTML = buildGroupedAccountOptions(['asset', 'liability', 'income'], '');
    rec.formulaSource.innerHTML = buildGroupedAccountOptions(['income', 'expense'], '');
    syncRecurringKind();
    showInlinePanel(rec.dialog);
    try {
      await refreshRecurringModal();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  rec.openBtn?.addEventListener('click', openRecurringDialog);
  rec.closeBtn?.addEventListener('click', returnToExpenseForm);
  rec.kind?.addEventListener('change', syncRecurringKind);

  rec.postDueReversalsBtn?.addEventListener('click', async () => {
    try {
      const data = await api(ledgerUrl('/api/v1/reversals/post-due'), { method: 'POST', body: '{}' });
      setState(data);
      renderAll();
      await refreshRecurringModal();
      showToast(`Posted ${data.postedCount} auto-reversing entr${data.postedCount === 1 ? 'y' : 'ies'}.`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  rec.pendingReversalsList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-post-single-rev]');
    if (!btn) return;
    try {
      const data = await api(ledgerUrl('/api/v1/reversals/post-due'), {
        method: 'POST',
        body: JSON.stringify({ entryIds: [Number(btn.dataset.postSingleRev)] }),
      });
      setState(data);
      renderAll();
      await refreshRecurringModal();
      showToast('Posted auto-reversing entry.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  rec.postDueTemplatesBtn?.addEventListener('click', async () => {
    try {
      const data = await api(ledgerUrl('/api/v1/recurring-templates/post-due'), {
        method: 'POST',
        body: '{}',
      });
      setState(data);
      renderAll();
      await refreshRecurringModal();
      showToast(`Posted ${data.postedCount} recurring entr${data.postedCount === 1 ? 'y' : 'ies'}.`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  rec.createForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const isFormula = rec.kind.value === 'formula';
    const payload = {
      code: rec.code.value.trim(),
      name: rec.name.value.trim(),
      description: rec.name.value.trim(),
      templateKind: rec.kind.value,
      entryType: rec.entryType.value,
      frequency: rec.frequency.value,
      startDate: rec.startDate.value,
      nextRunDate: rec.startDate.value,
      autoReverse: Boolean(rec.autoReverse.checked),
    };
    if (isFormula) {
      payload.formula = {
        sourceAccountId: Number(rec.formulaSource.value),
        rate: Number(rec.formulaRate.value) / 100,
        debitAccountId: Number(rec.debit.value),
        creditAccountId: Number(rec.credit.value),
      };
    } else {
      payload.lines = [
        { accountId: Number(rec.debit.value), debit: rec.amount.value, credit: '0' },
        { accountId: Number(rec.credit.value), debit: '0', credit: rec.amount.value },
      ];
    }

    rec.createBtn.disabled = true;
    try {
      const data = await api(ledgerUrl('/api/v1/recurring-templates'), {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setState(data);
      renderAll();
      rec.createForm.reset();
      if (rec.startDate) rec.startDate.value = todayISO();
      syncRecurringKind();
      await refreshRecurringModal();
      showToast(`Created recurring template "${data.template.name}".`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      rec.createBtn.disabled = false;
    }
  });

  rec.templatesTbody?.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('button[data-toggle-rt]');
    if (toggleBtn) {
      try {
        const data = await api(ledgerUrl(`/api/v1/recurring-templates/${toggleBtn.dataset.toggleRt}`), {
          method: 'PATCH',
          body: JSON.stringify({ isActive: toggleBtn.dataset.nextActive === '1' }),
        });
        setState(data);
        renderAll();
        await refreshRecurringModal();
      } catch (err) {
        showToast(err.message, 'err');
      }
      return;
    }
    const delBtn = e.target.closest('button[data-delete-rt]');
    if (delBtn) {
      if (!window.confirm('Delete this recurring template?')) return;
      try {
        const data = await api(ledgerUrl(`/api/v1/recurring-templates/${delBtn.dataset.deleteRt}`), {
          method: 'DELETE',
        });
        setState(data);
        renderAll();
        await refreshRecurringModal();
        showToast('Recurring template deleted.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  return {
    updateDueBadge() {
      const summary = getState().recurringSummary || {};
      const totalDue = Number(summary.dueTemplatesCount || 0) + Number(summary.dueReversalsCount || 0);
      if (rec.openBtn) {
        rec.openBtn.textContent = totalDue > 0 ? `Recurring & Accruals (${totalDue} due)` : 'Recurring & Accruals';
      }
    },
  };
}
