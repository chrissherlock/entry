# Entry.Pay v1 API reference

**Base path:** `/payroll/api/v1`  
**Canonical module contract:** [Entry.Pay Module Specification](../specs/modules/entry-pay.md)  
**Current reconciliation boundary:** The endpoint reports a ledger-scoped gross-payroll operational measure in the resolved Books functional currency. It excludes legacy unknown-currency and mismatched-currency runs from the amount and reports their counts. It is not a genuine obligation settlement or Books control-account tie-out.

## Authentication and scope

All `/payroll/api/v1/*` routes are behind the platform's authenticated Payroll application middleware. The reconciliation endpoint uses the active ledger resolved from the trusted request context. It does not accept a caller-selected `ledgerId`, entity reference or currency override. `moduleGuid` is accepted only as correlation/display metadata and does not alter ledger or currency authority.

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
  "asOfDate": "2026-12-27",
  "moduleKey": "entry.pay",
  "moduleGuid": null,
  "balances": [
    {
      "controlAccountRole": "PAYROLL_CLEARING",
      "currency": "AUD",
      "currencyStatus": "REVIEW_REQUIRED",
      "unknownCurrencyRunCount": 1,
      "currencyMismatchRunCount": 1,
      "subledgerBalanceCents": 10000,
      "subledgerBalance": 100.00,
      "activeContractCount": 3,
      "pendingOutboxCount": 0,
      "pendingOutboxNetCents": 0,
      "pendingOutboxNetAmount": 0
    }
  ]
}
```

The example is illustrative: only same-ledger runs whose persisted currency exactly matches the server-resolved Books ledger currency contribute to `subledgerBalanceCents`. Unknown and mismatched runs remain visible through their separate counts and force `REVIEW_REQUIRED`.

### Field definitions

| Field | Source / meaning | Interpretation boundary |
|---|---|---|
| `balances[].currency` | Server-resolved active Books ledger functional currency. | No caller override, default or Catalog mirror is authoritative. |
| `balances[].currencyStatus` | `VERIFIED` only when no same-ledger run has unknown or mismatched currency; otherwise `REVIEW_REQUIRED`. | A review state, not a genuine Books control-account reconciliation result. |
| `balances[].unknownCurrencyRunCount` | Same-ledger runs with `currency_verified != 1` or missing/blank currency, including historical rows that contain an unverified default. | Legacy currency remains unknown; do not infer or backfill. |
| `balances[].currencyMismatchRunCount` | Same-ledger runs marked verified whose nonblank currency differs from the active Books ledger currency. | Mismatched runs are excluded from the reported amount and require review. |
| `balances[].subledgerBalanceCents` | Sum of `total_gross_cents` for same-ledger runs through the cutoff with `currency_verified = 1` and currency exactly matching the active ledger currency. | Operational gross-payroll measure only; not an obligation balance, settlement balance or GL control-account tie-out. |
| `balances[].activeContractCount` | Count of same-ledger Payroll run rows through the cutoff date, including unknown/mismatched currency rows. | Historical field name; it counts runs, not contracts or liabilities. |
| `balances[].pendingOutboxCount` / `pendingOutboxNetCents` | Currently fixed at zero by this response builder. | Does not claim no pending posting or acknowledgement work exists. |

The current response builder does not expose posting-operation or acknowledgement backlog counts; the corresponding compatibility fields remain zero and must not be interpreted as evidence that no work is pending.

### Errors

| HTTP | Code | Meaning |
|---:|---|---|
| `409` | `PAYROLL_LEDGER_CURRENCY_UNAVAILABLE` | The server-resolved Books ledger has no verified functional currency. |
| `409` | `PAYROLL_RECONCILIATION_AMOUNT_UNSAFE` | The matching-currency gross total exceeds the safe integer-cent range. |
| `401` / `403` | Platform authentication or Payroll application access denial | The request did not pass the shared API middleware. |

### Operator safety

- `REVIEW_REQUIRED` means one or more same-ledger runs have unknown or mismatched currency. The reported amount includes only verified same-currency rows; do not treat it as complete.
- A non-zero pending Books posting count is a posting-operation backlog, not a payment backlog.
- A non-zero unresolved Leasing acknowledgement count is notification-delivery work only. Even a posted acknowledgement does not prove provider remittance or settlement.
- A run carrying a journal-entry reference does not prove that role-level amounts, actual journal lines, entity or settlement allocations reconcile. The gross-payroll measure is not a settlement balance.
- Do not create a manual balancing journal, rewrite historical runs, infer missing references or perform production repair/backfill under this endpoint.

See the [Payroll reconciliation operations runbook](../operations/payroll-reconciliation-runbook.md) for source queries and triage steps. Genuine reconciliation remains blocked on the accepted obligation, identity, journal-line and settlement contracts tracked by #615 and #617–#619.

## Source references

- `apps/payroll/app.js` — route and response builder.
- `apps/payroll/db.js` — Payroll run, posting-operation and acknowledgement-outbox schemas.
- `test/integration/payroll/payroll-currency-reconciliation.test.js` — ledger scoping and currency status tests.
- `test/integration/payroll/payroll-currency-integrity.test.js` — calculation/posting currency enforcement tests.
- `docs/specs/modules/entry-pay.md` §10.1 — canonical current response contract.
