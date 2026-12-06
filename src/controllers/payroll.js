/**
 * Express router for payroll run management, supporting listing and posting
 * payroll runs with audit logging and optional state snapshots.
 */

export function createPayrollRouter(deps) {
  const {
    express,
    ledger,
    payroll,
    audit,
    requireAuth,
    requirePermission,
    getLedgerId,
    buildStatePayload,
    shouldIncludeState,
  } = deps;
  const router = express.Router();

  router.get('/payroll/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({ runs: payroll.listPayrollRuns(ledgerId, req.user) });
  });

  router.post('/payroll/runs', requireAuth, requirePermission('payroll.manage'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const { run, journalEntry } = payroll.createPayrollRun(req.body ?? {}, ledgerId, req.user);
    const activeLedger = ledger.resolveLedger(run.ledgerId);
    audit.record({
      actor: req.user,
      action: 'payroll.run_post',
      targetType: 'system',
      targetId: activeLedger.id,
      targetLabel: `${activeLedger.name} · ${run.payDate}`,
      details: {
        runId: run.id,
        employees: run.lines.length,
        totalGrossCents: run.totalGrossCents,
        totalNetPayCents: run.totalNetPayCents,
        journalEntryId: journalEntry.id,
      },
    });
    res.status(201).json({
      run,
      journalEntry,
      runs: payroll.listPayrollRuns(activeLedger.id, req.user),
      ...(shouldIncludeState(req) ? { state: buildStatePayload(activeLedger.id, req.user) } : {}),
    });
  });

  return router;
}
