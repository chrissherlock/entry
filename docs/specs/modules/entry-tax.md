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
- **Tables:** `tax_periods`, `loan_interest_tax_summaries`, `cgt_parcels`, `fbt_packaging_records`, `tax_review_packs`.

---

## 3. REST API Surface (`/tax/api/v1/*`)
- **Health:** `GET /health`
- **Periods & Workpapers:** `POST /api/v1/periods`, `PATCH /api/v1/periods/:id/status`, `POST /api/v1/loan-interest-summaries/ingest`, `GET /api/v1/periods/:id/workpaper`, `POST /api/v1/periods/:id/review-pack`.

---

## 4. Accounting boundary — no tax-module posting producer verified

Entry.Tax currently reads authoritative Books balances and prepares tax workpapers/review packs. No tax outbox producer or dispatcher was found in the current implementation. Books owns GST/BAS journals. The `tax.bas_settlement` row below is a recommendation only, not an implemented event contract. See the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `tax.bas_settlement` | `*` | `2100` GST Collected | `1000` Cash at Bank | `NONE` |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Tax Accounts:** `2100` GST Collected, `2110` GST Paid (Input Tax Credits, contra-liability).
- **SoD Rules:**
  - `SOD-HIGH-06`: Tax Filer (`operator`/`approver`/`owner`) + Books Control Override (`owner`/`control_overrider`)
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `tax`
- **UI & Companion Specs:** Mounted at `/tax`; see [cash-basis-gst-and-bas-adjustments.md](../cash-basis-gst-and-bas-adjustments.md) and [tax-jurisdictions-spec.md](../tax-jurisdictions-spec.md).
