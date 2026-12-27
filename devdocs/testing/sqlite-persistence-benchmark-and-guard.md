# SQLite Persistence Benchmark and Import Boundary Guard

This guide describes how to run the single-tenant SQLite envelope benchmark and the direct `node:sqlite` import guard test established by [ADR-0026](../../docs/adr/0026-sqlite-persistence-profile-and-boundary.md) (`#926`).

## 1. Single-Tenant Persistence Benchmark

Use `scripts/benchmark-sqlite-persistence.mjs` to measure database size, Trial Balance aggregation latency, online `VACUUM INTO` backup time, restore plus `PRAGMA integrity_check` time, and concurrent WAL writer latency.

### Run the benchmark

1. Open a terminal at the repository root.
2. Run the benchmark twice to check repeatability:

```sh
node scripts/benchmark-sqlite-persistence.mjs
node scripts/benchmark-sqlite-persistence.mjs --json
```

3. Compare database sizes (must match exactly) and p95 latencies (must stay within normal local jitter).

The script creates a temporary directory under the OS temp folder and deletes it automatically when the run finishes.

## 2. Direct `node:sqlite` Import Boundary Guard

`test/architecture/persistence/sqlite-import-boundary.test.js` enforces the persistence boundary in ADR-0026.

- **Scope:** Scans every `.js`, `.mjs`, and `.cjs` file under `src/`, `apps/`, and `packages/`.
- **Allowlist:** Contains the audited 26-file baseline of existing direct `node:sqlite` importers.
- **Pass condition:** Every importing file belongs to the allowlist. Removing a `node:sqlite` import from an allowlisted file passes.
- **Fail condition:** Any new file outside the allowlist imports `node:sqlite`.

### Run the guard test

```sh
node --test test/architecture/persistence/sqlite-import-boundary.test.js
```

To add a new approved storage adapter, record the decision in an ADR amendment and update `SQLITE_IMPORT_ALLOWLIST` in `test/architecture/persistence/sqlite-import-boundary.test.js`.
