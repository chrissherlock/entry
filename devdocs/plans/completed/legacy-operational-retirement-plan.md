# Legacy Operational Endpoints & Tables Retirement Plan (`Entry.Books`)

<!-- lifecycle-metadata -->
> **Status:** `Superseded`
> **Owner:** entry.books
> **Updated:** 2026-12-21
> **Superseded By:** [Entry.Books operational retirement inventory](../2026-12-21-entry-books-operational-retirement-inventory.md)
> **Historical plan date:** 2026-12-15

> This document is retained as historical design context only. Its four-stage sunset/write-freeze/Stage 4 procedure and table inventory are not authoritative. The current, source-verified inventory is [Entry.Books operational retirement — verified repository inventory](../2026-12-21-entry-books-operational-retirement-inventory.md). In particular, the old Loan and novated-lease table names do not match the current Books schema; **do not run the old Stage 4 CLI or use its readiness result to authorise table removal**.

---

## Historical inventory (superseded; not safe as a current inventory)

| Legacy Prefix (`Entry.Books`) | Legacy Controller | Legacy `books.db` Tables | Authoritative Tier 3 Module | Authoritative API Base |
| :--- | :--- | :--- | :--- | :--- |
| `/api/v1/inventory*` | `src/controllers/inventory.js` | `inventory_items`, `inventory_movements` | `entry.stock` (`apps/stock`) | `/stock/api/v1` |
| `/api/v1/payroll*` | `src/controllers/payroll.js` | `payroll_runs`, `payroll_lines` | `entry.pay` (`apps/payroll`) | `/payroll/api/v1` |
| `/api/v1/loan-audits*` | `src/controllers/loan-audit.js` | `loan_audit_accounts`, `loan_audit_transactions`, `loan_audit_rate_changes` | `entry.loan` (`apps/loans`) | `/loans/api/v1` |
| `/api/v1/novated-leases*` | `src/controllers/novated-lease.js` | `novated_packaging_accounts`, `novated_lease_vehicles`, `novated_deduction_schedules`, `novated_packaging_transactions` | `entry.lease` (`apps/leases`, `apps/leasing`) | `/leases/api/v1` |

*UI Entry Points:* `Entry.Books` Operations UI has already been streamlined to core bookkeeping controls (Fiscal Periods & Close, 4-Eyes Approvals, Tax/GST/BAS, Fixed Assets). Operational workbenches live exclusively in `/leases`, `/leasing`, `/loans`, `/stock`, and `/payroll`.

---

## Historical four-stage strategy (superseded; do not execute)

### Stage 1 — Observable Deprecation *(Active Now)*
- `createLegacyOperationalGuard()` emits `Deprecation: true`, `Sunset: Wed, 30 Jun 2027 00:00:00 GMT`, `X-Canonical-Module`, and `Link: <...>; rel="successor-version"` on every response to the four legacy prefixes.
- All existing read/write traffic continues functioning during migration verification.

### Stage 2 — Write Freeze (`ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1`)
- Enabling `ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1` blocks all `POST`/`PUT`/`PATCH`/`DELETE` requests to the four legacy prefixes with HTTP `410 LEGACY_OPERATIONAL_WRITE_RETIRED`, directing clients to the authoritative Tier 3 module.
- `GET` requests remain available read-only for historical audit verification and tie-out checks.
- **Rollback:** Unset `ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES` to immediately restore legacy write access if an emergency rollback is required.

### Stage 3 — Data Migration & Control-Account Tie-Out Parity
- Migrate any remaining rows from legacy `books.db` tables into each Tier 3 module's isolated SQLite database (`data/apps/<app>/<slug>.db`).
- Run `GET /api/v1/reports/control-account-tie-out` to verify `$0.00` variance between `Entry.Books` control accounts and each Tier 3 module's subledger balances.

### Stage 4 — Final Route & Table Removal (`books.db` v4+)
- Only after Stage 2 + Stage 3 parity gates pass across all environments (`DEV → TEST → PROD`) and after the `Sunset` window:
  1. Unmount the 4 legacy controllers from `src/controllers/index.js`.
  2. Archive and drop the legacy tables in a forward-only `books.db` migration with automatic `.pre-v<N>.bak` backup.
