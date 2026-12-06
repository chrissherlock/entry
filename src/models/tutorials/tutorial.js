/**
 * Interactive tutorial progress tracker and step runner, managing setup
 * verification, manual and auto journal entry posting, quarterly quizzes,
 * month replay, and year-end scorecard calculation.
 */

import { defaultNormalBalanceForType, utcNowIso } from '../ledger/db.js';
import { LedgerError, parseAmountToCents } from '../ledger/ledger.js';
import { COUNTRY_PRESETS } from '../../../public/regional.js';
import {
  getTutorialCurriculumById,
  MAZO_ACCOUNTS,
  MAZO_FISCAL_YEAR_END,
  MAZO_FISCAL_YEAR_START,
  MAZO_MONTHS,
  MAZO_QUIZZES,
  MAZO_SETUP_STEPS,
  MAZO_STEPS,
  MAZO_TUTORIAL_KEY,
} from './tutorial-mazo.js';

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function formatAud(cents) {
  const num = Number(cents || 0) / 100;
  return `AUD ${num.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function createTutorial(db, ledger, auth) {
  const selectProgress = db.prepare(`
    SELECT
      id,
      user_id AS userId,
      tutorial_key AS tutorialKey,
      ledger_id AS ledgerId,
      current_step_index AS currentStepIndex,
      completed_steps_json AS completedStepsJson,
      step_entries_json AS stepEntriesJson,
      passed_quizzes_json AS passedQuizzesJson,
      updated_at AS updatedAt
    FROM tutorial_progress
    WHERE user_id = ? AND tutorial_key = ?
  `);

  function getProgressRow(userId) {
    let row = selectProgress.get(Number(userId), MAZO_TUTORIAL_KEY);
    // In Database-Per-System mode, if IT Admin ran Setup Steps 0.1–0.4 and now Matthew signs in,
    // seamlessly inherit the existing tutorial progress row in this dedicated tutorial DB!
    if (!row) {
      const existingAny = db
        .prepare(
          `SELECT ledger_id AS ledgerId, current_step_index AS currentStepIndex,
                  completed_steps_json AS completedStepsJson, step_entries_json AS stepEntriesJson,
                  passed_quizzes_json AS passedQuizzesJson
           FROM tutorial_progress
           WHERE tutorial_key = ?
           ORDER BY updated_at DESC
           LIMIT 1`
        )
        .get(MAZO_TUTORIAL_KEY);
      if (existingAny) {
        const ledgerRow = db
          .prepare('SELECT id, name FROM ledgers WHERE id = ?')
          .get(Number(existingAny.ledgerId));
        const totalLedgers = db.prepare('SELECT COUNT(*) AS cnt FROM ledgers').get()?.cnt || 0;
        if (
          ledgerRow &&
          totalLedgers === 1 &&
          /mazo\s*resells|^tutorial:/i.test(String(ledgerRow.name || ''))
        ) {
          db.prepare(
            `INSERT INTO tutorial_progress (
              user_id, tutorial_key, ledger_id, current_step_index,
              completed_steps_json, step_entries_json, passed_quizzes_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            Number(userId),
            MAZO_TUTORIAL_KEY,
            Number(existingAny.ledgerId),
            Number(existingAny.currentStepIndex || 0),
            existingAny.completedStepsJson || '[]',
            existingAny.stepEntriesJson || '{}',
            existingAny.passedQuizzesJson || '[]',
            utcNowIso()
          );
          row = selectProgress.get(Number(userId), MAZO_TUTORIAL_KEY);
        }
      }
    }
    if (!row) return null;
    const ledgerExists = db.prepare('SELECT id FROM ledgers WHERE id = ?').get(Number(row.ledgerId));
    if (!ledgerExists) {
      db.prepare('DELETE FROM tutorial_progress WHERE id = ?').run(Number(row.id));
      return null;
    }
    return {
      id: Number(row.id),
      userId: Number(row.userId),
      tutorialKey: row.tutorialKey,
      ledgerId: Number(row.ledgerId),
      currentStepIndex: Number(row.currentStepIndex || 0),
      completedSteps: safeJsonParse(row.completedStepsJson, []),
      stepEntries: safeJsonParse(row.stepEntriesJson, {}),
      passedQuizzes: safeJsonParse(row.passedQuizzesJson, []),
      updatedAt: row.updatedAt,
    };
  }

  function saveProgress(row) {
    db.prepare(`
      UPDATE tutorial_progress
      SET current_step_index = ?, completed_steps_json = ?, step_entries_json = ?, passed_quizzes_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      row.currentStepIndex,
      JSON.stringify(row.completedSteps),
      JSON.stringify(row.stepEntries),
      JSON.stringify(row.passedQuizzes),
      utcNowIso(),
      row.id
    );
  }

  function ensureMazoAccounts(ledgerId) {
    const existing = db
      .prepare('SELECT id, code FROM accounts WHERE ledger_id = ?')
      .all(Number(ledgerId));
    const byCode = new Map(existing.map((a) => [String(a.code), Number(a.id)]));

    const insertStmt = db.prepare(`
      INSERT INTO accounts (
        ledger_id, code, name, type, subtype, is_contra, normal_balance, cash_flow_bucket, is_non_cash, is_active, is_system
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    for (const acc of MAZO_ACCOUNTS) {
      if (byCode.has(acc.code)) continue;
      const normalBalance = defaultNormalBalanceForType(acc.type, acc.isContra);
      const info = insertStmt.run(
        Number(ledgerId),
        acc.code,
        acc.name,
        acc.type,
        acc.subtype,
        acc.isContra ? 1 : 0,
        normalBalance,
        acc.cashFlowBucket,
        acc.isNonCash ? 1 : 0,
        acc.isSystem ? 1 : 0
      );
      byCode.set(acc.code, Number(info.lastInsertRowid));
    }

    return byCode;
  }

  function createTutorialLedgerForUser(user) {
    const baseName = 'Tutorial: Mazo Resells (Year 1)';
    // In Database-Per-System mode, the dedicated tutorial DB already has its single primary ledger
    // (named e.g. "Tutorial: Mazo Resells (Year 1)" or "Mazo Resells"). Reuse it instead of
    // creating a duplicate second ledger inside the same DB!
    const allLedgers = db.prepare('SELECT id, name FROM ledgers ORDER BY id ASC').all();
    if (
      allLedgers.length === 1 &&
      /mazo\s*resells|^tutorial:/i.test(String(allLedgers[0].name || ''))
    ) {
      ensureMazoAccounts(Number(allLedgers[0].id));
      return Number(allLedgers[0].id);
    }

    let candidate = baseName;
    const existingPrimary = db.prepare('SELECT id FROM ledgers WHERE name = ?').get(baseName);
    if (existingPrimary) {
      candidate = `${baseName} (${user.username})`;
    }
    let suffix = 2;
    while (db.prepare('SELECT id FROM ledgers WHERE name = ?').get(candidate)) {
      candidate = `${baseName} (${user.username} #${suffix})`;
      suffix++;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      const info = db
        .prepare(`
          INSERT INTO ledgers (
            name, currency, fiscal_year_start_month, fiscal_year_start, fiscal_year_end, accounting_method, description, created_at
          ) VALUES (?, 'AUD', 7, ?, ?, 'accrual', ?, ?)
        `)
        .run(
          candidate,
          MAZO_FISCAL_YEAR_START,
          MAZO_FISCAL_YEAR_END,
          'Interactive 12-Month Accounting Tutorial — Mazo Resells (Australian Sneaker & Streetwear Resale)',
          utcNowIso()
        );
      const ledgerId = Number(info.lastInsertRowid);
      ensureMazoAccounts(ledgerId);
      db.exec('COMMIT;');
      return ledgerId;
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  function computeScorecardFromLedger(ledgerId) {
    const summary = ledger.getSummary(ledgerId);
    const byCode = new Map(summary.accounts.map((a) => [a.code, a]));
    const rawBal = (code) => Number(byCode.get(code)?.balanceCents || 0);
    const sumBy = (pred) =>
      summary.accounts
        .filter(pred)
        .reduce((acc, a) => acc + Number(a.categorySignedBalanceCents || 0), 0);
    const sumRawBy = (pred) =>
      summary.accounts
        .filter(pred)
        .reduce((acc, a) => acc + Number(a.balanceCents || 0), 0);

    const totalRevenueCents = sumBy((a) => a.type === 'income');
    const cogsCents = sumBy((a) => a.type === 'expense' && a.subtype === 'cogs');
    const grossProfitCents = totalRevenueCents - cogsCents;
    const totalExpensesCents = sumBy((a) => a.type === 'expense');
    const operatingExpensesCents = totalExpensesCents - cogsCents;
    const netProfitCents = totalRevenueCents - totalExpensesCents;

    const cashAtBankCents = byCode.has('1000')
      ? rawBal('1000')
      : sumRawBy((a) => a.type === 'asset' && a.subtype === 'cash_bank');
    const cashOnHandCents = byCode.has('1010') ? rawBal('1010') : 0;
    const inventoryCents = byCode.has('1200')
      ? rawBal('1200')
      : sumRawBy((a) => a.type === 'asset' && /inventory|stock/i.test(a.name));
    const securityBondCents = byCode.has('1400')
      ? rawBal('1400')
      : sumRawBy((a) => a.type === 'asset' && /bond|deposit/i.test(a.name));
    const retainedEarningsCents = byCode.has('3200')
      ? rawBal('3200')
      : sumRawBy((a) => a.type === 'equity' && a.subtype === 'retained_earnings');
    const drawingsCents = byCode.has('3100')
      ? rawBal('3100')
      : sumRawBy((a) => a.type === 'equity' && a.subtype === 'dividends_draws');

    return {
      totalRevenueCents,
      cogsCents,
      grossProfitCents,
      operatingExpensesCents,
      netProfitCents,
      cashAtBankCents,
      cashOnHandCents,
      inventoryCents,
      securityBondCents,
      totalAssetsCents: summary.totals.assetsCents,
      totalLiabilitiesCents: summary.totals.liabilitiesCents,
      totalEquityCents: summary.totals.equityCents,
      retainedEarningsCents,
      drawingsCents,
    };
  }

  function buildCurriculumPayload(progressRow) {
    const completedSet = new Set(progressRow?.completedSteps || []);
    const completedSetupSet = new Set(progressRow?.stepEntries?._setupDone || []);
    const passedQuizSet = new Set(progressRow?.passedQuizzes || []);
    const accountByCode = progressRow ? ensureMazoAccounts(progressRow.ledgerId) : new Map();
    const accountMetaByCode = new Map(MAZO_ACCOUNTS.map((a) => [a.code, a]));

    const setupSteps = MAZO_SETUP_STEPS.map((s, idx) => ({
      index: idx,
      ...s,
      completed: completedSetupSet.has(s.id),
    }));

    const steps = MAZO_STEPS.map((s, idx) => ({
      index: idx,
      id: s.id,
      month: s.month,
      quarter: s.quarter,
      entryDate: s.entryDate,
      title: s.title,
      description: s.description,
      concept: s.concept,
      spotlight: s.spotlight || '',
      spotlightEnabled: s.spotlightEnabled ?? null,
      instructions: s.instructions || [],
      instructionSteps: s.instructionSteps || [],
      isYearEndClose: Boolean(s.isYearEndClose),
      completed: completedSet.has(s.id),
      entryId: progressRow?.stepEntries?.[s.id] ?? null,
      lines: s.lines.map((l) => {
        const meta = accountMetaByCode.get(l.code);
        return {
          code: l.code,
          accountId: accountByCode.get(l.code) ?? null,
          accountName: meta ? meta.name : l.code,
          side: l.side,
          amountCents: l.amountCents,
        };
      }),
    }));

    // Determine which quiz checkpoint is currently blocking progress (if any)
    let pendingQuizQuarter = null;
    for (const q of MAZO_QUIZZES) {
      const quarterSteps = MAZO_STEPS.filter((s) => s.quarter === q.quarter);
      const allQuarterDone = quarterSteps.every((s) => completedSet.has(s.id));
      if (allQuarterDone && !passedQuizSet.has(q.quarter)) {
        pendingQuizQuarter = q.quarter;
        break;
      }
    }

    const nextStep = steps.find((s) => !s.completed) || null;
    const isFinished = completedSet.size === MAZO_STEPS.length && passedQuizSet.has(4);

    let scorecard = null;
    if (progressRow && completedSet.has('12.6')) {
      scorecard = progressRow.stepEntries._scorecard || computeScorecardFromLedger(progressRow.ledgerId);
    }

    return {
      tutorialKey: MAZO_TUTORIAL_KEY,
      spotlightEnabled: getTutorialCurriculumById(MAZO_TUTORIAL_KEY)?.spotlightEnabled !== false,
      started: Boolean(progressRow),
      ledgerId: progressRow?.ledgerId ?? null,
      totalSteps: MAZO_STEPS.length,
      completedCount: completedSet.size,
      currentStepIndex: nextStep ? nextStep.index : MAZO_STEPS.length,
      completedSteps: [...completedSet],
      passedQuizzes: [...passedQuizSet],
      pendingQuizQuarter,
      isFinished,
      scorecard,
      setupSteps,
      setupCompletedCount: completedSetupSet.size,
      months: MAZO_MONTHS,
      steps,
      quizzes: MAZO_QUIZZES.map((q) => ({
        quarter: q.quarter,
        afterMonth: q.afterMonth,
        topic: q.topic,
        badgeTitle: q.badgeTitle,
        question: q.question,
        options: q.options,
        passed: passedQuizSet.has(q.quarter),
        explanation: passedQuizSet.has(q.quarter) ? q.explanation : undefined,
      })),
    };
  }

  function getTutorialState(user) {
    const progressRow = getProgressRow(user.id);
    return buildCurriculumPayload(progressRow);
  }

  function startOrResume(user) {
    let progressRow = getProgressRow(user.id);
    if (!progressRow) {
      const ledgerId = createTutorialLedgerForUser(user);
      if (auth && user.role !== 'admin' && !user.allSystemsAccess) {
        auth.grantUserLedgerAccess(user.id, ledgerId);
      }
      db.prepare(`
        INSERT INTO tutorial_progress (
          user_id, tutorial_key, ledger_id, current_step_index, completed_steps_json, step_entries_json, passed_quizzes_json, updated_at
        ) VALUES (?, ?, ?, 0, '[]', '{}', '[]', ?)
      `).run(user.id, MAZO_TUTORIAL_KEY, ledgerId, utcNowIso());
      progressRow = getProgressRow(user.id);
    } else {
      ensureMazoAccounts(progressRow.ledgerId);
      if (auth && user.role !== 'admin' && !user.allSystemsAccess) {
        auth.grantUserLedgerAccess(user.id, progressRow.ledgerId);
      }
    }
    return buildCurriculumPayload(progressRow);
  }

  function validateManualLines(step, submittedLines, ledgerId) {
    if (!Array.isArray(submittedLines) || submittedLines.length < 2) {
      return {
        ok: false,
        errors: ['Enter at least two balanced lines (one Debit and one Credit).'],
      };
    }

    const accounts = ledger.listAccounts(ledgerId);
    const accById = new Map(accounts.map((a) => [Number(a.id), a]));
    const accByCode = new Map(accounts.map((a) => [a.code, a]));

    const expectedMap = new Map();
    for (const l of step.lines) {
      const key = `${l.code}|${l.side}`;
      expectedMap.set(key, (expectedMap.get(key) || 0) + l.amountCents);
    }

    const actualMap = new Map();
    const errors = [];
    let totalDebit = 0;
    let totalCredit = 0;

    for (const raw of submittedLines) {
      const acc = accById.get(Number(raw.accountId));
      if (!acc) {
        errors.push('Select a valid account on every line.');
        continue;
      }
      let debitCents = 0;
      let creditCents = 0;
      try {
        debitCents =
          raw.debitCents !== undefined
            ? Number(raw.debitCents)
            : raw.debit
              ? parseAmountToCents(raw.debit)
              : 0;
        creditCents =
          raw.creditCents !== undefined
            ? Number(raw.creditCents)
            : raw.credit
              ? parseAmountToCents(raw.credit)
              : 0;
      } catch {
        errors.push(`Invalid amount entered on ${acc.code} ${acc.name}.`);
        continue;
      }

      if (debitCents > 0 && creditCents > 0) {
        errors.push(`Line for ${acc.code} ${acc.name} cannot have both a Debit and a Credit.`);
        continue;
      }
      if (debitCents <= 0 && creditCents <= 0) {
        continue;
      }
      const side = debitCents > 0 ? 'debit' : 'credit';
      const amt = debitCents > 0 ? debitCents : creditCents;
      if (side === 'debit') totalDebit += amt;
      else totalCredit += amt;

      const key = `${acc.code}|${side}`;
      actualMap.set(key, (actualMap.get(key) || 0) + amt);
    }

    if (totalDebit !== totalCredit) {
      errors.push(
        `Entry is out of balance: Debits (${formatAud(totalDebit)}) ≠ Credits (${formatAud(totalCredit)}).`
      );
    }

    for (const [key, expectedCents] of expectedMap.entries()) {
      const [code, side] = key.split('|');
      const acc = accByCode.get(code);
      const label = acc ? `${acc.code} ${acc.name}` : code;
      const sideLabel = side === 'debit' ? 'Debit' : 'Credit';
      const actualCents = actualMap.get(key) || 0;
      if (actualCents === 0) {
        const oppositeSide = side === 'debit' ? 'credit' : 'debit';
        const oppositeCents = actualMap.get(`${code}|${oppositeSide}`) || 0;
        if (oppositeCents > 0) {
          errors.push(
            `${label} is on the wrong side — it should be a ${sideLabel} (${formatAud(expectedCents)}), not a ${oppositeSide === 'debit' ? 'Debit' : 'Credit'}.`
          );
        } else {
          errors.push(`Missing ${sideLabel} line for ${label} (${formatAud(expectedCents)}).`);
        }
      } else if (actualCents !== expectedCents) {
        errors.push(
          `${sideLabel} amount on ${label} should be ${formatAud(expectedCents)} (you entered ${formatAud(actualCents)}).`
        );
      }
    }

    for (const [key] of actualMap.entries()) {
      if (!expectedMap.has(key)) {
        const [code, side] = key.split('|');
        const oppositeKey = `${code}|${side === 'debit' ? 'credit' : 'debit'}`;
        if (expectedMap.has(oppositeKey)) continue; // already reported as wrong side
        const acc = accByCode.get(code);
        const label = acc ? `${acc.code} ${acc.name}` : code;
        const sideLabel = side === 'debit' ? 'Debit' : 'Credit';
        errors.push(
          `${sideLabel} to ${label} is not needed for this entry — check the Accounting Concept hint.`
        );
      }
    }

    return { ok: errors.length === 0, errors };
  }

  function postStep(user, { stepId, mode = 'auto', lines = null } = {}) {
    const progressRow = getProgressRow(user.id);
    if (!progressRow) {
      throw new LedgerError('Start the Mazo Resells tutorial before posting steps.', 400);
    }

    const stepIdx = MAZO_STEPS.findIndex((s) => s.id === String(stepId || '').trim());
    if (stepIdx === -1) {
      throw new LedgerError(`Unknown tutorial step "${stepId}".`, 404);
    }
    const step = MAZO_STEPS[stepIdx];
    const completedSet = new Set(progressRow.completedSteps);
    const passedQuizSet = new Set(progressRow.passedQuizzes);

    if (completedSet.has(step.id)) {
      return {
        ok: true,
        alreadyCompleted: true,
        stepId: step.id,
        affectedAccountIds: [],
        quizRequired: null,
        tutorial: buildCurriculumPayload(progressRow),
      };
    }

    // Enforce chronological progression
    const firstUncompletedIdx = MAZO_STEPS.findIndex((s) => !completedSet.has(s.id));
    if (firstUncompletedIdx !== stepIdx) {
      const nextStep = MAZO_STEPS[firstUncompletedIdx];
      throw new LedgerError(
        `Please complete Step ${nextStep.id} ("${nextStep.title}") first.`,
        400
      );
    }

    // Enforce prior quarter quiz checkpoint
    if (step.quarter > 1 && !passedQuizSet.has(step.quarter - 1)) {
      throw new LedgerError(
        `Complete the Quarter ${step.quarter - 1} Quiz Checkpoint before unlocking Month ${step.month}.`,
        400
      );
    }

    const ledgerId = progressRow.ledgerId;
    const accountByCode = ensureMazoAccounts(ledgerId);

    if (step.isYearEndClose) {
      // Capture pre-close P&L metrics before zeroing nominal accounts into Retained Earnings
      const preClose = computeScorecardFromLedger(ledgerId);
      const closeResult = ledger.closeFiscalYear(
        ledgerId,
        {
          periodEnd: MAZO_FISCAL_YEAR_END,
          description: step.description,
        },
        user
      );
      const postClose = computeScorecardFromLedger(ledgerId);
      const scorecard = {
        ...postClose,
        totalRevenueCents: preClose.totalRevenueCents,
        cogsCents: preClose.cogsCents,
        grossProfitCents: preClose.grossProfitCents,
        operatingExpensesCents: preClose.operatingExpensesCents,
        netProfitCents: preClose.netProfitCents,
        drawingsCents: preClose.drawingsCents,
      };

      progressRow.completedSteps.push(step.id);
      if (closeResult.closingEntry?.id) {
        progressRow.stepEntries[step.id] = closeResult.closingEntry.id;
      }
      progressRow.stepEntries._scorecard = scorecard;
      progressRow.currentStepIndex = MAZO_STEPS.length;
      saveProgress(progressRow);

      const affectedAccountIds = closeResult.closingEntry?.lines
        ? [...new Set(closeResult.closingEntry.lines.map((l) => Number(l.accountId)))]
        : [accountByCode.get('3200')].filter(Boolean);

      return {
        ok: true,
        stepId: step.id,
        entryId: closeResult.closingEntry?.id ?? null,
        affectedAccountIds,
        quizRequired: passedQuizSet.has(4) ? null : 4,
        scorecard,
        tutorial: buildCurriculumPayload(progressRow),
      };
    }

    if (mode === 'manual') {
      const check = validateManualLines(step, lines, ledgerId);
      if (!check.ok) {
        const err = new LedgerError(check.errors[0], 400);
        err.validationErrors = check.errors;
        throw err;
      }
    }

    const journalLines = step.lines.map((l) => {
      const accountId = accountByCode.get(l.code);
      if (!accountId) {
        throw new LedgerError(`Tutorial account ${l.code} is missing.`, 500);
      }
      return {
        accountId,
        debit: l.side === 'debit' ? (l.amountCents / 100).toFixed(2) : '',
        credit: l.side === 'credit' ? (l.amountCents / 100).toFixed(2) : '',
        memo: `Mazo Tutorial ${step.id}`,
      };
    });

    const entry = ledger.createJournalEntry(
      {
        entryDate: step.entryDate,
        description: `[Mazo ${step.id}] ${step.description}`,
        lines: journalLines,
      },
      ledgerId,
      user
    );

    progressRow.completedSteps.push(step.id);
    progressRow.stepEntries[step.id] = entry.id;
    progressRow.currentStepIndex = stepIdx + 1;
    saveProgress(progressRow);

    const affectedAccountIds = [...new Set(journalLines.map((l) => Number(l.accountId)))];

    // Check if this completed the quarter and triggers a quiz checkpoint
    const updatedCompleted = new Set(progressRow.completedSteps);
    const quarterSteps = MAZO_STEPS.filter((s) => s.quarter === step.quarter);
    const quarterComplete = quarterSteps.every((s) => updatedCompleted.has(s.id));
    const quizRequired =
      quarterComplete && !passedQuizSet.has(step.quarter) ? step.quarter : null;

    return {
      ok: true,
      stepId: step.id,
      entryId: entry.id,
      affectedAccountIds,
      quizRequired,
      tutorial: buildCurriculumPayload(progressRow),
    };
  }

  function submitQuiz(user, { quarter, selectedKey } = {}) {
    const progressRow = getProgressRow(user.id);
    if (!progressRow) {
      throw new LedgerError('Start the Mazo Resells tutorial first.', 400);
    }
    const qNum = Number(quarter);
    const quiz = MAZO_QUIZZES.find((q) => q.quarter === qNum);
    if (!quiz) {
      throw new LedgerError('Invalid quiz quarter.', 400);
    }
    const cleanKey = String(selectedKey || '').trim().toUpperCase();
    if (!quiz.options.some((o) => o.key === cleanKey)) {
      throw new LedgerError('Select one of the multiple-choice options.', 400);
    }

    const correct = cleanKey === quiz.correctKey;
    if (correct && !progressRow.passedQuizzes.includes(qNum)) {
      progressRow.passedQuizzes.push(qNum);
      progressRow.passedQuizzes.sort((a, b) => a - b);
      saveProgress(progressRow);
    }

    return {
      quarter: qNum,
      correct,
      selectedKey: cleanKey,
      correctKey: quiz.correctKey,
      explanation: quiz.explanation,
      badgeTitle: correct ? quiz.badgeTitle : null,
      tutorial: buildCurriculumPayload(progressRow),
    };
  }

  function replayFromMonth(user, rawMonth) {
    const progressRow = getProgressRow(user.id);
    if (!progressRow) {
      throw new LedgerError('Start the Mazo Resells tutorial first.', 400);
    }
    const month = Number(rawMonth);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new LedgerError('Month must be between 1 and 12.', 400);
    }

    const ledgerId = progressRow.ledgerId;
    const stepsToClear = MAZO_STEPS.filter((s) => s.month >= month);
    const clearIdSet = new Set(stepsToClear.map((s) => s.id));
    const entryIdsToDelete = [];
    for (const s of stepsToClear) {
      const eid = progressRow.stepEntries[s.id];
      if (eid) entryIdsToDelete.push(Number(eid));
    }

    const minQuarterToClear = Math.ceil(month / 3);

    db.exec('BEGIN IMMEDIATE;');
    try {
      // Clear any year-end fiscal close & period lock if replaying anything up to Month 12
      db.prepare('DELETE FROM fiscal_year_closes WHERE ledger_id = ?').run(ledgerId);
      db.prepare("UPDATE fiscal_periods SET status = 'open' WHERE ledger_id = ?").run(ledgerId);
      db.prepare("UPDATE ledgers SET lock_through_date = '' WHERE id = ?").run(ledgerId);

      if (month === 1) {
        // Full clean wipe of all journal entries on the tutorial ledger
        db.prepare('DELETE FROM journal_entries WHERE ledger_id = ?').run(ledgerId);
      } else if (entryIdsToDelete.length > 0) {
        const delStmt = db.prepare('DELETE FROM journal_entries WHERE id = ? AND ledger_id = ?');
        for (const eid of entryIdsToDelete) {
          delStmt.run(eid, ledgerId);
        }
      }

      progressRow.completedSteps = progressRow.completedSteps.filter((id) => !clearIdSet.has(id));
      for (const id of clearIdSet) {
        delete progressRow.stepEntries[id];
      }
      delete progressRow.stepEntries._scorecard;
      progressRow.passedQuizzes = progressRow.passedQuizzes.filter((q) => q < minQuarterToClear);
      const firstStepIdx = MAZO_STEPS.findIndex((s) => s.month === month);
      progressRow.currentStepIndex = firstStepIdx >= 0 ? firstStepIdx : 0;
      saveProgress(progressRow);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    return buildCurriculumPayload(progressRow);
  }

  function verifySetupStep(stepId, progressRow) {
    const step = MAZO_SETUP_STEPS.find((s) => s.id === stepId);
    const expects = Array.isArray(step?.expects) ? step.expects : [];
    const errors = [];

    if (expects.length > 0) {
      const sys = auth.getSystemSettings();
      const activeLedger = ledger.resolveLedger(progressRow.ledgerId);
      const users = auth.listUsers();

      for (const rule of expects) {
        if (rule.kind === 'setting') {
          const actual = String(sys?.[rule.target] ?? '');
          if (actual !== String(rule.expected ?? '')) {
            errors.push(
              rule.hint ||
                `Setting "${rule.target}" is "${actual}" — expected "${rule.expected}".`
            );
          }
        } else if (rule.kind === 'ledger') {
          let actual = String(activeLedger?.[rule.target] ?? '');
          if (rule.target === 'fiscalYearStart' || rule.target === 'fiscalYearEnd') {
            actual = actual.slice(0, 10);
          }
          if (actual.toLowerCase() !== String(rule.expected ?? '').toLowerCase()) {
            errors.push(
              rule.hint ||
                `System "${rule.target}" is "${actual}" — expected "${rule.expected}".`
            );
          }
        } else if (rule.kind === 'user') {
          const u = users.find((x) => x.username.toLowerCase() === String(rule.target).toLowerCase());
          if (!u) {
            errors.push(
              rule.hint || `User "${rule.target}" was not found yet in Settings → Users.`
            );
          } else if (u.isDisabled) {
            errors.push(`User "${u.username}" is currently disabled — re-enable in Settings → Users.`);
          } else if (rule.expected && u.role !== rule.expected && u.operationalRole !== rule.expected) {
            errors.push(
              rule.hint ||
                `User "${u.username}" has role "${u.roleName || u.role}" — expected "${rule.expected}".`
            );
          }
        } else if (rule.kind === 'accounts' && rule.target === 'all') {
          const existing = new Set(
            db
              .prepare('SELECT code FROM accounts WHERE ledger_id = ?')
              .all(Number(progressRow.ledgerId))
              .map((a) => String(a.code))
          );
          const missing = MAZO_ACCOUNTS.filter((a) => !existing.has(a.code));
          if (missing.length > 0) {
            const preview = missing
              .slice(0, 5)
              .map((a) => `${a.code} ${a.name}`)
              .join(', ');
            const more = missing.length > 5 ? ` (+${missing.length - 5} more)` : '';
            errors.push(
              `Missing ${missing.length} of ${MAZO_ACCOUNTS.length} required accounts: ${preview}${more}.`
            );
          }
        }
      }
      return errors;
    }

    return errors;
  }

  function completeSetupStep(user, { stepId, skip = false, verifyOnly = false } = {}) {
    const step = MAZO_SETUP_STEPS.find((s) => s.id === String(stepId || '').trim());
    if (!step) {
      throw new LedgerError(`Unknown setup step "${stepId}".`, 404);
    }

    // Ensure a progress row exists when starting setup (0.3+ or any setup step)
    let progressRow = getProgressRow(user.id);
    if (!progressRow) {
      startOrResume(user);
      progressRow = getProgressRow(user.id);
    }

    let message = `Completed Setup Step ${step.id}: ${step.title}`;

    if (verifyOnly) {
      const errors = verifySetupStep(step.id, progressRow);
      if (errors.length > 0) {
        const err = new LedgerError('Setup check failed — review the items below.', 400);
        err.validationErrors = errors;
        throw err;
      }
      message = `Verified Setup Step ${step.id}: everything is configured correctly!`;
    } else if (!skip) {
      const action = step.autoAction;
      if (action?.kind === 'set_regional') {
        if (user.role === 'admin' || user.permissions?.includes('settings.system')) {
          const preset = COUNTRY_PRESETS[action.country] || COUNTRY_PRESETS.AU;
          auth.updateSystemSettingsWithDiff({
            country: preset.code || action.country || 'AU',
            timezone: preset.timezone || 'Australia/Sydney',
            locale: preset.locale || 'en-AU',
            dateFormat: preset.dateFormat || 'DMY',
            timeFormat: preset.timeFormat || '24h',
            defaultCurrency: preset.defaultCurrency || 'AUD',
          });
          message = `Configured ${preset.name || action.country} System Settings (${preset.code || action.country} · ${preset.defaultCurrency} · ${preset.timezone}).`;
        } else {
          message = 'Skipped system-wide regional update (requires Admin role).';
        }
      } else if (action?.kind === 'create_user' && action.username) {
        if (user.role === 'admin' || user.permissions?.includes('users.manage')) {
          const uname = action.username;
          const existing = auth.listUsers().find((u) => u.username.toLowerCase() === uname.toLowerCase());
          if (!existing) {
            auth.createUser({
              username: uname,
              givenName: action.givenName || uname,
              familyName: action.familyName || '',
              password: action.password || 'tutorialpass',
              role: action.role || 'owner',
              timezone: auth.getSystemSettings()?.timezone || 'Australia/Sydney',
              allSystemsAccess: false,
              allowedLedgerIds: [progressRow.ledgerId],
            });
            message = `Created user "${uname}" (role: ${action.role || 'owner'}, password: "${action.password || 'tutorialpass'}").`;
          } else {
            const targetRole = action.role || 'owner';
            const needsRoleUpdate = (existing.operationalRole || existing.role) !== targetRole;
            const needsLedgerAccess =
              !existing.allSystemsAccess && !existing.allowedLedgerIds.includes(progressRow.ledgerId);
            if (needsRoleUpdate || needsLedgerAccess) {
              auth.updateUserWithDiff(
                existing.id,
                {
                  ...(needsRoleUpdate
                    ? {
                        role: targetRole,
                        password: action.password || 'mazoresells',
                        adminRole: existing.adminRole || (existing.role === 'admin' ? 'admin' : undefined),
                      }
                    : {}),
                  ...(needsLedgerAccess
                    ? {
                        allSystemsAccess: false,
                        allowedLedgerIds: [...existing.allowedLedgerIds, progressRow.ledgerId],
                      }
                    : {}),
                },
                user.id
              );
            }
            message = needsRoleUpdate
              ? `Enabled Operational Duty (${targetRole}, password: "${action.password || 'mazoresells'}") on "${uname}" while preserving Admin Duty!`
              : `Verified user "${uname}" has Operational Duty (${targetRole}) access to this tutorial system.`;
          }
        } else {
          message = 'Skipped user creation (requires Admin role).';
        }
      } else if (action?.kind === 'provision_accounts') {
        ensureMazoAccounts(progressRow.ledgerId);
        message = `Provisioned all ${MAZO_ACCOUNTS.length} Chart of Accounts entries.`;
      } else {
        ensureMazoAccounts(progressRow.ledgerId);
      }
    }

    const done = Array.isArray(progressRow.stepEntries._setupDone)
      ? [...progressRow.stepEntries._setupDone]
      : [];
    if (!done.includes(step.id)) {
      done.push(step.id);
    }
    progressRow.stepEntries._setupDone = done;
    saveProgress(progressRow);

    return {
      ok: true,
      stepId: step.id,
      message,
      tutorial: buildCurriculumPayload(progressRow),
    };
  }

  function resetTutorial(user) {
    const progressRow = getProgressRow(user.id);
    if (progressRow) {
      delete progressRow.stepEntries._setupDone;
      saveProgress(progressRow);
    }
    return replayFromMonth(user, 1);
  }

  return {
    getTutorialState,
    startOrResume,
    completeSetupStep,
    postStep,
    submitQuiz,
    replayFromMonth,
    resetTutorial,
  };
}
