# ADR-0029: Cross-Module Delegation and Producer-to-Capability Grants

- **Status:** Accepted
- **Date:** 2027-01-01 (proposed 2026-12-29)
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0007](0007-canonical-module-registry-and-identity.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

A module's successful authentication does not establish that it may ask another module to perform an arbitrary action. Existing human per-module RBAC/SoD grants (ADR-0012), service-token permissions and Books trusted producer namespaces do not yet form one explicit, verifiable producer-to-capability delegation model.

The receiver must distinguish a human/integration subject, the current service actor, the producer, the operation, the target and the resource scope. It must also prevent a service from expanding authority during a multi-hop workflow.

## Decision (proposed)

1. Introduce a first-class logical **delegation grant** contract for cross-module actions. The physical persistence location and API are deferred to the architecture review.
2. Every grant MUST identify a stable grant ID/version, issuer/approver, grantee service, recipient, permitted canonical action/operation permission nodes (the `module:resource:action` keys, including read/query operations) and event types, tenant scope, entity/ledger/resource scope, validity, status, conditions, delegation policy and audit linkage. Free-form permission names or a parallel action vocabulary are not accepted.
3. A grant MUST distinguish **service-owned** authority from **subject-delegated** authority. A user-initiated operation must preserve the authenticated human/integration subject. Tenant-owned autonomous business work must identify its durable non-human subject (the `service_account` principal defined by #639 when its implementation is enabled); platform-owned work must identify the canonical platform service principal and governing schedule/policy. The immediate dispatcher/service actor is recorded separately and MUST NOT replace the initiating subject. No generic null/system actor is permitted. For a user-delegated operation, the machine grant does not replace the subject's applicable canonical human permission or the `G_dep`/`G_sod` checks. `access_tier` remains a separate data-visibility constraint, not a grant.
4. A grant MUST be attenuating. A downstream delegation cannot broaden action, recipient, tenant, resource, validity or subject scope beyond its parent grant. Grants are non-delegable unless explicitly allowed.
5. A producer MUST NOT create, approve or broaden its own grant. Grant issuance, change and revocation are governed administrative actions with SoD and immutable audit evidence.
6. Human module roles and service delegation grants are separate authority domains. A user's module role may be an input to a policy decision, but it does not automatically grant a producer service permission to act.
7. The receiving module MUST validate the grant and current scope independently; the producer's possession of a grant reference is not sufficient.
8. Grant revocation prevents new authorisations. Pending durable events are re-evaluated at processing; completion of pre-authorised work requires an explicit, auditable policy exception and cannot be inferred from the event's age.
9. Books grants permit only the controlled producer event/command interface. They do not confer general journal creation, amendment, reversal, approval or control-override permissions.

## Alternatives considered

- **Treat module registry membership as blanket trust:** rejected; identity registration is not operation authority.
- **Treat event namespace ownership as sufficient authorisation:** rejected; namespaces constrain producer/event mapping but do not define user delegation or resource scope.
- **Reuse human RBAC grants as service grants:** rejected; human duties and machine delegation have different subjects, lifecycles and enforcement points.
- **Rely only on the source module's permission check:** rejected; the receiver must independently validate the current grant and its own resource/business rules.
- **Allow services to delegate their full service-token permissions:** rejected; authority must be explicitly attenuated and bound to the target operation/resource.

## Consequences

- A governed grant registry and lifecycle are required, but this ADR does not yet select the storage database or administration UI.
- Module registry, human RBAC/SoD, service authentication, identity provenance and receiver-side business permissions remain distinct inputs.
- Grant issuance/revocation becomes auditable security-sensitive administration.
- Existing producers will require a path-by-path grant mapping before enforcement can be enabled.
- No implementation is authorised by this Proposed ADR.

## Open questions for acceptance

- Which control-plane database owns the authoritative grants: per-ERP `erp.db`, a dedicated security store, or a combination?
- Which roles may issue, approve, revoke and inspect grants, and how does the model integrate with existing Admin Duty and SoD controls?
- Are grants stored as records evaluated online, signed capability documents, or a hybrid?
- What is the exact policy for events already queued when a grant is revoked?
