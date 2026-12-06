/**
 * Monthly fiscal period lifecycle management (open, soft-closed, closed)
 * and period-end closing task checklists with dependency enforcement.
 */

import { normalizeUtcTimestamp, utcNowIso } from './db.js';
import { LedgerError } from './ledger.js';
import { actorHasPermission } from '../auth/permissions.js';

export const FISCAL_PERIOD_STATUSES = ['open', 'soft_closed', 'closed'];
export const CLOSING_TASK_STATUSES = ['pending', 'in_progress', 'completed', 'skipped'];
export const CLOSING_TASK_CATEGORIES = [
  'reconciliation',
  'recurring',
  'adjusting',
  'review',
  'close',
  'general',
];

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function defaultChecklistForPeriod(periodNumber) {
  const isYearEnd = periodNumber === 12;
  return [
    {
      sortOrder: 1,
      title: 'Reconcile Bank & Credit Card Accounts',
      category: 'reconciliation',
      actionLink: 'reconcile',
      relativeDueDay: 2,
      dependsOnIndex: null,
    },
    {
      sortOrder: 2,
      title: 'Post Due Recurring & Formula Templates',
      category: 'recurring',
      actionLink: 'recurring',
      relativeDueDay: 3,
      dependsOnIndex: null,
    },
    {
      sortOrder: 3,
      title: 'Post Day-1 Auto-Reversing Accruals',
      category: 'recurring',
      actionLink: 'recurring',
      relativeDueDay: 3,
      dependsOnIndex: null,
    },
    {
      sortOrder: 4,
      title: 'Record Period-End Adjusting Entries (Accruals, Deferrals, Depreciation)',
      category: 'adjusting',
      actionLink: 'adjusting',
      relativeDueDay: 4,
      dependsOnIndex: 0, // depends on bank reconciliation
    },
    {
      sortOrder: 5,
      title: 'Review Adjusted Trial Balance & Financial Statements',
      category: 'review',
      actionLink: 'trial_balance',
      relativeDueDay: 5,
      dependsOnIndex: 3, // depends on adjusting entries
    },
    {
      sortOrder: 6,
      title: 'Soft-Close Period for Final Management Review',
      category: 'close',
      actionLink: 'soft_close',
      relativeDueDay: 5,
      dependsOnIndex: 4, // depends on trial balance review
    },
    {
      sortOrder: 7,
      title: isYearEnd
        ? 'Run Year-End Close & Lock Fiscal Year'
        : 'Hard-Close & Lock Accounting Period',
      category: 'close',
      actionLink: isYearEnd ? 'year_end_close' : 'hard_close',
      relativeDueDay: 6,
      dependsOnIndex: 5, // depends on soft-close
    },
  ];
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }
}

