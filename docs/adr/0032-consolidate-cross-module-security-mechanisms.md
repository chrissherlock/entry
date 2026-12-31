# ADR-0032: Consolidate Cross-Module Security Mechanisms

- **Status:** Accepted
- **Date:** 2027-01-01 (proposed 2026-12-29)
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0007](0007-canonical-module-registry-and-identity.md), [ADR-0012](0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md), [ADR-0018](0018-shared-outbox-delivery-infrastructure.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

The source inventory identifies several mechanisms that overlap or are used inconsistently across module boundaries: opaque `ent_` bearer credentials, signed `erp2` identity-context assertions, first-party dispatch HMAC proofs, module-local permission checks, and transport-specific checks in direct, outbox and operational workflows.

Some of these mechanisms perform different security functions and should not be collapsed indiscriminately. For example, authenticating the immediate caller is not the same responsibility as asserting the initiating subject; neither is equivalent to granting a producer permission to invoke a recipient operation. Other differences appear to be historical or module-specific implementations of the same responsibility. Retaining those as independent authorities creates drift, inconsistent revocation and scope semantics, duplicated policy, and bypass opportunities.

Entry therefore needs one coherent security architecture and one canonical contract, while preserving only those distinct low-level mechanisms that have a justified and bounded role.

## Decision (proposed)

1. **One canonical architecture:** All supported module-to-module and service-to-service interactions MUST use the single logical security contract defined by the Cross-Module Security Architecture specification.
2. **One canonical meaning per responsibility:** Authentication, subject provenance, delegation, message integrity/replay, receiver authorisation and audit evidence each have one normative definition, owner and validation contract. No module or transport may redefine these semantics locally.
3. **Consolidate duplicate implementations:** Where two or more current mechanisms perform the same responsibility, the architecture review MUST select one canonical mechanism. Other implementations MUST be adapted to it or retired. Existing use is not, by itself, a reason to retain a parallel mechanism.
4. **Preserve justified separation:** Different cryptographic or transport primitives MAY remain for genuinely distinct responsibilities (for example, immediate service authentication versus integrity protection of a durable event), but their composition MUST be explicit, interoperable and receiver-enforced under the canonical contract. This ADR does not mandate one physical token for all purposes.
5. **No independent authorisation paths:** A local permission check, event namespace, registry membership, signed identity assertion or HMAC proof MUST NOT independently authorise a protected cross-module effect. Every path resolves to the canonical grant and receiver decision semantics.
6. **One policy authority model:** Grant definitions, canonical actions, scope semantics, revocation and policy versioning MUST have authoritative ownership. Modules retain final enforcement of their own resources and business invariants, but may not maintain divergent copies of cross-module policy.
7. **Controlled convergence:** Transitional adapters or dual acceptance are permitted only when explicitly inventoried, bounded, observable, time-limited, assigned a removal owner and deadline, and tested to fail closed at expiry.
8. **Mandatory consolidation register:** Before the architecture-first exit gate, #1104 MUST contain a responsibility/convergence matrix recording each current mechanism and path, its actual responsibility, the canonical target, selected owner/mechanism, adapter, dependencies, retirement condition and evidence.
9. **Retirement is part of completion:** A migration is not complete merely because the new path works. Superseded proofs, duplicate policy checks, stale registry declarations, unused secrets and obsolete code/tests/documentation MUST be removed or explicitly retained with a reviewed reason.
10. **Respect dependent issue boundaries:** #1102 currently excludes replacing the existing module HMAC/producer-authentication mechanism. ADR-0032 does not authorise its removal; the inventory must determine its role in the canonical contract, and any replacement requires explicit coordinated scope/decision in #1102. #1103 requires shared generic audit/provenance while preserving domain-specific operational records; adapters/linkage are required, not indiscriminate deletion.
11. **Module ownership and no routine direct cross-module writes:** Every module owns its business state and MUST expose changes through explicit, versioned business capabilities. An authenticated module does not receive blanket trust or access to another module's database/private persistence. The receiver independently verifies caller, initiating principal, delegated operation grant, tenant/resource scope and business invariants before changing state. Low-level direct data access is prohibited for normal module integration; narrowly controlled migration, provisioning, backup/restore and disaster-recovery exceptions require separate operational authority, audit, documentation and tests. Queries/read access are also subject to receiver-owned disclosure and tenant/access-tier controls. Shared platform services and external systems are subject to the same explicit trust-boundary model.

## Alternatives considered

- **Keep every existing mechanism and standardise only the envelope:** rejected because a common envelope can conceal multiple independent policy and authority implementations.
- **Force every responsibility into one universal bearer token:** rejected because caller authentication, subject provenance, delegation and durable message integrity have different lifecycles and threat models; a single reusable credential could increase blast radius.
- **Allow each module to select its own equivalent mechanism:** rejected because it preserves semantic drift and inconsistent enforcement.
- **Consolidate the logical contract while retaining justified specialised primitives:** proposed; it gives one architecture without confusing distinct security responsibilities.

## Consequences

- The architecture review must distinguish true functional duplication from necessary separation of concerns.
- ADR-0028 through ADR-0031 must be reviewed together against this consolidation decision; they must not be accepted as four unrelated mechanisms.
- The inventory must map current paths to canonical responsibilities and explicitly identify what is reused, extended, adapted or retired.
- The implementation plan must include removal of obsolete paths and tests for parity, revocation, denial and transition expiry.
- The number of mechanisms is not itself the success metric. The success metric is one authoritative security model, no bypass path, and no unexplained duplicate implementation.
- Cross-module cooperation is capability-based, not blanket mutual trust: modules own their records, normal integrations use receiver-enforced business operations, and routine direct cross-module database/storage writes are prohibited. Controlled operational exceptions are explicit and auditable.

## Open questions for acceptance

- Which existing capability should be canonical for immediate service authentication after deployment/key-lifecycle evidence is complete?
- Can `erp2` be extended to carry or reference the canonical protected security context, or should it remain a narrower identity assertion behind a shared adapter?
- Which parts of the current dispatch HMAC are retained as a low-level proof, subsumed by a stronger envelope, or retired?
- Which module-local permission checks are domain-specific controls that must remain, and which duplicate cross-module policy that must move to the canonical policy model?
- What is the migration order and removal deadline for each legacy path?


## Initial convergence register

The detailed source-backed matrix is maintained in [the cross-module interaction inventory, sections 15–19](../security/cross-module-security-interaction-inventory.md). The first independently actionable module adoption findings are:

| Workstream | Observed divergence | Issue / disposition |
|---|---|---|
| Stock → Books | Authentication/app access and ledger context without an explicit route operation guard; request-influenced module GUID. | [#1106](https://github.com/chrissherlock/entry/issues/1106) — Stock adoption issue; implementation blocked pending #1104 architecture decision. |
| Treasury → Books and Leasing | Both outbound dispatch routes rely on authentication/app access and resource context without an explicit operation-specific dispatch guard; two distinct receiver proof classes. | [#1107](https://github.com/chrissherlock/entry/issues/1107) — Treasury adoption issue; implementation blocked pending #1104 architecture decision. |
| Payroll → Leasing | Manual acknowledgement dispatch requires payroll.manage; background worker also dispatches. | Retain as an inventory comparison; trace service-owned background authority before deciding whether remediation is needed. |
| Loan → Books | Dedicated privileged route guard and event/scope/idempotency controls already delivered. | [#248](https://github.com/chrissherlock/entry/issues/248) — completed precedent; request-supplied module GUID remains in the architecture inventory for review, not presumed resolved. |

This is an initial register, not the complete consolidation matrix required for #1104 Phase 1. Every row must be revisited as the remaining receiver and producer inventory is completed.


| Remaining Books producers | Visible route/service divergence | Issue / disposition |
|---|---|---|
| Assets, Investments, Projects, Payables, Receivables | Authentication/app access and ledger context are present, but route-level operation-specific dispatch capability is not visible; service dispatcher methods do not accept an actor/permission decision. Declared module policies are inconsistent or incomplete. | [#1108](https://github.com/chrissherlock/entry/issues/1108) — grouped five-module adoption issue; implementation blocked pending #1104 architecture decision. |


## Example of justified separation: tenant identity authorities

The two tenant identity binders in src/app.js produce the same trusted typed-principal envelope through packages/shared-identity, but their source authorities are intentionally different: Catalog mode resolves the tenant from the Catalog system record and checks the ERP metadata mirror; single-database mode resolves the tenant from its validated local ERP identity record. ADR-0032 does not require collapsing those authority sources. The common envelope factory remains canonical; source-resolution adapters may remain separate where the trust roots differ. No additional remediation issue is justified by the current evidence.


| Other dispatch modes | Current disposition | Convergence requirement |
|---|---|---|
| External integration webhook outbox | Explicit tokens.manage for dispatch/replay; audit.view for reads. | Keep external subscription/credential lifecycle distinct while mapping service identity, audience, grant and audit semantics into the common architecture. |
| Leasing → Books | Explicit Leasing RBAC actions for dispatch, replay and correction. | Preserve domain-specific roles as capability mappings; verify adapter and receiver enforcement parity. |
| Payroll → Leasing background worker | Service-initiated signed dispatch after an authenticated API request starts/re-attaches a timer worker; manual dispatch separately requires payroll.manage. | Model service-owned authority and explicit system provenance; do not require an interactive human permission on the worker itself. |

These are not presumed duplicate implementations. Their distinct execution principals, receivers and business operations must be represented in the canonical matrix and retained only with a bounded responsibility and common policy semantics.


## Producer module-GUID binding distinction

The Books receiver currently verifies the first-party HMAC against the module GUID supplied in the request and separately validates the canonical source module key/event namespace. The controller does not visibly perform a generic lookup binding that supplied GUID to the tenant's registered module record. Event-specific ownership and lineage checks exist downstream, but are not a universal producer-registration check.

Therefore the convergence matrix must track three separate responsibilities: (1) cryptographic proof over the claimed producer/GUID/idempotency tuple, (2) canonical source-key and event-namespace validation, and (3) binding the producer GUID to trusted tenant/module registration where the deployment mode requires one. A valid HMAC over a caller-supplied GUID must not be treated as proof that the GUID itself is authoritative. Module-specific remediation remains in #1106/#1107; common receiver semantics remain in #1104.


The five-module Books producer comparison also records module-GUID input variation: Assets, Investments, Projects and Payables currently omit moduleGuid when calling their dispatch service (default null), while Receivables resolves it from trusted registered module metadata. The architecture must explicitly distinguish legitimate single-database omission from missing Catalog-mode producer identity. See inventory section 17.1 and #1108 AC-01.1.


## Initial Books receiver test gap

The current HTTP authority test exercises a signed Treasury producer with an empty module GUID in single-database test setup, plus unsigned-producer and cross-namespace denial, replay and payload-conflict cases. Shared-outbox tests prove that a non-empty GUID is included in the outgoing signed request, but do not establish that Books binds it to trusted tenant/module registration. The contract HMAC test rejects changed module key and idempotency key but does not explicitly mutate only the GUID. The architecture conformance requirements therefore now call for explicit GUID-tampering and registered-producer binding tests where the deployment mode requires registered module identities. See inventory section 21.


## Consolidated convergence matrix

The current producer/receiver and responsibility-owner matrix is maintained in [interaction inventory section 24](../security/cross-module-security-interaction-inventory.md). It separates transport/proof mechanisms from the security responsibilities they do or do not satisfy, records module-specific adoption owners (#1106–#1108 and existing #248), and identifies where different implementations are justified rather than duplicate. Section 24 is a source-review matrix, not an accepted architecture decision or compliance certification; unresolved rows remain explicit.


## Interactive identity and session convergence (accepted project direction; ADR decision remains proposed)

The source review of `src/app.js`, `src/controllers/auth.js`, `src/models/auth/auth.js` and `packages/shared-identity/index.js` found a second, concrete overlap that must be resolved rather than normalised as permanent parallelism:

- The mounted application login path calls the tenant/Catalog authentication service. That service verifies the local user record and creates a hashed opaque session in the relevant database's `sessions` table; the browser cookie is `entry_session`. The request middleware resolves that cookie through the Catalog or tenant authentication store and checks disabled/expired sessions.
- The main application separately opens `identity.db` and calls `createSharedIdentity` for `erp2` context-token issuance/verification. Opening the database also creates `shared_users` and `shared_sessions`. The shared package exposes a second password/user/session API and the `erp_shared_session` cookie, but no production call to its `authenticate` or `resolveSession` API was found in the main application composition. Search results located its use in tests, not in the mounted login/session path.
- The current design therefore has one active interactive login/session authority plus an unused second implementation of user/session functionality embedded in the shared identity package. It is not accurate to describe both as two live login systems, but it is equally wrong to treat the unused second implementation as a completed unified session service.

**Accepted project direction:** The project owner has explicitly agreed that this duplication should be eliminated, not retained as a permanent parallel implementation. The formal ADR remains **Proposed** until the complete technical design and review gates are satisfied.

**Normative target:** Entry MUST have one canonical interactive authentication and session authority, with one session lifecycle contract for issuance, validation, expiry, revocation, logout, duty/context switching, disabled-principal handling and tenant/entity/ledger binding. The main app, Catalog mode and satellite apps MUST consume that contract through adapters; they MUST NOT independently authenticate the same interactive principal or maintain competing session authorities.

### Physical identity and session storage decision

**Decision recommended and accepted by the project owner: central tenant-aware storage for ERP human identities and interactive sessions.** Entry MUST use one logical central identity database for all ERP-tenant human identity records, tenant memberships and interactive session records within a deployment. It MUST NOT maintain a separate interactive user/session database for each ERP tenant, nor a second unused shared user/session implementation.

The central model MUST be tenant-aware rather than a flat global username table. At minimum it must distinguish:
- a stable global identity/account identifier;
- tenant membership and tenant-local principal identity;
- tenant-scoped authentication and account status where policy requires it;
- session identity, creation/expiry/revocation and the tenant context(s) authorised for that session;
- links to the tenant's authoritative authorisation records.

A person's membership in multiple ERP tenants MUST NOT merge their roles or permissions. Tenant-specific roles, module grants, active duty, SoD constraints, app access and entity/ledger restrictions remain authoritative in each ERP's `erp.db` and relevant domain controls. The central identity database answers “who is this person, and which tenant memberships may they establish a session for?”; it does not become a universal business-permission database.

**Catalog Admin is a separate security realm.** Preserve ADR-0005's isolation of Catalog administration from ERP administration: Catalog Admin credentials and administrative authority remain isolated in `catalog.db` unless a later, explicit security ADR proves an equally strong separation within a central identity service. A Catalog Admin identity MUST NOT automatically confer any ERP tenant membership or ERP role. This is a justified trust-boundary exception, not a reason to retain per-ERP duplicate session stores.

For a single-ERP/standalone installation, the same central identity schema and service contract may be deployed locally alongside that installation's data. For a Catalog-managed multi-ERP installation, one central tenant-aware identity database serves the ERP tenants in that installation. Satellite modules MUST consume the canonical identity/session contract and validate tenant-bound context; they MUST NOT create independent interactive identity stores.

The existing `entry_session` flow is the migration baseline, not the target schema. The unused `shared_users` / `shared_sessions` / `erp_shared_session` implementation MUST NOT be enabled as a second login path. It may be evolved into the canonical store only after its global username uniqueness, simplified role fields, principal mapping and session semantics are redesigned to satisfy this decision; otherwise it must be retired.

**Operational consequences are mandatory design inputs:** identity-store availability becomes a login/session dependency for the ERP tenants it serves; backup, restore, disaster recovery and tenant export/clone procedures MUST include consistent handling of identity records, memberships and session revocation. Tenant export/clone MUST NOT copy live session secrets or accidentally grant the clone access to the source tenant. Deleting or disabling a tenant membership MUST revoke or invalidate its active sessions within a defined, tested maximum window. The storage engine and deployment topology must be chosen against Entry's actual single-host and future deployment requirements; this decision does not assume a network identity provider or a distributed database.

This decision clarifies ADR-0005 only as to the placement of ERP human authentication identities and interactive sessions. ADR-0005's per-ERP `erp.db` remains the authoritative home for ERP governance, roles/grants, duty/SoD and ERP audit governance; `catalog.db` remains the separate Catalog Admin realm.

Before implementation, complete the convergence matrix: identity record ownership; password/authenticator authority; session store and cookie/token contract; tenant binding; role/duty/SoD and permission source; revocation/disablement propagation; multi-database and standalone satellite behaviour; migration and alpha-data reset strategy; and retirement of unused `shared_users` / `shared_sessions` code or adoption as the sole canonical implementation. No dual-login acceptance is permitted as an unbounded end state.
