# Module Specification: `Entry.Tax` (`entry.tax`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.tax` (`tax`)
> **Codebase Path:** `apps/tax/`
> **Governing ADRs:** [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0009](../../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Australian statutory tax periods (FY / BAS / IAS), lodgement lifecycle (`OPEN → REVIEW → LOCKED → LODGED`), ingestion of deductible vs. non-deductible loan interest summaries (including redraw/mixed-purpose loan apportionment from `Entry.Loan`), CGT parcel tracking, FBT / novated salary-packaging records, tax workpapers, and immutable accountant **Review Packs**.
- **Financial Authority Boundary:** Reads authoritative GL balances from `Entry.Books` and subledger tax summaries from `Entry.Loan` / `Entry.Lease` / `Entry.Investments`; never mutates historical GL journals.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/tax/<slug>.db`
- **Tables:** `tax_periods`, `loan_interest_tax_summaries`, `cgt_parcels`, `fbt_packaging_records`, `employee_vehicle_gst_component_assessments`, `employee_vehicle_fbt_assessments`, their immutable decision tables, `tax_review_packs`.

---

## 3. REST API Surface (`/tax/api/v1/*`)
- **Health:** `GET /health`
- **Periods & Workpapers:** `POST /api/v1/periods`, `PATCH /api/v1/periods/:id/status`, `POST /api/v1/loan-interest-summaries/ingest`, `GET /api/v1/periods/:id/workpaper`, `POST /api/v1/periods/:id/review-pack`.
- **Employee-vehicle tax evidence:** `POST/GET /api/v1/employee-vehicle/gst-component-assessments`, `POST /api/v1/employee-vehicle/gst-component-assessments/:id/decision`, `POST/GET /api/v1/employee-vehicle/fbt-assessments`, `POST /api/v1/employee-vehicle/fbt-assessments/:id/decision`.

---

## 4. Accounting boundary — no tax-module posting producer verified

Entry.Tax currently reads authoritative Books balances and prepares tax workpapers/review packs. No tax outbox producer or dispatcher was found in the current implementation. Books owns GST/BAS journals. The `tax.bas_settlement` row below is a recommendation only, not an implemented event contract. See the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `tax.bas_settlement` | `*` | `2100` GST Collected | `1000` Cash at Bank | `NONE` |

---

## 5. Employee-vehicle GST and FBT evidence snapshots

Entry.Tax now persists immutable, idempotent, independently approved assessment snapshots:

- GST is assessed per invoice component, not per whole packaging account. The snapshot records the arrangement form (full/split-full novation, partial novation or reimbursement), supplier GST registration and the employer claimant's GST registration, who received the supply, taxable-supply status, tax-invoice/waiver evidence, creditable-purpose and input-taxed-activity percentages, invoice gross/GST, car-limit cap where relevant, the assessor's explicit outcome and assessed ITC amount.
- The service rejects a positive ITC amount where the supplier registration and employer claimant registration, taxable-supply, recipient, tax-invoice or creditable-purpose facts do not support it. Partial novation requires an evidenced taxable supply to the employer; reimbursement requires an evidenced purchase on behalf of the employee. It does not infer a credit amount from a payroll deduction or from the employer's payment alone.
- FBT is recorded as a versioned per-agreement/per-FBT-year snapshot. Gross taxable value, taxable value, employee contribution, pre-tax salary sacrifice, post-tax recipient contribution, FBT payable and the pre-gross-up taxable-value contribution for later RFBA aggregation are separate fields. An exempt EV can therefore have zero FBT payable and a non-zero RFBA contribution.
- Both assessment types retain calculation inputs/outputs, rule/calculation versions, exact `sourceReferences`, source evidence, rationale and assessor. FBT rates are stored in basis points; `grossUpRateScaled` uses a fixed denominator of 1,000,000 (for example, 2.0802 is stored as 2,080,200). A separate immutable decision requires an independent approver. Locked/lodged periods reject new assessments.
- These endpoints persist and govern evidence-backed assessment results; they do **not** currently calculate statutory/operating-cost FBT or GST entitlement automatically. The assessor supplies the result and supporting calculation snapshot. Employer-level RFBA aggregation across all relevant benefits remains a separate employer-level service responsibility. RFBA is not a journal.
- Books remains responsible for any employer FBT expense/liability journal. No tax event or journal is emitted by these assessment endpoints.

Authoritative source references include [ATO GST and vehicles purchased under novated leases](https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/in-detail/your-industry/motor-vehicle-and-transport/gst-and-vehicles-purchased-under-novated-leases), [ATO taxable value of a car fringe benefit](https://www.ato.gov.au/businesses-and-organisations/hiring-and-paying-your-workers/fringe-benefits-tax/types-of-fringe-benefits/fbt-on-cars-other-vehicles-parking-and-tolls/cars-and-fbt/taxable-value-of-a-car-fringe-benefit), [ATO FBT rates and thresholds](https://www.ato.gov.au/tax-rates-and-codes/fringe-benefits-tax-rates-and-thresholds), and [ATO salary sacrificing](https://www.ato.gov.au/Business/Fringe-benefits-tax/Salary-sacrificing/). Effective source versions must be recorded with each assessment.

## 6. Control Accounts, RBAC & SoD (ADR-0012)
- **Tax Accounts:** `2100` GST Collected, `2110` GST Paid (Input Tax Credits, contra-liability).
- **SoD Rules:**
  - `SOD-HIGH-06`: Tax Filer (`operator`/`approver`/`owner`) + Books Control Override (`owner`/`control_overrider`)
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `tax`
- **UI & Companion Specs:** Mounted at `/tax`; see [cash-basis-gst-and-bas-adjustments.md](../cash-basis-gst-and-bas-adjustments.md) and [tax-jurisdictions-spec.md](../tax-jurisdictions-spec.md).
