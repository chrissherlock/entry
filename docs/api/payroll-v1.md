# Entry.Pay v1 API reference

- **Base path:** `/payroll/api/v1`.
- **Canonical module contract:** [Entry.Pay Module Specification](../specs/modules/entry-pay.md).
- **Reconciliation boundary:** The endpoint derives liability control balances strictly from immutable Payroll obligations correlated to committed Books journal lines. Cumulative gross payroll is never published as a GL control balance.

## Authentication and scope

All `/payroll/api/v1/*` routes run behind the platform's authenticated Payroll middleware. The reconciliation endpoint uses the server-resolved active Books ledger, functional currency, and verified `accountingScope.entityRef`. Caller-selected `ledgerId`, entity overrides, and currency overrides are rejected. `moduleGuid` is correlation metadata only.

## Payroll control-balance reconciliation

### Request

```http
GET /payroll/api/v1/reconciliation/control-balances
GET /payroll/api/v1/reconciliation/control-balances?asOf=2026-12-28
```

| Parameter | Required | Contract |
|---|---:|---|
| `asOf` | No | Strict real calendar date in `YYYY-MM-DD` format. Defaults to current UTC date. Invalid calendar dates return `400`. |

### Response

```json
{
  "asOfDate": "2026-12-28",
  "ledgerId": 1,
  "entityRef": "ae_0123456789abcdef0123456789abcdef",
  "currency": "AUD",
  "moduleKey": "entry.pay",
  "moduleGuid": null,
  "reconciliationStatus": "IN_BALANCE",
  "balances": [
    {
      "controlAccountRole": "PAYG_WITHHOLDING_LIABILITY",
      "accountId": 2120,
      "currency": "AUD",
      "status": "IN_BALANCE",
      "postedObligationCents": 80000,
      "postedSettledNetCents": 25000,
      "subledgerBalanceCents": 55000,
      "subledgerBalance": 550.00,
      "booksControlBalanceCents": 55000,
      "varianceCents": 0,
      "evidence": [
        {
          "obligationRef": "obl_0123456789abcdef",
          "payrollPostingLineRef": "ppl:b1:2:PAYG_WITHHOLDING_PAYABLE",
          "booksJournalEntryId": 101,
          "booksJournalLineId": 404,
          "amountCents": 40000,
          "expectedOutstandingCents": 15000,
          "settlementEvidence": []
        }
      ]
    }
  ],
  "operationalMetrics": {
    "payrollRunCount": 2,
    "verifiedSameCurrencyGrossCents": 400000,
    "currencyStatus": "VERIFIED",
    "unknownCurrencyRunCount": 0,
    "currencyMismatchRunCount": 0,
    "legacyUnreconciledRunIds": [],
    "unclassifiedObligationCount": 0,
    "pendingPostingOperationCount": 0,
    "pendingAcknowledgementOutboxCount": 0,
    "pendingSettlementEventCount": 0,
    "disputedSettlementEventCount": 0
  }
}
```

### Field definitions

| Field | Source and meaning | Interpretation boundary |
|---|---|---|
| `reconciliationStatus` | Conservative status precedence (`UNAVAILABLE`, `OUT_OF_BALANCE`, `PENDING`, `IN_BALANCE`). | Any legacy run, missing provenance, or disputed settlement forces `UNAVAILABLE`. |
| `balances[].controlAccountRole` | Canonical liability role from accepted `#618` obligations. | Never emits a fabricated `PAYROLL_CLEARING` aggregate. |
| `balances[].subledgerBalanceCents` | Posted obligation cents less confirmed settlement allocations plus return restorations. | Derived from immutable obligation and settlement rows only. |
| `balances[].booksControlBalanceCents` | Net credit balance from committed Books `journal_lines` through `asOfDate`. | Compared in exact integer cents against `subledgerBalanceCents`. |
| `balances[].varianceCents` | Exact integer difference `booksControlBalanceCents - subledgerBalanceCents`. | Non-zero variance triggers `OUT_OF_BALANCE`. |
| `balances[].evidence` | Exact `obligationRef`, `payrollPostingLineRef`, Books line IDs, and settlement refs. | Every reported balance is reproducible from committed records. |
| `operationalMetrics.payrollRunCount` | Count of same-ledger Payroll run rows through `asOfDate`. | Operational run count only. |
| `operationalMetrics.verifiedSameCurrencyGrossCents` | Sum of `total_gross_cents` for verified same-currency runs through `asOfDate`. | Operational gross-payroll measure only, never a GL control balance. |
| `operationalMetrics.pendingAcknowledgementOutboxCount` | Unsent Leasing deduction notification rows. | Notification delivery backlog only, never settlement evidence. |

### Errors

| HTTP | Code | Meaning |
|---:|---|---|
| `400` | `PAYROLL_INVALID_AS_OF_DATE` | The `asOf` parameter is not a real `YYYY-MM-DD` calendar date. |
| `409` | `PAYROLL_LEDGER_CURRENCY_UNAVAILABLE` | The resolved Books ledger has no verified functional currency. |
| `409` | `PAYROLL_RECONCILIATION_AMOUNT_UNSAFE` | The matching-currency gross total exceeds the safe integer-cent range. |
| `401` / `403` | Platform authentication or Payroll access denial | The request did not pass shared API middleware. |

### Operator safety

- `UNAVAILABLE` indicates missing obligation provenance, legacy runs, unknown currency, or disputed evidence. Never assume a zero balance.
- `PENDING` indicates verified settlement evidence or a posting operation awaiting Books commit. Existing liabilities stay outstanding until committed.
- `OUT_OF_BALANCE` indicates a confirmed integer-cent difference between obligation balances and committed Books control-account lines.
- Operational acknowledgement counts track Leasing notifications only and never prove payment or provider remittance.

## Source references

- `apps/payroll/app.js` — route and response builder.
- `apps/payroll/obligation-subledger.js` — obligation correlation, settlement lifecycle, and reconciliation derivation.
- `test/integration/payroll/payroll-control-balance-reconciliation-api.test.js` — HTTP API reconciliation tests.
- `test/integration/payroll/payroll-currency-reconciliation.test.js` — ledger scoping and legacy currency tests.
- `docs/specs/modules/entry-pay.md` — canonical module specification.
