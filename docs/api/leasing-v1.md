# `erp.leasing` — REST API & Ledger Events Reference (`/leasing/api/v1/*`, `leases-api 1.1` / `control-reconciliation 1.1`)

## Core Contract, Outbox & Reconciliation Endpoints
- `GET /leasing/health` — Readiness & service metadata
- `GET /leasing/api/v1/contracts`, `POST /leasing/api/v1/contracts`, `GET /leasing/api/v1/contracts/:id`
- `PATCH /leasing/api/v1/contracts/:id/metadata` — Update `arrangementType`, `structureType`, `accountingStandard`
- `POST /leasing/api/v1/contracts/:id/assets`, `POST /leasing/api/v1/contracts/:id/schedules`, `POST /leasing/api/v1/contracts/:id/loss-schedules`
- `POST /leasing/api/v1/contracts/:id/events` — Transition lifecycle & enqueue outbox event
- `GET /leasing/api/v1/outbox`, `POST /leasing/api/v1/outbox/dispatch` — Dispatches pending events with `sourceSystem: "entry.lease"` and optional `X-Module-Guid`; non-retryable `403 CONTROL_ACCOUNT_OWNER_MISMATCH` responses immediately transition the outbox row to `status: "dead_letter"` (`next_retry_at = NULL`).
- `GET /leasing/api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` — Standardized `control-reconciliation 1.1` endpoint returning live subledger balances for `LEASE_LIABILITY`, `ROU_ASSET`, and `NOVATED_PACKAGING_POOL` alongside pending outbox event counts and amounts for `Entry.Books` Control Account Tie-Out (`ADR-0006`).

## RBAC, Credit & Audit Endpoints
- `POST /leasing/api/v1/roles` — Assign leasing role (`LEASING_ORIGINATOR`, `CREDIT_COMMITTEE_APPROVER`, `LEASE_ACCOUNTANT`, `NOVATED_PACKAGING_ADMIN`, `LEASING_AUDITOR`, `BOOK_OWNER`, etc.) with optional `approvalLimitCents`
- `GET /leasing/api/v1/approvals` — Immutable approval & audit log
- `POST /leasing/api/v1/contracts/:id/credit-reviews` & `POST /leasing/api/v1/credit-reviews/:id/approve`
- `POST /leasing/api/v1/contracts/:id/audit-review` — Independent `LEASING_AUDITOR` review

## Accounting, Analytics & Tax Guardrail Endpoints
- `POST /leasing/api/v1/contracts/:id/classify` — Compute & persist AASB 16 / IFRS 16 or ASC 842 classification & schedule
- `POST /leasing/api/v1/contracts/:id/cpi-reset` — Apply CPI rent reset (remeasures under AASB 16; variable expense under ASC 842)
- `POST /leasing/api/v1/analytics/lease-vs-buy` — Adjusted Discount Rate (ADR) & NPV Lease-vs.-Borrow-to-Buy calculator
- `POST /leasing/api/v1/analytics/lessor-yield` — Pre-tax/After-tax IRR & SLV/TV percentage table generator
- `POST /leasing/api/v1/analytics/true-lease-check` — US Rev. Proc. 75-21 & IRC §467 uneven rent check

## Servicing, Compliance, Securitization & Novated Endpoints
- `POST /leasing/api/v1/contracts/:id/compliance-docs`, `GET /leasing/api/v1/compliance/expiring?withinDays=30`
- `POST /leasing/api/v1/contracts/:id/payment-lines`, `GET /leasing/api/v1/collections/aging`
- `POST /leasing/api/v1/securitization/pools`
- `POST /leasing/api/v1/contracts/:id/novated-deed`, `POST /leasing/api/v1/novated-deeds/:id/schedules`, `POST /leasing/api/v1/novated-deeds/:id/pool`, `POST /leasing/api/v1/novated-deeds/:id/revert`

## Authoritative `erp.books` Ledger Event Types (`POST /api/v1/ledger-events`)
`LEASE_COMMENCED`, `LEASE_RENT_BILLED`, `LEASE_PERIOD_ACCRUAL`, `LEASE_PAYMENT_SETTLED`, `LEASE_MODIFIED_OR_REMEASURED`, `LEASE_CASUALTY_OR_TERMINATED`, `LEASE_RESIDUAL_DISPOSED`, `LEASE_CREDIT_ADJUSTMENT`, `LEASE_NOVATED_DEDUCTION_POSTED`, `LEASE_PACKAGING_POOL_DISBURSED`, `LEASE_NOVATION_REVERTED`.
