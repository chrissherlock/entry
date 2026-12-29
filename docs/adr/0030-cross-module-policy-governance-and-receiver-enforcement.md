# ADR-0030: Cross-Module Policy Governance and Receiver Enforcement

- **Status:** Accepted — module-owned authorization decision and enforcement boundary; policy governance/distribution details remain subject to the open questions below
- **Date:** 2026-12-29
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

A single policy vocabulary and governance model is needed across Entry modules, but each receiver owns its domain data and business invariants. Centralising final authorization decisions in a gateway or shared guard would create a universal decision point and could authorize operations without current receiver-owned resource state. Conversely, duplicating permission vocabularies and policy semantics in every module risks drift. The accepted design shares contracts and neutral primitives while keeping the final authorization decision and enforcement implementation module-owned.

**Current implementation evidence:** `src/app.js` exposes a shared `requireAppAccess()` module-entitlement gate and a separate `requirePermission()` action-level guard backed by `actorHasPermission()`. Their adoption is inconsistent across module routes; generic module access is not proof of operation-specific authority. No central Policy Decision Point or complete versioned producer-grant registry was established by the current source review. [#1137](https://github.com/chrissherlock/entry/issues/1137) owns the full route inventory and adoption/conformance assurance; module issues retain their route implementation. The shared middleware functions are enforcement primitives, not evidence that every route uses them. The DAG-aware `requireCapability()` path does call the Permission DAG resolver, but a separate severity mismatch prevents its current guard from denying `BLOCKING` SoD conflicts: the evaluator emits `BLOCKING`/`INFORMATIONAL`, while `authorizeCapability()` checks only for `CRITICAL`. Follow-up [#1138](https://github.com/chrissherlock/entry/issues/1138) owns that defect; [#1137](https://github.com/chrissherlock/entry/issues/1137) owns route adoption and depends on the correction.

## Decision (accepted)

1. **Each receiving module owns the final authorization decision and enforcement boundary for its API operations.** A module MUST independently decide whether the authenticated caller/initiating principal is authorized for the requested action and resource. The decision MUST be enforced before side effects.
2. A shared cross-module `authorizeCapability()` / `requireCapability()` guard, gateway, common policy package or central policy service MUST NOT make the final domain-authorization decision on behalf of all modules. No module may delegate away its final authorization responsibility.
3. Modules MUST use the canonical Permission DAG action identifiers (`module:resource:action`), node metadata, `G_dep` prerequisite semantics and identity-aware `G_sod` semantics. No parallel/free-form permission vocabulary is permitted.
4. Each module-owned decision MUST evaluate the applicable action capability, authenticated caller, initiating principal and delegation, producer grant where relevant, tenant/book/entity/ledger/resource scope, domain-role requirements, workflow state and business invariants. It MUST fail closed for missing, malformed, stale or unavailable required evidence.
5. Shared authentication/identity-context verification, canonical vocabulary and graph semantics, policy governance/version metadata, policy distribution, audit/provenance/correlation primitives, denial schemas, test fixtures and cross-module conformance suites MAY be reused. These shared components are non-authoritative primitives and MUST NOT return a final allow/deny result that a module treats as a substitute for its own decision.
6. Central governance MAY author, approve, version and distribute policy contracts or producer grants. A central service MUST NOT replace module-owned evaluation of the current request, resource ownership, local SoD and business constraints.
7. A policy or authorization result MUST be bound to the exact caller, initiating subject, producer, recipient module, action, resource scope, grant/policy version and request/payload identity. A result for one request or module MUST NOT be replayed to authorize another.
8. Local caching is permitted only with explicit maximum staleness, revocation invalidation and outage semantics. No indefinite stale allow; each module remains responsible for failing closed when required current evidence cannot be established.
9. Human RBAC/SoD, machine delegation grants and receiver-local domain rules are separate policy inputs. Machine grants reference canonical action nodes but do not become human role grants or bypass subject permission/SoD checks. A policy result cannot manufacture a missing human permission or override Books accounting controls.
10. Allow and deny decisions, policy/grant changes and material policy failures link to the shared audit mechanism in #1103.

## Alternatives considered

- **Central gateway performs all authorisation:** rejected; receiving modules must not delegate away their final enforcement responsibility.
- **Independent bespoke policy logic in each module:** rejected as the target because it permits inconsistent semantics and unreviewed privilege drift.
- **Shared policy evaluator/guard as final decision point:** rejected; it would recreate a universal authorization authority. Shared neutral primitives and conformance tests remain acceptable, but each module owns its final decision.
- **Fail open during policy-service outage:** rejected for protected cross-module effects.

## Consequences

- A common policy contract and conformance suite are required.
- The architecture may use central governance and policy distribution, but not a central/shared final authorization decision point. The topology of non-authoritative policy distribution remains to be assessed.
- Every module independently evaluates and enforces its own final authorization decision.
- Policy cache/revocation semantics are security-critical and must be specified before implementation.
- No implementation is authorised by this Proposed ADR.

## Open questions for acceptance

- What policy distribution and version synchronization mechanism best supports independently implemented module-owned decisions without creating a central final decision point?
- What cache invalidation and maximum staleness are operationally acceptable?
- Which policy inputs may be cached by each module, and which require live authoritative state at the receiving boundary?
- How should Books and operational modules independently compose shared producer-grant contracts with their own local business permissions and accounting controls?
