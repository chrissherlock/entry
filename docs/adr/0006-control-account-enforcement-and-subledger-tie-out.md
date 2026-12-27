# ADR-0006: Control Account Enforcement & Subledger Tie-Out

- **Status:** Accepted & Implemented
- **Date:** 2026-12-08
- **Extends:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)

## Context

In **Entry.ERP**, specialized subledger modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`) own operational records in isolated SQLite databases and post balanced financial events into **Entry.Books** via `POST /api/v1/ledger-events`. Previously, `Entry.Books` treated all Chart of Accounts entries identically, allowing:
1. Casual manual journal entries (`MANUAL_UI` / `IMPORT`) to mutate subledger-managed accounts (e.g., Lease Liability `2450`, Right-of-Use Asset `1650`, Novated Packaging Pool `1260`), silently drifting the General Ledger out of sync with the subledger.
2. Cross-module `SUBLEDGER_API` calls from one module to post into another module's control accounts.
3. Direct manual voids of subledger-originated control-account entries, creating orphaned subledger schedules.
4. No standardized GL-to-subledger reconciliation contract to prove `$0.00` variance or isolate authorized manual overrides.

## Decision

1. **Forward-Only `books.db` v2 Schema (`src/models/ledger/control-accounts.js`, `src/models/ledger/db.js`):**
   - Extend `accounts` with `is_control_account INTEGER NOT NULL DEFAULT 0`, `owner_module_key TEXT DEFAULT NULL`, `owner_module_guid TEXT DEFAULT NULL`, and `allow_manual_override INTEGER NOT NULL DEFAULT 1`, guarded by SQLite `BEFORE INSERT` / `BEFORE UPDATE` triggers enforcing `is_control_account = 0 OR owner_module_key IS NOT NULL`.
   - Extend `journal_entries` with provenance and immutable override columns: `source_channel` (`MANUAL_UI`, `SUBLEDGER_API`, `IMPORT`, `SYSTEM_CLOSING`, `SYSTEM_MIGRATION`), `source_module_key`, `source_module_guid`, `override_category` (`OPENING_BALANCE`, `AUDITOR_ADJUSTMENT`, `SYSTEM_MIGRATION`, `EMERGENCY_CORRECTION`), `override_reason`, `override_authorized_by`, and `override_authorized_at`.
   - Safely backfill existing active `entry.lease` control accounts during the v1 → v2 migration (with automatic `.pre-v2.bak` backup and SHA-256 `schema_migrations` tracking) without mutating historical journal entries.
   - Bump `books.dbSchemaVersion = 2`, `books-api = 1.1`, `leases-api = 1.1`, and `control-reconciliation = 1.1` in `src/models/shared/compatibility.js`.

2. **Service-Layer Enforcement Guards (`src/models/ledger/control-accounts.js`, `src/models/ledger/ledger.js`):**
   - **Manual Posting Guard:** `MANUAL_UI` / `IMPORT` postings touching any control account without a valid authorized override are rejected with `403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN`.
   - **Subledger Ownership Guard:** `SUBLEDGER_API` postings touching a control account must match `owner_module_key` (and `owner_module_guid` when pinned); mismatches return `403 CONTROL_ACCOUNT_OWNER_MISMATCH` with `details.nonRetryable: true`. Outbox dispatchers (`apps/leasing/outbox-dispatcher.js`) immediately transition such events to `dead_letter` (`next_retry_at = NULL`).
   - **Reversal Guard:** Direct manual voids of `SUBLEDGER_API` entries touching control accounts are rejected with `403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN` unless accompanied by an authorized override; routine corrections must be emitted as compensating events from the owning subledger.

3. **Dual-Duty Governance & Audited Overrides (`src/models/auth/permissions.js`, `erp.db`):**
   - Toggling `isControlAccount`, `ownerModuleKey`, `ownerModuleGuid`, or `allowManualOverride` requires **Admin Duty** (`403 ADMIN_DUTY_REQUIRED` in Operational Duty). Enabling `isControlAccount` on an account with a non-zero balance requires explicit confirmation (`409 CONTROL_ACCOUNT_CONFIRMATION_REQUIRED` unless `confirmNonZeroBalance: true`). All changes log `books.control_account.configured` to `erp.db`.
   - Introduce `books:control_account_override` permission mapped to `admin`, `owner`, `controller`, and `accountant` (denied to `bookkeeper`, `clerk`, `viewer`, `auditor`). Overrides require `allow_manual_override = 1` on all touched control accounts, a valid `overrideCategory`, and `overrideReason` (≥ 10 characters), logging `books.control_account.override_posted` / `books.control_account.override_reversal` to `erp.db`.

4. **Standardized Subledger Tie-Out Contract:**
   - Owning modules expose `GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` (implemented in `Entry.Lease` for `LEASE_LIABILITY`, `ROU_ASSET`, and `NOVATED_PACKAGING_POOL`, including pending outbox counts/amounts).
   - `Entry.Books` exposes `GET /api/v1/reports/control-account-tie-out?asOf=YYYY-MM-DD` and renders a dedicated **Reports → Control Account Tie-Out** view showing GL Balance, Subledger Balance, Variance, Status (`IN_BALANCE`, `PENDING_OUTBOX`, `OUT_OF_BALANCE`, `MODULE_UNREACHABLE`), and drill-down into manual overrides.

## Consequences

- General Ledger control balances stay structurally aligned with their owning subledger modules, preventing silent drift.
- Auditors gain an immutable, queryable trail of every manual override (`override_category`, `override_reason`, `override_authorized_by`, `override_authorized_at`) alongside one-click GL-to-subledger tie-out verification.
- Future modules (`Entry.Stock`, `Entry.Loan`, `Entry.Pay`) plug into the same `control-reconciliation 1.1` contract without modifying `Entry.Books` core logic.

## Clarification — 2026-12-27: Novated opening-pool asset and operational-pool boundary

This dated clarification preserves the original accepted decision and its **Accepted & Implemented** status. It does not supersede ADR-0006 or create a new role; it makes explicit the account class and scope of the historical “Novated Packaging Pool 1260” context example.

- The fixed Books-owned control role is `NOVATED_PACKAGING_POOL`, classified as an **asset**. The historical chart code `1260` is an environment/example reference, not canonical role identity or a universal default.
- This role represents the approved opening-pool GL asset only. Operational Novated Packaging Profile pool rows and movements are not inherently a GL asset or liability and do not create journals merely because Payroll withholds a deduction.
- `NOVATED_RESIDUAL_ASSET` is a separate asset role, selected per deed only where the approved opening-balance facts require it.
- Payroll's `PRETAX_PACKAGING_CLEARING` is a separate Payroll-owned liability mapping key. It is not a Leasing control-account role and must not be aliased to `NOVATED_PACKAGING_POOL` or to an operational profile-pool record.
- The fixed `LEASE_NOVATED_OPENING_RECORDED` Books contract debits the profile-wide `NOVATED_PACKAGING_POOL` asset and approved deed-specific `NOVATED_RESIDUAL_ASSET` assets, then credits the explicitly identified Opening Balance Equity account for the total opening assets. `LEASE_NOVATED_OPENING_REVERSED` is the exact linked inverse.
- `PAYROLL_DEDUCTION_ACKNOWLEDGED` records an actual withheld component as an operational fact only; it does not move the profile pool or create a second Books journal. `PROVIDER_REMITTANCE_ACKNOWLEDGED` remains a contract without a current producer/receiver.

This clarification is consistent with the accepted Novated accounting disposition in #601 and the current Books/Leasing event handlers. It does not authorize new account mappings, remittance postings, or changes to other control-account ownership.
