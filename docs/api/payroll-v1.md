# Entry.Pay v1 API reference

**Base path:** `/payroll/api/v1`  
**Canonical module contract:** [Entry.Pay Module Specification](../specs/modules/entry-pay.md)  
**Current reconciliation limitation:** The control-balance endpoint is deliberately `UNAVAILABLE`; it does not calculate or assert a Books control-account balance.

## Authentication and scope

All `/payroll/api/v1/*` routes are behind the platform's authenticated Payroll application middleware. The reconciliation endpoint uses the active ledger resolved from the trusted request context. It does not accept a caller-selected `ledgerId`, `moduleGuid`, entity reference or currency override.

## Payroll control-balance reconciliation

### Request

```http
GET /payroll/api/v1/reconciliation/control-balances
GET /payroll/api/v1/reconciliation/control-balances?asOf=2026-12-27
```

| Parameter | Required | Contract |
|---|---:|---|
| `asOf` | No | Strict real calendar date in `YYYY-MM-DD` form. Defaults to the current UTC date. Applies to persisted-run metrics only. |

### Current response

```json
{
  "reconciliationStatus": "UNAVAILABLE",
  "moduleKey": "entry.pay",
  "scope": {
    "ledgerId": 1,
    "entityId": null,
    "entityScopeStatus": "NOT_PERSISTED_ON_PAYROLL_RUN",
    "currency": null,
    "currencyStatus": "NOT_PERSISTED_ON_LEGACY_PAYROLL_RUN",
    "asOfDate": "2026-12-27"
  },
  "balances": [],
  "operationalSummary": {
    "persistedRunCount": 0,
    "journalLinkedRunCount": 0,
    "missingJournalIdentityRunCount": 0,
    "grossPayrollCents": 0,
    "grossPayrollMeaning": "Cumulative gross payroll for persisted runs; not a GL or control-account balance.",
    "pendingBooksPostingOperationCount": 0,
    "unresolvedLeasingAcknowledgementCount": 0,
    "leasingAcknowledgementMeaning": "Operational Payroll-to-Leasing notification delivery only; not evidence of payroll liability settlement."
  },
  "unavailableReasons": [
    "Payroll does not yet persist obligation-level subledger balances linked to the corresponding Books journal lines and confirmed settlement events.",
    "Legacy payroll run records do not carry authoritative entity and currency identities required for a scoped control-account tie-out."
  ]
}
```

### Field definitions

| Field | Source / meaning | Interpretation boundary |
|---|---|---|
| `reconciliationStatus` | Always `UNAVAILABLE` under the current contract. | Never interpret as `IN_BALANCE`, zero, or a successful tie-out. |
| `scope.ledgerId` | Active Books ledger resolved server-side. | Does not establish entity or currency identity. |
| `scope.entityId` / `scope.entityScopeStatus` | `null` / `NOT_PERSISTED_ON_PAYROLL_RUN`. | No entity ownership or verification claim. |
| `scope.currency` / `scope.currencyStatus` | `null` / `NOT_PERSISTED_ON_LEGACY_PAYROLL_RUN`. | Do not infer from current settings, defaults or account mappings. |
| `scope.asOfDate` | Validated cutoff applied to persisted Payroll runs (`pay_date <= asOfDate`). | It does not make the operational backlog counts historical. |
| `operationalSummary.persistedRunCount` | Count of `payroll_runs` rows for the active ledger through the cutoff date. | A run count, not a contract count or liability count. |
| `operationalSummary.journalLinkedRunCount` | Count of those rows with a non-null `journal_entry_id`. | A run-level reference only; not proof that journal lines reconcile. |
| `operationalSummary.missingJournalIdentityRunCount` | Count of those rows with a null `journal_entry_id`. | Missing provenance; never infer a journal reference. |
| `operationalSummary.grossPayrollCents` | Sum of `payroll_runs.total_gross_cents` for the same ledger/date scope. Integer cents. | Operational gross-payroll total only; never a GL or control-account balance. |
| `operationalSummary.pendingBooksPostingOperationCount` | Current count of `payroll_posting_operations` for the ledger with `status = 'PENDING_BOOKS'`. | Current operational backlog snapshot, not filtered by `asOf`; not settlement evidence. |
| `operationalSummary.unresolvedLeasingAcknowledgementCount` | Current count of `payroll_acknowledgement_outbox` rows for the ledger where `status != 'posted'`. Includes pending, failed and dead-letter rows. | Current notification-delivery backlog snapshot, not filtered by `asOf`; not provider remittance or liability settlement. |
| `unavailableReasons[]` | Current missing prerequisites for a genuine role-level tie-out. | Not a complete substitute for the dependency contracts in #615 and #617–#619. |

If either optional operational source table (`payroll_posting_operations` or `payroll_acknowledgement_outbox`) is absent, its corresponding count is `null`, not zero.

### Errors

| HTTP | Code | Meaning |
|---:|---|---|
| `400` | `INVALID_RECONCILIATION_DATE` | `asOf` is missing its required format when supplied, or is not a real calendar date. |
| `400` | `INVALID_RECONCILIATION_LEDGER` | Trusted active ledger context did not resolve to a positive safe integer ID. |
| `500` | `PAYROLL_RECONCILIATION_FAILED` | Unexpected failure while producing the status response; the returned code may be a more specific internal error code. |
| `401` / `403` | Platform authentication or Payroll application access denial | The request did not pass the shared API middleware. |

### Operator safety

- `UNAVAILABLE` and `balances: []` mean no balance is available. Do not substitute gross payroll, run counts, journal-link counts, account codes or outbox delivery state.
- A non-zero pending Books posting count is a posting-operation backlog, not a payment backlog.
- A non-zero unresolved Leasing acknowledgement count is notification-delivery work only. Even a posted acknowledgement does not prove provider remittance or settlement.
- A run carrying a journal-entry reference does not prove that role-level amounts, actual journal lines, currency, entity or settlement allocations reconcile.
- Do not create a manual balancing journal, rewrite historical runs, infer missing references or perform production repair/backfill under this endpoint.

See the [Payroll reconciliation operations runbook](../operations/payroll-reconciliation-runbook.md) for source queries and triage steps. Genuine reconciliation remains blocked on the accepted obligation, identity, journal-line and settlement contracts tracked by #615 and #617–#619.

## Source references

- `apps/payroll/app.js` — route and response builder.
- `apps/payroll/db.js` — Payroll run, posting-operation and acknowledgement-outbox schemas.
- `test/integration/payroll/payroll-control-reconciliation.test.js` — response-builder tests.
- `docs/specs/modules/entry-pay.md` §10.1 — canonical current response contract.
