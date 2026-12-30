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
2. **Progressive prerequisite gating in the v2 Administration UI:** `packages/shared-ui/v2-roles-manager.js` enforces the same dependency order interactively:
   - Dependent capability checkboxes remain disabled (with a human-readable tooltip naming the missing prerequisites) until all required prerequisites are checked.
   - Unchecking a prerequisite automatically cascade-unchecks any selected capability that depends on it, ensuring the UI never submits an invalid DAG state.
3. **Separation of Duties remains advisory/disposition-governed for non-critical conflicts:** Consistent with the revised small-organisation SoD specification (`docs/specs/entry-ux-dag-projection-dsl-spec.md`), non-critical SoD overlaps in custom roles are surfaced clearly in a grouped conflict table rather than hard-blocking small organisations; Admin-Duty isolation (`ADR-0005`) remains strictly enforced.

## Consequences

- **Positive:** Explicit least-privilege auditing — every permission granted by a custom role is explicitly declared by the administrator and persisted in `erp_custom_roles.capabilities_json` with zero hidden auto-grants.
- **Positive:** Defense in depth — both direct API clients and the browser UI enforce identical DAG-closure invariants.
- **Trade-off:** Direct API callers of `POST /api/v1/erp/roles` and `PATCH /api/v1/erp/roles/:id` must supply a DAG-closed capability list (matching the `prerequisites` metadata returned by `GET /api/v1/erp/roles`).
