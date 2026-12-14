/**
 * Stage 3 Legacy Operational Retirement Parity & Readiness Inspector
 * (`src/models/ledger/legacy-parity.js`).
 *
 * Audits all 11 legacy operational tables in `books.db` across the 4 retired domains
 * (`inventory`, `payroll`, `loan_audits`, `novated_leases`) and evaluates Stage 4
 * table-drop readiness (Issue #64).
 */

export const LEGACY_OPERATIONAL_DOMAINS = Object.freeze([
  {
    domain: 'inventory',
    canonicalModule: 'entry.stock',
    canonicalApiBase: '/stock/api/v1',
    tables: ['inventory_items', 'inventory_movements'],
  },
  {
    domain: 'payroll',
    canonicalModule: 'entry.pay',
    canonicalApiBase: '/payroll/api/v1',
    tables: ['payroll_runs', 'payroll_lines'],
  },
  {
    domain: 'loan_audits',
    canonicalModule: 'entry.loan',
    canonicalApiBase: '/loans/api/v1',
    tables: ['loan_audit_accounts', 'loan_audit_transactions', 'loan_audit_rate_changes'],
  },
  {
    domain: 'novated_leases',
    canonicalModule: 'entry.lease',
    canonicalApiBase: '/leases/api/v1',
    tables: [
      'novated_packaging_accounts',
      'novated_lease_vehicles',
      'novated_deduction_schedules',
      'novated_packaging_transactions',
    ],
  },
]);

export function inspectLegacyOperationalTables(
  db,
  { writeFreezeEnabled = process.env.ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES === '1' } = {}
) {
  const existingTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => String(r.name))
  );

  let totalLegacyRows = 0;
  const domains = LEGACY_OPERATIONAL_DOMAINS.map((spec) => {
    const tableCounts = {};
    let domainRows = 0;
    let presentTableCount = 0;

    for (const tbl of spec.tables) {
      if (existingTables.has(tbl)) {
        presentTableCount += 1;
        const cnt = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM "${tbl}"`).get()?.cnt || 0);
        tableCounts[tbl] = cnt;
        domainRows += cnt;
      } else {
        tableCounts[tbl] = null;
      }
    }

    totalLegacyRows += domainRows;
    return {
      domain: spec.domain,
      canonicalModule: spec.canonicalModule,
      canonicalApiBase: spec.canonicalApiBase,
      presentTableCount,
      totalRowCount: domainRows,
      tables: tableCounts,
      status:
        presentTableCount === 0
          ? 'DROPPED'
          : domainRows === 0 && writeFreezeEnabled
            ? 'READY_FOR_STAGE4_DROP'
            : domainRows === 0
              ? 'EMPTY_AWAITING_WRITE_FREEZE'
              : 'MIGRATION_REQUIRED',
    };
  });

  const stage4Ready = Boolean(writeFreezeEnabled) && totalLegacyRows === 0;

  return {
    evaluatedAt: new Date().toISOString(),
    writeFreezeEnabled: Boolean(writeFreezeEnabled),
    totalLegacyRows,
    stage4Ready,
    recommendedAction: stage4Ready
      ? 'All legacy operational tables are empty and write-frozen. Safe to execute Stage 4 table drop.'
      : totalLegacyRows > 0
        ? 'Migrate remaining legacy operational rows to their authoritative Tier 3 module DBs and verify Control Account Tie-Out before enabling write freeze.'
        : 'Legacy tables are empty. Set ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1 to complete Stage 2 write freeze before Stage 4 drop.',
    domains,
  };
}
