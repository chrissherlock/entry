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
