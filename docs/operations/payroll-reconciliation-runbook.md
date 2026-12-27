# Payroll reconciliation operations runbook

**Status:** Current operational contract while obligation-level Payroll reconciliation remains unavailable.

## Purpose and safety boundary

Use this runbook to interpret the Payroll reconciliation status endpoint without confusing payroll operational totals, posting backlog or acknowledgement delivery with a Books control-account balance or liability settlement.

Until the durable obligation subledger, committed Books journal-line allocations, authoritative settlement evidence and verified identity/currency context are available, the endpoint must return `reconciliationStatus: UNAVAILABLE` with `balances: []`. `UNAVAILABLE` is not `IN_BALANCE`, zero, or a reason to create a manual balancing journal.

## Request

Call the authenticated endpoint using the server-resolved active ledger context:

```http
GET /payroll/api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD
```

- `asOf` is optional; when omitted, the endpoint uses the current UTC date.
- A supplied `asOf` must be a real calendar date in strict `YYYY-MM-DD` form.
- `asOf` filters persisted-run counts and gross-payroll operational totals only. Posting-operation and acknowledgement-outbox counts are current backlog snapshots and are not historical/as-of filtered.
- The endpoint resolves the active ledger through the trusted request context. Do not supply a caller-selected `moduleGuid` or substitute a different ledger ID.
- Invalid dates return HTTP 400 with `INVALID_RECONCILIATION_DATE`; an invalid active ledger returns HTTP 400 with `INVALID_RECONCILIATION_LEDGER`.

## Interpret the response

| Field | Source/query | Unit | Operational meaning |
|---|---|---|---|
| `persistedRunCount` | `COUNT(*)` from `payroll_runs` for the active ledger where `pay_date <= asOf` | runs | Number of persisted runs in scope. |
| `journalLinkedRunCount` | `SUM(CASE WHEN journal_entry_id IS NOT NULL THEN 1 ELSE 0 END)` over the same rows | runs | Run rows carrying a journal-entry reference; not proof that the referenced journal lines reconcile. |
| `missingJournalIdentityRunCount` | `SUM(CASE WHEN journal_entry_id IS NULL THEN 1 ELSE 0 END)` over the same rows | runs | Missing run-level journal identity; investigate as a provenance gap. Never infer a reference from account codes or defaults. |
| `grossPayrollCents` | `COALESCE(SUM(total_gross_cents), 0)` over the same rows | integer cents | Operational gross-payroll total only. It is not a GL balance or a Payroll clearing balance. |
| `pendingBooksPostingOperationCount` | `COUNT(*)` from `payroll_posting_operations` where `ledger_id = ? AND status = 'PENDING_BOOKS'` | current operations | Current posting operations awaiting Books completion; not a payment or settlement backlog. | The count is not filtered by `asOf`.
| `unresolvedLeasingAcknowledgementCount` | `COUNT(*)` from `payroll_acknowledgement_outbox` where `ledger_id = ? AND status != 'posted'` | current outbox rows | Current pending, failed or dead-letter Payroll-to-Leasing notification delivery; not provider remittance or liability settlement. | The count is not filtered by `asOf`.

### Exact source queries

Persisted run summary:

```sql
SELECT
  COUNT(*) AS persistedRunCount,
  SUM(CASE WHEN journal_entry_id IS NOT NULL THEN 1 ELSE 0 END) AS journalLinkedRunCount,
  SUM(CASE WHEN journal_entry_id IS NULL THEN 1 ELSE 0 END) AS missingJournalIdentityRunCount,
  COALESCE(SUM(total_gross_cents), 0) AS grossPayrollCents
FROM payroll_runs
WHERE ledger_id = ? AND pay_date <= ?;
```

Pending Books posting operations:

```sql
SELECT COUNT(*) AS count
FROM payroll_posting_operations
WHERE ledger_id = ? AND status = 'PENDING_BOOKS';
```

Unresolved Leasing acknowledgement delivery:

```sql
SELECT COUNT(*) AS count
FROM payroll_acknowledgement_outbox
WHERE ledger_id = ? AND status != 'posted';
```

If either optional operational table is absent, the endpoint reports `null` for that metric; do not reinterpret `null` as zero.

## Triage

1. **`reconciliationStatus = UNAVAILABLE` or `balances = []`:** record that no Payroll control-account balance is available. Do not substitute `grossPayrollCents`, `journalLinkedRunCount`, an account-code match or a default role.
2. **`missingJournalIdentityRunCount > 0`:** treat as missing provenance. Preserve the original run and investigate its posting history; do not backfill or rewrite historical journal identity under this runbook.
3. **`pendingBooksPostingOperationCount > 0`:** inspect the corresponding posting-operation records and follow the separately approved Books posting/recovery process. Do not treat a pending posting as cash settlement.
4. **`unresolvedLeasingAcknowledgementCount > 0`:** inspect the Payroll acknowledgement outbox/dispatcher. This confirms only notification delivery state; it does not prove that a novated provider received funds or that a liability was settled.
5. **All run rows have journal references:** this still does not prove role-level amount, currency, entity or settlement allocation. Wait for the obligation-level subledger and evidence contract before reporting a genuine tie-out.

## Current integration limitation

The Books control-account tie-out currently has no `entry.pay` branch in its `fetchSubledgerBalances` dispatcher. Its current status logic can treat an absent/missing Payroll subledger as `UNLINKED` while the aggregate report remains `IN_BALANCE` if no account is explicitly `OUT_OF_BALANCE`. This is a separately recorded integration gap in [#613](https://github.com/chrissherlock/entry/issues/613), pending scope ownership by #612/#608. Until that disposition is completed, do not interpret a Books aggregate `IN_BALANCE` as evidence that Payroll reconciled.

## Prohibited actions

- Do not create a manual balancing journal to force a Payroll tie-out.
- Do not infer Payroll control-account roles from mapping-key names or chart codes.
- Do not equate `PAYROLL_DEDUCTION_ACKNOWLEDGED` or Leasing outbox delivery with provider remittance.
- Do not zero Payroll clearing balances based on payday, net-pay disbursement assumptions or gross payroll totals.
- Do not edit historical run, journal, outbox or settlement records to fill missing provenance.
- Do not perform production data repair, migration or backfill under this runbook.

## Required prerequisites for genuine reconciliation

A genuine role-level balance remains blocked on the accepted contracts and implementation for #615/#617–#619: immutable obligation records, stable entity/ledger/currency identity, exact committed Books journal-line references, role-specific settlement evidence and auditable reversal/adjustment handling. Once these are delivered and verified, this runbook and the API contract must be revised before any `IN_BALANCE` status is enabled.

## Source references

- `apps/payroll/app.js` — `/api/v1/reconciliation/control-balances` response contract.
- `apps/payroll/db.js` — `payroll_runs`, `payroll_posting_operations` and `payroll_acknowledgement_outbox` schema.
- `apps/payroll/acknowledgement-dispatcher.js` — acknowledgement delivery/retry/dead-letter lifecycle.
- `docs/specs/modules/entry-pay.md` §10.1 — API field definitions and current unavailable contract.
- `src/models/ledger/control-accounts.js` — Books tie-out status semantics; see the adjacent integration gap in #613.