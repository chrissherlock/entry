# ADR-0030: Cross-Module Policy Governance and Receiver Enforcement

- **Status:** Proposed
- **Date:** 2026-12-29
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

A single policy vocabulary and governance model is needed across Entry modules, but each receiver owns its domain data and business invariants. Centralising all enforcement in a gateway would create a bypass and could allow a policy service to authorise operations without current receiver-owned resource state. Conversely, duplicating policy logic in every module risks drift.

**Current implementation evidence:** `src/app.js` exposes a shared `requireAppAccess()` module-entitlement gate and a separate `requirePermission()` action-level guard backed by `actorHasPermission()`. Their adoption is inconsistent across module routes; generic module access is not proof of operation-specific authority. No central Policy Decision Point or complete versioned producer-grant registry was established by the current source review. [#1137](https://github.com/chrissherlock/entry/issues/1137) owns the full route inventory and adoption/conformance assurance; module issues retain their route implementation. The shared middleware functions are enforcement primitives, not evidence that every route uses them. The DAG-aware `requireCapability()` path does call the Permission DAG resolver, but a separate severity mismatch prevents its current guard from denying `BLOCKING` SoD conflicts: the evaluator emits `BLOCKING`/`INFORMATIONAL`, while `authorizeCapability()` checks only for `CRITICAL`. Follow-up [#1138](https://github.com/chrissherlock/entry/issues/1138) owns that defect; [#1137](https://github.com/chrissherlock/entry/issues/1137) owns route adoption and depends on the correction.

## Decision (proposed)

1. Adopt a logical **Policy Decision Point (PDP) / Policy Enforcement Point (PEP)** separation.
2. Every receiving module MUST be a PEP and MUST enforce the final allow/deny result before side effects.
3. Policy definitions, canonical action identifiers, grant governance and policy versioning have authoritative ownership. Action identifiers MUST reuse Entry's canonical Permission DAG node key (`module:resource:action`) and node metadata; no parallel/free-form permission vocabulary is introduced. A module cannot unilaterally alter a shared producer grant.
4. A shared PDP or common policy library MAY calculate reusable policy decisions, but the receiving module remains responsible for validating its own resource ownership, tenant/entity/ledger scope, workflow state and business invariants.
5. A policy decision MUST be bound to the exact caller, subject, producer, recipient, action, resource scope, grant version and request/payload identity. A decision for one request cannot be replayed for another.
6. Policy evaluation MUST fail closed when required identity, grant, ownership or policy evidence is missing, invalid, stale beyond the approved bound or unavailable.
7. Local caching is permitted only with explicit maximum staleness, revocation invalidation and outage semantics. No indefinite stale allow.
8. Human RBAC/SoD, machine delegation grants and receiver-local domain rules are separate policy inputs. Human permissions use the existing `G_dep` prerequisite DAG and identity-aware `G_sod` conflict graph over canonical `module:resource:action` nodes; `access_tier` remains orthogonal data visibility. Machine grants reference canonical action nodes but do not become human role grants or bypass subject permission/SoD checks. A policy result cannot manufacture a missing human permission or override Books accounting controls.
9. Allow and deny decisions, policy/grant changes and material policy failures link to the shared audit mechanism in #1103.

## Alternatives considered

- **Central gateway performs all authorisation:** rejected; receiving modules must not delegate away their final enforcement responsibility.
- **Independent bespoke policy logic in each module:** rejected as the target because it permits inconsistent semantics and unreviewed privilege drift.
- **Shared policy evaluator plus receiver enforcement:** proposed target; balances common policy semantics with receiver-owned resource and business checks.
- **Fail open during policy-service outage:** rejected for protected cross-module effects.

## Consequences

- A common policy contract and conformance suite are required.
- The architecture can use a central PDP, shared deterministic evaluator or bounded hybrid, subject to deployment and availability evidence.
- Receivers remain independently responsible for final enforcement.
- Policy cache/revocation semantics are security-critical and must be specified before implementation.
- No implementation is authorised by this Proposed ADR.

## Open questions for acceptance

- Should policy evaluation run in-process through a shared package, in a central service, or use a hybrid with a defined consistency model?
- What cache invalidation and maximum staleness are operationally acceptable?
- Which policy decisions may be cached, and which require live authoritative state?
- How should Books and operational modules compose shared grant checks with their local business permissions?
