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

## Migration implementation status and one-off local operator workflow

The importer has since been hardened under #402. It now uses source-aware migration keys for the separate Books and old apps/leases origins, maps each source row to a verified canonical row or explicit unresolved record, processes each packaging account transactionally, and migrates account-level schedules and pool events once at profile level rather than once per vehicle. It preserves detailed schedule components, opening/settlement fields and signed pool-event direction. Both source origins have injected-failure rollback/retry coverage, and the canonical backup/restore tests cover the Leasing database. Imported employee-vehicle agreements remain unassessed; migration does not invent an accounting conclusion. Non-active legacy lifecycle states remain explicitly review-required rather than being promoted or settled.

Automatic migration at application startup remains disabled. The importer is invoked only through the offline operator utility:

```sh
# Preview only; this is the default and does not change the persistent target.
node scripts/migrate-novated-to-canonical.mjs \
  --source-db <legacy-books-or-apps-leases.db> \
  --target-db <canonical-leasing.db> \
  --source-key books

# Apply only with Entry stopped and an explicit backup destination.
node scripts/migrate-novated-to-canonical.mjs \
  --source-db <legacy-books-or-apps-leases.db> \
  --target-db <canonical-leasing.db> \
  --source-key books \
  --apply --confirm-offline --backup-dir <backup-directory>
```

Run separately for each source origin, using source-key books for the original Books database and source-key apps-leases for the former dedicated Lease database. The source and target paths must be different.

The utility's safety contract is:

- Dry-run is the default. It migrates into a temporary copy of the existing target (or a temporary fresh canonical database) and removes that preview copy afterward.
- Apply requires both --apply and --confirm-offline; Entry must be stopped and neither database may be open in another process.
- Before opening the target for mutation, the utility creates consistent SQLite VACUUM INTO snapshots of the source and, when it already exists, the target. Both backups must succeed first.
- The source is opened read-only and is never modified or deleted. No legacy Books table or apps/leases database is dropped.
- An incomplete migration exits non-zero and reports unresolved rows/lifecycle reviews. Account transactions already committed remain in the canonical target; the source-aware migration map makes a reviewed retry idempotent. Do not retire a route, database or table until the report is complete and row/accounting reconciliation has been reviewed.

This is tooling and synthetic file-backed verification only. No user-local personal/tutorial database has been inspected or migrated by this PR; local paths and backup contents must be reviewed on the machine where those databases live.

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


## Alpha local-data disposition update — 2026-12-22

The project owner has confirmed that their current local Entry database contains **no Novated Lease records**. For that database, there is no Novated data migration, reconciliation or import to perform. Do not run the migration CLI against it and do not manufacture a migration exercise.

This is a statement about the owner's current local database, not a claim that every developer, tutorial or test database is empty. Keep the source-aware offline migration utility available for any other real local database that is later identified and inspected; do not execute it without an actual source database and an explicit data disposition.

The absence of records does **not** waive canonical workflow parity. The current canonical Personal-profile Novated workbench still has remaining lifecycle/service and accounting-contract dependencies tracked by #402, #508 and #512. In particular, do not remove the legacy `apps/leases` UI or Books Novated compatibility surface until the canonical existing-UI workflow is verified end-to-end and the relevant Books posting contracts are valid. Continue using the existing Leasing UI conventions; do not introduce UI-v2 patterns.

Revised path for the owner's empty local database:
1. Skip all Novated data import/apply steps for that database.
2. Finish and verify canonical Personal-profile workflow parity on the existing UI.
3. Remove the duplicate `apps/leases` app/mount and Books Novated route/UI/service once callers and canonical replacements are proven.
4. Remove the unused migration-only runtime path and obsolete duplicate schema through forward-only schema cleanup, retaining migration tests/tooling only where they still serve other known local databases or regression coverage.
5. Verify fresh provisioning, test suites, compatibility checks and a repository-wide legacy-reference audit.

No database was inspected or modified as part of this update.

### 2026-12-22 — Personal-profile canonical workbench routing

PR #555 removes the final Personal-profile redirect from canonical `/leasing` to legacy `/leases/`. Personal and full-accounting profiles now remain in the canonical Leasing application, where the existing Novated Packaging tab lazy-loads the canonical profile workbench. A regression test guards the absence of the redirect and the presence of the canonical tab, mount and lazy-loaded module.

This is a routing/parity step only. The old `/leases` mount, app, database and model are not removed in this tranche. Retirement remains gated on validating the complete Personal-profile workflow and auditing every remaining caller and schema dependency. No database was accessed or modified.


### 2026-12-22 — Treasury provider remittance acknowledgement foundation

Draft PR #557 adds the separate Treasury-to-Leasing provider-remittance path, aligned with the existing schema-v1 `PROVIDER_REMITTANCE_ACKNOWLEDGED` contract rather than creating a parallel event name.

The operational evidence chain is explicit:

1. A Treasury payment is approved, then separately released. Multi-user release is distinct from both initiator and approver.
2. The payment is allocated in integer cents to an agreement, profile, deed and component, with stable provider and invoice references and an explicit entity/ledger scope.
3. A matched, cleared negative bank statement line is explicitly linked to the released Treasury payment and its transaction. The immutable link prevents one bank line/transaction from being attached to another payment. Partial bank remittances and component allocations retain exact residuals.
4. The provider acknowledgement is emitted only when the bank transaction also has an already-posted Books ledger event and journal-entry identity. The acknowledgement carries those existing IDs; it does not create another journal.
5. Leasing verifies the signed Treasury producer, event schema, entity/ledger, agreement/profile/deed attribution and effective date, then records an immutable event. It does not change the packaging pool or Books.
6. Treasury dispatch uses its own scoped leased outbox, retry/dead-letter handling and exact Leasing event-ID acknowledgement. It does not reuse the Treasury-to-Books journal dispatcher.

**Accounting gate:** Treasury currently has no posted Books event producer for `PAYMENT` transactions: `recordTransaction(..., emitOutboxEvent: true)` rejects that path. The event's presence in the Books supported-event catalogue is not evidence of a provider-payment producer. PR #557 checks for a posted `TREASURY_TRANSFER_SETTLED` event linked to the exact payment transaction, but the current payment flow cannot produce one. Issue #132 (or #229 if Payables owns the payment) must define the external payment accounting lifecycle and account roles and implement the appropriate producer. Until then, the remittance path fails closed; it must not reuse an internal transfer event or infer an offset account or create a generic balancing journal.

PR #557 is draft. CI run #2083 passed all jobs; full-suite profiling run #547 is in progress. The #132/#229 accounting boundary remains unresolved. Tests use in-memory databases only. No local or other existing database was accessed or modified.