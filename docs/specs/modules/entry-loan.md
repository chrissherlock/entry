# Module Specification: `Entry.Loan` (`entry.loan`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.loan` (`loans`)
> **Codebase Path:** `apps/loans/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Home loans, investment mortgages, business debt facilities, variable/fixed interest rate periods, **100% Offset Account linkage** (consuming daily cleared balances from `Entry.Treasury`), daily interest accrual & statement audit engine (exact integer-cent daily interest verification), transfer-impact simulations, and payoff comparisons.
- **Cross-Module Integration:** Consumes daily cleared offset balances from `Entry.Treasury` (`GET /treasury/api/v1/accounts/:id/daily-balances`), emits `loan.*` financial events to `Entry.Books` via `loan_events_outbox`, and feeds deductible/non-deductible interest summaries to `Entry.Tax`.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/loans/<slug>.db`
- **Tables:** `loan_migrations`, `loan_facilities`, `loan_rate_periods`, `loan_offset_links`, `loan_statements`, `loan_daily_schedules`, `loan_events_outbox`, `loan_statement_audits`.

---

## 3. REST API Surface (`/loans/api/v1/*`)
- **Status & Facilities:** `GET /api/v1/status`, `GET/POST /api/v1/facilities`, `POST /api/v1/facilities/:id/rates`, `POST /api/v1/facilities/:id/offsets`, `POST /api/v1/facilities/:id/recompute`, `POST /api/v1/facilities/:id/statements`.
- **Interest Audit & Analytics:** `POST /api/v1/audits/interest-cycle`, `POST /api/v1/audits/transfer-impact`, `POST /api/v1/payoff-compare`.
- **Outbox & Reconciliation:** `POST /api/v1/outbox/enqueue`, `POST /api/v1/outbox/dispatch`, `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules
| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `loan.interest_accrued` | `*` | `5600` Interest Expense | `2400` Loan Principal Payable | `NONE` |
| `loan.repayment` | `*` | `2400` Loan Principal Payable | `1000` Cash at Bank | `NONE` |

---

## 5. Control Accounts, RBAC & UI
- **Control Account:** `2400` Loan Principal Payable (`owner_module_key = 'entry.loan'`).
- **RBAC / SoD (`ADR-0012`):** Standardized 5-tier ladder; `SOD-CRIT-02` (Module Admin + Approver), `SOD-HIGH-03` (Loan Operator + Books Control Override).
- **UI & Onboarding:** Mounted at `/loans`; Discovery blocking anchor `home_loan_mortgage` (`personal_au_household_v1`).


> **Posting-rule register:** The current source-verified cross-module event catalogue, account-role mappings, producer status and known gaps are maintained in the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md).