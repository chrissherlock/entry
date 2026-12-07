# Plan: Multi-Database Versioning, Migrations & Module Compatibility Matrix

**Date:** 2026-12-08  
**Status:** Proposed / Ready for Roadmap  
**Related Plans:** `2026-12-080erp_rearchitecture_plan.md`, `completed/2026-12-07-unified_erp_module_architecture_plan.md`

---

## 1. Problem Statement & Guiding Principles

Entry.ERP is architected as a set of isolated SQLite databases (`catalog.db`, per-ERP `erp.db`, and per-module `books.db`, `leases.db`, `loans.db`, `stock.db`, `payroll.db`) connected strictly across versioned API boundaries.

Today, schemas evolve using idempotent additive `CREATE TABLE IF NOT EXISTS` and `PRAGMA table_info` / `ALTER TABLE` guards. While safe for early forward-only development, disparately evolving databases, backup/restore archives, `DEV ↔ TEST ↔ PROD` Change Packages, and independently upgradeable modules require explicit versioning and compatibility checks.

### Guiding Principles
1. **No N×M Internal Schema Coupling:** Because modules never open each other's SQLite files directly, a module's internal database schema version is **private to that module**. Cross-module compatibility is negotiated strictly via **API & Event Contract versions**, not internal SQLite table versions.
2. **Never Corrupt a Newer Database:** An older binary must refuse to open a SQLite database whose `schema_version` is newer than the binary's supported maximum, surfacing a clear upgrade error instead of silently misreading or corrupting data.
3. **Safe, Auditable Forward Upgrades:** Upgrading an older database to a newer schema version must automatically create a timestamped pre-migration backup and run numbered migrations inside transactions, recording every applied migration in `schema_migrations`.
4. **Catalog Admin as the Single Visibility Plane:** `catalog.db`, `/readyz`, and **Catalog Admin → Debugging & Diagnostics** surface the live version and compatibility state of every ERP and module.

---

## 2. The Three Versioning Layers

```mermaid
flowchart LR
    subgraph L1["Layer 1: Internal DB Schema Version (Private)"]
        DB["SQLite DB<br/>PRAGMA user_version = N<br/>schema_migrations table"]
    end

    subgraph L2["Layer 2: Module & API Contract Version (Public Boundary)"]
        MOD["Module Manifest<br/>moduleVersion: 1.2.0<br/>provides: books-api@1<br/>requires: erp-identity@^1.0"]
    end

    subgraph L3["Layer 3: Platform & Artifact Compatibility (Catalog Admin)"]
        CAT["catalog.db · /readyz<br/>Backup .zip manifest<br/>Signed Change Packages"]
    end

    L1 --> L2 --> L3
```

### Layer 1: Per-Database Schema Versioning (`PRAGMA user_version` + `schema_migrations`)
Every SQLite database in the ecosystem maintains its own monotonic integer schema version:
- `catalog.db`
- `erp.db` (per `erp_guid`)
- `books.db` (Entry.Books)
- `leases.db` (Entry.Lease)
- `loans.db` (Entry.Loan)
- `stock.db` (Entry.Stock)
- `payroll.db` (Entry.Pay)

