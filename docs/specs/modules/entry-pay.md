# Module Specification: `Entry.Pay` (`entry.pay`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.pay` (`payroll`)
> **Codebase Path:** `apps/payroll/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Employee payroll runs, CSV payslip/payroll parsing, **7-step Australian Gross-to-Net calculation engine** (ordinary earnings, salary sacrifice / pre-tax novated deductions, PAYG withholding, post-tax deductions, Superannuation Guarantee, net pay), and pay-run state-transition validation (`DRAFT → CALCULATED → APPROVED → POSTED`).
- **Financial Authority Boundary (current implementation):** `createPayrollRun()` calls `ledger.createJournalEntry()` directly and stores the returned journal ID. It does not currently emit payroll outbox events. The standalone gross-to-net calculator and pay-run transition validator are not yet integrated into the persisted `createPayrollRun()` path; Novated deduction components and actual deduction acknowledgements are not yet persisted.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/payroll/<slug>.db`
- **Tables:** `payroll_migrations`, `payroll_runs`, `payroll_lines`, `payroll_calculation_batches`, `payroll_calculation_lines`, `payroll_calculation_deductions`.

---

## 3. REST API Surface (`/payroll/api/v1/*`)
- **Status & Runs:** `GET /api/v1/status`, `GET/POST /api/v1/runs`.
- **Calculation & Validation:** `POST /api/v1/parse-csv`, `POST /api/v1/gross-to-net/calculate`, `POST /api/v1/calculations`, `GET /api/v1/calculations/:id`, `POST /api/v1/pay-runs/validate-transition`.

---

## 4. Payroll journal posting (implemented — direct Books journal)

The new `POST /api/v1/calculations` endpoint persists immutable, idempotent, per-worker gross-to-net calculation snapshots and typed deduction components (including agreement-linked pre-tax Novated and post-tax ECM). It requires explicit effective-dated OTE, SG, PAYG and payroll-tax rule identifiers and explicit PAYG/SG/payroll-tax inputs. The endpoint does not post a journal or create an actual payroll run; it is a calculation artifact for the later posting/acknowledgement contract.

The current direct journal path is not the target Novated payroll contract. The future integration must preserve per-worker and per-component calculations, use explicit configured clearing account roles, and distinguish the payroll journal acknowledgement from the operational event that a particular agreement deduction was withheld. Do not infer provider remittance or profile-pool funding from the payroll journal.

**Source-verified behaviour:** Entry.Pay does not currently emit the three outbox events shown in the legacy table below. `createPayrollRun` calls `ledger.createJournalEntry` directly and stores the resulting journal ID in the payroll run. The actual multi-line allocation is documented in the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). The legacy event names below are planned/recommended only, not active producer contracts.

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `payroll.run_posted` | `*` | `5200` Wages & Salaries Expense | `2200` Payroll & PAYG Clearing | `NONE` |
| `payroll.super_accrued` | `*` | `5250` Superannuation Expense | `2250` Superannuation Payable | `NONE` |
| `payroll.net_disbursed` | `*` | `2200` Payroll & PAYG Clearing | `1000` Cash at Bank | `NONE` |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Clearing Accounts:** `2200` Payroll & PAYG Clearing, `2250` Superannuation Payable.
- **SoD Rules:**
  - `SOD-HIGH-02`: Payroll Processor + Treasury Cash/Reconciliation (ghost-employee disbursement risk)
  - `SOD-HIGH-03`: Payroll Operator + Books Control Override
  - `SOD-CRIT-02`: Module Admin + Approver/Owner on `payroll`
- **UI & Onboarding:** Mounted at `/payroll`; Discovery anchor `primary_net_income` (`personal_au_household_v1`).
