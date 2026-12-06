/**
 * Express router for fiscal period governance, adjusting entries, recurring
 * templates, auto-reversals, closing tasks, and year-end close workflows.
 */

export function createPeriodsRouter(deps) {
  const {
    express,
    ledger,
    recurring,
    periods,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.post(
    '/adjusting-entries',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const entry = ledger.createJournalEntry(
        { ...(req.body ?? {}), entryType: 'adjusting' },
        ledgerId,
        req.user
      );
      audit.record({
        actor: req.user,
        action: 'journal.adjusting',
        targetType: 'journal',
        targetId: entry.id,
        targetLabel: `#${entry.id} ${entry.description}`,
        details: {
          adjustingCategory: entry.adjustingCategory,
          autoReverse: entry.autoReverse,
          reverseDate: entry.reverseDate,
          amountCents: entry.totalDebitCents,
        },
      });
      res.status(201).json({ entry, ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}) });
    }
  );

  router.get('/reversals/pending', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({
      pendingReversals: recurring.listPendingAutoReversals(getLedgerId(req), {
        asOf: req.query.asOf,
      }),
    });
  });

  router.post(
    '/reversals/post-due',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = recurring.postDueAutoReversals(ledgerId, req.body ?? {}, req.user);
      res.json({
        ...result,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.get('/recurring-templates', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json({
      templates: recurring.listTemplates(getLedgerId(req), { asOf: req.query.asOf }),
      pendingReversals: recurring.listPendingAutoReversals(getLedgerId(req), { asOf: req.query.asOf }),
    });
  });

  router.post(
    '/recurring-templates',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const template = recurring.createTemplate(req.body ?? {}, ledgerId, req.user);
      res.status(201).json({
        template,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.patch(
    '/recurring-templates/:id',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const template = recurring.updateTemplate(req.params.id, req.body ?? {}, ledgerId, req.user);
      res.json({
        template,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.delete(
    '/recurring-templates/:id',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = recurring.deleteTemplate(req.params.id, ledgerId, req.user);
      res.json({
        ...result,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.post(
    '/recurring-templates/post-due',
    requireAuth,
    requirePermission('journal.create'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const result = recurring.postDueTemplates(ledgerId, req.body ?? {}, req.user);
      res.json({
        ...result,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(ledgerId, req.user) } : {}),
      });
    }
  );

  router.put('/period/lock', requireAuth, requirePermission('period.lock'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { activeLedger, previousLockThroughDate, lockThroughDate } = ledger.setPeriodLock(
      ledgerId,
      req.body ?? {},
      req.user
    );

    if (previousLockThroughDate !== lockThroughDate) {
      audit.record({
        actor: req.user,
        action: lockThroughDate ? 'period.lock' : 'period.unlock',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: activeLedger.name,
        details: {
          previousLockThroughDate: previousLockThroughDate || '(unlocked)',
          lockThroughDate: lockThroughDate || '(unlocked)',
        },
      });
    }

    res.json({
      activeLedger,
      lockThroughDate,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  router.get(
    '/period/close-preview',
    requireAuth,
    requirePermission('period.close_year'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const preview = ledger.previewYearEndClose(ledgerId, {
        periodEnd: req.query.periodEnd,
      });
      res.json(preview);
    }
  );

  router.get('/fiscal-periods', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const data = periods.listFiscalPeriods(ledgerId, {
      fiscalYear: req.query.fiscalYear,
    });
    res.json(data);
  });

  router.get('/fiscal-periods/:id', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const period = periods.getFiscalPeriod(req.params.id, ledgerId);
    res.json(period);
  });

  router.patch('/fiscal-periods/:id/status', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = periods.setPeriodStatus(req.params.id, req.body ?? {}, ledgerId, req.user);
    if (result.previousStatus !== result.period.status) {
      const activeLedger = ledger.getLedger(result.ledgerId);
      audit.record({
        actor: req.user,
        action: 'period.status_change',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: `${activeLedger.name} · ${result.period.label}`,
        details: {
          periodId: result.period.id,
          fiscalYear: result.period.fiscalYear,
          periodNumber: result.period.periodNumber,
          label: result.period.label,
          previousStatus: result.previousStatus,
          status: result.period.status,
        },
      });
    }
    res.json({
      ...result,
      ...(shouldIncludeState(req) ? { state: buildStatePayload(result.ledgerId, req.user) } : {}),
    });
  });

  router.post('/fiscal-periods/:id/tasks', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = periods.createClosingTask(req.params.id, req.body ?? {}, ledgerId, req.user);
    res.status(201).json(result);
  });

  router.patch('/closing-tasks/:id', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = periods.updateClosingTask(req.params.id, req.body ?? {}, ledgerId, req.user);
    res.json(result);
  });

  router.delete('/closing-tasks/:id', requireAuth, (req, res) => {
    const ledgerId = getLedgerId(req);
    const result = periods.deleteClosingTask(req.params.id, ledgerId, req.user);
    res.json(result);
  });

  router.post(
    '/period/close-year',
    requireAuth,
    requirePermission('period.close_year'),
    (req, res) => {
      const ledgerId = getLedgerId(req);
      const { closeRecord, closingEntry, activeLedger } = ledger.closeFiscalYear(
        ledgerId,
        req.body ?? {},
        req.user
      );

      let autoReversals = { postedCount: 0, posted: [] };
      if (req.body?.postAutoReversals !== false) {
        autoReversals = recurring.postDueAutoReversals(
          activeLedger.id,
          { asOf: activeLedger.fiscalYearStart.slice(0, 10) },
          req.user
        );
      }

      audit.record({
        actor: req.user,
        action: 'period.year_end_close',
        targetType: 'system',
        targetId: activeLedger.id,
        targetLabel: activeLedger.name,
        details: {
          periodStart: closeRecord.periodStart,
          periodEnd: closeRecord.periodEnd,
          netIncomeCents: closeRecord.netIncomeCents,
          closingEntryId: closeRecord.closingEntryId,
          autoReversalsPosted: autoReversals.postedCount,
        },
      });

      res.status(201).json({
        closeRecord,
        closingEntry,
        autoReversals,
        ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
      });
    }
  );

  return router;
}
