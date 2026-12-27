# Catalog Provisioning Filesystem Mutation Boundary Matrix

This guide enumerates every filesystem mutation boundary across Catalog provisioning operations (`#805`, building on `#782` / PR `#792`) and documents the fault-injection test suite.

## 1. Enumerated Filesystem Mutation Boundaries

| Operation | Boundary ID | Source Symbol (`src/models/catalog/catalog.js`) | Mutation Action | Expected Rollback & Claim Behaviour |
|---|---|---|---|---|
| **Create system** | `mkdir` (before / after) | `createSystem` -> `ensureNewCatalogDirectory` | Creates `systems/<slug>`, `attachments`, `erps/<erp_guid>`, and `apps/<mod>` | Deletes only operation-created directories. Preserves pre-existing sibling systems. Retires generation and releases claims only after verified absence. |
| **Create system** | `open-db` (before / after) | `createSystem` -> `reserveNewCatalogDatabase`, `reserveNewErpDatabase` | Exclusively opens `books.db` and `erp.db` with `wx` and mode `0600` | Removes created DB files and sidecars. Retires generation and allows same-key retry after verified rollback. |
| **Create system with Core binding** | `core-binding` (after) | `createSystem` -> `coreCurrencyProvisioner.provisionSystemBook` | Injects failure after the canonical Core binding commits but before Books database creation | Does not delete cross-store state. Marks the Core binding and Catalog path generation `MANUAL_REPAIR`, preserves owned targets and prevents publication/retry until governed repair. |
| **Full & structure-only clone** | `mkdir`, `open-db`, `write-file` | `cloneSystem` -> `ensureNewCatalogDirectory`, `reserveNewCatalogDatabase`, `writeNewCatalogFile` | Creates target dirs, reserves cloned DBs, and copies attachments | Leaves source system untouched. Removes only cloned targets and releases claims after verified cleanup. |
| **Restore-as-new** | `mkdir`, `open-db`, `write-file` | `restoreSystemFromZip` -> `ensureNewCatalogDirectory`, `reserveNewCatalogDatabase`, `writeNewCatalogFile` | Stages zip extract, reserves new system DBs, and writes restored files | Preserves any pre-existing unrelated files. Rolls back operation-created targets and allows clean retry. |
| **Lazy module provisioning** | `lazy-module-open` (before / after) | `provisionErpModules` -> `openers[modType](dbFile)` | Opens and initializes satellite SQLite DB inside an active generation | Rolls back only paths created by this attempt. Transitions generation to `manual_repair` and rejects retries while fenced. |
| **Process restart mid-provisioning** | `restart-recovery` | `pathReservations.readByOperationKey` | Process exits while generation remains in `provisioning` state | Reopened Catalog rejects conflicting reuse of the active/incomplete generation and preserves claimed paths until repaired or cleaned. |

## 2. Fault-Injection Test Suite

Run the focused Catalog provisioning fault-injection suite:

```sh
NODE_ENV=test node --test test/integration/catalog/catalog-provisioning-fault-injection.test.js test/migrations/catalog/catalog-path-provisioning.test.js
```

The `provisioningFaultInjector` option in `createCatalog` is active only when `NODE_ENV=test`. Production runs never invoke fault-injection hooks and never weaken SQLite triggers or storage-trust checks.
