/**
 * Express router for the Home Loan & Offset Daily Interest Audit module:
 * facility configuration, rate periods, offset account links, day-by-day
 * schedule generation (including what-if assumption previews), and bank
 * statement variance reconciliation.
 */

export function createLoanAuditRouter(deps) {
  const {
    express,
    ledger,
    loanAudit,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  router.get('/loan-audit/facilities', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    res.json({ facilities: loanAudit.listFacilities(active.id) });
  });

  router.post(
    '/loan-audit/facilities',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const facility = loanAudit.createFacility(active.id, req.body ?? {});
      audit?.record?.({
        actor: req.user,
        action: 'loan_audit.facility_create',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${active.name} · ${facility.name}`,
        details: {
          facilityId: facility.id,
          loanAccountId: facility.loanAccountId,
          dayCountBasis: facility.dayCountBasis,
          cutoffMode: facility.cutoffMode,
        },
      });
      res.status(201).json({ facility, facilities: loanAudit.listFacilities(active.id) });
    }
  );

  router.get('/loan-audit/facilities/:id', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const active = ledger.resolveLedger(getLedgerId(req));
    res.json({ facility: loanAudit.getFacility(active.id, req.params.id) });
  });

  router.patch(
    '/loan-audit/facilities/:id',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const facility = loanAudit.updateFacility(active.id, req.params.id, req.body ?? {});
      audit?.record?.({
        actor: req.user,
        action: 'loan_audit.facility_update',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${active.name} · ${facility.name}`,
        details: {
          facilityId: facility.id,
          dayCountBasis: facility.dayCountBasis,
          cutoffMode: facility.cutoffMode,
          offsetCapMode: facility.offsetCapMode,
        },
      });
      res.json({ facility, facilities: loanAudit.listFacilities(active.id) });
    }
  );

  router.delete(
    '/loan-audit/facilities/:id',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.deleteFacility(active.id, req.params.id);
      audit?.record?.({
        actor: req.user,
        action: 'loan_audit.facility_delete',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${active.name} · ${result.name}`,
        details: { facilityId: result.deletedId },
      });
      res.json({ ...result, facilities: loanAudit.listFacilities(active.id) });
    }
  );

  router.post(
    '/loan-audit/facilities/:id/rates',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.addRatePeriod(active.id, req.params.id, req.body ?? {});
      audit?.record?.({
        actor: req.user,
        action: 'loan_audit.rate_add',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${result.facility.name} · ${result.ratePeriod.annualRatePct}% (${result.ratePeriod.effectiveDate})`,
        details: result.ratePeriod,
      });
      res.status(201).json(result);
    }
  );

  router.delete(
    '/loan-audit/facilities/:id/rates/:rateId',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.deleteRatePeriod(active.id, req.params.id, req.params.rateId);
      res.json(result);
    }
  );

  router.post(
    '/loan-audit/facilities/:id/offsets',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.addOffsetLink(active.id, req.params.id, req.body ?? {});
      res.status(201).json(result);
    }
  );

  router.delete(
    '/loan-audit/facilities/:id/offsets/:linkId',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.deleteOffsetLink(active.id, req.params.id, req.params.linkId);
      res.json(result);
    }
  );

  router.get(
    '/loan-audit/facilities/:id/schedule',
    requireAuth,
    requirePermission('ledger.view'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const hasOverrides = Boolean(
        req.query.dayCountBasis ||
          req.query.cutoffMode ||
          req.query.offsetCapMode ||
          req.query.roundingMode ||
          (req.query.offsetRatio !== undefined && req.query.offsetRatio !== '')
      );
      const overrides = hasOverrides
        ? {
            dayCountBasis: req.query.dayCountBasis || undefined,
            cutoffMode: req.query.cutoffMode || undefined,
            offsetCapMode: req.query.offsetCapMode || undefined,
            roundingMode: req.query.roundingMode || undefined,
            offsetRatio:
              req.query.offsetRatio !== undefined && req.query.offsetRatio !== ''
                ? Number(req.query.offsetRatio)
                : undefined,
          }
        : null;
      const persist = !hasOverrides && req.query.persist !== 'false';
      const schedule = loanAudit.computeSchedule(active.id, req.params.id, {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        persist,
        overrides,
      });
      res.json(schedule);
    }
  );

  router.post(
    '/loan-audit/facilities/:id/statements',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.recordStatementAndReconcile(active.id, req.params.id, req.body ?? {});
      audit?.record?.({
        actor: req.user,
        action: 'loan_audit.statement_reconcile',
        targetType: 'system',
        targetId: active.id,
        targetLabel: `${result.facility.name} · ${result.statement.periodStart}..${result.statement.periodEnd}`,
        details: {
          statementId: result.statement.id,
          actualInterestCharged: result.reconciliation.actualInterestCharged,
          expectedInterestTotal: result.reconciliation.expectedInterestTotal,
          varianceAmount: result.reconciliation.varianceAmount,
          status: result.reconciliation.status,
        },
      });
      res.status(201).json(result);
    }
  );

  router.delete(
    '/loan-audit/facilities/:id/statements/:statementId',
    requireAuth,
    requirePermission('transactions.create'),
    (req, res) => {
      const active = ledger.resolveLedger(getLedgerId(req));
      const result = loanAudit.deleteStatement(active.id, req.params.id, req.params.statementId);
      res.json(result);
    }
  );

  return router;
}
