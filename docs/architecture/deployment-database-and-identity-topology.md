# Entry.ERP Deployment, Database and Identity Topology

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 3 — Authoritative Architecture Topology Specification |
| **Status** | Active (Approved Baseline) |
| **Issue** | [#128](https://github.com/chrissherlock/entry/issues/128) |
| **Governing ADRs** | [ADR-0001](../adr/0001-financial-system-of-record-architecture.md), [ADR-0004](../adr/0004-entry-erp-shell-and-app-extraction.md), [ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0010](../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0021](../adr/0021-catalog-database-inventory-and-read-api.md), [ADR-0022](../adr/0022-durable-catalog-security-audit-events.md), [ADR-0026](../adr/0026-sqlite-persistence-profile-and-boundary.md) |
| **Last Audited** | `2026-12-27` against `main` |

---

## 1. Topology Overview

Entry.ERP uses a **three-plane, database-per-tenant SQLite topology** inside a single-origin Node.js Express runtime (`ADR-0004`, `ADR-0005`, `ADR-0026`). Each security plane owns a distinct SQLite store so platform operations, tenant governance, and accounting records stay isolated.

```mermaid
flowchart TD
  subgraph Plane1["Plane 1: Platform Infrastructure (Catalog Admin)"]
    CatUI["systems.html"] --> CatAPI["/api/v1/catalog/*"]
    CatAPI --> CatDB[("catalog.db")]
  end

  subgraph Plane2["Plane 2: Tenant Control & Identity"]
    Shell["Entry.ERP v2 Shell (/v2/)"] --> AuthAPI["/api/v1/auth/* & /api/v1/erp/*"]
    AuthAPI --> IdDB[("identity.db")]
    AuthAPI --> ErpDB[("data/erps/<erp_guid>/erp.db")]
    AuthAPI --> CoreDB[("core.db")]
    Shell --> TraceDB[("trace-store.db")]
  end

  subgraph Plane3["Plane 3: Financial Authority & Operational Satellites"]
    BooksAPI["/api/v1/* (Entry.Books)"] --> BooksDB[("books.db")]
    SatAPI["11 Operational Modules (/payables, /receivables, ...)"] --> SatDB[("data/apps/<mod>/<slug>.db")]
    SatDB -->|"Transactional Outbox -> POST /api/v1/ledger-events"| BooksAPI
  end
```

---

## 2. Authoritative Store Responsibility Matrix

Every SQLite file in Entry.ERP has one accountable owner, one migration owner, and one access boundary.

| Store & Path Pattern | Owner & Plane | Authoritative Data | Migration Owner | Backup / Restore Policy | Access Boundary |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`catalog.db`** (`data/catalog.db`) | Platform Catalog (`src/models/catalog/catalog.js`) · Plane 1 | Registered ERP systems, `erp_modules`, pipelines, `catalog_users`, `catalog_read_tokens`, hash-chained `catalog_audit_events` | `catalog.js` & `erp-identity-migration.js` | Included in host backup; never bundled inside tenant `.zip` exports | Catalog Admin sessions & `catalog.systems.read` bearer tokens only |
| **`identity.db`** (`data/identity.db`) | Shared Identity (`packages/shared-identity/index.js`) · Plane 2 | SSO user records, `user_app_access`, HMAC-signed `erp2.*` principal context tokens | `packages/shared-identity/index.js` | Host-level backup; password hashes stripped on clone/restore | Server auth middleware only; never exposed to browser SQL |
| **`erp.db`** (`data/erps/<erp_guid>/erp.db`) | Tenant Control Plane (`src/models/erp/erp-db.js`) · Plane 2 | Per-ERP settings, `user_erp_grants`, `user_module_grants`, `erp_audit_logs` | `src/models/erp/erp-db.js` | Bundled in tenant `.zip` backup; credentials reset on restore-as-new | Tenant Admin Duty for mutations; read-only projection via `/api/v1/me/capabilities` |
| **`core.db`** (`data/core.db` or tenant core) | Platform Core (`src/models/core/db.js`) · Plane 2 | Universal Party Master, SHA-256 Evidence Vault, BigInt FX rates, scoped idempotency, hash-chained `audit_log_entries` | `src/models/core/db.js` | Backed up with platform/tenant state; append-only audit triggers | `/api/v1/core/*` authenticated APIs only |
| **`books.db`** (`data/systems/<slug>.db`) | `Entry.Books` (`src/models/ledger/db.js`) · Plane 3 | Authoritative Chart of Accounts, control accounts, double-entry journals, fiscal periods, Posting Rules, tax history | `src/models/ledger/db.js` (`user_version = 6`) | Atomic tenant `.zip` backup (`VACUUM INTO`) + `PRAGMA integrity_check` | `Entry.Books` API & trusted first-party outbox inbox (`POST /api/v1/ledger-events`) |
| **Satellite Module DBs** (`data/apps/<mod>/<slug>.db`) | 11 Operational Modules (`apps/*/db.js`) · Plane 3 | Module operational subledgers (bills, invoices, stock, payroll, assets, leases, loans, tax, projects, investments, treasury) and local `outbox_events` | Respective `apps/<mod>/db.js` | Bundled in tenant `.zip` backup with `books.db` | Owning module router only; never writes `books.db` directly |
| **`trace-store.db`** (`data/traces.db`) | Diagnostics (`src/models/diagnostics/trace-store.js`) · Plane 2 | Correlated HTTP/DB execution traces (`X-Request-Id`, `ADR-0014`) | `src/models/shared/migrations.js` | Ephemeral operational telemetry; excluded from financial restore | Tenant Admin Duty (tenant-scoped) & Catalog Admin (platform-scoped) |

---

## 3. Supported Deployment Profiles

Aligned with [ADR-0026](../adr/0026-sqlite-persistence-profile-and-boundary.md), Entry.ERP supports three deployment profiles on local POSIX storage (`WAL`, `synchronous = FULL`, `foreign_keys = ON`, `busy_timeout = 5000`):

1. **Single-User / Local Desktop Profile:** Single Node.js process in Single-DB or Catalog mode on local disk. Logical tenant separation exists, and one local user operates under `SINGLE_OWNER` governance.
2. **Single-Tenant Hosted Profile:** Single Node.js process serving one business ERP system (`catalog.db` + one `erp_guid` group) with multi-user `DUAL_DUTY_MAKER_CHECKER` SoD.
3. **Multi-Tenant Single-Host Catalog Profile:** Single Node.js process serving up to 100 isolated tenant ERP systems on one host. Each tenant's `erp.db`, `books.db`, and module DBs are physically separate files.
4. **Unsupported Profile:** Multi-node active-active hosts sharing SQLite files over NFS or SMB are unsupported until an ADR-0026 revisit trigger fires.

---

## 4. Why Stores Stay Separate and Consolidation Evaluation

| Store Boundary | Justification to Keep Separate | Consolidation Evaluation |
| :--- | :--- | :--- |
| **`catalog.db` vs. Tenant DBs** | Enforces Plane 1 vs. Plane 2/3 Three-Tier SoD (`ADR-0005`). A tenant compromise cannot reach other tenants or platform pipelines. | **Do not merge.** Required security isolation boundary. |
| **`erp.db` vs. `books.db`** | Separates Tenant Admin Duty (IAM, grants, governance audit) from Operational Duty (double-entry journals). | **Do not merge.** Required SoD boundary. |
| **`books.db` vs. Satellite DBs** | Keeps `Entry.Books` as the sole financial authority (`ADR-0001`). Satellites evolve schemas independently and communicate via versioned `/api/v1/*` contracts. | **Do not merge.** Prevents cross-module SQL coupling. |
| **`identity.db` vs. `erp.db` / `local-erp-identity.js`** | `identity.db` holds cross-app SSO principal context while `erp.db` holds per-tenant role grants. | **Rationalize overlapping seams:** Canonical entity/identity verification claims are being unified under `#1000` (`#625`) and `#680` without collapsing security planes. |
| **`trace-store.db`** | Isolates high-volume diagnostic writes on a worker thread so telemetry never blocks ledger writes. | **Keep separate.** Prevents WAL write contention on `books.db`. |

---

## 5. Cross-Database Transaction Boundaries and Recovery

Entry.ERP **never uses distributed two-phase commit (2PC)** across SQLite files.

1. **Intra-Database Atomicity:** Multi-step writes inside one SQLite file execute via `runInTransaction(db, fn)` using SQLite `BEGIN` / `SAVEPOINT` / `RELEASE` / `ROLLBACK TO`.
2. **Cross-Database Consistency (Transactional Event Delivery, `ADR-0010`):** A satellite module writes the operational row and an `outbox_events` row inside one local SQLite transaction. The dispatcher then sends the event to `Entry.Books` (`POST /api/v1/ledger-events`) with a deterministic `Idempotency-Key`.
3. **Failure and Recovery Semantics:**
   - **Crash before local commit:** Neither the operational row nor the `outbox_events` row exists. The caller retries safely.
   - **Crash after local commit, before Books acknowledgement:** The dispatcher retries with exponential backoff. `Entry.Books` deduplicates by `Idempotency-Key`.
   - **Validation/control rejection by Books:** The event moves to `DEAD_LETTER`. An administrator resolves it in `Tenant Diagnostics`.
   - **Degraded single tenant (`/readyz`):** One damaged tenant DB returns `200 degraded` at host level and `503` for `?system=<slug>` without taking healthy tenants offline.

---

## 6. Lifecycle Operations Across the Topology

1. **Provisioning:** Catalog Admin creates a new `erp_guid` record in `catalog.db`, initializes `erp.db` and `books.db`, and provisions enabled satellite DBs on demand (`ADR-0021`).
2. **Schema Migration & Upgrades:** Each store applies forward-only migrations under its own owner (`db.js`) after writing a pre-migration `.bak` copy.
3. **Backup & Restore:** Catalog exports a tenant `.zip` containing consistent snapshots (`VACUUM INTO`) of `erp.db`, `books.db`, and provisioned module DBs plus attachments. Restore runs `PRAGMA integrity_check`, strips copied password hashes on restore-as-new (`AGENTS.md` §3), and requires fresh bootstrap admin credentials.
4. **Disaster Recovery:** Host recovery restores `catalog.db`, `identity.db`, `core.db`, and tenant snapshots within ADR-0026 RTO (`< 60s` per tenant).
5. **Decommissioning:** Archive marks the tenant read-only in `catalog.db`. Hard deletion removes tenant files through tracked cleanup manifests (`#680` / `#875`) without touching sibling tenants.
