# `erp.leasing` — Architecture & Domain Specification

## 1. System Boundary

`erp.leasing` is a standalone, isolated SQLite operational subledger (`apps/leasing/`) supporting **Lessee**, **Lessor**, and **Novating Employer** workflows without ever mutating `erp.books` SQLite tables directly.

- **`erp.leasing` owns:** Contracts, schedules, assets, multi-party roles (`lease_parties`), credit reviews, AASB 16 / IFRS 16 & ASC 842 measurement schedules, compliance documents (UCC-1, PPSR, insurance), delinquency aging, securitization pools, `NOVATED_PACKAGING` deeds & packaging pools, RBAC role assignments, approval logs, and the transactional outbox (`outbox_events`).
- **`erp.payroll` owns:** Executing pre-tax and post-tax (ECM) salary-packaging deductions on employer pay runs.
- **`erp.books` owns:** Authoritative chart of accounts, double-entry journal postings (`POST /api/v1/ledger-events`), fiscal period locks, GST/FBT reporting accounts, and statutory financial statements.

## 2. Outbox & Idempotency Flow

1. Every financially significant lifecycle transition writes operational state and inserts a pending event into `outbox_events` with a unique `idempotency_key` and `request_id`.
2. `POST /api/v1/outbox/dispatch` (gated by `LEASE_ACCOUNTANT` / `LEASING_ADMIN` in multi-user RBAC mode) dispatches pending events to `erp.books` (`POST /api/v1/ledger-events`) carrying `Idempotency-Key`, `X-Request-Id`, and `X-ERP-Id`.
3. `erp.books` deduplicates by `idempotency_key` and returns the posted `journalEntryId`.

## 3. Core Tables & Extension Profile

- **Core Tables (`apps/leasing/db.js`):** `lease_contracts`, `lease_schedules`, `lease_assets`, `lease_parties`, `lease_payment_lines`, `lease_classifications`, `lease_accounting_schedules`, `lease_loss_schedules`, `lease_options`, `lease_compliance_docs`, `lease_credit_reviews`, `lease_role_assignments`, `lease_approval_logs`, `lease_securitization_pools`, `outbox_events`.
- **`NOVATED_PACKAGING` Extension:** `novated_deeds`, `packaging_deduction_schedules`, `packaging_pool_transactions` (activated when `arrangement_type = 'NOVATED'`).
