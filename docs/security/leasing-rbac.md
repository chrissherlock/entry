# `erp.leasing` — RBAC & Segregation of Duties (SoD) Guide

Implemented in `apps/leasing/rbac.js`.

## 1. Roles
- `LEASING_ADMIN`, `LEASING_ORIGINATOR`, `CREDIT_UNDERWRITER`, `CREDIT_COMMITTEE_APPROVER`, `LEASE_ADMINISTRATOR`, `LEASE_ACCOUNTANT`, `COLLECTIONS_SPECIALIST`, `NOVATED_PACKAGING_ADMIN`, `LEASING_AUDITOR`, `LEASING_VIEWER`, and `BOOK_OWNER` (single-user personal/household books).

## 2. Enforced Segregation of Duties Guardrails
1. **Origination vs. Credit Approval (`SOD_SELF_APPROVAL_BLOCKED`):** The user recorded as `created_by` on a lease contract is blocked from approving its credit review.
2. **Tiered Dollar Authority (`APPROVAL_LIMIT_EXCEEDED`):** `CREDIT_COMMITTEE_APPROVER` cannot approve credit reviews exceeding their configured `approval_limit_cents`.
3. **Operations vs. Accounting Authority (`LEASING_RBAC_DENIED`):** Only `LEASE_ACCOUNTANT` (or `LEASING_ADMIN`) can approve AASB 16 / ASC 842 classifications, CPI remeasurements, and dispatch `outbox_events` to `erp.books`.
4. **Independent Audit Function (`SOD_AUDITOR_CONFLICT` / `AUDITOR_READ_ONLY`):** `LEASING_AUDITOR` cannot be combined with operational write roles (`LEASING_ORIGINATOR`, `LEASE_ADMINISTRATOR`), is read-only on operational tables, and logs independent reviews via `POST /api/v1/contracts/:id/audit-review`.
5. **Novated Scope Isolation (`NOVATED_SCOPE_VIOLATION`):** `NOVATED_PACKAGING_ADMIN` is restricted strictly to `arrangement_type = 'NOVATED'` contracts.
6. **Personal Book Mode (`BOOK_OWNER`):** Single-user personal books bypass multi-user SoD gates while still writing every approval action to `lease_approval_logs`.