Each database includes a standard `schema_migrations` table alongside SQLite's `PRAGMA user_version`:

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  app_version TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```

**Startup / Open Rules:**
| Condition | Action |
| :--- | :--- |
| `dbVersion === targetVersion` | Open normally (zero migration work). |
| `dbVersion < minSupportedVersion` | Refuse to open with `SCHEMA_TOO_OLD` (instruct user to run intermediate upgrade). |
| `minSupportedVersion <= dbVersion < targetVersion` | Create automatic pre-migration backup copy (e.g. `<file>.pre-v<N>.bak`), run each pending migration inside a `SAVEPOINT` / transaction, update `PRAGMA user_version`, and record in `schema_migrations`. |
| `dbVersion > targetVersion` | **Refuse to open** with `SCHEMA_NEWER_THAN_APP` (`503` on `/readyz`, clear error message in UI & logs). Never attempt silent downgrade. |

---

### Layer 2: Module Manifests, API Contracts & Event Versions
Each module exports a static, machine-readable manifest (exposed on its `/health` endpoint and registered in `catalog.db`):

```json
{
  "moduleType": "leases",
  "displayName": "Entry.Lease",
  "moduleVersion": "1.0.0",
  "dbSchemaVersion": 3,
  "minSupportedDbSchemaVersion": 1,
  "provides": {
    "leases-api": "1.0"
  },
  "requires": {
    "erp-identity": "^1.0",
    "books-api": "^1.0",
    "ledger-events": "^1.0"
  }
}
```

**API & Event Rules:**
- **URL Major Versioning:** Breaking HTTP contract changes increment the major path (`/api/v1/*` → `/api/v2/*`). Additive, backwards-compatible fields remain on `/api/v1/*`.
- **Event Envelope Versioning:** Every outbox / ledger event sent to `POST /api/v1/ledger-events` includes `eventType` and `eventVersion` (e.g. `lease.schedule_posted`, `eventVersion: 1`). `Entry.Books` supports overlapping event versions (`v1` and `v2`) during transition periods so modules can upgrade independently.
- **Cross-Module Header:** Requests carry `X-ERP-Id`, `X-Request-Id`, `Idempotency-Key`, and `X-Module-Version` for diagnostics and audit traceability.

---

### Layer 3: Platform Compatibility Matrix, Backups & Change Packages

#### A. Compatibility Evaluation at Boot & Module Attach
A shared `evaluateCompatibilityMatrix(manifests)` helper validates:
1. Every enabled module's `requires` ranges are satisfied by the active `Entry.ERP` (`erp-identity`) and `Entry.Books` (`books-api`, `ledger-events`) `provides` versions.
2. Every database attached to an ERP reports `compatible` (`dbVersion === targetVersion`) or `migrated` rather than `incompatible_newer` or `schema_too_old`.
3. `GET /readyz` and `GET /api/v1/catalog/diagnostics` expose the full version & compatibility matrix without leaking host filesystem paths.

#### B. Backup & Restore (`.zip`) Version Manifest
Every `.zip` backup archive created by Catalog Admin stamps `manifest.json` with:
```json
{
  "archiveFormatVersion": 2,
  "appVersion": "1.0.0",
  "erpGuid": "...",
  "databases": {
    "erp": { "schemaVersion": 1 },
    "books": { "schemaVersion": 4 },
    "leases": { "schemaVersion": 3 },
    "loans": { "schemaVersion": 2 },
    "stock": { "schemaVersion": 2 },
    "payroll": { "schemaVersion": 2 }
  }
}
```
On restore:
- If any DB inside the archive has `schemaVersion > appSupportedVersion`, reject the restore cleanly with an actionable message (`This backup was created by a newer version of Entry.ERP`).
- If older, restore the files and automatically run forward migrations before marking the ERP active.

#### C. `DEV ↔ TEST ↔ PROD` Signed Change Packages
Signed Change Packages already include SHA-256 + HMAC verification. Add:
- `packageFormatVersion` (integer, starting at `1`)
- `sourceAppVersion` & `sourceBooksSchemaVersion`
- Reject applying a package whose `packageFormatVersion` is unsupported by the target runtime, preventing silent drift during staged upgrades.

---

## 3. Shared Migration Runner Design

Introduce a small, zero-dependency migration utility (`src/models/shared/migrations.js`) reused by every database opener (`catalog.db`, `erp.db`, `books.db`, and all module DBs):

```js
runMigrations(db, {
  dbName,          // e.g. 'books', 'erp', 'leases', 'catalog'
  dbPath,          // filesystem path or ':memory:'
  appVersion,      // from package.json
  minSupported,    // oldest schema version this binary can migrate from
  migrations,      // ordered [{ version, name, up(db) }]
})
```

Key guarantees:
- Uses existing `withTransaction(db, fn)` (`SAVEPOINT`-safe).
- Computes a SHA-256 checksum of each migration's name/definition to detect accidental edits to already-applied historical migrations in dev/test.
- For on-disk DBs, runs `VACUUM INTO` or file copy to `<dbPath>.pre-v<next>.bak` before applying any pending migration.
- Supports a `dryRun: true` mode so Catalog Admin can preview pending migrations before upgrading a production ERP.

---

## 4. Phased Implementation Roadmap

| Phase | Scope | Deliverables |
| :--- | :--- | :--- |
| **Phase 1: Schema Migration Runner & Baseline v1** | `src/models/shared/migrations.js` + all DB openers | Create shared migration runner (`PRAGMA user_version` + `schema_migrations` + `SCHEMA_NEWER_THAN_APP` guard + automatic pre-migration backup). Baseline `catalog.db`, `erp.db`, `books.db`, `leases.db`, `loans.db`, `stock.db`, and `payroll.db` at `version = 1`. |
| **Phase 2: Module Manifests & `/health` Version Metadata** | All module routers + `apps/shell` + `src/app.js` | Add static manifests (`moduleVersion`, `dbSchemaVersion`, `provides`, `requires`) to every module and expose them via `/health` and `/api/v1/catalog/diagnostics`. Add `eventVersion` validation to `POST /api/v1/ledger-events`. |
| **Phase 3: Catalog Compatibility Matrix & Diagnostics UI** | `catalog.js`, `public/systems.html`, `public/systems.js` | Implement `evaluateCompatibilityMatrix()`. Display a **Version & Compatibility Matrix** table in **Catalog Admin → Debugging & Diagnostics** showing each DB's schema version, module API contracts, and migration status. |
| **Phase 4: Backup/Restore & Change Package Version Guards** | `catalog.js` backup/restore & `change-packages.js` | Stamp `.zip` backup manifests and signed Change Packages with schema and format versions; enforce reject-newer and auto-migrate-older on restore/import. |
| **Phase 5: Automated Upgrade & Downgrade Safety Tests** | `test/versioning-compatibility.test.js` | Add automated tests covering: (1) forward migration v1 → v2 with pre-migration backup, (2) rejecting a DB with `user_version = 999` (`SCHEMA_NEWER_THAN_APP`), (3) module `requires`/`provides` incompatibility detection, and (4) restoring an older vs newer `.zip` backup. |

---

## 5. Rollout Note

Implement **Phase 1** and **Phase 2** immediately after the `erp_guid` / `erp.db` rearchitecture stabilizes so every newly created `erp.db` and module DB starts life with `PRAGMA user_version = 1` and a clean `schema_migrations` baseline from day one.