export function createPeriods(db, ledger) {
  function resolveActiveLedger(ledgerId) {
    return ledger.getLedger(ledgerId);
  }

  function defaultFiscalYearForLedger(activeLedger) {
    if (activeLedger?.fiscalYearEnd) {
      return new Date(normalizeUtcTimestamp(activeLedger.fiscalYearEnd)).getUTCFullYear();
    }
    return new Date().getUTCFullYear();
  }

  function validateFiscalYear(rawYear, activeLedger) {
    if (rawYear === undefined || rawYear === null || rawYear === '') {
      return defaultFiscalYearForLedger(activeLedger);
    }
    const yr = Number(rawYear);
    if (!Number.isInteger(yr) || yr < 1990 || yr > 2099) {
      throw new LedgerError('Fiscal year must be a valid 4-digit year (1990–2099).', 400);
    }
    return yr;
  }

  function seedTasksForPeriod(periodId, ledgerId, periodNumber) {
    const existingCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM closing_tasks WHERE period_id = ?').get(periodId)
        .count
    );
    if (existingCount > 0) return;

    const specs = defaultChecklistForPeriod(periodNumber);
    const insertTask = db.prepare(`
      INSERT INTO closing_tasks (
        period_id, ledger_id, sort_order, title, category, action_link,
        relative_due_day, depends_on_task_id, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `);
    const createdIds = [];
    for (const spec of specs) {
      const depId =
        spec.dependsOnIndex !== null && spec.dependsOnIndex !== undefined
          ? createdIds[spec.dependsOnIndex] || null
          : null;
      const info = insertTask.run(
        periodId,
        ledgerId,
        spec.sortOrder,
        spec.title,
        spec.category,
        spec.actionLink,
        spec.relativeDueDay,
        depId
      );
      createdIds.push(Number(info.lastInsertRowid));
    }
  }

  function ensureFiscalYearPeriods(ledgerId, fiscalYear = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const fy = validateFiscalYear(fiscalYear, activeLedger);
    const startMonth = activeLedger.fiscalYearStartMonth || 7;
    const startCalYear = startMonth === 1 ? fy : fy - 1;

    const latestCloseRow = db
      .prepare('SELECT MAX(period_end) AS latestClose FROM fiscal_year_closes WHERE ledger_id = ?')
      .get(activeLedger.id);
    const latestCloseYmd = latestCloseRow?.latestClose
      ? normalizeUtcTimestamp(latestCloseRow.latestClose).slice(0, 10)
      : null;

    const insertPeriod = db.prepare(`
      INSERT OR IGNORE INTO fiscal_periods (
        ledger_id, fiscal_year, period_number, label, start_date, end_date, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const selectPeriod = db.prepare(`
      SELECT id, period_number AS periodNumber
      FROM fiscal_periods
      WHERE ledger_id = ? AND fiscal_year = ? AND period_number = ?
    `);

    runInTransaction(db, () => {
      for (let p = 1; p <= 12; p++) {
        const mZero = startMonth - 1 + (p - 1);
        const calYear = startCalYear + Math.floor(mZero / 12);
        const calMonth = (mZero % 12) + 1;
        const pStart = `${calYear}-${String(calMonth).padStart(2, '0')}-01`;
        const lastDay = new Date(Date.UTC(calYear, calMonth, 0)).getUTCDate();
        const pEnd = `${calYear}-${String(calMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const pLabel = `${MONTH_SHORT[calMonth - 1]} ${calYear}`;
        const initialStatus = latestCloseYmd && pEnd <= latestCloseYmd ? 'closed' : 'open';

        insertPeriod.run(activeLedger.id, fy, p, pLabel, pStart, pEnd, initialStatus);
        const row = selectPeriod.get(activeLedger.id, fy, p);
        if (row) {
          seedTasksForPeriod(Number(row.id), activeLedger.id, p);
        }
      }
    });

    return fy;
  }

  function mapTaskRows(periodEndYmd, rawTasks) {
    const byId = new Map();
    for (const t of rawTasks) {
      byId.set(Number(t.id), t);
    }
    return rawTasks.map((t) => {
      const depId = t.dependsOnTaskId ? Number(t.dependsOnTaskId) : null;
      const dep = depId ? byId.get(depId) : null;
      const isBlockedByDependency =
        Boolean(dep) && dep.status !== 'completed' && dep.status !== 'skipped';
      return {
        id: Number(t.id),
        periodId: Number(t.periodId),
        ledgerId: Number(t.ledgerId),
        sortOrder: Number(t.sortOrder),
        title: t.title,
        category: t.category,
        actionLink: t.actionLink || '',
        ownerUserId: t.ownerUserId ? Number(t.ownerUserId) : null,
        ownerName: t.ownerDisplayName || t.ownerUsername || '',
        relativeDueDay: Number(t.relativeDueDay),
        dueLabel: `Close + ${Number(t.relativeDueDay)}`,
        dueDate: addDaysYmd(periodEndYmd, Number(t.relativeDueDay)),
        dependsOnTaskId: depId,
        dependsOnTitle: dep ? dep.title : '',
        isBlockedByDependency,
        status: t.status,
        completedByUserId: t.completedByUserId ? Number(t.completedByUserId) : null,
        completedByUsername: t.completedByUsername || '',
        completedAt: t.completedAt ? normalizeUtcTimestamp(t.completedAt) : null,
        notes: t.notes || '',
      };
    });
  }

  function loadTasksForPeriod(periodId, periodEndYmd) {
    const rows = db
      .prepare(`
        SELECT
          ct.id,
          ct.period_id AS periodId,
          ct.ledger_id AS ledgerId,
          ct.sort_order AS sortOrder,
          ct.title,
          ct.category,
          ct.action_link AS actionLink,
          ct.owner_user_id AS ownerUserId,
          u.username AS ownerUsername,
          u.display_name AS ownerDisplayName,
          ct.relative_due_day AS relativeDueDay,
          ct.depends_on_task_id AS dependsOnTaskId,
          ct.status,
          ct.completed_by_user_id AS completedByUserId,
          ct.completed_by_username AS completedByUsername,
          ct.completed_at AS completedAt,
          ct.notes
        FROM closing_tasks ct
        LEFT JOIN users u ON u.id = ct.owner_user_id
        WHERE ct.period_id = ?
        ORDER BY ct.sort_order ASC, ct.id ASC
      `)
      .all(periodId);
    return mapTaskRows(periodEndYmd, rows);
  }

  function mapPeriodRow(row, tasks = null) {
    const totalTasks =
      tasks !== null ? tasks.length : Number(row.totalTasks || 0);
    const completedTasks =
      tasks !== null
        ? tasks.filter((t) => t.status === 'completed' || t.status === 'skipped').length
        : Number(row.completedTasks || 0);
    const percentComplete =
      totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      fiscalYear: Number(row.fiscalYear),
      periodNumber: Number(row.periodNumber),
      label: row.label,
      startDate: row.startDate,
      endDate: row.endDate,
      status: row.status,
      closedByUserId: row.closedByUserId ? Number(row.closedByUserId) : null,
      closedByUsername: row.closedByUsername || '',
      closedAt: row.closedAt ? normalizeUtcTimestamp(row.closedAt) : null,
      notes: row.notes || '',
      totalTasks,
      completedTasks,
      openTasks: Math.max(0, totalTasks - completedTasks),
      percentComplete,
      ...(tasks !== null ? { tasks } : {}),
    };
  }

  function listFiscalPeriods(ledgerId = null, { fiscalYear = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const activeFy = defaultFiscalYearForLedger(activeLedger);
    const targetFy = ensureFiscalYearPeriods(activeLedger.id, fiscalYear ?? activeFy);

    const rows = db
      .prepare(`
        SELECT
          fp.id,
          fp.ledger_id AS ledgerId,
          fp.fiscal_year AS fiscalYear,
          fp.period_number AS periodNumber,
          fp.label,
          fp.start_date AS startDate,
          fp.end_date AS endDate,
          fp.status,
          fp.closed_by_user_id AS closedByUserId,
          fp.closed_by_username AS closedByUsername,
          fp.closed_at AS closedAt,
          fp.notes,
          COUNT(ct.id) AS totalTasks,
          SUM(CASE WHEN ct.status IN ('completed', 'skipped') THEN 1 ELSE 0 END) AS completedTasks
        FROM fiscal_periods fp
        LEFT JOIN closing_tasks ct ON ct.period_id = fp.id
        WHERE fp.ledger_id = ? AND fp.fiscal_year = ?
        GROUP BY fp.id
        ORDER BY fp.period_number ASC
      `)
      .all(activeLedger.id, targetFy);

    const yearRows = db
      .prepare(`
        SELECT DISTINCT fiscal_year AS fiscalYear
        FROM fiscal_periods
        WHERE ledger_id = ?
        ORDER BY fiscal_year DESC
      `)
      .all(activeLedger.id);

    const yearsSet = new Set(yearRows.map((r) => Number(r.fiscalYear)));
    yearsSet.add(activeFy);
    yearsSet.add(activeFy - 1);
    yearsSet.add(activeFy + 1);
    yearsSet.add(targetFy);

    const periods = rows.map((r) => mapPeriodRow(r));
    const counts = {
      open: periods.filter((p) => p.status === 'open').length,
      softClosed: periods.filter((p) => p.status === 'soft_closed').length,
      closed: periods.filter((p) => p.status === 'closed').length,
    };

    return {
      ledgerId: activeLedger.id,
      fiscalYear: targetFy,
      activeFiscalYear: activeFy,
      availableYears: [...yearsSet].sort((a, b) => b - a),
      counts,
      periods,
    };
  }

  function getFiscalPeriod(periodId, ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const id = Number(periodId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid fiscal period ID.', 400);
    }

    const row = db
      .prepare(`
        SELECT
          id,
          ledger_id AS ledgerId,
          fiscal_year AS fiscalYear,
          period_number AS periodNumber,
          label,
          start_date AS startDate,
          end_date AS endDate,
          status,
          closed_by_user_id AS closedByUserId,
          closed_by_username AS closedByUsername,
          closed_at AS closedAt,
          notes
        FROM fiscal_periods
        WHERE id = ? AND ledger_id = ?
      `)
      .get(id, activeLedger.id);

    if (!row) {
      throw new LedgerError('Fiscal period not found.', 404);
    }

    seedTasksForPeriod(Number(row.id), activeLedger.id, Number(row.periodNumber));
    const tasks = loadTasksForPeriod(Number(row.id), row.endDate);
    return mapPeriodRow(row, tasks);
  }

  function setPeriodStatus(periodId, { status, notes } = {}, ledgerId = null, actor = null) {
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (!FISCAL_PERIOD_STATUSES.includes(cleanStatus)) {
      throw new LedgerError(
        `Status must be one of: ${FISCAL_PERIOD_STATUSES.join(', ')}.`,
        400
      );
    }

    if (
      actor &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'period.close_year')
    ) {
      throw new LedgerError(
        'Permission "period.lock" or "period.close_year" is required to change fiscal period status.',
        403
      );
    }

    const existing = getFiscalPeriod(periodId, ledgerId);

    // Reopening a hard-closed period requires period.close_year and cannot bypass a closed fiscal year
    if (existing.status === 'closed' && cleanStatus !== 'closed') {
      if (actor && !actorHasPermission(actor, 'period.close_year')) {
        throw new LedgerError(
          'Permission "period.close_year" is required to reopen a permanently closed fiscal period.',
          403
        );
      }
      const latestCloseRow = db
        .prepare('SELECT MAX(period_end) AS latestClose FROM fiscal_year_closes WHERE ledger_id = ?')
        .get(existing.ledgerId);
      if (latestCloseRow?.latestClose) {
        const latestYmd = normalizeUtcTimestamp(latestCloseRow.latestClose).slice(0, 10);
        if (existing.endDate <= latestYmd) {
          throw new LedgerError(
            `Cannot reopen ${existing.label} because fiscal year ending ${latestYmd} has already been closed.`,
            409
          );
        }
      }
    }

    const nowIso = utcNowIso();
    const actorId = actor?.id ? Number(actor.id) : null;
    const actorUsername = actor?.username || 'system';
    const nextNotes =
      notes !== undefined && notes !== null ? String(notes).trim().slice(0, 500) : existing.notes;

    if (cleanStatus === 'open') {
      db.prepare(`
        UPDATE fiscal_periods
        SET status = 'open', closed_by_user_id = NULL, closed_by_username = '', closed_at = NULL, notes = ?
        WHERE id = ? AND ledger_id = ?
      `).run(nextNotes, existing.id, existing.ledgerId);
    } else {
      db.prepare(`
        UPDATE fiscal_periods
        SET status = ?, closed_by_user_id = ?, closed_by_username = ?, closed_at = ?, notes = ?
        WHERE id = ? AND ledger_id = ?
      `).run(cleanStatus, actorId, actorUsername, nowIso, nextNotes, existing.id, existing.ledgerId);
    }

    const updated = getFiscalPeriod(existing.id, existing.ledgerId);
    const list = listFiscalPeriods(existing.ledgerId, { fiscalYear: existing.fiscalYear });
    return {
      previousStatus: existing.status,
      period: updated,
      ...list,
    };
  }

  function createClosingTask(
    periodId,
    {
      title,
      category = 'general',
      relativeDueDay = 5,
      ownerUserId = null,
      dependsOnTaskId = null,
      actionLink = '',
      notes = '',
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'period.close_year')
    ) {
      throw new LedgerError(
        'Permission "period.lock" or "period.close_year" is required to add closing tasks.',
        403
      );
    }

    const period = getFiscalPeriod(periodId, ledgerId);
    const cleanTitle = String(title || '').trim().slice(0, 200);
    if (!cleanTitle) {
      throw new LedgerError('Task title is required.', 400);
    }

    const cleanCategory = CLOSING_TASK_CATEGORIES.includes(String(category || '').trim())
      ? String(category).trim()
      : 'general';

    const dueDay = Number(relativeDueDay);
    if (!Number.isInteger(dueDay) || dueDay < -15 || dueDay > 60) {
      throw new LedgerError('Relative due day must be an integer between -15 and 60.', 400);
    }

    let validDepId = null;
    if (dependsOnTaskId !== null && dependsOnTaskId !== undefined && dependsOnTaskId !== '') {
      const depNum = Number(dependsOnTaskId);
      const depRow = db
        .prepare('SELECT id FROM closing_tasks WHERE id = ? AND period_id = ?')
        .get(depNum, period.id);
      if (!depRow) {
        throw new LedgerError('Dependency task must belong to the same fiscal period.', 400);
      }
      validDepId = Number(depRow.id);
    }

    let validOwnerId = null;
    if (ownerUserId !== null && ownerUserId !== undefined && ownerUserId !== '') {
      const ownerNum = Number(ownerUserId);
      const ownerRow = db.prepare('SELECT id FROM users WHERE id = ?').get(ownerNum);
      if (!ownerRow) {
        throw new LedgerError('Selected task owner does not exist.', 400);
      }
      validOwnerId = Number(ownerRow.id);
    }

    const maxSort = Number(
      db
        .prepare('SELECT COALESCE(MAX(sort_order), 0) AS maxSort FROM closing_tasks WHERE period_id = ?')
        .get(period.id).maxSort
    );

    const info = db
      .prepare(`
        INSERT INTO closing_tasks (
          period_id, ledger_id, sort_order, title, category, action_link,
          owner_user_id, relative_due_day, depends_on_task_id, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `)
      .run(
        period.id,
        period.ledgerId,
        maxSort + 1,
        cleanTitle,
        cleanCategory,
        String(actionLink || '').trim().slice(0, 64),
        validOwnerId,
        dueDay,
        validDepId,
        String(notes || '').trim().slice(0, 500)
      );

    const updatedPeriod = getFiscalPeriod(period.id, period.ledgerId);
    const createdTask = updatedPeriod.tasks.find((t) => t.id === Number(info.lastInsertRowid));
    return { task: createdTask, period: updatedPeriod };
  }

  function updateClosingTask(
    taskId,
    { status, title, ownerUserId, relativeDueDay, dependsOnTaskId, notes } = {},
    ledgerId = null,
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'journal.create') &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'period.close_year')
    ) {
      throw new LedgerError('Permission required to update closing tasks.', 403);
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const id = Number(taskId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new LedgerError('Invalid closing task ID.', 400);
    }

    const existing = db
      .prepare(`
        SELECT
          id, period_id AS periodId, ledger_id AS ledgerId, title,
          owner_user_id AS ownerUserId, relative_due_day AS relativeDueDay,
          depends_on_task_id AS dependsOnTaskId, status,
          completed_by_user_id AS completedByUserId,
          completed_by_username AS completedByUsername,
          completed_at AS completedAt, notes
        FROM closing_tasks
        WHERE id = ? AND ledger_id = ?
      `)
      .get(id, activeLedger.id);

    if (!existing) {
      throw new LedgerError('Closing task not found.', 404);
    }

    const nextStatus =
      status !== undefined && status !== null && status !== ''
        ? String(status).trim().toLowerCase()
        : existing.status;

    if (!CLOSING_TASK_STATUSES.includes(nextStatus)) {
      throw new LedgerError(
        `Task status must be one of: ${CLOSING_TASK_STATUSES.join(', ')}.`,
        400
      );
    }

    let nextDepId = existing.dependsOnTaskId ? Number(existing.dependsOnTaskId) : null;
    if (dependsOnTaskId !== undefined) {
      if (dependsOnTaskId === null || dependsOnTaskId === '') {
        nextDepId = null;
      } else {
        const depNum = Number(dependsOnTaskId);
        if (depNum === id) {
          throw new LedgerError('A task cannot depend on itself.', 400);
        }
        const depRow = db
          .prepare('SELECT id FROM closing_tasks WHERE id = ? AND period_id = ?')
          .get(depNum, existing.periodId);
        if (!depRow) {
          throw new LedgerError('Dependency task must belong to the same fiscal period.', 400);
        }
        nextDepId = depNum;
      }
    }

    // Enforce dependency completion before marking completed
    if (nextStatus === 'completed' && nextDepId) {
      const depRow = db
        .prepare('SELECT id, title, status FROM closing_tasks WHERE id = ?')
        .get(nextDepId);
      if (depRow && depRow.status !== 'completed' && depRow.status !== 'skipped') {
        throw new LedgerError(
          `Cannot complete this task before prerequisite "${depRow.title}" is completed.`,
          409
        );
      }
    }

    const nextTitle =
      title !== undefined && title !== null && String(title).trim()
        ? String(title).trim().slice(0, 200)
        : existing.title;

    let nextOwnerId = existing.ownerUserId ? Number(existing.ownerUserId) : null;
    if (ownerUserId !== undefined) {
      if (ownerUserId === null || ownerUserId === '') {
        nextOwnerId = null;
      } else {
        const ownerNum = Number(ownerUserId);
        const ownerRow = db.prepare('SELECT id FROM users WHERE id = ?').get(ownerNum);
        if (!ownerRow) {
          throw new LedgerError('Selected task owner does not exist.', 400);
        }
        nextOwnerId = ownerNum;
      }
    }

    let nextDueDay = Number(existing.relativeDueDay);
    if (relativeDueDay !== undefined && relativeDueDay !== null && relativeDueDay !== '') {
      const parsed = Number(relativeDueDay);
      if (!Number.isInteger(parsed) || parsed < -15 || parsed > 60) {
        throw new LedgerError('Relative due day must be an integer between -15 and 60.', 400);
      }
      nextDueDay = parsed;
    }

    const nextNotes =
      notes !== undefined && notes !== null ? String(notes).trim().slice(0, 500) : existing.notes;

    let completedByUserId = existing.completedByUserId ? Number(existing.completedByUserId) : null;
    let completedByUsername = existing.completedByUsername || '';
    let completedAt = existing.completedAt || null;

    if (nextStatus === 'completed' && existing.status !== 'completed') {
      completedByUserId = actor?.id ? Number(actor.id) : null;
      completedByUsername = actor?.username || 'system';
      completedAt = utcNowIso();
    } else if (nextStatus !== 'completed') {
      completedByUserId = null;
      completedByUsername = '';
      completedAt = null;
    }

    db.prepare(`
      UPDATE closing_tasks
      SET title = ?, owner_user_id = ?, relative_due_day = ?, depends_on_task_id = ?,
          status = ?, completed_by_user_id = ?, completed_by_username = ?, completed_at = ?, notes = ?
      WHERE id = ? AND ledger_id = ?
    `).run(
      nextTitle,
      nextOwnerId,
      nextDueDay,
      nextDepId,
      nextStatus,
      completedByUserId,
      completedByUsername,
      completedAt,
      nextNotes,
      id,
      activeLedger.id
    );

    const updatedPeriod = getFiscalPeriod(existing.periodId, activeLedger.id);
    const updatedTask = updatedPeriod.tasks.find((t) => t.id === id);
    return { task: updatedTask, period: updatedPeriod };
  }

  function deleteClosingTask(taskId, ledgerId = null, actor = null) {
    if (
      actor &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'period.close_year')
    ) {
      throw new LedgerError(
        'Permission "period.lock" or "period.close_year" is required to delete closing tasks.',
        403
      );
    }

    const activeLedger = resolveActiveLedger(ledgerId);
    const id = Number(taskId);
    const existing = db
      .prepare('SELECT id, period_id AS periodId FROM closing_tasks WHERE id = ? AND ledger_id = ?')
      .get(id, activeLedger.id);
    if (!existing) {
      throw new LedgerError('Closing task not found.', 404);
    }

    db.prepare('DELETE FROM closing_tasks WHERE id = ? AND ledger_id = ?').run(id, activeLedger.id);
    return { deletedId: id, period: getFiscalPeriod(existing.periodId, activeLedger.id) };
  }

  function getPeriodsSummary(ledgerId = null) {
    const data = listFiscalPeriods(ledgerId);
    return {
      fiscalYear: data.fiscalYear,
      openCount: data.counts.open,
      softClosedCount: data.counts.softClosed,
      closedCount: data.counts.closed,
    };
  }

  return {
    ensureFiscalYearPeriods,
    listFiscalPeriods,
    getFiscalPeriod,
    setPeriodStatus,
    createClosingTask,
    updateClosingTask,
    deleteClosingTask,
    getPeriodsSummary,
  };
}
