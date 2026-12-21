# Entry.Books operational retirement — verified repository inventory

<!-- lifecycle-metadata -->
> **Status:** `In Progress`
> **Owner:** entry.books
> **Updated:** 2026-12-21
> **Roadmap Stage:** Wave 1 (Entry.Books Operational Retirement)
> **Linked Issues:** #159
> **Tracking:** [#159 — Retire extracted operational domains from Entry.Books](https://github.com/chrissherlock/entry/issues/159)
> **Repository baseline:** `main` at `fe4e0970ead7f74a0023002c546ab4c892ef7b0b` (2026-12-21)
> **Purpose:** Record the actual current ownership, runtime wiring, persistence and migration paths before removing legacy Books operational capabilities.

This is a source audit, not a claim that retirement is complete. File paths and behaviours below were checked against the baseline commit. Recheck them before each implementation PR because the default branch may move.

## 1. Target architecture

The intended boundary is already established by [ADR-0008](../../docs/adr/0008-cross-module-domain-ownership-matrix.md) and [Entry as Financial Authority](../architecture/entry-financial-authority.md):

- Stock owns inventory items, movements, warehouse and stock operational state.
- Pay owns payroll runs and employee/pay-cycle operational state.
- Loan owns loan facilities, rate periods, offsets, statements and interest-audit state.
- Lease is canonical in `apps/leasing` (`/leasing`) under [ADR-0011](../../docs/adr/0011-canonical-lease-module-consolidation.md).
- Books retains the general ledger, chart of accounts, journal construction/posting, accounting periods, control accounts, authoritative balances, accounting policy and financial reporting.

The extraction is incomplete while specialist modules still depend on operational services in `src/models/operations` or `src/models/finance`, or while Books continues to create and expose duplicate operational state.

## 2. Verified current runtime inventory

### 2.1 Books API routers still mounted

`src/controllers/index.js` still imports and mounts the following routers unless `ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES=1`:

| Books API surface | Controller | Runtime registration | Specialist owner |
| --- | --- | --- | --- |
| `/api/v1/inventory*` | `src/controllers/inventory.js` | `createInventoryRouter(deps)` | Stock |
| `/api/v1/novated-leases*` | `src/controllers/novated-lease.js` | `createNovatedLeaseRouter(deps)` | Lease |

The temporary guard in `src/middleware/legacy-operational-deprecation.js` identifies the canonical module and can block writes using `ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1`; it no longer emits `Deprecation` or `Sunset` headers because #159 does not use a prolonged public deprecation window. The Books Payroll and Loan Audit APIs have been removed; the remaining routes are Inventory and Novated Lease. The old Loan controller exposed `/loan-audit/*` while the guard manifest incorrectly used `/loan-audits`; that mismatch is now historical because the controller and route have been deleted. The separate `ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES` switch prevents the remaining two routers from being mounted. These controls are transitional, not the final architecture.

### 2.2 The old `/leases` application is still a live application, not merely a redirect

There is an important mismatch between ADR-0011's intended compatibility description and the current runtime:

- `src/app.js` imports `createLeaseApp` from `apps/leases/app.js`.
- It constructs that app, mounts the full app at `/leases`, includes it in satellite shutdown handling, and exposes it through `app.erpApps`.
- A middleware adds deprecation headers, but then passes the request to the full `leaseApp`; it does not redirect or delegate the request to `apps/leasing`.
- `apps/leases/app.js` still imports `createNovatedLease` from `src/models/finance/novated-lease.js`, opens an `apps/leases/<slug>.db` database and mounts its own UI/API.
- `apps/leasing/app.js` separately mounts the canonical `/leasing` application and imports the new canonical service from within `apps/leasing`.

Therefore `/leases` is still a second operational application and persistence path despite the ADR's canonical-module decision. Removing it requires confirming that all required Personal-profile novated-lease workflows are available in the canonical app and that its old database migration has been verified.

### 2.3 Service ownership and remaining Books-context composition

| Specialist application | Current imported service | Current consumers found |
| --- | --- | --- |
| Stock | `apps/stock/inventory-service.js` — `createInventory` (moved from `src/models/operations/inventory.js` in the service-ownership slice) | `apps/stock/app.js`; `src/models/catalog/catalog.js` system-context composition; `src/models/accounting/commands.js` inventory-event command; legacy Books inventory controller; historical Books operational acceptance tests |
| Pay | `apps/payroll/payroll-service.js` — `createPayroll`, `parsePayrollCsv` (moved from `src/models/operations/payroll.js`) | `apps/payroll/app.js`; direct legacy-source seeding in `test/migrations/modules/satellite-apps-migration.test.js`; preserved Phase 1–10 acceptance test |
| Loan | `apps/loans/loan-audit-service.js` — `createLoanAudit`; pure calculation engine is `apps/loans/loan-audit-engine.js` | `apps/loans/app.js`; direct legacy-source seeding in `test/migrations/modules/satellite-apps-migration.test.js`; module unit/integration tests. Books route/context composition removed. |
| Legacy novated lease | `src/models/finance/novated-lease.js` — `createNovatedLease` | `apps/leases/app.js`; `src/models/catalog/catalog.js` system-context composition; legacy Books novated-lease controller; novated-lease regression tests |

Stock, Payroll and Loan now own their operational service implementations under `apps/stock`, `apps/payroll` and `apps/loans`. The Books Payroll and Loan Audit routes and Books-context service construction have been removed; their services are used by their specialist apps and by the migration test only to seed legacy source data. `src/models/catalog/catalog.js` now constructs only Stock and legacy Novated Lease services for the remaining Books entry points. The former Books `inventory.event` accounting command has now been removed from the command contract and outbox catalogue. The legacy Books Inventory HTTP route still invokes the module-owned Stock service against Books-owned tables; that route and its Books-context composition must be removed before the old tables can be retired. The moved services retain explicit dependencies on shared Books ledger/validation/account metadata and permission primitives; keep those as narrow collaborators rather than moving Books financial authority into the specialist modules.

The canonical `apps/leasing` service is already implemented inside that module; the old `createNovatedLease` service belongs to the duplicate legacy path and its Books router.

The coupling is not limited to the HTTP controllers. `src/models/catalog/catalog.js` now constructs only Inventory and legacy Novated Lease services inside `buildSystemContext()` for the remaining Books routes/command boundary; Payroll and Loan Audit have been removed from the Books context along with their legacy routes. Consequently, setting `ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES=1` hides the remaining legacy HTTP routers but does **not** stop Books from constructing Inventory and legacy Novated Lease. The final removal must also remove those imports, constructions and returned context properties after all callers have been relocated.

There is one additional dependency that must be resolved deliberately: `createAccountingCommands()` in `src/models/accounting/commands.js` receives the Books-context `inventory` service and its `inventory.event` command directly calls `recordInventoryPurchase`, `recordInventorySale` or `recordPhysicalCount`. This is not just a legacy HTTP-controller dependency. The command boundary currently combines Stock operational mutation with Books posting. Before removing `inventory` from `buildSystemContext()`, move operational event ownership to Entry.Stock and retain an explicit, validated Books financial-posting boundary. Do not simply delete the `inventory.event` command or leave it writing to Books-owned inventory tables.

## 3. Actual Books database schema — correction to the old retirement manifest

The previous staged-retirement helpers do **not** describe the actual current Books schema for all four domains.

The current Books database initialisation creates the following operational tables:

| Domain | Actual Books tables | Schema owner / creation path |
| --- | --- | --- |
| Stock | `inventory_items`, `inventory_movements` | `src/models/ledger/db.js`, `ensureEnterpriseModuleSchemas()` |
| Pay | `payroll_runs`, `payroll_lines` | `src/models/ledger/db.js`, `ensureEnterpriseModuleSchemas()` |
| Loan | `loan_facilities`, `loan_rate_periods`, `loan_offset_links`, `loan_statements`, `loan_daily_schedules` | `src/models/finance/loan-audit-schema.js`, called from Books database initialisation |
| Novated lease | `packaging_accounts`, `novated_leases`, `lease_deduction_schedules`, `lease_ledger_events` | `src/models/finance/novated-lease-schema.js`, called from Books database initialisation |

That is **13 actual tables** in the current schema.

By contrast, `src/models/ledger/legacy-parity.js` and `src/models/ledger/legacy-retirement.js` list these names:

- Loan: `loan_audit_accounts`, `loan_audit_transactions`, `loan_audit_rate_changes`.
- Novated lease: `novated_packaging_accounts`, `novated_lease_vehicles`, `novated_deduction_schedules`, `novated_packaging_transactions`.

Those names do not match the current Books DDL. The old helper's inventory is consequently incomplete and incorrect for Loan and Lease. Its Stage 4 readiness logic can report a domain as `DROPPED` when none of the *incorrectly named* tables exist, even though the real `loan_*` or novated tables remain. The existing Stage 4 test seeds an inventory row and checks the manifest's domain statuses; it does not prove that all actual Loan and novated tables were removed.

**Do not run `scripts/retire-legacy-operational.mjs --mode drop-stage4` as a production/local cleanup procedure.** Its manifest and drop order must not be trusted. The old staged-retirement helper should be removed after the replacement migration and its tests are in place; until then, this warning is deliberate.

## 4. Existing specialist migration paths and distinct source origins

| Domain | Existing migration | Source tables currently read | Destination |
| --- | --- | --- | --- |
| Stock | `apps/stock/migrate.js` / `migrateStockFromEntryDb` | Books `inventory_items`, `inventory_movements` | `apps/stock/<slug>.db` |
| Pay | `apps/payroll/migrate.js` / `migratePayrollFromEntryDb` | Books `payroll_runs`, `payroll_lines` | `apps/payroll/<slug>.db` |
| Loan | `apps/loans/migrate.js` / `migrateLoansFromEntryDb` | Books `loan_facilities`, `loan_rate_periods`, `loan_offset_links`, `loan_statements`, `loan_daily_schedules` | `apps/loans/<slug>.db` |
| Lease | `apps/leasing/migrate-novated.js` / `migrateLegacyNovatedToLeasing` | `packaging_accounts`, `novated_leases`, `lease_deduction_schedules`, `lease_ledger_events` | Canonical `apps/leasing/<slug>.db` |

The Lease migration has **two distinct legacy origins** that must remain separately covered:

1. Books' original `systems/<slug>.db` source.
2. The separate old `apps/leases/<slug>.db` source.

The existing tests `test/migrations/modules/leasing/novated-lease-import.test.js` and `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` exercise those different source databases. Keep both migration-origin tests even though they share the canonical migration helper.

The old `apps/leases/migrate.js` is a further direct-copy path from Books into the duplicate legacy Lease database. It should disappear with that application once canonical migration and data verification are complete.

### Migration risks to address before deleting source tables

The Stock, Pay and Loan migration helpers use a migration marker and copy rows with `INSERT OR IGNORE`. They skip the copy when the target's primary table already contains rows, then write the migration marker. The current return value is an attempted row count, not a verified source/target reconciliation. This is not sufficient evidence to drop source data when a target may be partially populated or contain conflicting IDs.

The novated migration is a transformation rather than a direct table copy. It maps old lease records into contracts, assets, deeds, deduction schedules and pool transactions. Its mapping, idempotency marker strategy, cents conversion, running-pool calculations and treatment of every legacy field require explicit verification before source tables can be removed.

For each source database, the implementation work must therefore:
- create and verify a pre-change backup before any destructive operation;
- inspect whether each source table exists and count its rows;
- determine the target migration state independently of a single top-level table count;
- compare source and destination record identities, relationships and material financial values;
- verify all source rows are accounted for, including rows that cannot be mapped automatically;
- make retries safe after partial failures;
- verify operational-to-Books accounting links and control-account reconciliation where relevant;
- preserve distinct Books and old-`apps/leases` migration origins.

## 5. Database initialisation and destructive-removal boundary

Removing controllers or moving service files alone will not retire the schema. Fresh Books database initialisation still installs the operational tables:

- `ensureEnterpriseModuleSchemas()` in `src/models/ledger/db.js` creates Stock and Pay tables.
- `createDatabase()` calls `ensureLoanAuditSchema(db)` and `ensureNovatedLeaseSchema(db)`, creating Loan and Lease tables.
- The specialist modules already have their own schemas in `apps/stock/db.js`, `apps/payroll/db.js`, `apps/loans/db.js` and `apps/leasing/db.js`.

The removal PR must stop creating these operational tables in new Books databases and provide a deliberate one-off upgrade for existing local Books databases. Keep the migration framework itself. Do not invent a multi-release compatibility programme for external consumers, but do not assume that a local personal or tutorial database contains no data.

Books-owned accounting records and references must remain valid. In particular, journal entries and account references are not operational tables to drop. Where operational rows contain `journal_entry_id` or GL account IDs, retain the relevant accounting history and verify the referential consequences before removing operational records.

## 6. Tests and documentation already identified

### Existing migration / retirement tests

- `test/migrations/modules/satellite-apps-migration.test.js` — satellite app migration coverage; inspect individual cases before changing the three source migrations.
- `test/migrations/modules/leasing/novated-lease-import.test.js` — Books-origin novated migration.
- `test/migrations/modules/leasing/canonical-lease-consolidation.test.js` — old `apps/leases` database-origin migration.
- `test/legacy-operational-retirement.test.js` — temporary write guard and canonical-successor headers for the remaining Books routes.
- `test/legacy-operational-retirement-stage4.test.js` — legacy archive/drop helper; currently insufficient for actual Loan/Lease schema.
- `test/legacy-retirement-readiness.test.js` — parity/readiness helper; currently uses stale Loan/Lease table names.
- `test/legacy/books/phase1-10-operational-workflows.test.js` and the focused legacy Books domain tests — preserve behaviour coverage while ownership is moved.

### Normative test placement and verification

Follow:
- `devdocs/testing/test-methodology.md` for invariant-first test design and evidence;
- `devdocs/testing/test-architecture.md` for layer and directory placement;
- `devdocs/testing/test-suite-inventory.md` and `devdocs/testing/test-invariant-matrix.md` for ownership and invariant updates;
- `devdocs/testing/node-test-profiling.md` for performance diagnostics.

Keep unit/service tests with their domain owner, database migrations under `test/migrations/modules/<module>/`, Books HTTP/API tests under the Books integration layer while those endpoints exist, and cross-module posting/tie-out tests under `test/integration/cross-module/`. Preserve distinct migration origins. Run full required CI and the dedicated profiling workflow for changes that affect tests or test infrastructure; do not confuse the intentionally opt-in concurrency benchmark with the required full Node profiling workflow.

## 7. Implementation sequence

1. **Ownership and service extraction:** move Stock, Pay and Loan service implementations out of Books-owned source paths, retaining narrow Books accounting collaborators and preserving all tests. Identify whether any shared primitives genuinely belong in a shared package.
2. **Canonical Lease completion:** verify the full Personal-profile novated workflow in `apps/leasing`; port missing workflows and regression tests; verify both legacy data origins; then remove the full `apps/leases` application and its duplicate DB wiring.
3. **Books API retirement:** remove the remaining legacy Books Inventory and Novated Lease routers/controllers, their mounts, and the remaining operational UI that is genuinely still part of Books. Remove deprecation/write-freeze switches and guard after no legacy routes remain.
4. **Migration hardening and local DB upgrade:** replace the incorrect Stage 3/4 table manifest with a verified one-off backup/migration/verification path, then remove old Books schema creation and retire the 13 operational tables from existing local databases.
5. **Documentation and residue audit:** reconcile ADR-0008/0011, API docs, architecture, tutorials, the old retirement plan, and test inventory/matrix; search the repository for all retired symbols, routes, tables and imports.

Each slice should be a separate PR linked to #159. No slice should remove data or functionality owned by a specialist module or Books accounting.

## 8. Immediate findings that change the original retirement plan

1. The existing Stage 4 script is unsafe to rely on: its Loan and novated-lease table names do not match the real schema, and its tests do not catch that mismatch.
2. The old `/leases` application is still mounted as a full app despite ADR-0011 describing it as a compatibility adapter.
3. Stock, Pay and Loan service implementations now live in their canonical module directories; the Books Payroll and Loan Audit routes and context construction have been removed. The Books `inventory.event` command is also removed; Stock remains temporarily composed in Books only for its legacy Inventory HTTP route.
4. Existing migrations do not yet provide strong enough row-by-row reconciliation evidence to authorise destructive removal.
5. Fresh Books database initialisation still creates all 13 operational tables, so route removal alone would not complete retirement.

These findings are the baseline for the implementation PRs. Subsequent service-ownership and route-retirement PRs are recorded in the #159 issue progress log. No data has been deleted by this inventory.
