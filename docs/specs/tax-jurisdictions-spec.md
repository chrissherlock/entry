# Supported Tax Jurisdictions, Presets & Test Vectors (`#15`)

## 1. Supported Jurisdictions & Verification Status

| Jurisdiction | Tax System | Default Presets | Status | Authoritative Guidance Reference |
|---|---|---|---|---|
| **Australia (`AU`)** | GST / BAS | `GST` (10%, sales and purchases), `GST_CAP` (10%, capital purchases only), `GST_FREE` (0%, GST-free), `INPUT_TAXED` (0%, input-taxed), `BAS_EXCL` (0%, outside BAS scope) | **Verified** | ATO *GST and BAS reporting* (1/11th inclusive GST extraction; G1, 1A, 1B summary boxes) |
| **United Kingdom (`UK`)** | VAT | `STD` (20% Standard), `RED` (5% Reduced), `ZERO` (0% Zero-Rated), `EXEMPT` (0% Exempt) | **Verified** | HMRC *VAT Notice 700* (VAT fraction 1/6th for 20% inclusive; 1/21st for 5% inclusive) |
| **United States (`US`)** | State/Local Sales Tax | Configurable exclusive rates (e.g., `SALES` 8.25%, `EXEMPT` 0%) | **Verified (single-rate per code)** | State sales tax exclusive calculation on net taxable sales |
| **Custom / Other** | User-Defined Tax Codes | User-configured `rateBps` (0–10000), inclusive or exclusive, recoverable/non-recoverable | **Configurable (unverified for statutory filing)** | Operator-configured |

### Explicit Scope Limits
- Entry computes line-level indirect taxes in **integer cents** using standard half-up rounding (`Math.round`).
- Multi-jurisdiction US nexus lookups (state + county + city district auto-determination by postal code) and direct electronic filing (ATO SBR, HMRC MTD API) are **not** included.
- **Effective-Date Immutability:** Updating a tax code's rate (`updateTaxCode`) applies to *future* transactions only; historical posted journal lines retain the exact tax amount and tax code recorded on their original transaction date.

---

### Tax classification is not rate equivalence

A numeric rate is a measurement input, not a complete tax classification. In particular, zero-rate codes can have different statutory and reporting meanings. For Australian GST configuration, GST-free, input-taxed and out-of-scope classifications must retain distinct tax-code identities through the source transaction, Books posting and tax reporting. Do not infer that two codes are equivalent merely because both currently have a rate of zero. The actual configured code identifiers and report categories are authoritative.

Receivables records the selected tax code on each invoice line. Books validates the code against the active ledger configuration and derives the taxable base from those configured codes. See [ADR-0013](../adr/0013-line-level-tax-classification-for-receivables.md).

## 2. Dated Test Vectors (`test/tax-presets-vectors.test.js`)

| Vector | Jurisdiction | Effective Date | Inputs | Expected Net | Expected Tax | Expected Gross |
|---|---|---|---|---|---|---|
| `AU-01` | AU GST (`GST` 10% inclusive) | `2026-07-15` | Sale `$110.00` inclusive | `$100.00` | `$10.00` (1A) | `$110.00` (G1) |
| `AU-02` | AU GST (`GST` 10% exclusive) | `2026-07-20` | Purchase `$250.00` exclusive | `$250.00` | `$25.00` (1B) | `$275.00` |
| `AU-03` | AU Rounding & Reversal | `2026-08-01` | Inclusive `$10.00` (10% -> `$0.91` GST) + void reversal | `$0.00` net | `$0.00` net | `$0.00` net |
| `UK-01` | UK VAT (`STD` 20% inclusive) | `2026-07-15` | Sale `£120.00` inclusive | `£100.00` | `£20.00` | `£120.00` |
| `UK-02` | UK VAT (`RED` 5% exclusive) | `2026-07-18` | Sale `£200.00` exclusive | `£200.00` | `£10.00` | `£210.00` |
| `US-01` | US Sales Tax (8.25% exclusive) | `2026-07-15` | Sale `$100.00` exclusive | `$100.00` | `$8.25` | `$108.25` |
| `EFF-01` | Effective-Date Rate Change | `2026-07-01` vs `2026-10-01` | Post at 10% in Q1, change rate to 12.5%, post in Q2 | Q1 retains 10% (`$10.00`), Q2 uses 12.5% (`$12.50`) | — | — |


## Effective-dated tax-code provenance

Tax-code rates and classifications are versioned in Books by effective date. Changes append a new version and cannot be backdated; invoice preparation captures the version effective on the invoice date, and Books revalidates that version when the outbox event is dispatched. Credit memos use the original posted invoice-line allocation even if the current tax-code rate or active state has since changed. Existing codes without history receive an explicitly marked `legacy_baseline_unknown` version; this is not evidence of historical rates. See [ADR-0015](../adr/0015-effective-dated-tax-code-provenance.md).
