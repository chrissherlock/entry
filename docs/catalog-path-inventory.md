# Catalog path inventory

The script scripts/inventory-catalog-paths.mjs produces a deterministic, read-only inventory of tenant filesystem paths currently claimed by catalog.db. It is a preflight/audit tool for the legacy path-reservation work in issues #671 and #660. It is not a repair, migration, cleanup or reservation command.

## Run

Use the configured DATA_DIR explicitly:

~~~bash
node scripts/inventory-catalog-paths.mjs --data-dir "$HOME/repos/entry/src/data"
~~~

The command writes a JSON report to stdout. It exits with:

- 0 when the report has no conflicts;
- 2 when the report was produced but contains findings requiring operator disposition;
- 1 when the inventory could not safely inspect DATA_DIR or open the Catalog database.

Redirect stdout if a retained report is required:

~~~bash
node scripts/inventory-catalog-paths.mjs --data-dir "$DATA_DIR" > catalog-path-inventory.json
~~~

The command does not create the output file itself; shell redirection is the operator's explicit action. Protect retained reports as operational metadata because relative filenames and file ownership/mode information may reveal deployment structure.

## Read-only and safety contract

- Requires an existing absolute DATA_DIR and regular catalog.db.
- Rejects a symlinked/non-canonical DATA_DIR or symlinked/non-regular Catalog database before opening it. It also refuses to run while catalog.db-wal, catalog.db-shm or catalog.db-journal exists; stop Catalog writers and close/checkpoint the database cleanly first.
- Opens catalog.db through a SQLite file URI with mode=ro and immutable=1, also enables PRAGMA query_only=ON, and does not create WAL/shared-memory sidecars.
- Does not call createCatalog(), run schema migrations, create directories, write markers, modify Catalog rows, open tenant databases, read tenant file contents, or change permissions/ACLs.
- Uses lstat and non-following directory enumeration. A symlink is reported and never traversed.
- Scans the systems/, erps/ and apps/ storage trees. It records path roles, type, size, mode, UID and GID, but not file contents.
- Uses stable opaque identity references and SHA-256 path fingerprints. It does not emit system display names, module GUIDs or absolute tenant paths. Descendant filenames beneath attachment roots are withheld and represented only by path fingerprints.
- Sorts claims, filesystem objects and findings for repeatable output. No current timestamp or random identifier is included in the report.

The inventory is a snapshot, not a filesystem lock. Run it while Catalog writes and migration/cleanup jobs are stopped. It does not prevent a concurrent same-UID process or privileged actor from changing files during or after the scan. The supported cross-UID deployment trust boundary is documented in deployment-scripts.md.

## Inventory coverage

For each Catalog system, the report derives:

- Books database and -wal, -shm and -journal sidecars;
- the system directory and attachment directory, including descendant filesystem entries;
- ERP directory, ERP database and sidecars;
- satellite/module database paths and sidecars, including current cleanup-derived slug paths and the leases/leasing legacy alias.

It also reads erp_modules identity rows and correlates them to the owning system through erp_guid. A module row whose ERP identity does not resolve to exactly one system is reported as ambiguous. A stored module database path that differs from the canonical module path is reported rather than silently normalized.

Actual objects beneath systems/, erps/ and apps/ are compared with Catalog claims. Unclaimed files/directories are reported as orphans; entries beneath a known attachment root are associated with that system, and entries beneath an ERP directory are associated with that ERP owner. Unclassified objects inside a system directory are surfaced rather than silently adopted.

Missing sidecars and missing optional module database files are recorded in the claims but do not by themselves produce a required-path finding. Missing Books databases, system/attachment directories and configured ERP databases are findings.

## Finding classes and operator disposition

No finding is automatically repaired. Resolve ownership and preservation questions before enabling path reservations.

| Finding | Meaning | Required operator disposition |
|---|---|---|
| unsafe-path | Persisted path is absolute, traversing, malformed, non-portable or otherwise unsafe. | Stop. Identify the correct owner/path from trusted records and backups; correct metadata deliberately, then rerun. |
| symlink | A path component or scanned entry is a symlink. | Stop. Inspect the link and its target independently. Do not follow, move or delete it automatically. |
| unexpected-type | A required file/directory has the wrong filesystem type, or an ancestor is not a directory. | Stop. Determine whether the Catalog row or filesystem object is authoritative; preserve both until resolved. |
| uninspectable-path, uninspectable-directory, uninspectable-entry | Metadata or directory enumeration could not be read reliably. | Stop. Resolve permissions/filesystem errors and rerun; do not infer absence. |
| missing-required-path | A required Catalog-owned database or directory is absent. | Stop. Establish whether the row is stale or data is missing; recover only from a verified backup or an approved operator decision. |
| orphan-path | An object under a scanned storage root has no Catalog path claim. | Do not adopt or delete. Correlate it with backups, migration records and immutable identities. |
| path-collision | Different system/module identities claim the same path. | Stop reservation migration. Establish ownership from immutable ERP/module identity and historical evidence; never choose by slug or display name. |
| case-insensitive-path-collision | Distinct relative paths collide on case-insensitive filesystems. | Stop. Resolve the identity conflict before cross-platform reservation. |
| duplicate-erp-identity | Multiple Catalog systems claim one ERP GUID. | Stop. Resolve the duplicate identity and all affected ERP/module files manually. |
| ambiguous-module-owner | A module's ERP GUID does not resolve to exactly one system. | Stop. Reconcile module and system identity records. |
| module-path-mismatch | Persisted module DB path differs from the canonical module path for its owner. | Stop. Preserve both paths and establish the intended owner before changing metadata. |
| missing-module-path | An ERP module row has no stored DB path. | Review the module identity and deployment history; do not invent a path. |
| schema-table-missing | The Catalog database lacks the expected erp_modules table. | Upgrade/migrate through the supported application process, then rerun; the inventory never upgrades the schema. |
| unclassified-owned-entry | An object exists under a system/ERP directory but is not one of the known path roles. | Review and assign a documented role or retain it as an explicit orphan/conflict. |

A report with any finding has status "conflicts" and exits 2. A clean report has status "clean" and exits 0. A clean report is a necessary precondition, not approval to move or delete legacy data.

## Tests

~~~bash
node --test test/scripts/inventory-catalog-paths.test.js
~~~

Tests cover clean deterministic inventory, read-only filesystem/database state, missing required files, orphan objects, symlink entries and outside sentinels, duplicate ownership, unsafe persisted paths, and symlinked DATA_DIR/Catalog database rejection.
