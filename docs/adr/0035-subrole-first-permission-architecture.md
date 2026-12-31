# ADR-0035: Subrole-First Permission Architecture & Zero Free-Standing Capabilities

- **Status:** Accepted & Implementing
- **Date:** 2026-12-31
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0033](0033-custom-role-dag-prerequisite-enforcement.md), [ADR-0034](0034-server-side-workbench-projection-and-access-tier-contract.md)
- **Tracks:** Issues `#1210` (canonical subrole architecture) and `#1211` (Stock-only reversal/recovery authority and UI projection)

## Context

Entry.ERP previously treated **92 free-standing capabilities** (`module:resource:action` keys in `src/models/auth/permission-graph.js`) as the primary authoring primitive, while **Resource Subroles** ([Resource Subroles Catalogue](../specs/resource-subroles-catalog.md)) were synthesized only in the browser UI (`packages/shared-ui/v2-roles-manager.js`).

This split created three structural problems:

1. **Client/Server Drift:** Subrole names, prerequisite hints, and SoD groupings were reconstructed on the client rather than owned by the backend permission graph.
2. **High Friction for New Module Functionality:** Adding a new feature required manually registering free-standing capabilities, inferring `ACTION_IMPLIES` chains, updating client-side naming heuristics, updating `JOB_ROLE_TEMPLATES` / `MODULE_ROLE_CATALOG`, and manually mapping legacy flat permission strings (`ledger.view`, `accounts.manage`) in Express routers.
3. **Orphan Capability Risk:** Nothing prevented a developer from adding a free-standing capability that had no valid subrole home, no UI selector, and no SoD classification.

## Decision

Entry.ERP adopts a **Subrole-First Permission Architecture** delivered across three waves:

### Wave 1 — Canonical Backend `SUBROLE_REGISTRY` & Custom Role Subrole Persistence

1. **Canonical Backend Registry (`src/models/auth/subrole-registry.js`):**
   - Deterministically builds and exports `SUBROLE_REGISTRY` and `SUBROLE_CATALOG` directly from the Permission DAG (`CAPABILITY_REGISTRY`, `getDirectPrerequisites`, `buildSodEdges`) for all 13 modules and 30 resource groups (157 finite subroles: 127 active + 30 `No Access`).
   - Each subrole entry has a stable canonical key (`<module>:<resource>:<subrole_slug>`, e.g. `books:journal:preparer`, `payables:bill:approver`, `receivables:credit_limit:override_approver`), human-readable `label`, `module`, `resource`, `capabilities` (intra-resource DAG-closed), `requiresSubroles` (cross-row / cross-module prerequisite subrole keys), `hasIntraSod`, and `intraConflicts`.
2. **Zero Free-Standing Capabilities Invariant:**
   - `validateSubroleRegistry()` enforces in unit tests and CI that **100% of capabilities in `CAPABILITY_REGISTRY` are owned by at least one registered Subrole**, every `requiresSubroles` reference resolves cleanly, and the Subrole prerequisite graph is strictly acyclic.
3. **Subrole Persistence on Custom Roles (`erp_custom_roles.subroles_json`):**
   - `erp_custom_roles` persists canonical `subroles_json` alongside compiled `capabilities_json` (backward-compatible `ALTER TABLE` for existing `erp.db` files).
   - `POST /api/v1/erp/roles` and `PATCH /api/v1/erp/roles/:id` accept either `subroles` (canonical subrole keys, compiled deterministically to DAG-closed capabilities and validated fail-closed with `400 INVALID_SUBROLE` / `400 MISSING_SUBROLE_PREREQUISITES`) or `capabilities` (derived automatically into canonical `subroles` for backward compatibility).
   - `GET /api/v1/erp/roles` returns `subroleCatalog` directly from the backend, and `packages/shared-ui/v2-roles-manager.js` consumes `payload.subroleCatalog` directly instead of synthesizing subrole names client-side.

### Wave 2 — Built-in Role Templates, Domain Roles & Subrole-Native SoD Projection

1. **Template & Domain Role Subrole Mapping:** Every built-in role in `JOB_ROLE_TEMPLATES` and every specialized domain role in `MODULE_ROLE_CATALOG` exposes its canonical `subroles` array (computed deterministically via `resolveSubrolesFromCapabilities()`) in `GET /api/v1/erp/roles` and `GET /api/v1/me/capabilities`.
2. **Subrole-Native SoD Conflicts:** `evaluateSubroleSod()` projects capability-level `G_sod` edges directly into canonical Subrole conflict descriptors (`scope`, `subroles`, `reason`, `permissionPairs`), eliminating duplicate client-side SoD grouping logic.

### Wave 3 — `requireSubrole()` Express Middleware & Module Route Guards

1. **`requireSubrole(subroleKeyOrKeys)` Middleware (`src/middleware/require-subrole.js`):**
   - Resolves the authenticated actor's effective capabilities/subroles (from module grants + assigned custom roles) and enforces fail-closed `403 FORBIDDEN` (`code: 'MISSING_SUBROLE'`) when the caller lacks the required subrole (while preserving Admin Duty isolation per `ADR-0005`).
   - Adopted in core routes (`src/controllers/ledger.js` and `src/app.js`) alongside backward-compatible legacy permission bridges so existing tests and API clients continue working seamlessly while new endpoints guard directly on canonical Subroles.

## Consequences

- **Positive:** Single backend source of truth for Subroles, prerequisites, and SoD across API, Admin UI, and CI.
- **Positive:** Adding new module functionality requires registering its capabilities/subrole in one place; the Admin UI, prerequisite locking, SoD diagnostics, and `requireSubrole()` guard update automatically.
- **Positive:** Zero breaking changes to existing `erp.db` databases or existing API clients submitting `capabilities`.


## Stock module authority boundary (ADR-0035 extension)

Stock operational permissions are not delegated Books permissions. The canonical capabilities `stock:movement:void` and `stock:outbox:release` are distinct:

- `stock:movement:void` (Stock Movement Reverser) permits initiation of a Stock-owned posted-movement correction only.
- `stock:outbox:read` (Stock Outbox Viewer) permits inspection of Stock outbox events and replay history.
- `stock:outbox:release` (Stock Outbox Releaser) permits dispatch/replay of eligible immutable Stock outbox events only; it includes the reader prerequisites.

Neither capability implies `books:journal:create`, `books:journal:approve` or `books:journal:void`. The Stock route must enforce the matching Stock subrole with `requireSubrole()`; the Books receiver remains responsible for verifying the signed producer event and constructing or rejecting the compensating journal under Books-owned controls. A Stock correction request is not a direct journal command, and the Stock operator never supplies journal lines or account directions.

The generated Resource Subroles are `stock:movement:reverser` and `stock:outbox:releaser`. Each includes only its own resource capability plus DAG prerequisites; the outbox role is not a movement reversal role. They must remain free of Books journal capabilities in the role editor, API response, permission tree and tests.

Assigned custom-role `accessTiers` and `fieldScopes` are part of the effective request-time projection. `GET /api/v1/me/capabilities` exposes the union of valid user-level and assigned custom-role scopes; removing a role removes scopes that no longer have another grant. Admin Duty remains isolated from operational module capabilities and scopes.


## Explicit route-enforcement scope

The #1211 extension enforces Stock subroles for item/movement reads, posted-movement reversal and outbox inspection/recovery only. Item creation and purchase/sale/count posting retain their legacy `journal.create` route guard. Consumables, warehouse, adjustment, landed-cost and reconciliation routes remain authenticated-only and do not yet enforce resource subroles. This ADR extension does not claim those other Stock routes have migrated; their permissions require separately scoped work.