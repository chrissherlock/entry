/**
 * Scheduled auto-reversing accrual tracking and fixed or formula-driven
 * recurring journal entry templates with idempotent execution history.
 */

import {
  DEFAULT_TIMEZONE,
  formatLocalTimestampWithOffset,
  normalizeUtcTimestamp,
  utcNowIso,
} from './db.js';
import { LedgerError, parseAmountToCents, validateDate } from './ledger.js';
import { actorHasPermission } from '../auth/permissions.js';

const FREQUENCIES = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annual'];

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

export function advanceScheduleDateIso(dateIso, frequency) {
  const d = new Date(normalizeUtcTimestamp(dateIso));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();

  if (frequency === 'weekly') {
    return new Date(Date.UTC(y, m, day + 7)).toISOString();
  }
  if (frequency === 'fortnightly') {
    return new Date(Date.UTC(y, m, day + 14)).toISOString();
  }

  const addMonths = frequency === 'quarterly' ? 3 : frequency === 'annual' ? 12 : 1;
  const targetMonthIndex = m + addMonths;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const normMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, normMonth, Math.min(day, lastDay))).toISOString();
}

function periodBoundsForScheduledDate(scheduledIso, frequency) {
  const d = new Date(normalizeUtcTimestamp(scheduledIso));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();

  if (frequency === 'weekly') {
    return {
      startIso: new Date(Date.UTC(y, m, day - 6, 0, 0, 0, 0)).toISOString(),
      endIso: new Date(Date.UTC(y, m, day, 23, 59, 59, 999)).toISOString(),
    };
  }
  if (frequency === 'fortnightly') {
    return {
      startIso: new Date(Date.UTC(y, m, day - 13, 0, 0, 0, 0)).toISOString(),
      endIso: new Date(Date.UTC(y, m, day, 23, 59, 59, 999)).toISOString(),
    };
  }
  if (frequency === 'quarterly') {
    const qStart = Math.floor(m / 3) * 3;
    return {
      startIso: new Date(Date.UTC(y, qStart, 1, 0, 0, 0, 0)).toISOString(),
      endIso: new Date(Date.UTC(y, qStart + 3, 0, 23, 59, 59, 999)).toISOString(),
    };
  }
  if (frequency === 'annual') {
    return {
      startIso: new Date(Date.UTC(y, 0, 1, 0, 0, 0, 0)).toISOString(),
      endIso: new Date(Date.UTC(y, 11, 31, 23, 59, 59, 999)).toISOString(),
    };
  }
  // monthly
  return {
    startIso: new Date(Date.UTC(y, m, 1, 0, 0, 0, 0)).toISOString(),
    endIso: new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999)).toISOString(),
  };
}

/**
 * Phase 5 Engine: Auto-Reversing Accruals + Fixed & Formula Recurring Templates
 */
