# Shared Package Dependency Boundaries

- **Owner:** `#918` — remove reverse dependencies from shared infrastructure into Books internals.
- **Parent:** `#808` — establish and enforce a production Node.js baseline across Entry.
- **Enforcement test:** `test/unit/shared/shared-package-boundaries.test.js`.

## 1. Allowed dependency direction

| Layer | Directory | Allowed imports | Prohibited imports |
|---|---|---|---|
| Shared infrastructure | `packages/*` | Node.js built-ins and other `packages/*` modules. | `src/**`, `apps/**`. |
| Satellite applications | `apps/*` | Own `apps/<module>/`, `packages/*`, and approved core contracts. | Internal files of unrelated `apps/*`. |
| Core application | `src/*` | `src/*` and `packages/*`. | None within core. |

## 2. Shared runtime primitives (`packages/shared-runtime`)

Reverse dependencies previously imported from `src/` are now owned by `packages/shared-runtime` (with zero imports from `src/` or `apps/`):

| Package | Former `src/` import | Current shared-package contract |
|---|---|---|
| `packages/shared-identity/index.js` | `src/models/auth/password.js`, `src/models/ledger/db.js` | `hashPassword`, `verifyPassword`, `withTransaction`, `utcNowIso` from `packages/shared-runtime/index.js`. |
| `packages/shared-config/index.js` | `src/models/ledger/db.js`, `src/models/auth/permissions.js` | `withTransaction`, `utcNowIso` from `packages/shared-runtime/index.js` and optional `options.hasPermission` adapter. |
| `packages/shared-outbox/index.js` | `src/models/ledger/db.js`, `src/middleware/request-tracing.js` | `utcNowIso`, `withTransaction`, and tracing bridge hooks from `packages/shared-runtime/index.js` (registered at load time by `src/middleware/request-tracing.js`). |

### Books consumers of shared runtime

`src/models/ledger/db.js` imports generic transaction/time primitives from `packages/shared-runtime/index.js` for its own Books database operations. It does not re-export those primitives. Books business models, cross-cutting model services, satellite migration scripts and integration tests import generic primitives directly from shared-runtime; Books-specific database/schema/timestamp-normalization/account-taxonomy helpers remain in the Books module.

The no-facade rule is enforced by `test/unit/shared/satellite-module-boundaries.test.js` (#1193), which checks the explicit 42-consumer inventory and scans repository code for named imports/re-exports resolving to the Books DB module.

## 3. Mechanical enforcement

`test/unit/shared/shared-package-boundaries.test.js` scans every `.js` file under `packages/` and fails if any static or dynamic import references `src/` or `apps/`. It also verifies positive (`packages -> packages`) and negative (`packages -> src/apps`) boundary fixtures.


## 4. Residual satellite imports — #1121 implementation update

The repository-wide AC-01 inventory classified 18 residual runtime/service consumers for migration to `packages/shared-runtime`. The table also includes representative already-compliant consumers for context. The five migration/legacy scripts below are explicitly dispositioned and are not automatically migrated because old alpha-data compatibility is outside the default scope.

| Runtime/service file | Generic primitive(s) | Current implementation disposition |
|---|---|---|
| `apps/receivables/service.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/receivables/app.js` | `getCurrentTraceContext` | Migrated to shared-runtime tracing bridge. |
| `apps/payables/service.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/assets/service.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/investments/service.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/treasury/service.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/leasing/app.js` | `withTransaction` | Migrated to shared-runtime. |
| `apps/leasing/outbox-dispatcher.js` | Transaction/time and trace-context/event helpers | Consolidated imports onto shared-runtime. |
| `apps/leasing/novated-opening.js` | `withTransaction` | Migrated to shared-runtime. |
| `apps/leasing/service.js` | Transaction/time helpers | Already uses shared-runtime. |
| `apps/loans/loan-audit-service.js` | `runInTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/loans/outbox-dispatcher.js` | Trace/delivery helpers | Already uses shared-runtime. |
| `apps/stock/consumables.js` | `withTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/stock/warehouse-engine.js` | `withTransaction` | Migrated to shared-runtime. |
| `apps/stock/inventory-service.js` | `withTransaction`, `utcNowIso` | Already uses shared-runtime; retains domain-specific `normalizeUtcTimestamp` import. |
| `apps/projects/job-costing.js` | `withTransaction` | Migrated to shared-runtime. |
| `apps/projects/service.js` | Transaction/time helpers | Already uses shared-runtime. |
| `apps/payroll/accounting-configuration.js` | `runInTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/payroll/run-lifecycle-service.js` | `runInTransaction`, `utcNowIso` | Migrated; retains domain-specific `normalizeUtcTimestamp` import. |
| `apps/payroll/acknowledgement-dispatcher.js` | `runInTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/payroll/calculation-batch-service.js` | `runInTransaction`, `utcNowIso` | Migrated to shared-runtime. |
| `apps/payroll/payroll-service.js` | Transaction/time helpers | Already uses shared-runtime. |
| `apps/tax/service.js` | `utcNowIso` | Migrated to shared-runtime. |

Migration/legacy-only paths requiring explicit support decision:
- `apps/receivables/migrate-legacy.js`
- `apps/loans/migrate.js`
- `apps/stock/migrate.js`
- `apps/payroll/migrate.js`
- `apps/leases/migrate.js` (legacy directory, distinct from canonical `apps/leasing`)

The Books compatibility facade `src/models/ledger/db.js` now imports and re-exports `runInTransaction`, `withTransaction` and `utcNowIso` from `packages/shared-runtime`. It retains the request-tracing import so the tracing bridge is registered and keeps Books-specific `normalizeUtcTimestamp` and ledger/accounting helpers local.

The migration is tracked by [#1121](https://github.com/chrissherlock/entry/issues/1121). Architecture tests now enforce the runtime import boundary and allow only the two documented `normalizeUtcTimestamp` exceptions among runtime modules. Migration-only scripts are outside the runtime import assertion until their supported lifecycle is confirmed.
