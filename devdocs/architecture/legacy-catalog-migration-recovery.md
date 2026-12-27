# Legacy Catalog Migration Recovery and Source Preservation Contract

This document defines the source-preservation, durable-state, artifact-ownership, resource-lifecycle, and fault-injection contract for `openOrMigrateCatalog()` in `src/models/catalog/migrate-to-catalog.js` (`#680`, `#682`, `#683`, `#686`, `#687`, `#688`).

## 1. Pre-Migration Source Preservation (`#682`)

1. **Snapshot before schema mutation:** `openOrMigrateCatalog()` opens `ledger.db` read-only (`DatabaseSync(legacyDbPath, { readOnly: true })`) and runs SQLite online `backup(sourceDb, snapshotPath)` before calling `createDatabase()`.
2. **WAL consistency:** SQLite online `backup()` captures committed WAL transactions into the snapshot without altering the source database or its journal mode.
3. **Private working copy:** Schema upgrades run only against the UUID-scoped working copy (`.<migrationId>.migration-work.db`), never against the original `ledger.db`.
4. **Atomic backup publication:** `ledger.db.pre-split.bak` is published via `fs.linkSync(snapshotPath, backupPath)` only after all target destinations pass preflight. An existing operator backup is never overwritten.

## 2. Durable Migration State Machine (`#686`)

- Before creating any working artifacts, `openOrMigrateCatalog()` claims `.legacy-catalog-migration.json` using `fs.openSync(..., 'wx', 0o600)` with `status: "in_progress"` and `fsyncSync()`.
- Only after tenant registration and working-artifact cleanup succeed does it write a temporary completion file, `fsyncSync()`, atomically `renameSync()` over `.legacy-catalog-migration.json` with `status: "completed"`, and `fsyncSync()` the parent directory.
- Startup refuses normal Catalog boot whenever `.legacy-catalog-migration.json` is unreadable, `in_progress`, or missing `catalog.db`.

## 3. Working Artifact Ownership and Resource Safety (`#683`, `#688`)

- Every working path uses a fresh UUID prefix (`snapshotPath`, `workingDbPath` plus `-wal`, `-shm`, `-journal`, `.pre-v6.bak`, and `workingAttachmentsDir`) verified absent via `fs.lstatSync` before creation.
- Every SQLite handle (`sourceDb`, `legacyDb`, `sysDb`) closes in `try / finally`, and the target `catalog` instance is guarded by `withAsyncResourceScope` (`resources.defer(() => catalog.closeAll())`) until completion succeeds.

## 4. Reusable Fault-Injection Checkpoints (`#687`)

`createCatalogMigrationOpener({ onCheckpoint, createCatalogInstance })` provides a dependency-injected test seam while the production `openOrMigrateCatalog` export uses a no-op default with zero environment or request failpoint controls.

| Checkpoint | Handle `closeAll()` on Failure | Restart State via `openOrMigrateCatalog()` |
|---|---:|---|
| `after-backup-publication` | `0` | Refuses startup (`in_progress`) |
| `after-catalog-creation` | `1` | Refuses startup (`in_progress`) |
| `after-tenant-database-copy` | `1` | Refuses startup (`in_progress`) |
| `after-tenant-attachment-copy` | `1` | Refuses startup (`in_progress`) |
| `after-tenant-pruning` | `1` | Refuses startup (`in_progress`) |
| `after-tenant-registration` | `1` | Refuses startup (`in_progress`) |
| `after-working-artifact-cleanup` | `1` | Refuses startup (`in_progress`) |
| `before-completion-publication` | `1` | Refuses startup (`in_progress`) |
| `after-completion-publication` | `1` | Succeeds (`completed`) |

## 5. Verification Commands

```sh
NODE_ENV=test node --test test/integration/catalog/catalog-migration-recovery-matrix.test.js test/integration/catalog/catalog-migration-source-preservation.test.js test/integration/catalog/catalog-migration-path-security.test.js test/integration/catalog/catalog-lifecycle-isolation-migration.test.js
```
