# Module Specification: `Entry.Lease` (`entry.lease`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.lease` (`leases`)
> **Codebase Path:** `apps/leasing/` (canonical per [ADR-0011](../../adr/0011-canonical-lease-module-consolidation.md); `/leases` is a deprecation adapter)
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0011](../../adr/0011-canonical-lease-module-consolidation.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Commercial & equipment lease contracts (`LESSEE` / `LESSOR`), AASB 16 / IFRS 16 / ASC 842 classification and Right-of-Use (ROU) / Lease Liability amortization schedules, CPI resets, compliance documents, credit reviews & 4-eyes approvals, securitization pools, lease-vs-buy & lessor yield analytics, and Australian **Salary-Packaged Novated Leases** (deeds, packaging deduction schedules, packaging pool transactions, FBT/ECM).
- **Financial Authority Boundary:** Never writes directly to `books.db`. All financial consequences are enqueued atomically in `outbox_events` and dispatched via `POST /api/v1/ledger-events` with `X-Module-Guid` and `Idempotency-Key`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/leasing/<slug>.db`
- **Tables:** `lease_contracts`, `lease_assets`, `lease_schedules`, `lease_loss_schedules`, `outbox_events`, `lease_parties`, `lease_payment_lines`, `lease_classifications`, `lease_accounting_schedules`, `lease_options`, `lease_compliance_docs`, `lease_credit_reviews`, `lease_role_assignments`, `lease_approval_logs`, `lease_securitization_pools`, `novated_deeds`, `packaging_deduction_schedules`, `packaging_pool_transactions`.

---

## 3. REST API Surface (`/leasing/api/v1/*`)
- **Contracts & Assets:** `GET/POST /api/v1/contracts`, `GET/PATCH /api/v1/contracts/:id`, `PATCH /api/v1/contracts/:id/metadata`, `POST /api/v1/contracts/:id/{assets,schedules,loss-schedules,payment-lines,classify,cpi-reset,compliance-docs}`.
- **Governance & Credit:** `POST /api/v1/roles`, `GET /api/v1/approvals`, `POST /api/v1/contracts/:id/credit-reviews`, `POST /api/v1/credit-reviews/:id/approve`, `POST /api/v1/contracts/:id/audit-review`, `GET /api/v1/compliance/expiring`, `GET /api/v1/collections/aging`, `POST /api/v1/securitization/pools`.
- **Novated Leasing:** `POST /api/v1/contracts/:id/novated-deed`, `POST /api/v1/novated-deeds/:id/{schedules,pool,revert}`.
- **Analytics:** `POST /api/v1/analytics/{lease-vs-buy,lessor-yield,true-lease-check}`.
- **Outbox & Recovery (`ADR-0010`):** `GET /api/v1/outbox`, `GET /api/v1/outbox/recovery`, `POST /api/v1/outbox/dispatch`, `POST /api/v1/outbox/:id/{replay,correct}`, `POST /api/v1/contracts/:id/events`, `POST /api/v1/contracts/:id/events/:outboxId/reverse`.
- **Subledger Tie-Out (`ADR-0006`):** `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` (reports `LEASE_LIABILITY`, `ROU_ASSET`, `NOVATED_PACKAGING_POOL` + pending outbox amounts).

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | GST Variant (`gstRegistered = true`) |
| :--- | :---: | :--- | :--- | :--- |
| `lease.commenced` | `LESSEE` | `1650` ROU Asset | `2450` Lease Liability | — |
| `lease.payment_due` | `LESSEE` | `2450` Lease Liability | `1000` Cash at Bank | `TAX_INCLUSIVE` 10% → `2110` GST Paid |
| `lease.interest_accrued` | `LESSEE` | `5600` Interest Expense | `2450` Lease Liability | — |
| `lease.rou_amortized` | `LESSEE` | `5400` Depreciation/Amort. | `1650` ROU Asset | — |
| `novated.deduction` | `*` | `1260` Novated Packaging Pool | `2200` Payroll Clearing | — |

---

## 5. Control Accounts, RBAC & UI
- **Control Accounts (`owner_module_key = 'entry.lease'`):** `1650` Right-of-Use Asset, `2450` Lease Liability, `1260` Novated Packaging Pool.
- **RBAC / SoD (`ADR-0012`):** Standardized 5-tier ladder; `SOD-CRIT-02` (Module Admin + Approver), `SOD-HIGH-03` (Lease Operator + Books Control Override).
- **UI & Onboarding:** Mounted at `/leasing` (and `/leases` redirect); Discovery anchor `novated_car_lease` (`personal_au_household_v1`).
- **Companion Spec:** [leasing-accounting-profiles.md](../leasing-accounting-profiles.md).
