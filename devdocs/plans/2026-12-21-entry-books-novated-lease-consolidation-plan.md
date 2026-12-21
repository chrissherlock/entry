# Entry.Lease Novated Packaging Consolidation Plan

<!-- lifecycle-metadata -->
> **Status:** `In Progress`
> **Owner:** entry.lease
> **Updated:** 2026-12-21
> **Roadmap Stage:** Wave 1 (Canonical Lease Consolidation)
> **Linked Issues:** #159, #66

> **Status:** Active implementation plan for [#159](https://github.com/chrissherlock/entry/issues/159)  
> **Canonical owner:** `Entry.Lease` — `apps/leasing`, `/leasing`, `data/apps/leasing/<system>.db`  
> **Governing decision:** [ADR-0011 — Canonical Lease Module Consolidation](../../docs/adr/0011-canonical-lease-module-consolidation.md)

## Objective

Finish consolidating novated-lease operations into the canonical `Entry.Lease` module. Preserve the useful Personal-profile novated packaging workflows, calculations, reporting and existing local data, while removing the duplicate `apps/leases` application and the legacy Novated Lease implementation/routes/UI inside `Entry.Books`.

This is not permission to delete the Personal novated-lease feature. The old UI remains the reference for required behaviour until equivalent canonical workflows and tests exist.

## Verified current state

### Canonical implementation

- `apps/leasing` is the canonical module under ADR-0011.
- Canonical persistence uses `lease_contracts`, `lease_assets`, `novated_deeds`, `packaging_deduction_schedules` and `packaging_pool_transactions`.
- `apps/leasing/enterprise-service.js` currently supports creating a novated deed, adding a deduction schedule, posting a packaging-pool transaction and reverting a deed.
- `apps/leasing/app.js` exposes POST endpoints for those operations, but does not yet expose a complete list/detail/update/delete/report API for the Novated UI.
- `apps/leasing/public/leasing-app.js` filters Novated contracts out of the ordinary lease list and redirects Personal-profile users to `/leases`. The canonical UI has no complete Novated workbench yet.
- The pure Novated calculation engine and ATO residual estimator are being moved into `apps/leasing` in PR #401.

### Duplicate/legacy implementation

- `apps/leases` still mounts a separate application and database and serves the Personal novated-lease UI.
- `src/models/finance/novated-lease.js` still implements the old packaging-account/vehicle/schedule/event service. The Books Novated controller and Books UI still use it.
- The Books database still creates the legacy `packaging_accounts`, `novated_leases`, `lease_deduction_schedules` and `lease_ledger_events` tables.
- `apps/leasing/migrate-novated.js` contains an importer for both the old `apps/leases` database and the Books database. Its automatic invocation during canonical app startup has been disabled in PR #401 because the current importer duplicates account-level schedules and pool events across vehicles.

## Behaviour parity inventory

| Existing behaviour | Canonical destination | Work still required |
| --- | --- | --- |
| Packaging account identity: employee, employer, provider, pay frequency, admin fee and notes | Canonical `novated_packaging_profiles` table linked to one or more Novated deeds | Preserve the existing account grouping as a single canonical packaging profile; one profile may own multiple vehicle deeds. Do not flatten the account into duplicated per-vehicle records. |
| Vehicle and finance details: vehicle label, financier, contract reference, dates, FBT base cost/treatment, monthly lease amounts | `lease_contracts`, `lease_assets`, `novated_deeds` | Add the missing canonical metadata fields and ensure contract/asset details are visible/editable. |
| Residual value, ATO minimum residual estimate and estimated-vs-contractual distinction | `novated_deeds` plus `apps/leasing/ato-residual.js` | Persist estimate provenance separately from the contractual residual. Never let an estimate silently overwrite contract terms. |
| Effective-dated pre-tax and post-tax deduction schedules | `packaging_deduction_schedules` linked to a profile and optionally a deed | Add read/update/delete endpoints and preserve component-level detail. Profile-level schedules must not be duplicated once per vehicle. |
| Packaging pool inflows, finance payments, running costs, reimbursements, write-off settlements and adjustments | `packaging_pool_transactions` linked to a profile and optionally a deed | Preserve event type, date, memo/reference, pre/post-tax split and GST-credit data where applicable. The pool balance is profile-level; a shared account-level event must be recorded once, not duplicated per vehicle. |
| Mid-term onboarding and opening balances | `novated_deeds`, pool transactions and a controlled Books posting event | Preserve as-of date, opening residual savings, opening pool balance and the corresponding accounting evidence. Do not write directly to Books tables from Entry.Lease. |
| Latest payout quote and quote date | `novated_deeds` | Add canonical fields and UI. |
| Tax/GST savings report by financial year | Entry.Lease reporting service using canonical deed, schedules and transactions | Port the existing tested calculation engine and expose a canonical report endpoint. |
| Deed reversion/termination and settlement details | `novated_deeds`, contract status and outbox | Preserve reversion date, settlement amounts/notes, approvals and emitted accounting events. |
| Vehicle and schedule audit trail | Entry.Lease audit/event history | Ensure canonical updates remain auditable; do not rely on the old Books PATCH audit log. |

## Migration defects to resolve before deleting legacy data

The current `migrateLegacyNovatedToLeasing()` implementation is a useful starting point but is not yet a lossless retirement migration:

1. It uses `NOV-MIG-<legacy-id>` as a contract number across multiple possible source databases. IDs can collide between the old `apps/leases` database and Books.
2. It skips a whole lease if that contract number already exists. A prior partial migration can therefore be mistaken for a complete migration.
3. It does not wrap each lease and its child rows in one target transaction; a failure can leave a contract/deed without all schedules or pool transactions.
4. It does not preserve several existing fields, including residual-estimate provenance, mid-term as-of date, opening residual savings, opening packaging-pool balance, opening journal reference, latest payout quote/date, residual/pool account IDs and settlement details.
5. It duplicates account-level schedules and account-level ledger events for every vehicle because it selects rows with `novated_lease_id IS NULL` once per legacy lease. This can multiply shared deductions and pool balances when one packaging account has multiple vehicles. The canonical model must preserve profile-level schedules/events once, with optional deed attribution.
6. It collapses schedule component types into one pre-tax/post-tax row per effective window. Preserve component detail unless an explicit accounting/reporting decision approves the simplification.
7. It maps several distinct legacy ledger event types to generic `SERVICING` transactions and loses the pre-tax/post-tax split and some journal linkage.
8. It must detect and reconcile duplicate source records across the two legacy databases rather than silently treating matching integer IDs as the same record.

The replacement must be source-aware, transactional, idempotent after partial failure, and produce a migration report with source/target row counts and reconciliation results. PR #500 now verifies every source row against a canonical mapping or explicit unresolved classification, rejects dangling/wrong-table mappings, and reports per-table reconciliation plus a `complete` flag. The next migration safety tranche must prove account-transaction rollback and retry under injected failure, then coordinate backup/restore safeguards with #159. Keep the existing migration mechanism; this is a one-off local-data upgrade, not a reason to build a multi-release compatibility framework.

## Delivery sequence

1. **Calculation ownership:** move the pure Novated engine and ATO residual estimator into `apps/leasing`; relocate unit tests to `test/unit/modules/leasing`. (PR #401.)
2. **Canonical service/API parity:** add a canonical packaging-profile entity linked to one or more deeds; make schedules and pool transactions profile-level with optional deed attribution; extend deed metadata and schedule/transaction detail; add list/update/delete, ATO estimate, tax report and mid-term opening-balance APIs. Add module-level unit and integration tests.
3. **Canonical UI parity:** add a Novated Packaging workbench/tab to `apps/leasing/public`; show Novated contracts instead of filtering them out; remove the Personal-profile redirect to `/leases`. Preserve the existing workflows while using canonical APIs.
4. **Migration hardening:** make the old `apps/leases` and Books imports source-aware, transactional, idempotent and complete. Test empty, populated, duplicate and partially migrated source databases, plus fresh canonical provisioning.
5. **Legacy surface removal:** remove the `apps/leases` app/mount/UI/database initialisation, Books `/api/v1/novated-leases` route/controller/UI/context service, and obsolete legacy model/schema after canonical parity and migration are verified.
6. **Schema cleanup:** back up known local personal/tutorial databases, run the one-off upgrade, verify migrated rows and accounting balances, then remove the four legacy Books tables through a forward-only Books schema migration. Remove the obsolete staged-retirement guard/parity/readiness machinery once no legacy operational route remains.
7. **Documentation and residue audit:** reconcile ADR-0011, ADR-0004, module/API specs, manuals, tutorials and test inventory. Search the repository for old `/leases`, `novated_leases`, `packaging_accounts` and legacy imports; classify intentional migration-only references.

## Acceptance criteria

- Personal-profile users can complete the supported novated-lease workflow entirely in canonical `apps/leasing`; no redirect to a duplicate app is required.
- Canonical APIs cover deed details, vehicle details, effective-dated deductions, pool transactions, residual estimates, tax/GST savings reports, mid-term onboarding, payout quotes and reversion/settlement.
- Calculation and integration tests live under `test/unit/modules/leasing` and `test/integration/modules/leasing`, not Books.
- Existing local records are migrated without silent loss; every source row is accounted for as migrated, deduplicated with evidence, or explicitly classified as disposable test/tutorial data.
- Books remains the sole financial authority. Lease operations use the supported Books posting/outbox boundary; no direct writes to Books tables from Entry.Lease.
- The old `apps/leases` app, Books Novated route/UI/service and duplicate operational tables are removed after verification.
- Fresh provisioning, the one-off local upgrade, `npm test`, `npm run test:accounting`, `npm run check:compatibility`, browser tests and full Node profiling pass.
