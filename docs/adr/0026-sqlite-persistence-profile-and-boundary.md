# ADR-0026: Supported SQLite Persistence Profile, Limits and Import Boundary

- **Status:** Accepted
- **Date:** 2026-12-27
- **Issue:** [#926](https://github.com/chrissherlock/entry/issues/926)
- **Related ADRs:** [ADR-0001](0001-financial-system-of-record-architecture.md), [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0010](0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0021](0021-catalog-database-inventory-and-read-api.md)
- **Related Issues:** `#128` (deployment, database and identity topology), `#130` (production-readiness gate), `#808` (production Node.js baseline)

---

## 1. Context

Every Entry.ERP store uses a per-system or per-module SQLite file opened through Node.js `node:sqlite`. On 2026-12-27, 26 source files across `src/`, `apps/`, and `packages/` import `node:sqlite` directly.

ADR-0001 selects per-tenant SQLite for strong isolation, simple backups, and low operational overhead. Before this decision, no ADR defined the measured single-tenant envelope or recovery targets. It also lacked a `node:sqlite` stability policy, engine revisit triggers, and a cap on direct `node:sqlite` imports.

---

## 2. Decision

### 2.1 Supported Deployment Profiles

1. **Single-process local deployment (Primary Supported Profile):** One Node.js process serves isolated tenant SQLite files on local POSIX storage. Each database enables WAL mode, `synchronous = FULL`, `foreign_keys = ON`, and `busy_timeout = 5000`.
2. **Bounded local multi-process workers (Supported with Constraints):** Local worker threads or co-located helper processes may share local POSIX storage. They must use the same WAL and `busy_timeout = 5000` settings.
3. **Multi-node shared-filesystem SQLite (Unsupported):** Multi-host SQLite over NFS, SMB, or network block replication is unsupported.

### 2.2 Measured Single-Tenant Envelope

Limits below come from two consecutive runs of `node scripts/benchmark-sqlite-persistence.mjs --json`. Both runs used **Node.js `v26.15.1`** (`darwin/arm64`, Apple M3, 8 cores, 24 GB RAM, local NVMe storage):

| Metric | Run 1 | Run 2 | Tolerance / Variance |
|---|---:|---:|---|
| 1,000 journal lines — DB size / Trial Balance query | 0.09 MB / 0.15 ms | 0.09 MB / 0.15 ms | 0.0% size / 0.0% query |
| 10,000 journal lines — DB size / Trial Balance query | 0.65 MB / 1.47 ms | 0.65 MB / 1.44 ms | 0.0% size / 2.0% query |
| 50,000 journal lines — DB size / Trial Balance query | 3.19 MB / 7.48 ms | 3.19 MB / 7.47 ms | 0.0% size / 0.1% query |
| 50,000 journal lines — Online `VACUUM INTO` backup | 11.6 ms | 11.4 ms | 1.7% |
| 50,000 journal lines — Copy restore + `PRAGMA integrity_check` | 25.2 ms | 25.4 ms | 0.8% |
| 1 writer (40 balanced tx) — p95 latency / throughput | 0.10 ms / 2,891 tx/s | 0.10 ms / 3,121 tx/s | p95 within 0.01 ms |
| 4 concurrent writers (160 tx) — p95 / max latency | 0.10 ms / 22.16 ms | 0.09 ms / 22.44 ms | p95 within 0.01 ms |
| 8 concurrent writers (320 tx) — p95 / max latency | 0.09 ms / 85.35 ms | 0.09 ms / 122.13 ms | Tail lock wait rises at 8 writers |

**Supported Operational Envelope (Per Tenant):**
- **Concurrent writers per tenant:** Up to 4 sustained concurrent writers (p95 `<= 0.10 ms`, max `< 25 ms`, zero `SQLITE_BUSY`). Bursts up to 8 writers remain safe with rising tail latency.
- **Database size per tenant store:** Up to 500 MB per SQLite file. This operational assumption extrapolates from 3.19 MB at 50,000 journal lines.
- **Tenants per host:** Up to 100 active tenant ERP systems per host. This assumption is bounded by host file descriptors and backup windows (`#128`, `#803`).

### 2.3 Recovery Objectives (Per Tenant)
- **RPO (Recovery Point Objective):** Zero committed data loss on crash recovery (`synchronous = FULL` with WAL). On host loss, RPO equals the last Catalog backup snapshot.
- **RTO (Recovery Time Objective):** Under 60 seconds per tenant for backup restore plus `PRAGMA integrity_check` (measured `25.4 ms` at 50,000 lines).

### 2.4 `node:sqlite` Stability Policy and Minimum Node.js Version
- **Pinned runtime:** Entry.ERP targets **Node.js 26** (`v26.15.1` verified with zero `ExperimentalWarning` on `node:sqlite`), coordinated with `#808`.
- **Stability tracking:** Before every Node.js major or minor upgrade, run `npm test` and `node scripts/benchmark-sqlite-persistence.mjs`. Record any `node:sqlite` API or pragma behaviour change in an ADR amendment before bumping the supported Node.js range.

### 2.5 Revisit Triggers for a Second Database Engine
Entry.ERP remains SQLite-only unless one or more of the following measured conditions occur in production or a committed customer requirement:
1. A single tenant requires sustained concurrent write throughput exceeding 4 writers with p95 write latency above 100 ms or recurring `SQLITE_BUSY` timeouts.
2. Active-active multi-node horizontal write scaling for a single tenant becomes a committed product requirement.
3. A single tenant database exceeds 500 MB and online `VACUUM INTO` backup plus `PRAGMA integrity_check` exceeds 60 seconds.
4. Upstream Node.js deprecates or introduces an incompatible breaking change in `node:sqlite` with no drop-in replacement.

### 2.6 Persistence Boundary for New Code
New source files under `src/`, `apps/`, and `packages/` must not import `node:sqlite` directly without an explicit architectural decision and allowlist update.

An automated architecture test ([`test/architecture/persistence/sqlite-import-boundary.test.js`](../../test/architecture/persistence/sqlite-import-boundary.test.js)) caps direct `node:sqlite` imports at the audited **26-file baseline** (as of 2026-12-27). Removing an import from a baseline file is allowed. Adding a direct `node:sqlite` import to any new file fails CI.

---

## 3. Consequences

- **Positive:** Teams have measured limits, clear RPO/RTO expectations, and concrete revisit triggers instead of informal assumptions.
- **Positive:** The import boundary prevents unbounded sprawl of raw SQLite connections across controllers and feature modules.
- **Trade-off:** Multi-node horizontal write scaling for a single tenant remains explicitly unsupported until a revisit trigger fires.
