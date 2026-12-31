# ADR-0033: Explicit DAG Prerequisite Enforcement for Custom Roles

- **Status:** Accepted & Implemented
- **Date:** 2026-12-31
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Tracks:** Issue `#1209`

## Context

Entry's Permission DAG (`src/models/auth/permission-graph.js`) models capability prerequisites (`ACTION_IMPLIES` and explicit cross-resource `requires` edges — for example, `books:account:manage` requires `books:account:read`, which requires `books:account:lookup`, and `books:journal:create` requires `books:journal:read`, `books:account:lookup`, and `books:tax_code:lookup`).

When administrators compose custom capability sets (`erp_custom_roles`, `/api/v1/erp/roles`), silently auto-expanding missing prerequisites on the server hides granted privileges from the caller and creates a mismatch between what an API client submitted and what the user actually receives. Conversely, allowing incomplete capability sets without prerequisites would produce broken UI states ("dead doors" or forms missing lookup dropdowns) and inconsistent authorization checks.

## Decision

1. **Server-side fail-closed prerequisite enforcement:** `normalizeCustomRoleCapabilities()` in `src/models/erp/erp-db.js` (invoked by `POST /api/v1/erp/roles` and `PATCH /api/v1/erp/roles/:id`) MUST verify that every direct prerequisite returned by `getDirectPrerequisites(capabilityKey)` is explicitly present in the submitted capability set.
   - Incomplete capability sets MUST be rejected with HTTP `400`, error code `MISSING_CAPABILITY_PREREQUISITES`, and a structured `details.missing` list naming each capability and its missing prerequisites.
   - Unknown capability keys and Admin-Duty `settings:*` capabilities remain rejected fail-closed with `400 INVALID_CAPABILITY`.
2. **Resource Subroles & progressive prerequisite gating in the v2 Administration UI:** `packages/shared-ui/v2-roles-manager.js` projects each of the 28 resource groups into its finite catalogue of DAG-closed **Resource Subroles** ([Resource Subroles Catalogue](../specs/resource-subroles-catalog.md)), ordered topologically by intra-module prerequisite dependency:
   - Selecting a subrole displays its exact granted permissions inline and guarantees intra-resource DAG closure.
   - Subroles whose intra-module cross-row prerequisites are not yet satisfied remain visibly disabled with their required prerequisite subrole(s) named inline (plus one-click prerequisite inclusion). *(Per [ADR-0036](0036-module-scoped-permission-isolation-and-inter-module-trust.md), DAG prerequisites are strictly intra-module; cross-module operations and reference lookups flow through signed inter-module trust rather than user-level foreign-module permissions.)*
   - Downgrading a prerequisite subrole automatically steps dependent subroles down to their highest still-valid subrole so the UI never submits an invalid DAG state.
3. **Governance-mode-aware Separation of Duties filtering:** Consistent with the revised small-organisation SoD specification (`docs/specs/entry-ux-dag-projection-dsl-spec.md`):
   - Subroles with intra-resource SoD conflicts (23 of the 121 active subroles) are hidden by default for structured multi-user organisations (`DUAL_DUTY_MAKER_CHECKER`) via a **"Show subroles with Separation of Duties conflicts"** filter, and enabled with an explicit residual-risk notice for `SINGLE_OWNER` / sole-operator organisations.
   - Active SoD conflicts (both intra-resource and cross-row/cross-module) are surfaced inline on the affected resource rows as well as in the grouped SoD conflict summary table; Admin-Duty isolation (`ADR-0005`) remains strictly enforced.

## Consequences

- **Positive:** Explicit least-privilege auditing — every permission granted by a custom role is explicitly declared by the administrator and persisted in `erp_custom_roles.capabilities_json` with zero hidden auto-grants.
- **Positive:** Defense in depth — both direct API clients and the browser UI enforce identical DAG-closure invariants.
- **Trade-off:** Direct API callers of `POST /api/v1/erp/roles` and `PATCH /api/v1/erp/roles/:id` must supply a DAG-closed capability list (matching the `prerequisites` metadata returned by `GET /api/v1/erp/roles`).
