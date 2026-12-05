export function initTutorialUI({
  getState,
  setState,
  renderAll,
  api,
  formatCents,
  escapeHtml,
  showToast,
  activateTab,
  setTxMode,
  prepareCustomJournalForm,
  getCustomJournalLines,
  openAccountLedger,
  loadState,
  onHighlightedAccountsChanged,
}) {
  const els = {
    toggleBtn: document.getElementById('tutorial-toggle-btn'),
    dock: document.getElementById('tutorial-dock'),
    progressText: document.getElementById('tut-progress-text'),
    progressFill: document.getElementById('tut-progress-bar-fill'),
    badgesStrip: document.getElementById('tut-badges-strip'),
    replayMonth: document.getElementById('tut-replay-month'),
    replayBtn: document.getElementById('tut-replay-btn'),
    resetBtn: document.getElementById('tut-reset-btn'),
    collapseBtn: document.getElementById('tut-collapse-btn'),
    exitBtn: document.getElementById('tut-exit-btn'),
    bodyWrap: document.getElementById('tut-body-wrap'),
    monthStepper: document.getElementById('tut-month-stepper'),
    affectedStrip: document.getElementById('tut-affected-strip'),
    stageCard: document.getElementById('tut-stage-card'),
    quizDialog: document.getElementById('tutorial-quiz-dialog'),
    quizQuarterPill: document.getElementById('tut-quiz-quarter-pill'),
    quizHeading: document.getElementById('tut-quiz-heading'),
    quizQuestion: document.getElementById('tut-quiz-question'),
    quizOptions: document.getElementById('tut-quiz-options'),
    quizFeedback: document.getElementById('tut-quiz-feedback'),
    quizSubmitBtn: document.getElementById('tut-quiz-submit-btn'),
    quizContinueBtn: document.getElementById('tut-quiz-continue-btn'),
    closeQuizDialog: document.getElementById('close-tut-quiz-dialog'),
  };

  let tutorial = null;
  let isDockOpen = false;
  let isCollapsed = false;
  let viewingMonth = 1;
  let actionMode = 'auto'; // 'auto' | 'manual'
  let showManualHints = false;
  let manualValidationErrors = [];
  let highlightedAccountIds = new Set();
  let previousNonTutorialLedgerId = null;
  let activeQuizQuarter = null;
  let selectedQuizOption = '';

  function formatAudCents(cents) {
    return formatCents ? formatCents(cents) : `AUD ${(Number(cents || 0) / 100).toFixed(2)}`;
  }

  function isActiveOnTutorialLedger() {
    const st = getState();
    return Boolean(tutorial?.ledgerId && st?.activeLedger?.id === tutorial.ledgerId);
  }

  function isTryItYourselfActive() {
    if (!isDockOpen || !tutorial || !isActiveOnTutorialLedger()) return false;
    if (actionMode !== 'manual') return false;
    const step = getActiveStep();
    return Boolean(step && !step.isYearEndClose && !tutorial.pendingQuizQuarter);
  }

  function getActiveStep() {
    if (!tutorial?.steps) return null;
    return tutorial.steps.find((s) => !s.completed) || null;
  }

  function setHighlightedAccounts(ids = []) {
    highlightedAccountIds = new Set((ids || []).map((id) => Number(id)));
    if (onHighlightedAccountsChanged) {
      onHighlightedAccountsChanged(highlightedAccountIds);
    }
    renderAffectedStrip();
  }

  function getHighlightedAccountIds() {
    return highlightedAccountIds;
  }

  function renderAffectedStrip() {
    if (!els.affectedStrip) return;
    if (!highlightedAccountIds.size || !isActiveOnTutorialLedger()) {
      els.affectedStrip.classList.add('hidden');
      els.affectedStrip.innerHTML = '';
      return;
    }
    const accounts = getState()?.accounts || [];
    const byId = new Map(accounts.map((a) => [Number(a.id), a]));
    const chips = [...highlightedAccountIds]
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map(
        (acc) => `
        <button
          type="button"
          class="tut-affected-chip"
          data-tut-open-account="${acc.id}"
          title="Open T-Account / Account Ledger for ${escapeHtml(acc.code)} ${escapeHtml(acc.name)}"
        >
          <span class="code">${escapeHtml(acc.code)}</span>
          <span>${escapeHtml(acc.name)}</span>
          <strong class="money">${escapeHtml(formatAudCents(acc.balanceCents))}</strong>
        </button>
      `
      )
      .join('');
    if (!chips) {
      els.affectedStrip.classList.add('hidden');
      return;
    }
    els.affectedStrip.innerHTML = `
      <span class="tut-affected-label">Updated Accounts (click to inspect T-Account):</span>
      <div class="tut-affected-chips">${chips}</div>
    `;
    els.affectedStrip.classList.remove('hidden');
  }

  function renderBadges() {
    if (!els.badgesStrip || !tutorial) return;
    const passed = new Set(tutorial.passedQuizzes || []);
    els.badgesStrip.innerHTML = [1, 2, 3, 4]
      .map((q) => {
        const earned = passed.has(q);
        return `
          <button
            type="button"
            class="tut-quarter-badge ${earned ? 'earned' : ''}"
            data-tut-open-quiz="${q}"
            title="${earned ? `Q${q} Mastered — click to review` : `Quarter ${q} Quiz`}"
          >
            ${earned ? `&#9733; Q${q} Mastered` : `Q${q}`}
          </button>
        `;
      })
      .join('');
  }

  function renderMonthStepper() {
    if (!els.monthStepper || !tutorial) return;
    const completedSet = new Set(tutorial.completedSteps || []);
    const passedQuizzes = new Set(tutorial.passedQuizzes || []);
    const activeStep = getActiveStep();
    const activeMonth = activeStep ? activeStep.month : 12;

    const html = [];
    for (const m of tutorial.months) {
      const mSteps = tutorial.steps.filter((s) => s.month === m.month);
      const doneCount = mSteps.filter((s) => completedSet.has(s.id)).length;
      const allDone = doneCount === mSteps.length && mSteps.length > 0;
      const locked = m.quarter > 1 && !passedQuizzes.has(m.quarter - 1);
      const isCurrent = m.month === activeMonth && !tutorial.isFinished;
      const isViewing = m.month === viewingMonth;

      html.push(`
        <button
          type="button"
          class="tut-month-pill ${allDone ? 'done' : ''} ${isCurrent ? 'current' : ''} ${isViewing ? 'viewing' : ''} ${locked ? 'locked' : ''}"
          data-tut-month="${m.month}"
          ${locked ? 'disabled title="Pass the prior Quarter Quiz to unlock"' : `title="Month ${m.month}: ${escapeHtml(m.title)}"`}
        >
          <span class="tut-month-num">${locked ? '&#128274;' : allDone ? '&#10003;' : ''} M${m.month}</span>
          <span class="tut-month-cal">${escapeHtml(m.calendarLabel.split(' ')[0])}</span>
        </button>
      `);

      if (m.month % 3 === 0) {
        const q = m.month / 3;
        const quizPassed = passedQuizzes.has(q);
        const quizPending = tutorial.pendingQuizQuarter === q;
        html.push(`
          <button
            type="button"
            class="tut-quiz-pill ${quizPassed ? 'passed' : ''} ${quizPending ? 'pending' : ''}"
            data-tut-open-quiz="${q}"
            ${!quizPassed && !quizPending ? 'disabled title="Finish all steps in Q' + q + ' to unlock"' : ''}
          >
            ${quizPassed ? `&#9733; Q${q}` : quizPending ? `Q${q} Quiz!` : `Q${q}`}
          </button>
        `);
      }
    }

    els.monthStepper.innerHTML = html.join('');
  }

  function renderScorecardHtml(sc) {
    if (!sc) return '';
    return `
      <div class="tut-scorecard">
        <div class="tut-scorecard-head">
          <div>
            <span class="tutorial-badge-tag">Year 1 Complete</span>
            <h3 style="margin: 6px 0 4px 0;">Mazo Resells — Year 1 Financial Scorecard (FY 2026–27)</h3>
            <p class="muted" style="margin: 0;">
              Compare Matthew's accrual Net Profit against his physical Cash at Bank — notice how Inventory, the refundable Store Bond, loan repayments, and Owner's Drawings explain the difference!
            </p>
          </div>
        </div>
        <div class="tut-scorecard-grid">
          <div class="tut-score-box">
            <span class="stat-label">Total Net Revenue</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.totalRevenueCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Cost of Goods Sold</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.cogsCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Gross Profit</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.grossProfitCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Operating Expenses</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.operatingExpensesCents))}</strong>
          </div>
          <div class="tut-score-box tut-score-highlight">
            <span class="stat-label">Year 1 Net Profit</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.netProfitCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Cash at Bank (30 Jun)</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.cashAtBankCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Cash on Hand (Till)</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.cashOnHandCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Unsold Inventory</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.inventoryCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Refundable Store Bond</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.securityBondCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Total Assets</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.totalAssetsCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Total Liabilities</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.totalLiabilitiesCents))}</strong>
          </div>
          <div class="tut-score-box">
            <span class="stat-label">Retained Earnings</span>
            <strong class="money">${escapeHtml(formatAudCents(sc.retainedEarningsCents))}</strong>
          </div>
        </div>
      </div>
    `;
  }

  function renderStageCard() {
    if (!els.stageCard || !tutorial) return;

    const activeStep = getActiveStep();

    // If fully completed (all 48 steps + Q4 quiz passed) and viewing Month 12
    if (tutorial.isFinished && viewingMonth === 12) {
      els.stageCard.innerHTML = `
        ${renderScorecardHtml(tutorial.scorecard)}
        <div class="tut-complete-actions" style="margin-top: 14px; display: flex; gap: 10px; flex-wrap: wrap;">
          <button type="button" class="btn btn-primary btn-sm" data-tut-open-reports="1">Explore Year 1 Financial Statements</button>
          <button type="button" class="btn btn-ghost btn-sm" id="tut-replay-all-btn">Replay from Month 1</button>
        </div>
      `;
      return;
    }

    // If blocked by a Quarter Quiz Checkpoint
    if (tutorial.pendingQuizQuarter) {
      const q = tutorial.quizzes.find((item) => item.quarter === tutorial.pendingQuizQuarter);
      els.stageCard.innerHTML = `
        <div class="tut-quiz-banner">
          <div>
            <span class="tutorial-badge-tag">End of Quarter ${q.quarter} Checkpoint</span>
            <h3 style="margin: 6px 0 4px 0;">Quarter ${q.quarter} Complete! Ready for your Quiz?</h3>
            <p class="muted" style="margin: 0;">
              Topic: <strong>${escapeHtml(q.topic)}</strong> — Pass this quick checkpoint to earn your <strong>${escapeHtml(q.badgeTitle)}</strong> badge${q.quarter < 4 ? ` and unlock Month ${q.afterMonth + 1}` : ' and complete Year 1'}.
            </p>
          </div>
          <button type="button" class="btn btn-primary" data-tut-open-quiz="${q.quarter}">
            Take Quarter ${q.quarter} Quiz &rarr;
          </button>
        </div>
        ${tutorial.scorecard ? renderScorecardHtml(tutorial.scorecard) : ''}
      `;
      return;
    }

    const monthMeta = tutorial.months.find((m) => m.month === viewingMonth) || tutorial.months[0];
    const monthSteps = tutorial.steps.filter((s) => s.month === monthMeta.month);
    const isViewingActiveMonth = activeStep && activeStep.month === monthMeta.month;

    const stepListHtml = monthSteps
      .map((s) => {
        const isCurrent = activeStep && s.id === activeStep.id;
        return `
          <div class="tut-mini-step ${s.completed ? 'done' : ''} ${isCurrent ? 'current' : ''}">
            <span class="tut-mini-step-id">${s.completed ? '&#10003;' : isCurrent ? '&#9654;' : '&bull;'} ${escapeHtml(s.id)}</span>
            <span>${escapeHtml(s.title)}</span>
          </div>
        `;
      })
      .join('');

    if (!isViewingActiveMonth) {
      // Viewing a completed or preview month
      const allDone = monthSteps.every((s) => s.completed);
      els.stageCard.innerHTML = `
        <div class="tut-month-header">
          <div>
            <span class="tut-month-kicker">Month ${monthMeta.month} of 12 · ${escapeHtml(monthMeta.calendarLabel)} · Quarter ${monthMeta.quarter}</span>
            <h3 style="margin: 4px 0 6px 0;">${escapeHtml(monthMeta.title)}</h3>
          </div>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            ${activeStep ? `<button type="button" class="btn btn-primary btn-sm" data-tut-jump-active="1">Back to Current Step (${escapeHtml(activeStep.id)})</button>` : ''}
            ${allDone ? `<button type="button" class="btn btn-ghost btn-sm" data-tut-replay-this="${monthMeta.month}">Replay Month ${monthMeta.month}</button>` : ''}
          </div>
        </div>
        <p class="tut-story-text">${escapeHtml(monthMeta.story)}</p>
        <div class="tut-mini-steps-list">${stepListHtml}</div>
      `;
      return;
    }

    // Active step interactive stage!
    const stepPosInMonth = monthSteps.findIndex((s) => s.id === activeStep.id) + 1;

    const linesTableHtml = activeStep.isYearEndClose
      ? `
        <div class="tut-yearend-box">
          <strong>Year-End Closing Routine (30 June 2027)</strong>
          <p class="muted" style="margin: 6px 0 0 0;">
            Click below to run Entry's automated Year-End Close for FY 2026–27. All Revenue, Expense, and Owner's Drawings balances will transfer into <code>3200 Retained Earnings</code> and unlock Matthew's complete Year 1 Financial Scorecard.
          </p>
        </div>
      `
      : `
        <div class="table-wrap" style="margin: 10px 0;">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Account</th>
                <th class="num">Debit</th>
                <th class="num">Credit</th>
              </tr>
            </thead>
            <tbody>
              ${activeStep.lines
                .map(
                  (l) => `
                <tr>
                  <td><span class="code">${escapeHtml(l.code)}</span> ${escapeHtml(l.accountName)}</td>
                  <td class="num money">${l.side === 'debit' ? escapeHtml(formatAudCents(l.amountCents)) : ''}</td>
                  <td class="num money">${l.side === 'credit' ? escapeHtml(formatAudCents(l.amountCents)) : ''}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;

    const validationHtml = manualValidationErrors.length
      ? `
        <div class="tut-validation-box">
          <strong>Not quite yet — check these details:</strong>
          <ul>
            ${manualValidationErrors.map((msg) => `<li>${escapeHtml(msg)}</li>`).join('')}
          </ul>
        </div>
      `
      : '';

    const manualHintsHtml = showManualHints
      ? `
        <div class="tut-hint-box">
          <strong>Accounts needed (${activeStep.lines.length} lines):</strong>
          ${activeStep.lines
            .map(
              (l) =>
                `<span class="perm-pill">${l.side === 'debit' ? 'DR' : 'CR'} ${escapeHtml(l.code)} ${escapeHtml(l.accountName)}</span>`
            )
            .join(' ')}
        </div>
      `
      : '';

    const actionAreaHtml = activeStep.isYearEndClose
      ? `
        ${linesTableHtml}
        <div class="actions" style="margin-top: 12px;">
          <button type="button" class="btn btn-primary" id="tut-autopost-btn">
            Run Year-End Close &amp; View Scorecard &rarr;
          </button>
        </div>
      `
      : `
        <div class="tut-mode-bar">
          <div class="segmented" role="group" aria-label="Tutorial action mode">
            <button type="button" class="seg-btn ${actionMode === 'auto' ? 'active' : ''}" data-tut-mode="auto">
              Auto-Post Entry
            </button>
            <button type="button" class="seg-btn ${actionMode === 'manual' ? 'active' : ''}" data-tut-mode="manual">
              Try It Yourself
            </button>
          </div>
          <span class="muted" style="font-size: 12.5px;">
            ${
              actionMode === 'auto'
                ? 'Watch this entry post immediately and inspect the highlighted accounts.'
                : 'Fill in the Debit & Credit lines in the General Journal form below, then validate!'
            }
          </span>
        </div>

        ${
          actionMode === 'auto'
            ? `
          ${linesTableHtml}
          <div class="actions" style="margin-top: 10px;">
            <button type="button" class="btn btn-primary" id="tut-autopost-btn">
              Auto-Post Step ${escapeHtml(activeStep.id)} &rarr;
            </button>
          </div>
        `
            : `
          <div class="tut-manual-box">
            <p style="margin: 0 0 8px 0;">
              <strong>Your turn!</strong> In the <strong>Journal Entry</strong> form right below, select the <strong>${activeStep.lines.length} Debit/Credit lines</strong> for <strong>${escapeHtml(activeStep.title)}</strong> (${escapeHtml(activeStep.entryDate)}) and click <strong>Validate &amp; Post</strong>.
            </p>
            ${manualHintsHtml}
            ${validationHtml}
            <div class="actions" style="margin-top: 10px;">
              <button type="button" class="btn btn-primary" id="tut-validate-manual-btn">
                Validate &amp; Post Tutorial Entry
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="tut-toggle-hint-btn">
                ${showManualHints ? 'Hide Account Hints' : 'Show Account Hints'}
              </button>
            </div>
          </div>
        `
        }
      `;

    els.stageCard.innerHTML = `
      <div class="tut-month-header">
        <div>
          <span class="tut-month-kicker">Month ${monthMeta.month} of 12 · ${escapeHtml(monthMeta.calendarLabel)} · Step ${escapeHtml(activeStep.id)} (${stepPosInMonth} of ${monthSteps.length})</span>
          <h3 style="margin: 4px 0 0 0;">${escapeHtml(monthMeta.title)}</h3>
        </div>
        <span class="code muted">Entry Date: ${escapeHtml(activeStep.entryDate)}</span>
      </div>

      <div class="tut-two-col">
        <div class="tut-story-box">
          <div class="tut-box-label">The Business Story</div>
          <p style="margin: 0;">${escapeHtml(monthMeta.story)}</p>
        </div>
        <div class="tut-concept-box">
          <div class="tut-box-label">Accounting Concept — ${escapeHtml(activeStep.title)}</div>
          <p style="margin: 0;">${escapeHtml(activeStep.concept)}</p>
        </div>
      </div>

      ${actionAreaHtml}

      <div class="tut-mini-steps-list" style="margin-top: 14px;">${stepListHtml}</div>
    `;
  }

  function renderDock() {
    if (!els.dock) return;
    const show = Boolean(isDockOpen && tutorial && isActiveOnTutorialLedger());
    els.dock.classList.toggle('hidden', !show);
    if (els.toggleBtn) {
      els.toggleBtn.classList.toggle('active', show);
    }
    if (!show) return;

    const pct = Math.round((tutorial.completedCount / Math.max(1, tutorial.totalSteps)) * 100);
    els.progressText.textContent = `${tutorial.completedCount} / ${tutorial.totalSteps} steps (${pct}%)`;
    els.progressFill.style.width = `${pct}%`;
    els.bodyWrap.classList.toggle('hidden', isCollapsed);
    els.collapseBtn.textContent = isCollapsed ? 'Expand' : 'Collapse';

    const activeStep = getActiveStep();
    if (activeStep && els.replayMonth) {
      els.replayMonth.value = String(activeStep.month);
    }

    renderBadges();
    renderMonthStepper();
    renderAffectedStrip();
    renderStageCard();
  }

  function syncManualJournalForm() {
    const step = getActiveStep();
    if (!step || step.isYearEndClose || !prepareCustomJournalForm) return;
    activateTab('transactions');
    setTxMode('custom');
    prepareCustomJournalForm({
      entryDate: step.entryDate,
      description: `[Mazo ${step.id}] ${step.description}`,
      lineCount: step.lines.length,
    });
  }

  function openQuizModal(quarter) {
    if (!tutorial || !els.quizDialog) return;
    const quiz = tutorial.quizzes.find((q) => q.quarter === Number(quarter));
    if (!quiz) return;

    activeQuizQuarter = quiz.quarter;
    selectedQuizOption = '';
    els.quizQuarterPill.textContent = `Quarter ${quiz.quarter} Checkpoint · End of Month ${quiz.afterMonth}`;
    els.quizHeading.textContent = quiz.topic;
    els.quizQuestion.textContent = quiz.question;
    els.quizFeedback.classList.add('hidden');
    els.quizFeedback.innerHTML = '';

    els.quizOptions.innerHTML = quiz.options
      .map(
        (opt) => `
        <label class="tut-quiz-option" data-quiz-opt="${escapeHtml(opt.key)}">
          <input type="radio" name="tutQuizOption" value="${escapeHtml(opt.key)}" />
          <span class="tut-quiz-opt-key">${escapeHtml(opt.key)}</span>
          <span>${escapeHtml(opt.text)}</span>
        </label>
      `
      )
      .join('');

    if (quiz.passed && quiz.explanation) {
      els.quizFeedback.className = 'tut-quiz-feedback ok';
      els.quizFeedback.innerHTML = `<strong>&#9733; ${escapeHtml(quiz.badgeTitle)} Earned!</strong><p style="margin: 6px 0 0 0;">${escapeHtml(quiz.explanation)}</p>`;
      els.quizFeedback.classList.remove('hidden');
      els.quizSubmitBtn.classList.add('hidden');
      els.quizContinueBtn.classList.remove('hidden');
      els.quizContinueBtn.textContent = 'Close';
    } else {
      els.quizSubmitBtn.classList.remove('hidden');
      els.quizSubmitBtn.disabled = false;
      els.quizContinueBtn.classList.add('hidden');
    }

    if (!els.quizDialog.open) {
      els.quizDialog.showModal();
    }
  }

  async function handlePostStep(mode, manualLines = null) {
    const step = getActiveStep();
    if (!step) return;
    manualValidationErrors = [];

    try {
      const res = await fetch('/api/v1/tutorial/mazo/post-step', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stepId: step.id,
          mode,
          lines: mode === 'manual' ? manualLines : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (Array.isArray(data.validationErrors) && data.validationErrors.length) {
          manualValidationErrors = data.validationErrors;
          renderStageCard();
          showToast('Check the tutorial validation hints above.', 'err');
          return false;
        }
        throw new Error(data.error || 'Could not post tutorial step.');
      }

      tutorial = data.tutorial;
      if (data.state) {
        setState(data.state);
      }
      const nextStep = getActiveStep();
      if (nextStep) {
        viewingMonth = nextStep.month;
      } else {
        viewingMonth = 12;
      }
      showManualHints = false;
      setHighlightedAccounts(data.affectedAccountIds || []);
      renderAll();
      renderDock();

      if (mode === 'manual' && nextStep && !nextStep.isYearEndClose && !data.quizRequired) {
        syncManualJournalForm();
      }

      showToast(
        step.isYearEndClose
          ? 'Year 1 Closed! Check Matthew\'s Financial Scorecard.'
          : `Posted Step ${step.id}: ${step.title}`,
        'ok'
      );

      if (data.quizRequired) {
        openQuizModal(data.quizRequired);
      }
      return true;
    } catch (err) {
      showToast(err.message, 'err');
      return false;
    }
  }

  async function handleManualJournalSubmit(lines) {
    if (!isTryItYourselfActive()) return false;
    await handlePostStep('manual', lines);
    return true;
  }

  async function openTutorial() {
    const st = getState();
    if (st?.activeLedger && (!tutorial || st.activeLedger.id !== tutorial.ledgerId)) {
      previousNonTutorialLedgerId = st.activeLedger.id;
    }
    try {
      const data = await api('/api/v1/tutorial/mazo/start', { method: 'POST' });
      tutorial = data.tutorial;
      if (data.state) {
        setState(data.state);
      }
      const activeStep = getActiveStep();
      viewingMonth = activeStep ? activeStep.month : 12;
      isDockOpen = true;
      isCollapsed = false;
      manualValidationErrors = [];
      renderAll();
      renderDock();
      showToast('Interactive Tutorial: Mazo Resells (Year 1) ready!', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  }

  async function syncOnStateLoaded() {
    try {
      const data = await api('/api/v1/tutorial/mazo/state');
      tutorial = data.tutorial;
      if (isActiveOnTutorialLedger()) {
        isDockOpen = true;
        const activeStep = getActiveStep();
        viewingMonth = activeStep ? activeStep.month : 12;
      } else {
        isDockOpen = false;
        setHighlightedAccounts([]);
      }
      renderDock();
    } catch {
      // Ignore if not signed in
    }
  }

  /* ---------------- Event Listeners ---------------- */

  els.toggleBtn?.addEventListener('click', () => {
    if (isDockOpen && isActiveOnTutorialLedger()) {
      isCollapsed = !isCollapsed;
      renderDock();
    } else {
      openTutorial();
    }
  });

  els.collapseBtn?.addEventListener('click', () => {
    isCollapsed = !isCollapsed;
    renderDock();
  });

  els.exitBtn?.addEventListener('click', async () => {
    isDockOpen = false;
    actionMode = 'auto';
    setHighlightedAccounts([]);
    renderDock();
    const st = getState();
    const fallbackLedger =
      (st?.ledgers || []).find((l) => l.id === previousNonTutorialLedgerId) ||
      (st?.ledgers || []).find((l) => l.id !== tutorial?.ledgerId);
    if (fallbackLedger && loadState) {
      await loadState(fallbackLedger.id);
      showToast(`Switched back to "${fallbackLedger.name}".`, 'ok');
    }
  });

  els.replayBtn?.addEventListener('click', async () => {
    const month = Number(els.replayMonth?.value || 1);
    if (
      !window.confirm(
        `Replay from Month ${month}? This will clear tutorial entries from Month ${month} onward so you can practice them again.`
      )
    ) {
      return;
    }
    try {
      const data = await api('/api/v1/tutorial/mazo/replay-month', {
        method: 'POST',
        body: JSON.stringify({ month }),
      });
      tutorial = data.tutorial;
      if (data.state) setState(data.state);
      viewingMonth = month;
      manualValidationErrors = [];
      setHighlightedAccounts([]);
      renderAll();
      renderDock();
      showToast(`Replaying Mazo Resells from Month ${month}.`, 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.resetBtn?.addEventListener('click', async () => {
    if (
      !window.confirm(
        'Reset the entire Mazo Resells tutorial back to Month 1 (clearing all tutorial entries and quiz badges)?'
      )
    ) {
      return;
    }
    try {
      const data = await api('/api/v1/tutorial/mazo/reset', { method: 'POST' });
      tutorial = data.tutorial;
      if (data.state) setState(data.state);
      viewingMonth = 1;
      actionMode = 'auto';
      manualValidationErrors = [];
      setHighlightedAccounts([]);
      renderAll();
      renderDock();
      showToast('Tutorial reset to Month 1, Step 1.1.', 'ok');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  els.monthStepper?.addEventListener('click', (e) => {
    const mBtn = e.target.closest('[data-tut-month]');
    if (mBtn && !mBtn.disabled) {
      viewingMonth = Number(mBtn.dataset.tutMonth);
      renderMonthStepper();
      renderStageCard();
      return;
    }
    const qBtn = e.target.closest('[data-tut-open-quiz]');
    if (qBtn && !qBtn.disabled) {
      openQuizModal(Number(qBtn.dataset.tutOpenQuiz));
    }
  });

  els.badgesStrip?.addEventListener('click', (e) => {
    const qBtn = e.target.closest('[data-tut-open-quiz]');
    if (qBtn) {
      const q = Number(qBtn.dataset.tutOpenQuiz);
      const quizObj = tutorial?.quizzes?.find((item) => item.quarter === q);
      if (quizObj && (quizObj.passed || tutorial.pendingQuizQuarter === q)) {
        openQuizModal(q);
      }
    }
  });

  els.affectedStrip?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-tut-open-account]');
    if (chip && openAccountLedger) {
      openAccountLedger(Number(chip.dataset.tutOpenAccount));
    }
  });

  els.stageCard?.addEventListener('click', async (e) => {
    const modeBtn = e.target.closest('[data-tut-mode]');
    if (modeBtn) {
      actionMode = modeBtn.dataset.tutMode;
      manualValidationErrors = [];
      renderStageCard();
      if (actionMode === 'manual') {
        syncManualJournalForm();
      }
      return;
    }

    if (e.target.closest('#tut-autopost-btn')) {
      const btn = e.target.closest('#tut-autopost-btn');
      btn.disabled = true;
      await handlePostStep('auto');
      btn.disabled = false;
      return;
    }

    if (e.target.closest('#tut-validate-manual-btn')) {
      const lines = getCustomJournalLines ? getCustomJournalLines() : [];
      await handlePostStep('manual', lines);
      return;
    }

    if (e.target.closest('#tut-toggle-hint-btn')) {
      showManualHints = !showManualHints;
      renderStageCard();
      return;
    }

    const quizBtn = e.target.closest('[data-tut-open-quiz]');
    if (quizBtn) {
      openQuizModal(Number(quizBtn.dataset.tutOpenQuiz));
      return;
    }

    if (e.target.closest('[data-tut-jump-active]')) {
      const activeStep = getActiveStep();
      if (activeStep) {
        viewingMonth = activeStep.month;
        renderMonthStepper();
        renderStageCard();
      }
      return;
    }

    const replayThis = e.target.closest('[data-tut-replay-this]');
    if (replayThis) {
      const m = Number(replayThis.dataset.tutReplayThis);
      if (els.replayMonth) els.replayMonth.value = String(m);
      els.replayBtn?.click();
      return;
    }

    if (e.target.closest('#tut-replay-all-btn')) {
      els.resetBtn?.click();
      return;
    }

    if (e.target.closest('[data-tut-open-reports]')) {
      activateTab('reports');
    }
  });

  // Quiz modal events
  els.quizOptions?.addEventListener('change', (e) => {
    const radio = e.target.closest('input[name="tutQuizOption"]');
    if (radio) {
      selectedQuizOption = radio.value;
    }
  });

  els.quizSubmitBtn?.addEventListener('click', async () => {
    if (!selectedQuizOption) {
      showToast('Select an answer option first.', 'err');
      return;
    }
    els.quizSubmitBtn.disabled = true;
    try {
      const data = await api('/api/v1/tutorial/mazo/quiz', {
        method: 'POST',
        body: JSON.stringify({
          quarter: activeQuizQuarter,
          selectedKey: selectedQuizOption,
        }),
      });
      tutorial = data.tutorial;

      // Highlight selected option card
      for (const card of els.quizOptions.querySelectorAll('.tut-quiz-option')) {
        const key = card.dataset.quizOpt;
        card.classList.remove('is-correct', 'is-wrong');
        if (key === data.selectedKey) {
          card.classList.add(data.correct ? 'is-correct' : 'is-wrong');
        }
      }

      if (data.correct) {
        els.quizFeedback.className = 'tut-quiz-feedback ok';
        els.quizFeedback.innerHTML = `
          <strong>&#9733; Correct! ${escapeHtml(data.badgeTitle)} Badge Awarded!</strong>
          <p style="margin: 6px 0 0 0;">${escapeHtml(data.explanation)}</p>
        `;
        els.quizSubmitBtn.classList.add('hidden');
        els.quizContinueBtn.classList.remove('hidden');
        els.quizContinueBtn.textContent =
          activeQuizQuarter < 4
            ? `Unlock Month ${activeQuizQuarter * 3 + 1} →`
            : 'View Year 1 Scorecard →';
        renderDock();
      } else {
        els.quizFeedback.className = 'tut-quiz-feedback err';
        els.quizFeedback.innerHTML = `
          <strong>Not quite — try again!</strong>
          <p style="margin: 6px 0 0 0;">${escapeHtml(data.explanation)}</p>
        `;
        els.quizSubmitBtn.disabled = false;
      }
      els.quizFeedback.classList.remove('hidden');
    } catch (err) {
      showToast(err.message, 'err');
      els.quizSubmitBtn.disabled = false;
    }
  });

  els.quizContinueBtn?.addEventListener('click', () => {
    els.quizDialog.close();
    const activeStep = getActiveStep();
    viewingMonth = activeStep ? activeStep.month : 12;
    renderDock();
  });

  els.closeQuizDialog?.addEventListener('click', () => {
    els.quizDialog.close();
  });

  return {
    openTutorial,
    syncOnStateLoaded,
    isTryItYourselfActive,
    handleManualJournalSubmit,
    getHighlightedAccountIds,
    renderDock,
  };
}
