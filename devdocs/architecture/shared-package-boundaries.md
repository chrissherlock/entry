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

## 3. Mechanical enforcement

`test/unit/shared/shared-package-boundaries.test.js` scans every `.js` file under `packages/` and fails if any static or dynamic import references `src/` or `apps/`. It also verifies positive (`packages -> packages`) and negative (`packages -> src/apps`) boundary fixtures.


## 4. Residual satellite imports discovered after the accepted boundary tranche (#1121)

The original #920 migration tranche and this document's approved-exception table do not enumerate every remaining generic helper import. The 2026-12-29 #1109 platform inventory found these residual source call sites:

| Satellite file | Current deep import | Disposition |
|---|---|---|
| `apps/receivables/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrate to `packages/shared-runtime/index.js` after semantic comparison. |
| `apps/payables/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrate to shared runtime. |
| `apps/assets/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrate to shared runtime. |
| `apps/investments/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrate to shared runtime. |
| `apps/treasury/service.js` | `withTransaction`, `utcNowIso` from `src/models/ledger/db.js` | Migrate to shared runtime. |
| `apps/leasing/outbox-dispatcher.js` | Transaction/time and trace-context functions from `src/models/ledger/db.js` and `src/middleware/request-tracing.js` | Migrate generic helpers to shared runtime; preserve Leasing-specific outbox persistence adapter. |
| `apps/receivables/app.js` | `getCurrentTraceContext` from `src/middleware/request-tracing.js` | Migrate trace-context access to shared runtime. |

This is a newly evidenced residual tranche, not a reopening of completed #918/#920. [#1121](https://github.com/chrissherlock/entry/issues/1121) owns semantic review, migration, core compatibility-facade disposition and mechanical enforcement. Do not include domain-specific Books ledger errors, accounting helpers, permission policy or Stock's explicitly documented date-normalization exception in this migration by default.