export function createRecurring(db, ledger) {
  /* ---------------- Auto-Reversing Accruals (Section 13) ---------------- */

  function listPendingAutoReversals(ledgerId = null, { asOf = null } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const asOfIso = asOf && String(asOf).trim() ? validateDate(asOf) : utcNowIso();
    const asOfEndMs = Date.parse(`${asOfIso.slice(0, 10)}T23:59:59.999Z`);

    const rows = db
      .prepare(`
        SELECT
          je.id,
          je.entry_date AS entryDate,
          je.description,
          je.entry_type AS entryType,
          je.adjusting_category AS adjustingCategory,
          je.reverse_date AS reverseDate,
          COALESCE(SUM(jl.debit_cents), 0) AS amountCents
        FROM journal_entries je
        JOIN journal_lines jl ON jl.entry_id = je.id
        WHERE je.ledger_id = ?
          AND je.auto_reverse = 1
          AND je.auto_reversed_by_entry_id IS NULL
          AND je.voided_by_entry_id IS NULL
          AND je.reverse_date != ''
        GROUP BY je.id
        ORDER BY je.reverse_date ASC, je.id ASC
      `)
      .all(activeLedger.id);

    return rows.map((r) => {
      const reverseDate = normalizeUtcTimestamp(r.reverseDate);
      return {
        entryId: Number(r.id),
        entryDate: normalizeUtcTimestamp(r.entryDate),
        description: r.description,
        entryType: r.entryType,
        adjustingCategory: r.adjustingCategory || '',
        reverseDate,
        amountCents: Number(r.amountCents),
        isDue: Date.parse(reverseDate) <= asOfEndMs,
      };
    });
  }

  function postDueAutoReversals(ledgerId = null, { asOf = null, entryIds = null } = {}, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to post auto-reversals.', 403);
    }
    const activeLedger = ledger.resolveLedger(ledgerId);
    const pending = listPendingAutoReversals(activeLedger.id, { asOf });

    const idFilter = Array.isArray(entryIds) && entryIds.length > 0 ? new Set(entryIds.map(Number)) : null;
    const targets = pending.filter((p) => (idFilter ? idFilter.has(p.entryId) : p.isDue));

    const postedIds = [];
    runInTransaction(db, () => {
      const nowIso = utcNowIso();
      const tz = actor?.timezone || DEFAULT_TIMEZONE;
      const localStamp = formatLocalTimestampWithOffset(nowIso, tz);

      for (const item of targets) {
        // Guard against period lock or closed monthly fiscal period on reverseDate
        if (
          activeLedger.lockThroughDate &&
          Date.parse(item.reverseDate) <= Date.parse(activeLedger.lockThroughDate)
        ) {
          throw new LedgerError(
            `Cannot post auto-reversal for entry #${item.entryId} on ${item.reverseDate.slice(0, 10)} inside a locked period.`,
            423
          );
        }
        const revYmd = item.reverseDate.slice(0, 10);
        const revPeriod = db
          .prepare(`
            SELECT label, status
            FROM fiscal_periods
            WHERE ledger_id = ? AND start_date <= ? AND end_date >= ?
            LIMIT 1
          `)
          .get(activeLedger.id, revYmd, revYmd);
        if (revPeriod && revPeriod.status !== 'open') {
          throw new LedgerError(
            `Cannot post auto-reversal for entry #${item.entryId} on ${revYmd} because fiscal period ${revPeriod.label} is ${revPeriod.status.replace('_', ' ')}.`,
            423
          );
        }

        // Re-check inside transaction for idempotency
        const check = db
          .prepare('SELECT auto_reversed_by_entry_id AS revBy FROM journal_entries WHERE id = ?')
          .get(item.entryId);
        if (check?.revBy !== null && check?.revBy !== undefined) continue;

        const origLines = db
          .prepare(
            'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents, memo, department_id AS departmentId FROM journal_lines WHERE entry_id = ? ORDER BY id ASC'
          )
          .all(item.entryId);
        if (origLines.length < 2) continue;

        const revDesc = `Auto-Reverse: ${item.description}`.slice(0, 200);
        const info = db
          .prepare(`
            INSERT INTO journal_entries (
              ledger_id, entry_date, description, entry_type, reverses_entry_id,
              created_by_user_id, created_by_username, created_by_timezone, created_by_tz_name, created_at_local, created_at
            ) VALUES (?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            activeLedger.id,
            item.reverseDate,
            revDesc,
            item.entryId,
            actor?.id ?? null,
            actor?.username || 'system',
            localStamp.timezone,
            localStamp.tzName,
            localStamp.localIso,
            nowIso
          );
        const revId = Number(info.lastInsertRowid);

        const insertLine = db.prepare(
          'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo, department_id) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (const l of origLines) {
          insertLine.run(
            revId,
            Number(l.accountId),
            Number(l.creditCents),
            Number(l.debitCents),
            l.memo ? `Auto-reversal: ${l.memo}`.slice(0, 200) : `Auto-reversal of accrual #${item.entryId}`,
            l.departmentId !== null && l.departmentId !== undefined ? Number(l.departmentId) : null
          );
        }

        db.prepare('UPDATE journal_entries SET auto_reversed_by_entry_id = ? WHERE id = ?').run(
          revId,
          item.entryId
        );
        postedIds.push(revId);
      }
    });

    return {
      postedCount: postedIds.length,
      postedEntryIds: postedIds,
      remainingPending: listPendingAutoReversals(activeLedger.id, { asOf }),
    };
  }

  /* ---------------- Fixed & Formula Recurring Templates (Section 19) ---------------- */

  function mapTemplateRow(row, accountById, asOfEndMs) {
    let lines = [];
    let formula = null;
    try {
      lines = JSON.parse(row.linesJson || '[]');
    } catch {
      lines = [];
    }
    try {
      const parsed = JSON.parse(row.formulaJson || '{}');
      formula = parsed && Object.keys(parsed).length > 0 ? parsed : null;
    } catch {
      formula = null;
    }

    const nextRunDate = normalizeUtcTimestamp(row.nextRunDate);
    const endDate = row.endDate ? normalizeUtcTimestamp(row.endDate) : null;
    const isActive = Boolean(row.isActive);
    const pastEnd = endDate && Date.parse(nextRunDate) > Date.parse(endDate);
    const isDue = isActive && !pastEnd && Date.parse(nextRunDate) <= asOfEndMs;

    const enrichedLines = lines.map((l) => {
      const acc = accountById.get(Number(l.accountId));
      return {
        ...l,
        accountCode: acc?.code || '',
        accountName: acc?.name || `Account #${l.accountId}`,
      };
    });

    let enrichedFormula = formula;
    if (formula) {
      const src = accountById.get(Number(formula.sourceAccountId));
      const dr = accountById.get(Number(formula.debitAccountId));
      const cr = accountById.get(Number(formula.creditAccountId));
      enrichedFormula = {
        ...formula,
        sourceAccountLabel: src ? `${src.code} ${src.name}` : '',
        debitAccountLabel: dr ? `${dr.code} ${dr.name}` : '',
        creditAccountLabel: cr ? `${cr.code} ${cr.name}` : '',
      };
    }

    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      code: row.code || '',
      name: row.name,
      description: row.description || '',
      entryType: row.entryType,
      adjustingCategory: row.adjustingCategory || '',
      templateKind: row.templateKind,
      frequency: row.frequency,
      startDate: normalizeUtcTimestamp(row.startDate),
      nextRunDate,
      endDate,
      autoReverse: Boolean(row.autoReverse),
      lines: enrichedLines,
      formula: enrichedFormula,
      isActive,
      isDue,
      runCount: Number(row.runCount || 0),
      lastRunDate: row.lastRunDate ? normalizeUtcTimestamp(row.lastRunDate) : null,
      createdByUsername: row.createdByUsername || 'system',
    };
  }

  function listTemplates(ledgerId = null, { asOf = null } = {}) {
    const activeLedger = ledger.resolveLedger(ledgerId);
    const asOfIso = asOf && String(asOf).trim() ? validateDate(asOf) : utcNowIso();
    const asOfEndMs = Date.parse(`${asOfIso.slice(0, 10)}T23:59:59.999Z`);
    const accounts = ledger.listAccounts(activeLedger.id);
    const accountById = new Map(accounts.map((a) => [a.id, a]));

    const rows = db
      .prepare(`
        SELECT
          rt.id,
          rt.ledger_id AS ledgerId,
          rt.code,
          rt.name,
          rt.description,
          rt.entry_type AS entryType,
          rt.adjusting_category AS adjustingCategory,
          rt.template_kind AS templateKind,
          rt.frequency,
          rt.start_date AS startDate,
          rt.next_run_date AS nextRunDate,
          rt.end_date AS endDate,
          rt.auto_reverse AS autoReverse,
          rt.lines_json AS linesJson,
          rt.formula_json AS formulaJson,
          rt.is_active AS isActive,
          rt.created_by_username AS createdByUsername,
          COUNT(rr.id) AS runCount,
          MAX(rr.scheduled_date) AS lastRunDate
        FROM recurring_templates rt
        LEFT JOIN recurring_runs rr ON rr.template_id = rt.id
        WHERE rt.ledger_id = ?
        GROUP BY rt.id
        ORDER BY rt.is_active DESC, rt.next_run_date ASC, rt.id ASC
      `)
      .all(activeLedger.id);

    return rows.map((r) => mapTemplateRow(r, accountById, asOfEndMs));
  }

  function validateTemplatePayload(payload, ledgerId) {
    const accounts = ledger.listAccounts(ledgerId);
    const accountById = new Map(accounts.map((a) => [a.id, a]));

    const code = typeof payload.code === 'string' ? payload.code.trim().slice(0, 20) : '';
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const description =
      typeof payload.description === 'string' && payload.description.trim()
        ? payload.description.trim().slice(0, 200)
        : name;
    const entryType = payload.entryType === 'adjusting' ? 'adjusting' : 'standard';
    const adjustingCategory =
      entryType === 'adjusting' && typeof payload.adjustingCategory === 'string'
        ? payload.adjustingCategory.trim().toLowerCase()
        : '';
    const templateKind = payload.templateKind === 'formula' ? 'formula' : 'fixed';
    const frequency = FREQUENCIES.includes(payload.frequency) ? payload.frequency : 'monthly';
    const autoReverse = Boolean(payload.autoReverse);

    if (!name || name.length > 100) {
      throw new LedgerError('Template name is required (1–100 characters).');
    }

    const startDate = validateDate(payload.startDate || utcNowIso().slice(0, 10));
    const nextRunDate = payload.nextRunDate
      ? validateDate(payload.nextRunDate)
      : startDate;
    const endDate =
      payload.endDate && String(payload.endDate).trim() ? validateDate(payload.endDate) : '';

    let normalizedLines = [];
    let normalizedFormula = {};

    if (templateKind === 'fixed') {
      if (!Array.isArray(payload.lines) || payload.lines.length < 2) {
        throw new LedgerError('Fixed recurring template requires at least two balanced lines.');
      }
      let sumDr = 0;
      let sumCr = 0;
      for (let i = 0; i < payload.lines.length; i += 1) {
        const l = payload.lines[i];
        const acc = accountById.get(Number(l?.accountId));
        if (!acc || acc.isSystem) {
          throw new LedgerError(`Template line ${i + 1}: select a valid non-system account.`);
        }
        const dr =
          l.debitCents !== undefined ? Number(l.debitCents) : parseAmountToCents(l.debit ?? '0');
        const cr =
          l.creditCents !== undefined ? Number(l.creditCents) : parseAmountToCents(l.credit ?? '0');
        if (!Number.isSafeInteger(dr) || !Number.isSafeInteger(cr) || dr < 0 || cr < 0) {
          throw new LedgerError(`Template line ${i + 1}: invalid debit/credit amount.`);
        }
        if ((dr > 0 && cr > 0) || (dr === 0 && cr === 0)) {
          throw new LedgerError(`Template line ${i + 1}: enter either a positive debit or credit.`);
        }
        sumDr += dr;
        sumCr += cr;
        normalizedLines.push({
          accountId: acc.id,
          debitCents: dr,
          creditCents: cr,
          memo: typeof l.memo === 'string' ? l.memo.trim().slice(0, 200) : '',
          departmentId: l.departmentId ? Number(l.departmentId) : null,
        });
      }
      if (sumDr === 0 || sumDr !== sumCr) {
        throw new LedgerError('Fixed recurring template lines must balance (Debits == Credits).');
      }
    } else {
      const f = payload.formula || {};
      const srcAcc = accountById.get(Number(f.sourceAccountId));
      const drAcc = accountById.get(Number(f.debitAccountId));
      const crAcc = accountById.get(Number(f.creditAccountId));
      const rate = Number(f.rate);
      if (!srcAcc || !drAcc || !crAcc) {
        throw new LedgerError('Formula template requires valid source, debit, and credit accounts.');
      }
      if (drAcc.id === crAcc.id) {
        throw new LedgerError('Formula debit and credit accounts must be different.');
      }
      if (!Number.isFinite(rate) || rate <= 0 || rate > 10) {
        throw new LedgerError('Formula rate must be a positive decimal (e.g. 0.002 for 0.2%).');
      }
      normalizedFormula = {
        sourceAccountId: srcAcc.id,
        rate,
        debitAccountId: drAcc.id,
        creditAccountId: crAcc.id,
        memo: typeof f.memo === 'string' ? f.memo.trim().slice(0, 200) : '',
      };
    }

    return {
      code,
      name,
      description,
      entryType,
      adjustingCategory,
      templateKind,
      frequency,
      startDate,
      nextRunDate,
      endDate,
      autoReverse,
      linesJson: JSON.stringify(normalizedLines),
      formulaJson: JSON.stringify(normalizedFormula),
    };
  }

  function createTemplate(payload = {}, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to create recurring templates.', 403);
    }
    const activeLedger = ledger.resolveLedger(ledgerId);
    const v = validateTemplatePayload(payload, activeLedger.id);

    try {
      const info = db
        .prepare(`
          INSERT INTO recurring_templates (
            ledger_id, code, name, description, entry_type, adjusting_category,
            template_kind, frequency, start_date, next_run_date, end_date,
            auto_reverse, lines_json, formula_json, is_active,
            created_by_user_id, created_by_username, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `)
        .run(
          activeLedger.id,
          v.code,
          v.name,
          v.description,
          v.entryType,
          v.adjustingCategory,
          v.templateKind,
          v.frequency,
          v.startDate,
          v.nextRunDate,
          v.endDate,
          v.autoReverse ? 1 : 0,
          v.linesJson,
          v.formulaJson,
          actor?.id ?? null,
          actor?.username || 'system',
          utcNowIso()
        );
      return listTemplates(activeLedger.id).find((t) => t.id === Number(info.lastInsertRowid));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`A recurring template named "${v.name}" already exists.`, 409);
      }
      throw err;
    }
  }

  function updateTemplate(templateId, { isActive, nextRunDate, endDate } = {}, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to update recurring templates.', 403);
    }
    const id = Number(templateId);
    const activeLedger = ledger.resolveLedger(ledgerId);
    const existing = db
      .prepare('SELECT id, is_active AS isActive, next_run_date AS nextRunDate, end_date AS endDate FROM recurring_templates WHERE id = ? AND ledger_id = ?')
      .get(id, activeLedger.id);
    if (!existing) {
      throw new LedgerError('Recurring template not found.', 404);
    }
    const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : Number(existing.isActive);
    const nextDate = nextRunDate ? validateDate(nextRunDate) : existing.nextRunDate;
    const nextEnd = endDate !== undefined ? (endDate ? validateDate(endDate) : '') : existing.endDate;

    db.prepare(
      'UPDATE recurring_templates SET is_active = ?, next_run_date = ?, end_date = ? WHERE id = ?'
    ).run(nextActive, nextDate, nextEnd, id);

    return listTemplates(activeLedger.id).find((t) => t.id === id);
  }

  function deleteTemplate(templateId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to delete recurring templates.', 403);
    }
    const id = Number(templateId);
    const activeLedger = ledger.resolveLedger(ledgerId);
    const existing = db
      .prepare('SELECT id FROM recurring_templates WHERE id = ? AND ledger_id = ?')
      .get(id, activeLedger.id);
    if (!existing) {
      throw new LedgerError('Recurring template not found.', 404);
    }
    db.prepare('DELETE FROM recurring_templates WHERE id = ?').run(id);
    return { deletedId: id };
  }

  function postDueTemplates(ledgerId = null, { asOf = null, templateIds = null } = {}, actor = null) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to post recurring templates.', 403);
    }
    const activeLedger = ledger.resolveLedger(ledgerId);
    const asOfIso = asOf && String(asOf).trim() ? validateDate(asOf) : utcNowIso();
    const asOfEndMs = Date.parse(`${asOfIso.slice(0, 10)}T23:59:59.999Z`);
    const idFilter = Array.isArray(templateIds) && templateIds.length > 0 ? new Set(templateIds.map(Number)) : null;

    const templates = listTemplates(activeLedger.id, { asOf: asOfIso }).filter((t) => {
      if (!t.isActive) return false;
      if (idFilter && !idFilter.has(t.id)) return false;
      return t.isDue;
    });

    const posted = [];
    const skipped = [];

    for (const tpl of templates) {
      let cursorIso = tpl.nextRunDate;
      let guard = 0;

      while (Date.parse(cursorIso) <= asOfEndMs && guard < 24) {
        if (tpl.endDate && Date.parse(cursorIso) > Date.parse(tpl.endDate)) break;
        guard += 1;

        const alreadyRun = db
          .prepare('SELECT id FROM recurring_runs WHERE template_id = ? AND scheduled_date = ?')
          .get(tpl.id, cursorIso);
        if (alreadyRun) {
          cursorIso = advanceScheduleDateIso(cursorIso, tpl.frequency);
          continue;
        }

        let linesToPost = [];
        let amountCents = 0;

        if (tpl.templateKind === 'fixed') {
          linesToPost = tpl.lines.map((l) => ({
            accountId: l.accountId,
            debitCents: l.debitCents,
            creditCents: l.creditCents,
            memo: l.memo || '',
            departmentId: l.departmentId || null,
          }));
          amountCents = linesToPost.reduce((s, l) => s + l.debitCents, 0);
        } else if (tpl.formula) {
          const { startIso, endIso } = periodBoundsForScheduledDate(cursorIso, tpl.frequency);
          const agg = db
            .prepare(`
              SELECT
                COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
                COALESCE(SUM(jl.credit_cents), 0) AS creditCents
              FROM journal_lines jl
              JOIN journal_entries je ON je.id = jl.entry_id
              WHERE je.ledger_id = ?
                AND jl.account_id = ?
                AND je.entry_type != 'closing'
                AND je.entry_date >= ?
                AND je.entry_date <= ?
            `)
            .get(activeLedger.id, tpl.formula.sourceAccountId, startIso, endIso);
          const baseNet = Math.abs(Number(agg?.creditCents || 0) - Number(agg?.debitCents || 0));
          amountCents = Math.round(baseNet * Number(tpl.formula.rate));
          if (amountCents > 0) {
            const memo = tpl.formula.memo || `Formula: ${(tpl.formula.rate * 100).toFixed(2)}% of ${tpl.formula.sourceAccountLabel}`;
            linesToPost = [
              { accountId: tpl.formula.debitAccountId, debitCents: amountCents, creditCents: 0, memo },
              { accountId: tpl.formula.creditAccountId, debitCents: 0, creditCents: amountCents, memo },
            ];
          }
        }

        const nextDate = advanceScheduleDateIso(cursorIso, tpl.frequency);

        if (linesToPost.length >= 2 && amountCents > 0) {
          const entry = ledger.createJournalEntry(
            {
              entryDate: cursorIso,
              description: tpl.code ? `[${tpl.code}] ${tpl.description}` : tpl.description,
              entryType: tpl.entryType,
              adjustingCategory: tpl.adjustingCategory,
              autoReverse: tpl.autoReverse,
              lines: linesToPost,
            },
            activeLedger.id,
            actor
          );

          db.prepare(
            'INSERT INTO recurring_runs (template_id, scheduled_date, entry_id, amount_cents, ran_by_username, ran_at) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(tpl.id, cursorIso, entry.id, amountCents, actor?.username || 'system', utcNowIso());

          db.prepare('UPDATE recurring_templates SET next_run_date = ? WHERE id = ?').run(
            nextDate,
            tpl.id
          );

          posted.push({ templateId: tpl.id, templateName: tpl.name, scheduledDate: cursorIso, entryId: entry.id, amountCents });
        } else {
          // Formula evaluated to $0 -> record run idempotently & advance schedule
          db.prepare(
            'INSERT INTO recurring_runs (template_id, scheduled_date, entry_id, amount_cents, ran_by_username, ran_at) VALUES (?, ?, NULL, 0, ?, ?)'
          ).run(tpl.id, cursorIso, actor?.username || 'system', utcNowIso());
          db.prepare('UPDATE recurring_templates SET next_run_date = ? WHERE id = ?').run(
            nextDate,
            tpl.id
          );
          skipped.push({ templateId: tpl.id, templateName: tpl.name, scheduledDate: cursorIso, reason: 'Calculated amount is $0.00' });
        }

        cursorIso = nextDate;
      }
    }

    return {
      postedCount: posted.length,
      posted,
      skipped,
      templates: listTemplates(activeLedger.id, { asOf: asOfIso }),
    };
  }

  return {
    listPendingAutoReversals,
    postDueAutoReversals,
    listTemplates,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    postDueTemplates,
  };
}
