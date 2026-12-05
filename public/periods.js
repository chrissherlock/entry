export function initPeriodsManager({
  api,
  ledgerUrl,
  hasPerm,
  showToast,
  escapeHtml,
  onStateUpdated,
  onJumpAction,
}) {
  const els = {
    fySelect: document.getElementById('period-fy-select'),
    summaryText: document.getElementById('fiscal-periods-summary-text'),
    grid: document.getElementById('fiscal-periods-grid'),
    detail: document.getElementById('fiscal-period-detail'),
    detailTitle: document.getElementById('fp-detail-title'),
    detailMeta: document.getElementById('fp-detail-meta'),
    statusActions: document.getElementById('fp-status-actions'),
    tasksTbody: document.getElementById('fp-tasks-tbody'),
    addTaskForm: document.getElementById('fp-add-task-form'),
    newTaskTitle: document.getElementById('fp-new-task-title'),
    newTaskDue: document.getElementById('fp-new-task-due'),
    addTaskBtn: document.getElementById('fp-add-task-btn'),
  };

  let periodsData = null;
  let selectedPeriodId = null;
  let selectedPeriodDetail = null;

  const STATUS_LABEL = {
    open: 'Open',
    soft_closed: 'Soft Closed',
    closed: 'Closed',
  };

  const ACTION_META = {
    reconcile: { label: 'Bank Rec →' },
    recurring: { label: 'Recurring →' },
    adjusting: { label: 'Adjusting →' },
    trial_balance: { label: 'Trial Balance →' },
    soft_close: { label: 'Soft Close' },
    hard_close: { label: 'Hard Close' },
    year_end_close: { label: 'Year-End Close ↓' },
  };

  function renderGrid() {
    if (!periodsData || !els.grid) return;
    const { fiscalYear, availableYears, counts, periods } = periodsData;

    if (els.fySelect) {
      els.fySelect.innerHTML = availableYears
        .map(
          (yr) =>
            `<option value="${yr}"${yr === fiscalYear ? ' selected' : ''}>FY ${yr}</option>`
        )
        .join('');
    }

    if (els.summaryText) {
      els.summaryText.innerHTML = `FY ${fiscalYear}: <strong>${counts.open} Open</strong> · <strong>${counts.softClosed} Soft Closed</strong> · <strong>${counts.closed} Closed</strong>. Click a month to manage status &amp; closing checklist.`;
    }

    els.grid.innerHTML = periods
      .map((p) => {
        const isSelected = p.id === selectedPeriodId;
        const pct = p.percentComplete || 0;
        const completeClass = pct === 100 && p.totalTasks > 0 ? ' is-complete' : '';
        return `
          <button
            type="button"
            class="fp-card${isSelected ? ' is-selected' : ''}"
            data-period-id="${p.id}"
          >
            <div class="fp-card-top">
              <span class="fp-card-title">P${p.periodNumber} · ${escapeHtml(p.label)}</span>
              <span class="fp-status-badge fp-status-${p.status}">${escapeHtml(STATUS_LABEL[p.status] || p.status)}</span>
            </div>
            <div class="fp-card-sub">${p.completedTasks}/${p.totalTasks} checklist tasks done</div>
            <div class="fp-progress-track">
              <div class="fp-progress-fill${completeClass}" style="width: ${pct}%;"></div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function renderDetail() {
    if (!selectedPeriodDetail || !els.detail) {
      els.detail?.classList.add('hidden');
      return;
    }

    const p = selectedPeriodDetail;
    els.detail.classList.remove('hidden');

    els.detailTitle.innerHTML = `Period ${p.periodNumber}: ${escapeHtml(p.label)} <span class="fp-status-badge fp-status-${p.status}" style="margin-left: 6px;">${escapeHtml(STATUS_LABEL[p.status] || p.status)}</span>`;

    const closedMeta = p.closedByUsername
      ? ` · Updated by ${p.closedByUsername}`
      : '';
    els.detailMeta.textContent = `${p.startDate} to ${p.endDate} · ${p.completedTasks} of ${p.totalTasks} tasks complete (${p.percentComplete}%)${closedMeta}`;

    const canLock = hasPerm('period.lock') || hasPerm('period.close_year');
    const canReopenClosed = hasPerm('period.close_year');

    const buttons = [];
    if (p.status !== 'open') {
      const canReopen = p.status === 'soft_closed' ? canLock : canReopenClosed;
      buttons.push(
        `<button type="button" class="btn btn-sm btn-ghost" data-set-status="open"${canReopen ? '' : ' disabled'}>Reopen</button>`
      );
    }
    if (p.status !== 'soft_closed') {
      const canSoft = p.status === 'open' ? canLock : canReopenClosed;
      buttons.push(
        `<button type="button" class="btn btn-sm btn-secondary" data-set-status="soft_closed"${canSoft ? '' : ' disabled'}>Soft Close</button>`
      );
    }
    if (p.status !== 'closed') {
      buttons.push(
        `<button type="button" class="btn btn-sm btn-danger" data-set-status="closed"${canLock ? '' : ' disabled'}>Hard Close</button>`
      );
    }
    els.statusActions.innerHTML = buttons.join('');

    const canUpdateTask =
      hasPerm('journal.create') || hasPerm('period.lock') || hasPerm('period.close_year');

    if (!p.tasks || !p.tasks.length) {
      els.tasksTbody.innerHTML = `
        <tr>
          <td colspan="4" class="empty-state">No closing tasks for this period.</td>
        </tr>
      `;
    } else {
      els.tasksTbody.innerHTML = p.tasks
        .map((t) => {
          const isDone = t.status === 'completed';
          const actionInfo = ACTION_META[t.actionLink];
          const actionBtn = actionInfo
            ? `<button type="button" class="btn btn-sm btn-ghost" data-task-action="${escapeHtml(t.actionLink)}">${escapeHtml(actionInfo.label)}</button>`
            : '';
          const delBtn = canLock
            ? `<button type="button" class="btn btn-sm btn-ghost" data-delete-task="${t.id}" title="Remove task">&times;</button>`
            : '';
          const depHint =
            t.isBlockedByDependency && !isDone
              ? `<span class="fp-dep-hint">Waiting on: ${escapeHtml(t.dependsOnTitle)}</span>`
              : '';
          return `
            <tr>
              <td>
                <input
                  type="checkbox"
                  data-toggle-task="${t.id}"
                  ${isDone ? 'checked' : ''}
                  ${canUpdateTask ? '' : 'disabled'}
                  aria-label="Mark ${escapeHtml(t.title)} complete"
                />
              </td>
              <td>
                <span class="${isDone ? 'fp-task-done' : ''}">${escapeHtml(t.title)}</span>
                ${depHint}
              </td>
              <td>
                <span class="code" style="font-size: 11.5px;">${escapeHtml(t.dueLabel)}</span>
                <div class="muted" style="font-size: 11px;">${escapeHtml(t.dueDate)}</div>
              </td>
              <td>
                <div style="display: flex; gap: 4px; align-items: center;">
                  ${actionBtn}
                  ${delBtn}
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    if (els.addTaskForm) {
      els.addTaskForm.classList.toggle('hidden', !canLock);
    }
  }

  async function selectPeriod(periodId) {
    selectedPeriodId = Number(periodId);
    renderGrid();
    try {
      selectedPeriodDetail = await api(ledgerUrl(`/api/v1/fiscal-periods/${selectedPeriodId}`));
      renderDetail();
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function loadFiscalPeriods(fiscalYear = null) {
    if (!els.grid) return;
    els.grid.innerHTML = '<p class="muted">Loading fiscal periods...</p>';
    try {
      const qs = fiscalYear ? `?fiscalYear=${encodeURIComponent(fiscalYear)}` : '';
      periodsData = await api(ledgerUrl(`/api/v1/fiscal-periods${qs}`));
      if (
        !selectedPeriodId ||
        !periodsData.periods.some((p) => p.id === selectedPeriodId)
      ) {
        // Default to first non-closed period, or Period 12 if all closed
        const firstOpen =
          periodsData.periods.find((p) => p.status !== 'closed') ||
          periodsData.periods[periodsData.periods.length - 1];
        selectedPeriodId = firstOpen ? firstOpen.id : null;
      }
      renderGrid();
      if (selectedPeriodId) {
        await selectPeriod(selectedPeriodId);
      } else {
        selectedPeriodDetail = null;
        renderDetail();
      }
    } catch (err) {
      els.grid.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
    }
  }

  async function changePeriodStatus(status) {
    if (!selectedPeriodDetail) return;
    try {
      const data = await api(ledgerUrl(`/api/v1/fiscal-periods/${selectedPeriodDetail.id}/status`), {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      periodsData = {
        ledgerId: data.ledgerId,
        fiscalYear: data.fiscalYear,
        activeFiscalYear: data.activeFiscalYear,
        availableYears: data.availableYears,
        counts: data.counts,
        periods: data.periods,
      };
      selectedPeriodDetail = data.period;
      if (data.state && onStateUpdated) {
        onStateUpdated(data.state);
      }
      renderGrid();
      renderDetail();
      showToast(
        `${data.period.label} marked as ${STATUS_LABEL[data.period.status] || data.period.status}.`,
        'ok'
      );
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  els.fySelect?.addEventListener('change', () => {
    const yr = Number(els.fySelect.value);
    if (yr) {
      selectedPeriodId = null;
      loadFiscalPeriods(yr);
    }
  });

  els.grid?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-period-id]');
    if (!card) return;
    selectPeriod(Number(card.dataset.periodId));
  });

  els.statusActions?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-set-status]');
    if (!btn || btn.disabled) return;
    changePeriodStatus(btn.dataset.setStatus);
  });

  els.tasksTbody?.addEventListener('change', async (e) => {
    const cb = e.target.closest('[data-toggle-task]');
    if (!cb) return;
    const taskId = Number(cb.dataset.toggleTask);
    const nextStatus = cb.checked ? 'completed' : 'pending';
    try {
      const data = await api(ledgerUrl(`/api/v1/closing-tasks/${taskId}`), {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      selectedPeriodDetail = data.period;
      // Refresh grid progress counts
      if (periodsData) {
        const idx = periodsData.periods.findIndex((p) => p.id === data.period.id);
        if (idx >= 0) {
          periodsData.periods[idx] = {
            ...periodsData.periods[idx],
            totalTasks: data.period.totalTasks,
            completedTasks: data.period.completedTasks,
            openTasks: data.period.openTasks,
            percentComplete: data.period.percentComplete,
          };
        }
      }
      renderGrid();
      renderDetail();
    } catch (err) {
      cb.checked = !cb.checked;
      showToast(err.message, 'err');
    }
  });

  els.tasksTbody?.addEventListener('click', async (e) => {
    const actionBtn = e.target.closest('[data-task-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.taskAction;
      if (action === 'soft_close') {
        await changePeriodStatus('soft_closed');
        return;
      }
      if (action === 'hard_close') {
        await changePeriodStatus('closed');
        return;
      }
      if (onJumpAction) {
        onJumpAction(action, selectedPeriodDetail);
      }
      return;
    }

    const delBtn = e.target.closest('[data-delete-task]');
    if (delBtn) {
      const taskId = Number(delBtn.dataset.deleteTask);
      try {
        const data = await api(ledgerUrl(`/api/v1/closing-tasks/${taskId}`), {
          method: 'DELETE',
        });
        selectedPeriodDetail = data.period;
        if (periodsData) {
          const idx = periodsData.periods.findIndex((p) => p.id === data.period.id);
          if (idx >= 0) {
            periodsData.periods[idx] = {
              ...periodsData.periods[idx],
              totalTasks: data.period.totalTasks,
              completedTasks: data.period.completedTasks,
              openTasks: data.period.openTasks,
              percentComplete: data.period.percentComplete,
            };
          }
        }
        renderGrid();
        renderDetail();
        showToast('Closing task removed.', 'ok');
      } catch (err) {
        showToast(err.message, 'err');
      }
    }
  });

  els.addTaskForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedPeriodDetail) return;
    const title = els.newTaskTitle.value.trim();
    if (!title) {
      showToast('Enter a task title.', 'err');
      return;
    }
    els.addTaskBtn.disabled = true;
    try {
      const data = await api(ledgerUrl(`/api/v1/fiscal-periods/${selectedPeriodDetail.id}/tasks`), {
        method: 'POST',
        body: JSON.stringify({
          title,
          relativeDueDay: Number(els.newTaskDue.value || 5),
        }),
      });
      els.newTaskTitle.value = '';
      selectedPeriodDetail = data.period;
      if (periodsData) {
        const idx = periodsData.periods.findIndex((p) => p.id === data.period.id);
        if (idx >= 0) {
          periodsData.periods[idx] = {
            ...periodsData.periods[idx],
            totalTasks: data.period.totalTasks,
            completedTasks: data.period.completedTasks,
            openTasks: data.period.openTasks,
            percentComplete: data.period.percentComplete,
          };
        }
      }
      renderGrid();
      renderDetail();
      showToast('Closing task added.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    } finally {
      els.addTaskBtn.disabled = false;
    }
  });

  return {
    loadFiscalPeriods,
  };
}
