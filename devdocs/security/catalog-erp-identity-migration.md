# Catalog ERP identity migration runbook

## Purpose and safety boundary

This runbook covers the explicit schema-v1 migration implemented by
`scripts/migrate-catalog-erp-identities.mjs`. The migration creates permanent
ERP/module identity registries, copies only independently verified existing
GUIDs, rebuilds the operational `systems` and `erp_modules` tables with
non-cascading foreign keys, and verifies the resulting Catalog.

**The application does not run this migration during normal startup.** A clean
read-only preflight is necessary but is not permission to apply it. Apply is a
separate operator action and must not be run against a real Catalog until the
target report has been reviewed and the operator has explicitly approved the
change.

The migration does not generate replacement GUIDs, infer ownership from names,
slugs or paths, rewrite tenant database files, or modify tenant business data.
Archived systems and disabled module rows are included and retain ACTIVE
identity records.

## Preconditions

Before an apply:

1. Confirm the exact Catalog file and its owning DATA_DIR.
2. Stop Entry and every other process that can write to this Catalog. Keep
   writers stopped until post-migration verification is complete.
3. Ensure the Catalog path is an existing regular file, not a symlink.
4. Ensure the backup destination's parent directory already exists, is a real
   directory (not a symlink), and is outside the Catalog directory.
5. Choose a new backup filename that does not already exist. The tool refuses
   to overwrite a backup.
6. Review the read-only dry-run output. Any identity conflict blocks apply.
7. Retain sufficient free disk space for a full Catalog backup.

Do not use a tenant/system backup archive as the Catalog backup. The backup
must be a direct SQLite snapshot of the Catalog database.

## Read-only dry-run

Dry-run is the default. It opens the selected database read-only and sets
`query_only`; it does not change the database, journal mode, schema or rows.

```sh
node scripts/migrate-catalog-erp-identities.mjs \
  --catalog "/absolute/path/to/catalog.db"
```

Review the complete JSON output, especially:

- `plan.healthy` and `plan.report.findings`;
- system, archived-system and module counts;
- planned registry inserts;
- discovered foreign-key dependants of `systems` and `erp_modules`;
- planned foreign-key definitions.

A conflict report is a stop condition. Do not edit GUIDs or rerun with guessed
ownership. Resolve the ambiguity through a separately reviewed process, then
rerun the read-only preflight.

## Explicit apply

Only after the preconditions and dry-run review are complete:

```sh
node scripts/migrate-catalog-erp-identities.mjs \
  --catalog "/absolute/path/to/catalog.db" \
  --apply \
  --confirm-catalog-identity-migration \
  --backup "/absolute/path/outside/catalog/catalog-before-identity.db"
```

The confirmation flag is mandatory. The backup path must be outside the
Catalog directory and must not exist. The command:

1. Re-runs the read-only migration plan and refuses conflicts before creating
   a backup.
2. Creates a SQLite snapshot with `VACUUM INTO`.
3. Restricts the backup file to mode `0600`, then verifies SQLite integrity,
   foreign keys, and per-table row counts; it records the backup SHA-256.
4. Captures SQLite `PRAGMA data_version` immediately before the backup.
5. Rechecks that data version after acquiring the migration's `BEGIN IMMEDIATE`
   write lock. If another connection committed a change after the backup
   snapshot, apply aborts before DDL/DML; create a fresh backup and retry with
   all Catalog writers stopped.
6. Rechecks the migration plan under the same write lock.
7. Creates and backfills the permanent identity registries, rebuilds the
   operational tables, restores explicit indexes/triggers and AUTOINCREMENT
   high-water marks, and installs lifecycle/operational guards.
8. Runs `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, schema-marker,
   FK, registry and operational-row consistency checks before commit.

The migration is transactional. A failure before commit rolls back the schema
and data changes. If a verified backup was created, the command reports its
path and retains it; it does not automatically replace the failed Catalog.

## Post-apply verification

Keep Entry stopped while reviewing the apply JSON. Confirm:

- `migration.applied` is true (or `alreadyApplied` is true for a verified
  prior completion);
- the verification reports `integrity: "ok"`;
- system/module counts match the reviewed dry-run;
- the expected ERP/module identity counts are present;
- foreign-key checks report no violations;
- the reported backup integrity is `ok`, with zero foreign-key violations,
  mode `0600` and a recorded SHA-256.

Then perform a fresh read-only dry-run. It should report
`alreadyApplied: true` and a complete verified schema. Do not restart Entry
until this check succeeds.

## Recovery if apply reports an error

1. Keep Entry and all Catalog writers stopped. Do not retry immediately.
2. Preserve the failed Catalog file and any `-wal` / `-shm` sidecars together
   in a clearly labelled quarantine location. Do not delete or overwrite them.
3. Preserve the verified external backup and the complete command output,
   including its path and SHA-256.
4. Verify the backup file's SHA-256 against the recorded value and run SQLite
   `PRAGMA integrity_check` and `PRAGMA foreign_key_check` against a
   read-only connection to it.
5. If restoration is required, restore only while all writers remain stopped.
   Move the failed Catalog and its sidecars out of the live DATA_DIR first;
   copy the verified backup to the original Catalog path; set restrictive
   ownership/permissions consistent with the Catalog directory; then run
   read-only integrity and foreign-key checks against the restored file.
6. Retain the failed file, sidecars, backup and logs until the cause has been
   diagnosed. Do not delete the only recovery copy.

Do not restore a tenant database archive over the Catalog database. If the
backup cannot be verified, or the restore checks fail, leave Entry stopped and
escalate for manual SQLite recovery.

## Scope and ownership

This runbook covers only the Catalog identity schema migration in #648.
Registration redesign (#649), deletion-intent/tombstone transactions (#661),
cleanup workers (#656), and backup/restore/clone workflows (#645) remain
separate workstreams. The schema installer is deliberately not invoked by
normal application startup.
