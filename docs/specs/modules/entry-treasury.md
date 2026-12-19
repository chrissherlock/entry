# Module Specification: `Entry.Treasury` (`entry.treasury`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.treasury` (`treasury`)
> **Codebase Path:** `apps/treasury/`
> **Governing ADRs:** [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0008](../../adr/0008-cross-module-domain-ownership-matrix.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** Bank institutions, bank/offset/credit-card accounts, statement transaction ingestion, daily cleared balance snapshots (feeding `Entry.Loan` offset calculations), virtual sinking-fund buckets, outbound payment initiation & 4-eyes approval, and short-term cash flow forecasting.
- **Financial Authority Boundary:** Emits cleared cash movements to `Entry.Books` via `treasury_events_outbox` → `POST /api/v1/ledger-events`; never mutates `books.db` directly.

---

## 2. Storage & Database Schema
- **Database:** `data/apps/treasury/<slug>.db`
- **Tables:** `treasury_institutions`, `treasury_accounts`, `treasury_transactions`, `treasury_daily_balances`, `treasury_virtual_buckets`, `treasury_payments`, `treasury_events_outbox`.

---

## 3. REST API Surface (`/treasury/api/v1/*`)
- **Health & Accounts:** `GET /health`, `GET/POST /api/v1/accounts`, `POST /api/v1/transactions`, `GET /api/v1/accounts/:id/daily-balances`.
- **Cash Management:** `POST /api/v1/buckets`, `POST /api/v1/payments`, `POST /api/v1/payments/:id/approve`, `POST /api/v1/forecast`.
- **Outbox & Reconciliation:** `POST /api/v1/outbox/dispatch`, `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD`.

---

## 4. Trusted Outbox Events & Recommended Posting Rules

**Implementation status:** The table below is a legacy recommendation, not an authoritative list of active producer events. For current source-verified event names, journal derivation, producer status and gaps, see the [Cross-Module Accounting Posting Rules Register](../accounting-posting-rules-register.md). Do not treat a Books handler or a recommended row as proof that this module currently emits the event.

| Event Type | Role Scope | Default Debit | Default Credit | Tax Treatment |
| :--- | :---: | :--- | :--- | :--- |
| `treasury.bank_receipt` | `*` | `1000` Cash at Bank | `4000` Operating Revenue | `NONE` |
| `treasury.bank_disbursement` | `*` | `5100` Operating Expenses | `1000` Cash at Bank | `NONE` |
| `treasury.bank_fee` | `*` | `5500` Bank & Finance Fees | `1000` Cash at Bank | `NONE` |

---

## 5. Control Accounts, RBAC & SoD (`ADR-0012`)
- **Specialist Domain Roles (`treasury`):**
  - `cash_handler` (Receipts & Disbursements)
  - `bank_reconciler` (Statement Reconciliation Only)
- **Critical & High SoD Rules:**
  - `SOD-HIGH-01`: Payables Creator + Treasury Cash/Reconciliation
  - `SOD-HIGH-02`: Payroll Processor + Treasury Cash/Reconciliation
  - `SOD-HIGH-04`: Treasury Cash Handler + Bank Reconciler (intra-module lapping risk)
- **UI & Onboarding:** Mounted at `/treasury`; Discovery blocking anchor `primary_bank_balance` / `business_operating_bank`.
