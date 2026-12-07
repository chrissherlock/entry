# ADR-0005: Immutable `erp_guid` / `module_guid`, Per-ERP `erp.db`, and 3-Tier Dual-Duty Separation of Duties

- **Status:** Accepted & Implemented
- **Date:** 2026-12-08
- **Supersedes / Extends:** [ADR-0004](ADR-0004-entry-erp-suite-and-module-isolation.md)

## Context

Under ADR-0004, operational modules were extracted into isolated SQLite databases, but each Bookkeeping System remained synonymous with its `Entry.Books` database — storing ERP users, roles, global settings, and governance audit logs inside `Entry.Books`, while `Entry.ERP` (`/erp`) acted only as a launcher.

To establish a true ERP foundation where an **ERP System** is a self-contained collection of related modules revolving around **Entry.Books** as the sole financial authority, we require:
1. Immutable GUID linking between an ERP System (`erp_guid`) and every module belonging to it (`module_guid`).
2. A dedicated per-ERP governance database (`data/erps/<erp_guid>/erp.db`) separate from both `catalog.db` (Catalog Admins) and every module's domain database (`books`, `leases`, `loans`, `stock`, `payroll`).
3. Strict 3-tier Separation of Duties: **Catalog Admin** vs **ERP Admin** vs **Module Admin** vs **Module Operator**.

## Decision

1. **Platform Registry (`catalog.db`):**
   - Each ERP System receives an immutable UUIDv4 `erp_guid` and `erp_db_filename` (`erps/<erp_guid>/erp.db`).
   - A new `erp_modules` table registers every module by its own immutable UUIDv4 `module_guid`, foreign-keyed by `erp_guid`, with `module_type` (`books`, `leases`, `loans`, `stock`, `payroll`), `status` (`active` | `disabled`), and `db_filename`.
   - `books` (`Entry.Books`) is mandatory and cannot be disabled; optional modules can be enabled or disabled per ERP without deleting data.
2. **Per-ERP Control Plane (`data/erps/<erp_guid>/erp.db` via `src/models/erp/erp-db.js`):**
   - Owns `erp_metadata`, `erp_settings` (Global ERP Settings), `user_erp_grants` (`is_erp_admin`), `user_module_grants` (`module_type`, `module_guid`, `operational_role`, `is_module_admin`), and `erp_audit_logs`.
   - Automatically migrates existing systems losslessly on startup (`erp_migrated = 1`), preserving existing users, roles, app access, and regional settings while keeping `Entry.Books` foreign-key references intact.
3. **3-Tier Dual-Duty Separation of Duties:**
   - **Catalog Admin (`/systems`):** Manages ERP lifecycle, module attachment, pipelines, and platform debugging/diagnostics. Strictly isolated in `catalog.db`.
   - **ERP Admin (`/erp/settings`, Admin Duty + `is_erp_admin`):** Manages users, roles, per-module grants, global ERP settings, integrations, and the ERP audit trail via `/api/v1/erp/settings`, `/api/v1/erp/users/:id/grants`, and `/api/v1/erp/audit-logs`.
   - **Module Admin (Admin Duty + `is_module_admin` on specific `module_type`):** Configures domain settings for assigned modules without gaining ERP-wide user/settings administration (`403 ERP_ADMIN_REQUIRED`).
   - **Module Operator (Operational Duty + `operational_role !== 'none'`):** Performs day-to-day operational work in assigned modules without gaining Admin Duty access (`403 ADMIN_DUTY_REQUIRED`).
4. **Cross-Module Boundary Propagation:**
   - Responses and cross-module requests propagate `X-ERP-Id: <erp_guid>` alongside `X-Request-Id` and `Idempotency-Key`.

## Consequences

- Every ERP System is cleanly identified by `erp_guid` and backs up / clones as a self-contained unit (`erp.db` + module DBs).
- `Entry.ERP Administration` (`/erp/settings`) is clearly separated from `Entry.Books` (`/`) and `Catalog Admin` (`/systems`).
- The `erp_modules` schema (`module_guid` → `erp_guid`) supports multiple instances of the same module type per ERP in the future without schema rewrites.
