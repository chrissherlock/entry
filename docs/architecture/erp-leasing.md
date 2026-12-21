# `erp.leasing` — Architecture & Domain Specification

## 1. System Boundary

`erp.leasing` is a standalone, isolated SQLite operational subledger (`apps/leasing/`) supporting **Lessee**, **Lessor**, and **Novating Employer** workflows without ever mutating `erp.books` SQLite tables directly.

- **`erp.leasing` owns:** Contracts, schedules, assets, multi-party roles (`lease_parties`), credit reviews, AASB 16 / IFRS 16 & ASC 842 measurement schedules, compliance documents (UCC-1, PPSR, insurance), delinquency aging, securitization pools, `NOVATED_PACKAGING` deeds & packaging pools, RBAC role assignments, approval logs, and the transactional outbox (`outbox_events`).
- **`erp.payroll` owns:** Executing pre-tax and post-tax (ECM) salary-packaging deductions on employer pay runs.
- **`erp.books` owns:** Authoritative chart of accounts, double-entry journal postings (`POST /api/v1/ledger-events`), fiscal period locks, GST/FBT reporting accounts, and statutory financial statements.

## 2. Outbox, Control Account Ownership & Subledger Reconciliation (`leases-api 1.1` / `control-reconciliation 1.1`)

1. Every financially significant lifecycle transition writes operational state and inserts a pending event into `outbox_events` with a unique `idempotency_key` and `request_id`.
2. `POST /api/v1/outbox/dispatch` (gated by `LEASE_ACCOUNTANT` / `LEASING_ADMIN` in multi-user RBAC mode) dispatches pending events to `erp.books` (`POST /api/v1/ledger-events`) carrying `sourceSystem: "entry.lease"`, `Idempotency-Key`, `X-Request-Id`, `X-ERP-Id`, and optional `X-Module-Guid`.
3. `erp.books` deduplicates by `idempotency_key`, verifies that every touched control account is owned by `entry.lease` (and matching `owner_module_guid` if pinned), and returns the authoritative acknowledgement pair: `eventId` (the Books `ledger_events_inbox` record) and `journalEntryId` (the resulting Books journal). The Leasing outbox persists these separately as `ledger_event_id` and `journal_entry_id`; a timeout retry with the original idempotency key returns the same pair.
3A. **Books acknowledgement identity:** The source outbox row ID, Books `eventId` and Books `journalEntryId` are three distinct identifiers. Leasing must retain both Books IDs and expose them separately in event history and recovery/reconciliation views. Any linked reversal that refers to the original Books ledger event uses its Books `eventId`, never the source outbox ID or journal ID as a substitute.
4. **Dead-Letter Handling:** If `erp.books` rejects an event with `403 CONTROL_ACCOUNT_OWNER_MISMATCH` (`details.nonRetryable: true`), the outbox dispatcher immediately marks the row `dead_letter` (with `next_retry_at = NULL`) instead of endlessly retrying a misconfigured target account.
5. **Control Account Tie-Out (`GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD`):** `erp.leasing` computes live subledger balances for `LEASE_LIABILITY`, `ROU_ASSET`, and `NOVATED_PACKAGING_POOL` plus pending outbox counts/amounts so `Entry.Books` (`GET /api/v1/reports/control-account-tie-out`) can verify `$0.00` GL-to-subledger variance and isolate manual overrides.

## 3. Core Tables & Extension Profile

- **Core Tables (`apps/leasing/db.js`):** `lease_contracts`, `lease_schedules`, `lease_assets`, `lease_parties`, `lease_payment_lines`, `lease_classifications`, `lease_accounting_schedules`, `lease_loss_schedules`, `lease_options`, `lease_compliance_docs`, `lease_credit_reviews`, `lease_role_assignments`, `lease_approval_logs`, `lease_securitization_pools`, `outbox_events`.
- **`NOVATED_PACKAGING` Extension:** `novated_deeds`, `packaging_deduction_schedules`, `packaging_pool_transactions` (activated when `arrangement_type = 'NOVATED'`).
