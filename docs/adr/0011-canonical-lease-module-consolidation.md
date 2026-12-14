# ADR-0011: Canonical Lease Module Consolidation (`apps/leasing` as `Entry.Lease`)

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0004](0004-entry-erp-shell-and-app-extraction.md), [ADR-0006](0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0007](0007-canonical-module-registry-and-identity.md)
- **GitHub Issue:** `#66`

## Context

During the transition from personal novated-lease tracking to a full commercial, equipment, and novated leasing module (AASB 16 / IFRS 16 / ASC 842), two leasing application paths coexisted in the repository:

1. **Legacy Novated Lease App (`apps/leases`, mounted at `/leases`)** — an earlier single-purpose novated packaging tracker storing `novated_leases`, `novated_lease_schedules`, and packaging accounts in `data/apps/leases/<slug>.db`.
2. **Unified Leasing Module (`apps/leasing`, mounted at `/leasing`)** — the canonical generic `LESSEE` / `LESSOR` / `NOVATED_PACKAGING` module with full AASB 16 / ASC 842 classification, ROU/liability amortization schedules, transactional outbox (`outbox_events`), control-account tie-out (`GET /leasing/api/v1/reconciliation/control-balances`), and `apps/leasing/migrate-novated.js`.

Mounting, provisioning, and reporting both as peer modules in `src/app.js` and registering `/leases` in the ERP shell created ambiguity over which module and database were authoritative.

## Decision

1. **Single Canonical Module (`apps/leasing` / `/leasing`):**
   - `apps/leasing` (module key `entry.lease`, API namespace `/leasing/api/v1`, persistence `data/apps/leasing/<slug>.db`) is the **single canonical Lease module** for Entry.ERP.
   - The Entry.ERP shell (`apps/shell/index.js`) registers **one** `Entry.Lease` application (`key: 'leases'`, `path: '/leasing'`, `legacyCompatibilityPath: '/leases'`).
   - `GET /api/v1/erp/diagnostics` reports **one** canonical Lease module (`key: 'leases'`, `name: 'Entry.Lease'`, `healthPath: '/leasing/health'`).
   - `POST /api/v1/erp/provision` provisions only canonical module databases (`['leasing', 'loans', 'stock', 'payroll']`) and normalizes any explicit `'leases'` request to `'leasing'` so no duplicate `data/apps/leases/<slug>.db` is created for new ERP systems.

2. **Inventory of Legacy `apps/leases` Capabilities & Migration Path:**

| Legacy `apps/leases` Surface | Canonical `apps/leasing` Equivalent | Migration / Compatibility Status |
| :--- | :--- | :--- |
| `GET /leases/health`, `GET /leases/api/v1/status` | `GET /leasing/health`, `GET /leasing/api/v1/config` | Compatibility adapter emits `Deprecation: true` |
| `GET/POST /leases/api/v1/accounts` (novated packaging accounts) | `lease_contracts` (`NOVATED_PACKAGING`) + `novated_deeds` | Migrated losslessly via `migrateLegacyNovatedToLeasing()` |
| `GET/POST/PATCH/DELETE /leases/api/v1/accounts/:id/schedules` | `novated_packaging_schedules` + `packaging_pool_transactions` | Retained under `/leases` compatibility adapter until UI sunset |
| `PATCH /leases/api/v1/accounts/:id/vehicles/:leaseId` | `lease_contracts` / `lease_assets` | Retained under `/leases` compatibility adapter until UI sunset |
| `data/apps/leases/<slug>.db` | `data/apps/leasing/<slug>.db` | Idempotent migration via `apps/leasing/migrate-novated.js` (`NOV-MIG-<id>` external refs; zero silent data loss) |

3. **Documented Legacy Compatibility Adapter (`/leases`):**
   - `/leases` remains mounted **strictly as a deprecated compatibility adapter** for existing novated-lease bookmarks and legacy API consumers.
   - Every response served through `/leases/*` emits standard deprecation and discovery headers:
     - `Deprecation: true`
     - `X-Canonical-Module: entry.lease`
     - `X-Canonical-Path: /leasing`
     - `Link: </leasing>; rel="successor-version"`
   - No new features or accounting rules may be added to `apps/leases`. Once all legacy novated UI workflows are retired, `/leases` may be reduced to HTTP `301`/`410` redirects to `/leasing`.

## Consequences

- **Single Source of Truth:** New ERP provisioning, diagnostics, control-account reconciliation, and the ERP shell all point to `apps/leasing` (`/leasing`).
- **Zero Data Loss & Backward Compatibility:** Existing novated-lease records migrate idempotently via `apps/leasing/migrate-novated.js`, and existing `/leases/api/v1/*` consumers continue operating with explicit deprecation signaling.
